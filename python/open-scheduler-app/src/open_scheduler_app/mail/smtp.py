"""Sending one email through SMTP (part E plan, decision 5).

`smtplib`, with `local_hostname` given (no DNS lookup of this machine), a timeout per socket operation and a total
deadline: a watchdog shuts the connection down when it passes, so a server answering a byte at a time can't hold a
job past its lease and have it sent twice. `starttls` refuses a server that doesn't offer it; `tls` speaks TLS from
the start. A 5xx answer to the sender, a recipient or the message, a missing STARTTLS and a missing SMTPUTF8 are
permanent; anything else (a 4xx, a timeout, a dropped connection, a refused login) is temporary. A failure's text
holds the reply's code and first line with addresses taken out, never the message or a password."""

import contextlib
import re
import smtplib
import socket
import ssl
import threading
from collections.abc import Callable
from email.message import EmailMessage
from email.utils import getaddresses, parseaddr
from typing import Final

from .config import SmtpConfig
from .render import envelope_address

__all__ = ["SendFailed", "send"]

_ADDRESS: Final = re.compile(r"<?[^\s<>@]+@[^\s<>]+>?")
TIMEOUT: Final = 30.0  # seconds for each socket operation
DEADLINE: Final = 60.0  # seconds for the whole conversation: well within a job's 5-minute lease


class SendFailed(Exception):
    """A message that didn't go: `permanent` when trying again can't help; `reply` the server's answer, e.g.
    `550 5.1.1 … unknown`, without addresses."""

    def __init__(self, permanent: bool, reply: str | None, reason: str) -> None:
        super().__init__(f"{reason}: {reply}" if reply else reason)
        self.permanent = permanent
        self.reply = reply


def _reply(code: int, message: bytes | str) -> str:
    text = message.decode("utf-8", "replace") if isinstance(message, bytes) else message
    first = text.splitlines()[0] if text else ""
    return f"{code} {_ADDRESS.sub('…', first)}".strip()[:300]


class _Watch:
    """The connection's file descriptor, which the watchdog shuts down at the deadline. It's read from the socket
    once connected and stays the same under TLS, which takes the socket over."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._fd: int | None = None
        self.expired = False

    def watch(self, sock: socket.socket) -> None:
        """Watch `sock`; TimeoutError when the deadline passed already."""
        with self._lock:
            if self.expired:
                raise TimeoutError("the deadline passed")
            self._fd = sock.fileno()

    def forget(self) -> None:
        """Before the socket closes: its descriptor may be reused by another connection."""
        with self._lock:
            self._fd = None

    def cut(self) -> None:
        with self._lock:
            self.expired = True
            if self._fd is None:
                return
            with contextlib.suppress(OSError):
                duplicate = socket.fromfd(self._fd, socket.AF_INET, socket.SOCK_STREAM)
                with contextlib.suppress(OSError):
                    duplicate.shutdown(socket.SHUT_RDWR)
                duplicate.close()


def _dial(host: str, port: int, timeout: float, watch: _Watch) -> socket.socket:
    """A connected socket, watched before it connects, so the deadline also ends a connect that hangs."""
    failure: OSError | None = None
    for family, kind, protocol, _, address in socket.getaddrinfo(host, port, type=socket.SOCK_STREAM):
        sock = socket.socket(family, kind, protocol)
        try:
            watch.watch(sock)
            sock.settimeout(timeout)
            sock.connect(address)
        except OSError as error:
            watch.forget()
            sock.close()
            if watch.expired:
                raise
            failure = error
            continue
        return sock
    raise failure or OSError(f"{host} has no address")


class _Plain(smtplib.SMTP):
    def __init__(self, watch: _Watch, *, local_hostname: str, timeout: float) -> None:
        self._watch = watch
        super().__init__(local_hostname=local_hostname, timeout=timeout)

    def _get_socket(self, host: str, port: int, timeout: float) -> socket.socket:  # pyright: ignore[reportIncompatibleMethodOverride]
        self._host = host  # STARTTLS's server name: Python 3.11 sets it only when the host is given to __init__
        return _dial(host, port, timeout, self._watch)


class _Tls(smtplib.SMTP_SSL):
    def __init__(self, watch: _Watch, *, local_hostname: str, timeout: float, context: ssl.SSLContext) -> None:
        self._watch = watch
        super().__init__(local_hostname=local_hostname, timeout=timeout, context=context)

    def _get_socket(self, host: str, port: int, timeout: float) -> socket.socket:  # pyright: ignore[reportIncompatibleMethodOverride]
        raw = _dial(host, port, timeout, self._watch)
        return self.context.wrap_socket(raw, server_hostname=host)


def _exchange(
    client: smtplib.SMTP,
    config: SmtpConfig,
    message: EmailMessage,
    *,
    tls: Callable[[], ssl.SSLContext],
    smtputf8: bool,
) -> None:
    client.connect(config.host, config.port)
    client.ehlo()
    if config.security == "starttls":
        if not client.has_extn("starttls"):
            raise SendFailed(True, None, "the SMTP server doesn't offer STARTTLS, which the settings require")
        client.starttls(context=tls())
        client.ehlo()
    if config.username is not None:
        client.login(config.username, config.password or "")
    sender, sender_utf8 = envelope_address(parseaddr(config.sender)[1])
    recipients = [envelope_address(address)[0] for _, address in getaddresses([str(message["To"])])]
    options: list[str] = []
    if smtputf8 or sender_utf8:
        if not client.has_extn("smtputf8"):
            raise SendFailed(True, None, "the address needs the SMTP server's SMTPUTF8, which it doesn't offer")
        options = ["SMTPUTF8", "BODY=8BITMIME"]
    client.sendmail(sender, recipients, message.as_bytes(), mail_options=options)


def send(
    config: SmtpConfig,
    message: EmailMessage,
    *,
    tls: Callable[[], ssl.SSLContext],
    local_hostname: str,
    smtputf8: bool = False,
    timeout: float = 30,
    deadline: float = 60,
) -> None:
    """Send `message` to its `To` address: returns once the server took it; `SendFailed` otherwise."""
    watch = _Watch()
    client: smtplib.SMTP = (
        _Tls(watch, local_hostname=local_hostname, timeout=timeout, context=tls())
        if config.security == "tls"
        else _Plain(watch, local_hostname=local_hostname, timeout=timeout)
    )
    watchdog = threading.Timer(deadline, watch.cut)
    watchdog.daemon = True
    watchdog.start()
    try:
        _exchange(client, config, message, tls=tls, smtputf8=smtputf8)
    except SendFailed:
        raise
    except smtplib.SMTPRecipientsRefused as error:
        code, answer = next(iter(error.recipients.values()), (0, b""))
        raise SendFailed(code >= 500, _reply(code, answer), "the SMTP server refused the recipient") from None
    except smtplib.SMTPAuthenticationError as error:
        raise SendFailed(
            False, _reply(error.smtp_code, error.smtp_error), "the SMTP server refused the login"
        ) from None
    except smtplib.SMTPResponseException as error:  # the sender or the message refused, or another answer
        code = error.smtp_code
        raise SendFailed(code >= 500, _reply(code, error.smtp_error), "the SMTP server refused the message") from None
    except (smtplib.SMTPException, OSError, ValueError) as error:
        if watch.expired:
            raise SendFailed(False, None, f"the SMTP server took longer than {deadline:g} s") from None
        raise SendFailed(False, None, f"couldn't talk to the SMTP server ({type(error).__name__})") from None
    else:
        with contextlib.suppress(smtplib.SMTPException, OSError):  # the message went: a failed goodbye changes nothing
            client.quit()
    finally:
        watchdog.cancel()
        watch.forget()
        client.close()

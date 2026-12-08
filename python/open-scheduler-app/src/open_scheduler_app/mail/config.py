"""SMTP settings (part E plan, decision 9): the environment's, which win as a whole, or those an instance admin saved
(`osa_setting` key `smtp`, the password sealed as its field). Both are checked by `smtp_problems`, so the API refuses
what the environment would."""

import ipaddress
import logging
import re
import threading
import unicodedata
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from email.utils import parseaddr
from typing import TYPE_CHECKING, Any, Final, Literal, NamedTuple, cast

from open_scheduler import env
from open_scheduler.server import SettingsError
from open_scheduler.server.settings import PREFIX

from ..storage import SettingRow, reading

if TYPE_CHECKING:
    from ..state import AppState

__all__ = [
    "DEFAULT_PORTS",
    "EMAIL_CHANNEL",
    "SAVED_FOR",
    "SECURITIES",
    "SMTP_KEY",
    "SMTP_NAMES",
    "SavedSmtp",
    "Security",
    "SmtpConfig",
    "SmtpProblem",
    "check_sender",
    "is_loopback",
    "read_saved",
    "saved_value",
    "smtp_config",
    "smtp_from_environment",
    "smtp_problems",
]

Security = Literal["starttls", "tls", "none"]
SECURITIES: Final[tuple[Security, ...]] = ("starttls", "tls", "none")
DEFAULT_PORTS: Final[dict[Security, int]] = {"starttls": 587, "tls": 465, "none": 25}
# The variables, without the prefix, each with the field of `smtp_problems` it gives.
_VARIABLES: Final = {
    "SMTP_HOST": "host",
    "SMTP_PORT": "port",
    "SMTP_SECURITY": "security",
    "SMTP_USERNAME": "username",
    "SMTP_PASSWORD": "password",
    "SMTP_FROM": "from",
}
SMTP_NAMES: Final = frozenset({*_VARIABLES, "SMTP_PASSWORD_FILE"})
_LABEL: Final = re.compile(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?")
_ADDRESS: Final = re.compile(r"[^@\s<>]+@[^@\s<>]+")
_MAX_SENDER: Final = 400
_MAX_TEXT: Final = 255
_MAX_PASSWORD: Final = 1024


@dataclass(frozen=True)
class SmtpConfig:
    """How the app sends email. The password isn't shown in a `repr`."""

    host: str
    port: int
    security: Security
    username: str | None
    password: str | None = field(repr=False)
    sender: str  # the From header: an address, optionally with a display name
    source: Literal["environment", "saved"]


def _controls(text: str) -> bool:
    return any(unicodedata.category(c) in ("Cc", "Cf", "Zl", "Zp") for c in text)


def is_loopback(host: str) -> bool:
    """Whether `host` is this machine: `localhost`, a name under `.localhost`, or a loopback address."""
    name = host.strip("[]").lower().rstrip(".")
    if name == "localhost" or name.endswith(".localhost"):
        return True
    try:
        return ipaddress.ip_address(name).is_loopback
    except ValueError:
        return False


def _host_problem(host: str) -> str | None:
    if not host or len(host) > 253 or _controls(host):
        return "a host name or address, such as smtp.example.com"
    try:
        ipaddress.ip_address(host.strip("[]"))
        return None
    except ValueError:
        pass
    try:
        ascii_host = host.rstrip(".").encode("idna").decode("ascii")
    except UnicodeError:
        return "a host name or address, such as smtp.example.com"
    if not all(_LABEL.fullmatch(label) for label in ascii_host.split(".")):
        return "a host name or address, such as smtp.example.com, without a scheme, a port or spaces"
    return None


def check_sender(value: str) -> str:
    """The From header's value, trimmed: an address, optionally with a display name (`Scheduler <s@example.com>`);
    ValueError otherwise."""
    text = value.strip()
    if not text or len(text) > _MAX_SENDER or _controls(text):
        raise ValueError("an address, optionally with a name, such as Scheduler <scheduler@example.com>")
    _, address = parseaddr(text)
    if not _ADDRESS.fullmatch(address) or (text != address and not text.endswith(f"<{address}>")):
        raise ValueError("an address, optionally with a name, such as Scheduler <scheduler@example.com>")
    return text


class SmtpProblem(NamedTuple):
    code: str  # the API's (`errors.CODES`)
    text: str  # the environment's message


def smtp_problems(
    *, host: str, port: int, security: str, username: str | None, password: str | None, sender: str
) -> dict[str, SmtpProblem]:
    """What's wrong with these settings, by field (`host`, `port`, `security`, `username`, `password`, `from`); empty
    when nothing is. A username with `security` `none` is refused unless the host is a loopback address: the password
    would cross a network in clear."""
    found: dict[str, SmtpProblem] = {}
    if (problem := _host_problem(host)) is not None:
        found["host"] = SmtpProblem("smtp.host_invalid", problem)
    if not 1 <= port <= 65535:
        found["port"] = SmtpProblem("smtp.port_invalid", "a port from 1 to 65535")
    if security not in SECURITIES:
        found["security"] = SmtpProblem("smtp.security_invalid", "starttls, tls or none")
    if username is not None and (not username or len(username) > _MAX_TEXT or _controls(username)):
        found["username"] = SmtpProblem(
            "smtp.username_invalid", f"at most {_MAX_TEXT} characters, without control characters"
        )
    elif username is not None and security == "none" and "host" not in found and not is_loopback(host):
        found["username"] = SmtpProblem(
            "smtp.in_clear",
            "a username and password would be sent in clear with security none: use starttls or tls, or a relay on "
            "this machine",
        )
    if password is not None and username is None:
        found["password"] = SmtpProblem("smtp.password_invalid", "a password needs a username")
    elif password is not None and (not password or len(password) > _MAX_PASSWORD):
        found["password"] = SmtpProblem("smtp.password_invalid", f"at most {_MAX_PASSWORD} characters")
    try:
        check_sender(sender)
    except ValueError as error:
        found["from"] = SmtpProblem("smtp.from_invalid", str(error))
    return found


def _port(text: str) -> int:
    if not text.isascii() or not text.isdigit():
        raise ValueError("a port from 1 to 65535")
    return int(text)


def smtp_from_environment(environ: Mapping[str, str]) -> SmtpConfig | None:
    """The environment's SMTP settings, None without `OPEN_SCHEDULER_SMTP_HOST`; `SettingsError` naming each wrong
    variable, never the password."""
    problems: list[str] = []
    given: dict[str, str | None] = {}
    for name in _VARIABLES:
        try:
            read = env.secret if name == "SMTP_PASSWORD" else env.value
            given[name] = read(environ, PREFIX + name)
        except env.EnvError as error:
            problems.append(str(error))
            given[name] = None
    host = given["SMTP_HOST"]
    if host is None:
        problems += [
            f"{PREFIX}{name}: needs {PREFIX}SMTP_HOST, or leave it out"
            for name in _VARIABLES
            if name != "SMTP_HOST" and given[name] is not None
        ]
        if problems:
            raise SettingsError(problems)
        return None
    security_text = given["SMTP_SECURITY"] or "starttls"
    security: Security = security_text if security_text in SECURITIES else "starttls"
    port = DEFAULT_PORTS[security]
    if given["SMTP_PORT"] is not None:
        try:
            port = _port(given["SMTP_PORT"])
        except ValueError as error:
            problems.append(f"{PREFIX}SMTP_PORT: {error}")
    sender = given["SMTP_FROM"]
    if sender is None:
        problems.append(f"{PREFIX}SMTP_FROM: required with {PREFIX}SMTP_HOST: the address emails come from")
    found = smtp_problems(
        host=host,
        port=port,
        security=security_text,
        username=given["SMTP_USERNAME"],
        password=given["SMTP_PASSWORD"],
        sender=sender if sender is not None else "unset@example.com",
    )
    names = {field: name for name, field in _VARIABLES.items()}
    problems += [f"{PREFIX}{names[field]}: {problem.text}" for field, problem in found.items()]
    if problems or sender is None:
        raise SettingsError(problems)
    return SmtpConfig(
        host=host,
        port=port,
        security=security,
        username=given["SMTP_USERNAME"],
        password=given["SMTP_PASSWORD"],
        sender=check_sender(sender),
        source="environment",
    )


EMAIL_PLUGIN: Final = "email"
EMAIL_CHANNEL: Final = "email.email"  # the plugin's notification channel
SMTP_KEY: Final = "smtp"  # the saved settings' row in `osa_setting`
SAVED_FOR: Final = timedelta(seconds=10)  # how long a process uses the saved settings it read

_log: Final = logging.getLogger("open_scheduler_app.mail")


def saved_value(config: SmtpConfig, sealed_password: str | None) -> dict[str, Any]:
    """The saved settings' JSON, the password sealed by the caller (`SecretBox.seal_setting(…, "smtp", "password")`)."""
    return {
        "host": config.host,
        "port": config.port,
        "security": config.security,
        "username": config.username,
        "password": sealed_password,
        "from": config.sender,
    }


def read_saved(state: "AppState") -> SmtpConfig | None:
    """The settings an instance admin saved, read now; None when there are none, or they don't read (logged)."""
    from ..secrets import SecretError  # secrets reads the settings, which read this module

    with reading(state.database) as s:
        row = s.get(SettingRow, SMTP_KEY)
        stored: object = row.value if row is not None else None
    if not isinstance(stored, dict):
        return None
    value = cast("dict[str, Any]", stored)
    try:
        sealed = value["password"]
        password = state.box.open_setting(sealed, SMTP_KEY, "password").decode() if sealed is not None else None
        security = value["security"]
        if security not in SECURITIES:
            raise ValueError(f"no security is called {security!r}")
        return SmtpConfig(
            host=str(value["host"]),
            port=int(value["port"]),
            security=security,
            username=value["username"],
            password=password,
            sender=str(value["from"]),
            source="saved",
        )
    except (KeyError, TypeError, ValueError, SecretError) as error:
        _log.warning("the saved SMTP settings don't read (%s): emails aren't sent", type(error).__name__)
        return None


class SavedSmtp:
    """The saved settings as this process last read them, read again after `SAVED_FOR` by the app's clock, or at
    once after `forget()` (this process changed them)."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._read_at: datetime | None = None
        self._value: SmtpConfig | None = None

    def get(self, state: "AppState") -> SmtpConfig | None:
        now = state.clock.now()
        with self._lock:
            read_at = self._read_at
            if read_at is not None and read_at <= now < read_at + SAVED_FOR:
                return self._value
        value = read_saved(state)
        with self._lock:
            self._value, self._read_at = value, now
        return value

    def forget(self) -> None:
        with self._lock:
            self._read_at = None


def smtp_config(state: "AppState") -> SmtpConfig | None:
    """How the app sends email now: the environment's settings, else those an instance admin saved, else None. None
    too while the `email` plugin is switched off (`DISABLED_PLUGINS`) or the app hasn't started: `/status.smtp`, the
    outbox, the job and the test email all read this."""
    if EMAIL_PLUGIN in state.settings.engine.disabled_plugins:
        return None
    if state.settings.smtp is not None:
        return state.settings.smtp
    if not state.ready:
        return None
    return state.saved_smtp.get(state)

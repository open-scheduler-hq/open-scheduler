"""Sending through SMTP (part E plan, decision 5): every security, a login, and which failures are permanent."""

import time
from email.message import EmailMessage

import pytest

from open_scheduler_app.mail.config import Security, SmtpConfig
from open_scheduler_app.mail.render import Rendered, build
from open_scheduler_app.mail.smtp import SendFailed, send

from .smtp_server import SmtpServer, smtp_server


def config(server: SmtpServer, security: Security, login: tuple[str, str] | None = None) -> SmtpConfig:
    return SmtpConfig(
        host=server.host,
        port=server.port,
        security=security,
        username=login[0] if login else None,
        password=login[1] if login else None,
        sender="Scheduler <scheduler@example.test>",
        source="environment",
    )


def message(to: str = "alice@example.test") -> EmailMessage:
    rendered = Rendered(subject="Hello", text="Hi\n.dot line\n", html="<p>Hi</p>")
    return build(
        rendered, to=to, to_name="Alice", sender="Scheduler <scheduler@example.test>", local_hostname="app.test"
    )


def sent(
    server: SmtpServer, security: Security, *, to: str = "alice@example.test", smtputf8: bool = False, **kw: float
) -> None:
    send(
        config(server, security, server.behavior.login),
        message(to),
        tls=lambda: server.client_context,
        local_hostname="app.test",
        smtputf8=smtputf8,
        **kw,
    )


@pytest.mark.parametrize(("security", "implicit"), [("none", False), ("starttls", False), ("tls", True)])
@pytest.mark.parametrize("login", [None, ("mailer", "secret")])
def test_sending_with_each_security_with_and_without_a_login(
    security: Security, implicit: bool, login: tuple[str, str] | None
) -> None:
    with smtp_server(implicit_tls=implicit) as server:
        server.behavior.login = login
        sent(server, security)
        [received] = server.received
        assert received.mail_from == "scheduler@example.test" and received.rcpt_to == ("alice@example.test",)
        assert received.tls is (security != "none") and received.user == (login[0] if login else None)
        assert b"Subject: Hello" in received.data and b"..dot line" not in received.data


def test_starttls_without_the_server_offering_it_is_permanent() -> None:
    with smtp_server() as server:
        server.behavior.starttls = False
        with pytest.raises(SendFailed) as raised:
            sent(server, "starttls")
        assert raised.value.permanent and server.received == []


@pytest.mark.parametrize(
    ("reply", "permanent"),
    [("550 5.1.1 <alice@example.test> unknown", True), ("451 4.3.0 try again later", False)],
)
def test_a_refused_recipient(reply: str, permanent: bool) -> None:
    with smtp_server() as server:
        server.behavior.rcpt_reply = reply
        with pytest.raises(SendFailed) as raised:
            sent(server, "starttls")
        assert raised.value.permanent is permanent
        assert raised.value.reply is not None and raised.value.reply.startswith(reply[:3])
        assert "alice@example.test" not in str(raised.value) and "alice@example.test" not in (raised.value.reply or "")


def test_a_refused_message_after_data() -> None:
    with smtp_server() as server:
        server.behavior.data_reply = "554 5.7.1 rejected as spam"
        with pytest.raises(SendFailed) as raised:
            sent(server, "starttls")
        assert raised.value.permanent


def test_a_drop_in_data_is_temporary() -> None:
    with smtp_server() as server:
        server.behavior.drop_in_data = True
        with pytest.raises(SendFailed) as raised:
            sent(server, "starttls")
        assert not raised.value.permanent


def test_a_refused_login_is_temporary() -> None:
    with smtp_server() as server:
        server.behavior.login = ("mailer", "secret")
        with pytest.raises(SendFailed) as raised:
            send(
                config(server, "starttls", ("mailer", "wrong")),
                message(),
                tls=lambda: server.client_context,
                local_hostname="app.test",
            )
        assert not raised.value.permanent and "secret" not in str(raised.value) and "wrong" not in str(raised.value)


def test_nothing_listening_is_temporary() -> None:
    with smtp_server() as server:
        port = server.port
    with pytest.raises(SendFailed) as raised:
        send(
            SmtpConfig("127.0.0.1", port, "none", None, None, "s@example.test", "environment"),
            message(),
            tls=lambda: server.client_context,
            local_hostname="app.test",
        )
    assert not raised.value.permanent


def test_a_server_answering_a_byte_at_a_time_ends_at_the_deadline() -> None:
    """Each byte comes within the socket's timeout, so only the deadline ends it (review RF)."""
    with smtp_server() as server:
        server.behavior.trickle = 0.2
        started = time.monotonic()
        with pytest.raises(SendFailed) as raised:
            sent(server, "starttls", timeout=1, deadline=1.5)
        assert 1.4 <= time.monotonic() - started < 4
        assert not raised.value.permanent


def test_a_non_ascii_local_part_needs_smtputf8() -> None:
    with smtp_server() as server:
        server.behavior.smtputf8 = False
        with pytest.raises(SendFailed) as raised:
            sent(server, "starttls", to="jürgen@example.test", smtputf8=True)
        assert raised.value.permanent and server.received == []
        server.behavior.smtputf8 = True
        sent(server, "starttls", to="jürgen@example.test", smtputf8=True)
        [received] = server.received
        assert received.smtputf8 and received.rcpt_to == ("jürgen@example.test",)
        assert "jürgen@example.test".encode() in received.data


def test_an_international_domain_is_sent_encoded() -> None:
    with smtp_server() as server:
        sent(server, "starttls", to="user@müller.example")
        assert server.received[0].rcpt_to == ("user@xn--mller-kva.example",)

"""The test SMTP server answers `smtplib` as a real one would (part E plan, Task 5)."""

import smtplib
import socket
import time

import pytest

from .smtp_server import smtp_server

MESSAGE = b"Subject: hi\r\n\r\n.leading dot\r\nbody\r\n"


def test_plain_with_starttls_and_a_login() -> None:
    with smtp_server() as server:
        server.behavior.login = ("mailer", "secret")
        with smtplib.SMTP(server.host, server.port, local_hostname="client.test", timeout=5) as client:
            client.starttls(context=server.client_context)
            client.login("mailer", "secret")
            client.sendmail("from@example.test", ["to@example.test"], MESSAGE)
        [received] = server.received
        assert (received.mail_from, received.rcpt_to, received.tls, received.user) == (
            "from@example.test", ("to@example.test",), True, "mailer"
        )  # fmt: skip
        assert received.data == MESSAGE


def test_implicit_tls() -> None:
    with smtp_server(implicit_tls=True) as server:
        with smtplib.SMTP_SSL(server.host, server.port, timeout=5, context=server.client_context) as client:
            client.sendmail("from@example.test", ["to@example.test"], MESSAGE)
        assert server.received[0].tls is True


def test_a_wrong_login_is_refused() -> None:
    with smtp_server() as server:
        server.behavior.login = ("mailer", "secret")
        with (
            smtplib.SMTP(server.host, server.port, timeout=5) as client,
            pytest.raises(smtplib.SMTPAuthenticationError),
        ):
            client.login("mailer", "wrong")


def test_recipients_refused_and_smtputf8() -> None:
    with smtp_server() as server:
        with smtplib.SMTP(server.host, server.port, timeout=5) as client:
            client.sendmail("f@example.test", ["jürgen@example.test"], MESSAGE, mail_options=["SMTPUTF8"])
            server.behavior.rcpt_reply = "550 5.1.1 unknown"
            with pytest.raises(smtplib.SMTPRecipientsRefused):
                client.sendmail("f@example.test", ["a@example.test"], MESSAGE)
        assert server.received[0].smtputf8 is True


def test_it_drops_in_data_and_trickles_on_request() -> None:
    with smtp_server() as server:
        server.behavior.drop_in_data = True
        with (
            smtplib.SMTP(server.host, server.port, timeout=5) as client,
            pytest.raises(smtplib.SMTPServerDisconnected),
        ):
            client.sendmail("f@example.test", ["a@example.test"], MESSAGE)
        server.behavior.drop_in_data = False
        server.behavior.trickle = 0.2
        with socket.create_connection((server.host, server.port), timeout=5) as raw:
            started = time.monotonic()
            first = raw.recv(100)
            assert first == b"2" and time.monotonic() - started < 1  # one byte at a time

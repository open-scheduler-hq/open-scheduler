"""Emails through the routes (part E plan, Task 6): sent by the worker through SMTP when it's set, `/status.smtp`, and
the "password changed" email after a change and a reset."""

import logging
import re
import uuid
from email import message_from_bytes
from email.policy import default
from pathlib import Path

import pytest
from sqlalchemy import select

from open_scheduler.storage import Database
from open_scheduler_app.outbox import JobOutbox
from open_scheduler_app.storage import EmailRow, UserRow, reading

from ..conftest import FakeClock, Secrets
from ..helpers import LOCAL, PASSWORD
from ..smtp_server import SmtpServer
from .conftest import World, email_text, fragment_code, make_world

NEW_PASSWORD = "another long passphrase"


def sign_up(world: World, email: str) -> tuple[int, object]:
    world.settings("instance", {"sign_up": True})
    response = world.call("POST", "/api/app/v1/auth/sign-up", {"email": email, "password": PASSWORD, "name": "Nina"})
    return response.status_code, response.json()


def test_status_says_whether_emails_go_out(world: World, mail_world: World) -> None:
    assert world.client.get("/api/app/v1/status").json()["smtp"] is False
    assert mail_world.client.get("/api/app/v1/status").json()["smtp"] is True


def test_a_sign_up_sends_the_verification_email_once_the_worker_runs(mail_world: World, smtp: SmtpServer) -> None:
    assert sign_up(mail_world, "new@x.example") == (202, {"status": "check_email"})
    assert smtp.received == []
    assert mail_world.state.scheduler.run_due_jobs().done == 1
    [received] = smtp.received
    message = message_from_bytes(received.data, policy=default)
    assert received.rcpt_to == ("new@x.example",) and message["To"] == "Nina <new@x.example>"
    assert message["Subject"] == "Confirm your email address"
    [code] = re.findall(rf"{re.escape(LOCAL)}/verify-email#code=([A-Za-z0-9_-]+)", email_text(received.data))[:1]
    with reading(mail_world.database) as s:
        assert list(s.scalars(select(EmailRow))) == []
    verified = mail_world.call("POST", "/api/app/v1/auth/verify-email", {"code": code})
    assert (verified.status_code, verified.json()) == (200, {"status": "verified"})


def test_a_queueing_that_fails_leaves_the_answer_as_it_was(
    mail_world: World, smtp: SmtpServer, caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch
) -> None:
    def broken(self: JobOutbox, email_id: uuid.UUID) -> None:
        raise RuntimeError("the database is gone")

    monkeypatch.setattr(JobOutbox, "_queue", broken)
    with caplog.at_level(logging.INFO):
        assert sign_up(mail_world, "new@x.example") == (202, {"status": "check_email"})
    with reading(mail_world.database) as s:
        assert s.scalar(select(UserRow.id).where(UserRow.email == "new@x.example")) is not None
    assert "verify_email" in caplog.text and "new@x.example" not in caplog.text and "x.example" not in caplog.text
    assert mail_world.state.scheduler.run_due_jobs().done == 0 and smtp.received == []


def test_with_the_email_plugin_disabled_nothing_goes_out(
    database: Database,
    clock: FakeClock,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    secrets: Secrets,
    smtp: SmtpServer,
) -> None:
    with make_world(
        database, clock, tmp_path / "data", monkeypatch, secrets, smtp=smtp, DISABLED_PLUGINS="email"
    ) as world:
        assert world.client.get("/api/app/v1/status").json()["smtp"] is False
        assert sign_up(world, "new@x.example")[0] == 202
        assert world.state.scheduler.run_due_jobs().done == 0
    assert smtp.received == []


def test_changing_the_password_emails_password_changed(world: World) -> None:
    alice = world.user("alice@x.example", "Alice")
    session = world.sign_in(alice)
    changed = world.call("POST", "/api/app/v1/me/password", {"current": PASSWORD, "new": NEW_PASSWORD}, session=session)
    assert changed.status_code == 204, changed.text
    sent = world.outbox.last("password_changed")
    assert (sent.to, sent.to_name, sent.locale, dict(sent.values)) == (
        "alice@x.example", "Alice", alice.locale, {"link": f"{LOCAL}/sign-in"}
    )  # fmt: skip


def test_a_wrong_current_password_emails_nothing(world: World) -> None:
    session = world.sign_in(world.user("alice@x.example"))
    world.call("POST", "/api/app/v1/me/password", {"current": "not the password", "new": NEW_PASSWORD}, session=session)
    assert [m.kind for m in world.outbox.sent] == []


def test_a_reset_emails_password_changed(world: World) -> None:
    world.user("alice@x.example", "Alice")
    world.call("POST", "/api/app/v1/auth/forgot-password", {"email": "alice@x.example"})
    code = fragment_code(world.outbox.last("reset_password").values["link"])
    world.client.cookies.clear()
    reset = world.call("POST", "/api/app/v1/auth/reset-password", {"code": code, "password": NEW_PASSWORD})
    assert reset.status_code == 200, reset.text
    assert [(m.kind, m.to) for m in world.outbox.sent] == [
        ("reset_password", "alice@x.example"),
        ("password_changed", "alice@x.example"),
    ]


def test_the_password_changed_email_reaches_the_server(mail_world: World, smtp: SmtpServer) -> None:
    session = mail_world.sign_in(mail_world.user("alice@x.example", "Alice"))
    mail_world.call("POST", "/api/app/v1/me/password", {"current": PASSWORD, "new": NEW_PASSWORD}, session=session)
    mail_world.state.scheduler.run_due_jobs()
    [received] = smtp.received
    assert message_from_bytes(received.data, policy=default)["Subject"] == "Your password was changed"

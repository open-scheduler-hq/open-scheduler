"""The outbox that queues emails and the `email.send` job that sends them."""

import dataclasses
import logging
import threading
import time
import uuid
from collections.abc import Iterator
from datetime import timedelta
from email import message_from_bytes
from email.message import EmailMessage
from email.policy import default
from pathlib import Path
from typing import Any, cast

import pytest
from sqlalchemy import select

import open_scheduler.storage.db as storage
from open_scheduler.hooks import User
from open_scheduler.plugins import queue
from open_scheduler.service import JobsRun
from open_scheduler.storage import Database
from open_scheduler.storage.models import Job
from open_scheduler_app import create_app, read_app_settings
from open_scheduler_app.mail import plugin as mail_plugin
from open_scheduler_app.mail.config import smtp_config
from open_scheduler_app.org_settings import organization_settings, store_settings
from open_scheduler_app.outbox import JobOutbox, OutgoingEmail
from open_scheduler_app.secrets import EMAIL_MESSAGE
from open_scheduler_app.start import finish_start
from open_scheduler_app.state import AppState, app_state
from open_scheduler_app.storage import EmailRow, OrganizationRow, reading, writing

from .conftest import FakeClock
from .helpers import SENDER, app_environ, make_organization, make_user, smtp_environ
from .smtp_server import SmtpServer

SIGN_IN = "http://localhost:8080/sign-in"


def email(to: str = "alice@example.test", **more: object) -> OutgoingEmail:
    return OutgoingEmail("password_changed", to, {"link": SIGN_IN}, to_name="Alice", **more)  # pyright: ignore[reportArgumentType]


def started(database: Database, clock: FakeClock, data: Path, smtp: SmtpServer | None, **values: str) -> AppState:
    environ = {**(smtp_environ(smtp.port) if smtp is not None else {}), **values}
    settings = read_app_settings(app_environ(database, data, **environ))[0]
    tls = (lambda: smtp.client_context) if smtp is not None else None
    state = app_state(create_app(settings, clock=clock, tls=tls))
    assert finish_start(state) is None
    return state


@pytest.fixture
def mailer(database: Database, clock: FakeClock, tmp_path: Path, smtp: SmtpServer) -> Iterator[AppState]:
    """An app sending through the test server, started (its key loaded), its worker not running."""
    state = started(database, clock, tmp_path / "data", smtp)
    yield state
    state.database.engine.dispose()


def rows(state: AppState) -> list[EmailRow]:
    with reading(state.database) as s:
        return list(s.scalars(select(EmailRow)))


def jobs(state: AppState) -> list[Job]:
    with state.database.session("instance") as s:
        return list(s.scalars(select(Job).where(Job.kind == "email.send")))


def run(state: AppState) -> JobsRun:
    return state.scheduler.run_due_jobs()


def parsed(data: bytes) -> EmailMessage:
    return message_from_bytes(data, policy=default)


def body_text(message: EmailMessage) -> str:
    part = message.get_body(("plain",))
    assert part is not None
    return cast(EmailMessage, part).get_content()


def test_the_outbox_seals_the_message_and_queues_a_job_naming_only_its_row(mailer: AppState) -> None:
    mailer.outbox.send(email())
    [row] = rows(mailer)
    [job] = jobs(mailer)
    assert row.kind == "password_changed" and "alice" not in row.message and SIGN_IN not in row.message
    assert (job.kind, job.payload, job.lane, job.status) == (
        "email.send",
        {"email_id": str(row.id)},
        "email:send",
        "queued",
    )


def test_the_job_sends_the_rendered_email_and_deletes_its_row(mailer: AppState, smtp: SmtpServer) -> None:
    mailer.outbox.send(email())
    assert run(mailer) == JobsRun(done=1, retried=0, failed=0)
    [received] = smtp.received
    message = parsed(received.data)
    assert (received.rcpt_to, received.tls) == (("alice@example.test",), True)
    assert (message["To"], message["From"], message["Subject"]) == (
        "Alice <alice@example.test>", SENDER, "Your password was changed"
    )  # fmt: skip
    assert message["Message-ID"].endswith("@localhost>") and message["Auto-Submitted"] == "auto-generated"
    assert SIGN_IN in body_text(message)
    assert rows(mailer) == [] and run(mailer) == JobsRun(done=0, retried=0, failed=0)


def test_an_email_goes_once_though_the_database_is_busy_afterwards(
    mailer: AppState, smtp: SmtpServer, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """The email went, and a large import holds SQLite's one write lock when that is to be recorded: it's recorded
    once the lock is free, so the job doesn't run, and send, again. The email's row may stay for housekeeping."""
    if mailer.database.dialect_name != "sqlite":
        pytest.skip("SQLite only: PostgreSQL's writes wait for the same rows alone")
    began = threading.Event()

    def imports() -> None:
        with writing(mailer.database):
            began.set()
            time.sleep(0.6)

    importer = threading.Thread(target=imports)

    def then_somebody_imports(*args: Any, **options: Any) -> None:
        send_now(*args, **options)
        importer.start()
        assert began.wait(5)

    send_now = mail_plugin.send_now
    monkeypatch.setattr(mail_plugin, "send_now", then_somebody_imports)
    mailer.outbox.send(email())
    monkeypatch.setattr(storage, "_SQLITE_BUSY_TIMEOUT_MS", 50)
    assert run(mailer) == JobsRun(done=1, retried=0, failed=0)
    importer.join()
    [job] = jobs(mailer)
    assert (job.status, job.attempts) == ("done", 1)
    assert len(smtp.received) == 1
    assert "Traceback" not in caplog.text


def test_an_email_that_goes_twice_keeps_its_message_id(
    mailer: AppState, smtp: SmtpServer, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A process that ends right after it sent an email leaves its row, and the job runs again. Mail programs know by
    the id that both are one."""

    def forget(*_: object) -> None:
        return None

    monkeypatch.setattr(mail_plugin, "_forget", forget)
    mailer.outbox.send(email())
    [row] = rows(mailer)
    assert run(mailer) == JobsRun(done=1, retried=0, failed=0)
    with mailer.scheduler.session("instance", User(id="test")) as session, session.write() as s:
        queue(s, "email.send", {"email_id": str(row.id)})
    mailer.outbox.send(email())
    assert run(mailer) == JobsRun(done=2, retried=0, failed=0)
    ids = [parsed(found.data)["Message-ID"] for found in smtp.received]
    assert len(ids) == 3 and len(set(ids)) == 2


def test_without_a_locale_the_email_is_in_its_organizations_language(
    mailer: AppState, smtp: SmtpServer, database: Database, clock: FakeClock
) -> None:
    owner = make_user(database, clock, "owner@example.test", "Owner")
    organization = make_organization(database, clock, "Acme", owner)
    with writing(database) as s:
        row = s.get(OrganizationRow, organization.id)
        assert row is not None
        store_settings(row, dataclasses.replace(organization_settings(row), language="de"))
    mailer.outbox.send(email(organization_id=organization.id))
    mailer.outbox.send(email(organization_id=organization.id, locale="en"))
    run(mailer)
    assert [parsed(found.data)["Subject"] for found in smtp.received] == [
        "Ihr Passwort wurde geändert",
        "Your password was changed",
    ]


def test_a_temporary_refusal_runs_again_a_minute_later(mailer: AppState, smtp: SmtpServer, clock: FakeClock) -> None:
    smtp.behavior.rcpt_reply = "451 4.3.0 <alice@example.test> try again later"
    mailer.outbox.send(email())
    assert run(mailer) == JobsRun(done=0, retried=1, failed=0)
    [job] = jobs(mailer)
    assert job.run_at == clock.now() + timedelta(minutes=1)
    assert job.last_error is not None and "451" in job.last_error and "alice" not in job.last_error
    assert len(rows(mailer)) == 1 and smtp.received == []
    smtp.behavior.rcpt_reply = None
    clock.advance(timedelta(minutes=1))
    assert run(mailer) == JobsRun(done=1, retried=0, failed=0)
    assert len(smtp.received) == 1 and rows(mailer) == []


def test_a_permanent_refusal_gives_up_and_deletes_the_row(mailer: AppState, smtp: SmtpServer) -> None:
    smtp.behavior.rcpt_reply = "550 5.1.1 <alice@example.test> unknown"
    mailer.outbox.send(email())
    assert run(mailer) == JobsRun(done=0, retried=0, failed=1)
    [job] = jobs(mailer)
    assert job.status == "failed" and job.last_error is not None
    assert "550" in job.last_error and "alice" not in job.last_error
    assert rows(mailer) == []


def test_smtp_switched_off_before_sending_runs_again_until_the_last_attempt(
    mailer: AppState, smtp: SmtpServer, clock: FakeClock, monkeypatch: pytest.MonkeyPatch
) -> None:
    """An admin may be changing the settings: the email waits for the retries, then is given up."""
    mailer.outbox.send(email())
    monkeypatch.setattr(mail_plugin, "smtp_config", lambda state: None)  # pyright: ignore[reportUnknownLambdaType]
    for wait in (1, 10, 60):
        assert run(mailer) == JobsRun(done=0, retried=1, failed=0)
        assert len(rows(mailer)) == 1
        clock.advance(timedelta(minutes=wait))
    assert run(mailer) == JobsRun(done=0, retried=0, failed=1)
    assert rows(mailer) == [] and smtp.received == []


def test_an_email_sent_is_never_sent_again(mailer: AppState, smtp: SmtpServer) -> None:
    """A job claimed again after it sent (its lease ran out before it finished) finds its row gone."""
    mailer.outbox.send(email())
    [row] = rows(mailer)
    assert run(mailer).done == 1
    with mailer.scheduler.session("instance", User(id="test")) as session, session.write() as s:
        queue(s, "email.send", {"email_id": str(row.id)})
    assert run(mailer) == JobsRun(done=1, retried=0, failed=0)
    assert len(smtp.received) == 1


def test_a_row_that_no_longer_opens_is_given_up(mailer: AppState, smtp: SmtpServer) -> None:
    mailer.outbox.send(email())
    with writing(mailer.database) as s:
        [row] = s.scalars(select(EmailRow))
        row.message = mailer.box.seal(b"{}", where=EMAIL_MESSAGE, row_id=uuid.uuid4())  # another row's
    assert run(mailer) == JobsRun(done=0, retried=0, failed=1)
    assert rows(mailer) == [] and smtp.received == []


def test_a_queueing_that_fails_is_logged_without_the_address(
    mailer: AppState, caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch
) -> None:
    def broken(self: JobOutbox, email_id: uuid.UUID) -> None:
        raise RuntimeError("the database is gone")

    monkeypatch.setattr(JobOutbox, "_queue", broken)
    with caplog.at_level(logging.INFO):
        mailer.outbox.send(email())  # raises nothing
    assert "password_changed" in caplog.text and "alice" not in caplog.text and "example.test" not in caplog.text
    assert rows(mailer) == [] and jobs(mailer) == []


def test_without_smtp_the_outbox_logs_as_before(
    database: Database, clock: FakeClock, tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    state = started(database, clock, tmp_path / "data", None)
    try:
        assert smtp_config(state) is None
        with caplog.at_level(logging.INFO):
            state.outbox.send(email())
        assert "email not sent (no SMTP): password_changed to a…@example.test" in caplog.text
        assert rows(state) == [] and jobs(state) == []
    finally:
        state.database.engine.dispose()


def test_with_the_email_plugin_disabled_nothing_is_sent(
    database: Database, clock: FakeClock, tmp_path: Path, smtp: SmtpServer, caplog: pytest.LogCaptureFixture
) -> None:
    state = started(database, clock, tmp_path / "data", smtp, DISABLED_PLUGINS="email")
    try:
        assert smtp_config(state) is None and "email.send" not in state.scheduler.kinds
        with caplog.at_level(logging.INFO):
            state.outbox.send(email())
        assert "email not sent (no SMTP)" in caplog.text
        assert rows(state) == [] and jobs(state) == [] and smtp.received == []
    finally:
        state.database.engine.dispose()

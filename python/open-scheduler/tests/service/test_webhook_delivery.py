"""Delivering webhooks (M3 spec §7.4, §7.5): each attempt POSTs the event as the log shows it, signed afresh as
Standard Webhooks says, to a local receiver (`webhooks_allow_private_networks`); failures run again on the schedule
or at `Retry-After`, 410 switches the webhook off, and every attempt is logged. A delivery whose webhook is gone,
off or no longer interested ends without an attempt; one whose event was pruned fails. The clock starts at the real
time, since the reference library checks timestamps against it, and moves only when a test moves it."""

import json
import threading
import time
import uuid
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from email.utils import format_datetime
from typing import Any

import pytest
from sqlalchemy import delete, select
from standardwebhooks.webhooks import Webhook as StandardWebhook
from standardwebhooks.webhooks import WebhookVerificationError

import open_scheduler.storage.db as storage
from open_scheduler import __version__
from open_scheduler.engine.fields import FieldDef, FieldType
from open_scheduler.hooks import User
from open_scheduler.ids import uuid7
from open_scheduler.schemas import WebhookIn, WebhookPatch, WebhookSecretOut, WorkspacePatch
from open_scheduler.secrets import SecretBox
from open_scheduler.service import JobsRun, Scheduler, SchedulerSession, delivery, jobs
from open_scheduler.storage import Database
from open_scheduler.storage.models import Event, Job, Webhook, WebhookAttempt

from .build import at, book, booking_type, place, resource, workspace
from .receivers import Receiver, Reply
from .test_worker import hold_for

ALICE = User(id="alice", display_name="Alice")
NOTE = FieldDef(key="note", label="Note", type=FieldType.TEXT, private=True)
ROOM = FieldDef(key="room", label="Room", type=FieldType.TEXT)
NOTHING = JobsRun(done=0, retried=0, failed=0)


class Clock:
    def __init__(self) -> None:
        self.now = datetime.now(UTC).replace(microsecond=0)

    def __call__(self) -> datetime:
        return self.now

    def advance(self, by: timedelta) -> None:
        self.now += by


@pytest.fixture
def clock() -> Clock:
    return Clock()


@pytest.fixture
def scheduler(db: Database, clock: Clock) -> Scheduler:
    return Scheduler(
        db,
        load_entry_points=False,
        clock=clock,
        webhooks_allow_private_networks=True,
        webhook_timeout=timedelta(seconds=5),
    )


@pytest.fixture
def s(scheduler: Scheduler) -> Iterator[SchedulerSession]:
    with scheduler.session("acme", ALICE) as session:
        yield session


@pytest.fixture
def receiver() -> Iterator[Receiver]:
    found = Receiver()
    yield found
    found.close()


def hook(s: SchedulerSession, receiver: Receiver, path: str = "/in", **fields: Any) -> WebhookSecretOut:
    return s.webhooks.create(WebhookIn(url=f"{receiver.url}{path}", **fields))


def jobs_of(db: Database) -> list[Job]:
    with db.session("any") as session:
        return list(session.scalars(select(Job).order_by(Job.created_at, Job.id)))


def bodies(receiver: Receiver) -> list[dict[str, Any]]:
    return [json.loads(got.body) for got in receiver.received]


def test_a_receiver_that_fails_twice_gets_the_event_on_the_third_attempt(
    s: SchedulerSession, scheduler: Scheduler, clock: Clock, receiver: Receiver
) -> None:
    receiver.replies = [Reply(500, body=b"down"), Reply(503, body=b"busy")]
    made = hook(s, receiver, events=["workspace.*"])
    workspace(s)
    assert scheduler.run_due_jobs() == JobsRun(done=0, retried=1, failed=0)
    assert scheduler.run_due_jobs() == NOTHING  # 5 seconds later, up to 10% more
    clock.advance(timedelta(seconds=6))
    assert scheduler.run_due_jobs() == JobsRun(done=0, retried=1, failed=0)
    clock.advance(timedelta(minutes=5, seconds=31))
    assert scheduler.run_due_jobs() == JobsRun(done=1, retried=0, failed=0)
    attempts = s.webhooks.attempts(made.id).items
    assert [(a.attempt, a.status_code, a.succeeded, a.response, a.error) for a in attempts] == [
        (3, 200, True, "ok", None),
        (2, 503, False, "busy", None),
        (1, 500, False, "down", None),
    ]
    assert {(a.type, a.private) for a in attempts} == {("workspace.created", False)}
    assert all(a.duration_ms >= 0 for a in attempts)
    assert len(receiver.received) == 3 and len({got.body for got in receiver.received}) == 1
    assert {got.headers["webhook-id"] for got in receiver.received} == {str(attempts[0].message_id)}
    [job] = jobs_of(scheduler.db)
    assert (job.status, job.attempts) == ("done", 3)


def test_an_event_goes_out_once_though_the_database_is_busy_when_its_logged(
    s: SchedulerSession, scheduler: Scheduler, receiver: Receiver, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The receiver took it while a large import holds SQLite's one write lock: the attempt is logged once the lock is
    free, not sent again because it couldn't be."""
    db = scheduler.db
    if db.dialect_name != "sqlite":
        pytest.skip("SQLite only: PostgreSQL's writes wait for the same rows alone")
    holders: list[threading.Thread] = []
    receiver.replies = [Reply(before=lambda: holders.append(hold_for(db, 0.5)))]
    made = hook(s, receiver, events=["workspace.*"])
    workspace(s)
    monkeypatch.setattr(storage, "_SQLITE_BUSY_TIMEOUT_MS", 50)
    monkeypatch.setattr(jobs, "RECORD_AGAIN", timedelta(milliseconds=20))
    assert scheduler.run_due_jobs() == JobsRun(done=1, retried=0, failed=0)
    holders[0].join()
    assert len(receiver.received) == 1
    [attempt] = s.webhooks.attempts(made.id).items
    assert (attempt.attempt, attempt.succeeded) == (1, True)


def test_every_attempt_is_signed_afresh_as_the_reference_library_checks(
    s: SchedulerSession, scheduler: Scheduler, clock: Clock, receiver: Receiver
) -> None:
    receiver.replies = [Reply(500)]
    made = hook(s, receiver, events=["workspace.*"])
    ws = workspace(s)
    first_at = clock.now
    scheduler.run_due_jobs()
    clock.advance(timedelta(seconds=6))
    scheduler.run_due_jobs()
    first, second = receiver.received
    reference = StandardWebhook(made.secret)
    for got, when in ((first, first_at), (second, clock.now)):
        assert reference.verify(got.body, got.headers) == json.loads(got.body)
        assert got.headers["webhook-timestamp"] == str(int(when.timestamp()))
        assert got.headers["webhook-signature"] == reference.sign(got.headers["webhook-id"], when, got.body)
        assert got.headers["content-type"] == "application/json"
        assert got.headers["user-agent"] == f"open-scheduler/{__version__}"
    assert first.headers["webhook-id"] == second.headers["webhook-id"] == json.loads(first.body)["id"]
    assert first.headers["webhook-signature"] != second.headers["webhook-signature"]

    rotated = s.webhooks.rotate_secret(made.id)
    s.workspaces.update(ws.id, WorkspacePatch(name="Garage"))
    scheduler.run_due_jobs()
    latest = receiver.received[-1]
    assert StandardWebhook(rotated.secret).verify(latest.body, latest.headers)["type"] == "workspace.updated"
    with pytest.raises(WebhookVerificationError, match="No matching signature"):
        reference.verify(latest.body, latest.headers)


def test_the_body_is_the_event_as_the_log_shows_it(
    s: SchedulerSession, scheduler: Scheduler, receiver: Receiver
) -> None:
    hook(s, receiver, events=["workspace.*"])
    ws = workspace(s, "Lab")
    s.workspaces.update(ws.id, WorkspacePatch(name="Garage"))
    assert scheduler.run_due_jobs() == JobsRun(done=2, retried=0, failed=0)
    shown = {e.type: e.model_dump(mode="json") for e in s.events.list(after=0).items if e.subject_id == ws.id}
    got = {body["type"]: body for body in bodies(receiver)}
    assert got == shown
    assert got["workspace.updated"]["changes"] == {"name": "Lab"}


def test_private_fields_and_comments_go_only_to_webhooks_with_include_private(
    s: SchedulerSession, scheduler: Scheduler, receiver: Receiver
) -> None:
    ws = workspace(s)
    row = resource(s, "Bob")
    place(s, ws, row)
    meeting = booking_type(s, ws, "Meeting", field_defs=[ROOM, NOTE])
    plain = hook(s, receiver, "/plain", events=["booking.*"])
    full = hook(s, receiver, "/full", events=["booking.*"], include_private=True)
    made = book(s, meeting, at(9), at(10), row, fields={"room": "A", "note": "Fever"})
    s.bookings.cancel(made.id, "Feels better")
    assert scheduler.run_due_jobs() == JobsRun(done=4, retried=0, failed=0)
    got = {
        (path, body["type"]): body
        for path, body in zip((r.path for r in receiver.received), bodies(receiver), strict=True)
    }
    assert got[("/plain", "booking.created")]["data"]["fields"] == {"room": "A"}
    assert got[("/full", "booking.created")]["data"]["fields"] == {"room": "A", "note": "Fever"}
    assert got[("/plain", "booking.cancelled")]["comment"] is None
    assert got[("/full", "booking.cancelled")]["comment"] == "Feels better"
    assert {a.private for a in s.webhooks.attempts(plain.id).items} == {False}
    assert {a.private for a in s.webhooks.attempts(full.id).items} == {True}


def test_a_delivery_follows_the_webhook_as_it_is_when_it_runs(
    s: SchedulerSession, scheduler: Scheduler, receiver: Receiver
) -> None:
    ws = workspace(s)
    row = resource(s, "Bob")
    place(s, ws, row)
    meeting = booking_type(s, ws, "Meeting", field_defs=[ROOM, NOTE])
    sick = booking_type(s, ws, "Sick leave", privacy="private")
    full = hook(s, receiver, events=["booking.*"], include_private=True)
    book(s, meeting, at(9), at(10), row, fields={"room": "A", "note": "Fever"})
    book(s, sick, at(11), at(12), row)
    s.webhooks.update(full.id, WebhookPatch(include_private=False))
    assert scheduler.run_due_jobs() == JobsRun(done=2, retried=0, failed=0)
    [got] = bodies(receiver)  # the private booking's event no longer goes; the other goes without the note
    assert (got["type"], got["data"]["fields"]) == ("booking.created", {"room": "A"})
    assert [a.private for a in s.webhooks.attempts(full.id).items] == [False]


def test_a_webhook_gone_off_or_no_longer_interested_ends_the_delivery_without_an_attempt(
    s: SchedulerSession, scheduler: Scheduler, receiver: Receiver
) -> None:
    gone = hook(s, receiver, events=["workspace.*"])
    off = hook(s, receiver, events=["workspace.*"])
    elsewhere = hook(s, receiver, events=["workspace.*"])
    workspace(s)
    s.webhooks.delete(gone.id)
    s.webhooks.update(off.id, WebhookPatch(active=False))
    s.webhooks.update(elsewhere.id, WebhookPatch(events=["booking.*"]))
    assert scheduler.run_due_jobs() == JobsRun(done=3, retried=0, failed=0)
    assert receiver.received == []
    assert s.webhooks.attempts(off.id).items == s.webhooks.attempts(elsewhere.id).items == []


def test_a_webhook_deleted_while_its_delivery_is_out_logs_no_attempt(
    s: SchedulerSession, scheduler: Scheduler, receiver: Receiver, db: Database
) -> None:
    made = hook(s, receiver, events=["workspace.*"])
    receiver.replies = [Reply(before=lambda: s.webhooks.delete(made.id))]
    workspace(s)
    assert scheduler.run_due_jobs() == JobsRun(done=1, retried=0, failed=0)
    assert len(receiver.received) == 1
    with db.session("acme") as session:
        assert session.scalars(select(WebhookAttempt)).all() == []


def test_a_delete_waits_for_an_attempt_being_logged(
    s: SchedulerSession, scheduler: Scheduler, receiver: Receiver, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The attempt's write holds the webhook against deletion; the delete then takes the new attempt with it."""
    made = hook(s, receiver, events=["workspace.*"])
    workspace(s)
    failures: list[BaseException] = []

    def remove() -> None:
        try:
            s.webhooks.delete(made.id)
        except BaseException as error:
            failures.append(error)

    deleting = threading.Thread(target=remove)
    waited: list[bool] = []
    real = delivery.lock_webhook

    def lock_then_delete(session: Any, id: uuid.UUID, *, update: bool) -> Webhook | None:
        found = real(session, id, update=update)
        deleting.start()
        deleting.join(0.5)
        waited.append(deleting.is_alive())
        return found

    monkeypatch.setattr(delivery, "lock_webhook", lock_then_delete)
    assert scheduler.run_due_jobs() == JobsRun(done=1, retried=0, failed=0)
    deleting.join(10)
    assert (waited, failures) == ([True], [])
    with db.session("acme") as session:
        assert session.scalars(select(WebhookAttempt)).all() == session.scalars(select(Webhook)).all() == []


def test_a_410_switches_the_webhook_off(s: SchedulerSession, scheduler: Scheduler, receiver: Receiver) -> None:
    receiver.replies = [Reply(410, body=b"gone")]
    made = hook(s, receiver, events=["workspace.*"])
    ws = workspace(s)
    assert scheduler.run_due_jobs() == JobsRun(done=0, retried=0, failed=1)
    assert s.webhooks.get(made.id).active is False
    last = s.events.list(after=0).items[-1]
    assert (last.type, last.actor, last.subject_id, last.changes) == (
        "webhook.updated",
        "open-scheduler",
        made.id,
        {"active": True},
    )
    s.workspaces.update(ws.id, WorkspacePatch(name="Garage"))
    assert scheduler.run_due_jobs() == NOTHING
    [attempt] = s.webhooks.attempts(made.id).items
    assert (attempt.status_code, attempt.succeeded, attempt.response) == (410, False, "gone")
    [job] = jobs_of(scheduler.db)
    assert (job.status, job.last_error) == ("failed", "the receiver answered 410 Gone: the webhook is switched off")


def test_retry_after_puts_the_next_attempt_later(
    s: SchedulerSession, scheduler: Scheduler, clock: Clock, receiver: Receiver
) -> None:
    start = clock.now
    receiver.replies = [
        Reply(503, {"retry-after": "120"}),
        Reply(429, {"retry-after": format_datetime(start + timedelta(seconds=120, hours=1), usegmt=True)}),
        Reply(503, {"retry-after": "999999999"}),
        Reply(503, {"retry-after": "soon"}),
    ]
    hook(s, receiver, events=["workspace.*"])
    workspace(s)
    for wait in (timedelta(seconds=120), timedelta(hours=1), timedelta(hours=24)):
        assert scheduler.run_due_jobs() == JobsRun(done=0, retried=1, failed=0)
        [job] = jobs_of(scheduler.db)
        assert job.run_at == clock.now + wait
        clock.advance(wait)
    assert scheduler.run_due_jobs() == JobsRun(done=0, retried=1, failed=0)  # the 4th attempt: 2 hours, up to 10% more
    [job] = jobs_of(scheduler.db)
    assert clock.now + timedelta(hours=2) <= job.run_at <= clock.now + timedelta(hours=2, minutes=12)
    assert job.last_error == "the receiver answered 503"


def test_a_delivery_gives_up_after_the_last_attempt(
    s: SchedulerSession, scheduler: Scheduler, clock: Clock, receiver: Receiver
) -> None:
    receiver.replies = [Reply(500) for _ in range(10)]
    made = hook(s, receiver, events=["workspace.*"])
    workspace(s)
    for _ in range(9):
        assert scheduler.run_due_jobs() == JobsRun(done=0, retried=1, failed=0)
        clock.advance(timedelta(hours=27))
    assert scheduler.run_due_jobs() == JobsRun(done=0, retried=0, failed=1)
    assert [a.attempt for a in s.webhooks.attempts(made.id).items] == list(range(10, 0, -1))


def test_a_delivery_whose_event_was_pruned_fails_without_an_attempt(
    s: SchedulerSession, scheduler: Scheduler, receiver: Receiver, db: Database
) -> None:
    made = hook(s, receiver, events=["workspace.*"])
    workspace(s)
    with db.session("acme") as session:
        [event_id] = session.scalars(select(Event.id).where(Event.type == "workspace.created")).all()
        session.execute(delete(Event))
        session.commit()
    assert scheduler.run_due_jobs() == JobsRun(done=0, retried=0, failed=1)
    [job] = jobs_of(db)
    assert job.last_error == f"event {event_id} was pruned from the log before it was delivered"
    assert receiver.received == [] and s.webhooks.attempts(made.id).items == []


def test_a_refused_address_is_a_failed_attempt(db: Database, clock: Clock, receiver: Receiver) -> None:
    strict = Scheduler(db, load_entry_points=False, clock=clock)
    with strict.session("acme", ALICE) as s:
        made = hook(s, receiver, events=["workspace.*"])
        workspace(s)
        assert strict.run_due_jobs() == JobsRun(done=0, retried=1, failed=0)
        [attempt] = s.webhooks.attempts(made.id).items
    assert (attempt.status_code, attempt.error, attempt.response) == (
        None,
        "the host has an address that isn't public",
        "",
    )
    assert (attempt.error_code, attempt.error_params) == ("webhook.not_public", {})  # for a UI's own words
    assert receiver.received == []


def test_a_ping_is_signed_logged_and_tried_once(
    s: SchedulerSession, scheduler: Scheduler, clock: Clock, receiver: Receiver
) -> None:
    made = hook(s, receiver, active=False)
    pinged = s.webhooks.ping(made.id)
    assert scheduler.run_due_jobs() == JobsRun(done=1, retried=0, failed=0)
    [got] = receiver.received
    message = StandardWebhook(made.secret).verify(got.body, got.headers)
    assert got.headers["webhook-id"] == str(pinged.message_id)
    assert datetime.fromisoformat(message.pop("occurred_at")) == clock.now
    assert message == {"id": str(pinged.message_id), "type": "webhook.ping", "webhook_id": str(made.id)}
    [attempt] = s.webhooks.attempts(made.id).items
    assert (attempt.type, attempt.message_id, attempt.succeeded, attempt.private) == (
        "webhook.ping",
        pinged.message_id,
        True,
        False,
    )
    receiver.replies = [Reply(500)]
    s.webhooks.ping(made.id)
    assert scheduler.run_due_jobs() == JobsRun(done=0, retried=0, failed=1)
    assert len(s.webhooks.attempts(made.id).items) == 2


def test_a_receiver_that_doesnt_answer_holds_up_only_its_own_webhook(
    scheduler: Scheduler, clock: Clock, receiver: Receiver
) -> None:
    """A webhook's deliveries and pings go one at a time: one whose receiver doesn't answer
    holds one of the worker's threads, and other webhooks' deliveries, of any tenant, go out meanwhile."""
    answer = threading.Event()

    def hold() -> None:
        answer.wait(30)

    silent = Receiver()
    silent.replies = [Reply(before=hold) for _ in range(4)]
    try:
        with scheduler.session("acme", ALICE) as s:
            stuck = hook(s, silent, events=["workspace.*"])
            for name in ("A", "B", "C"):
                workspace(s, name)
            s.webhooks.ping(stuck.id)
        clock.advance(timedelta(seconds=1))  # globex's delivery comes due after acme's four
        with scheduler.session("globex", ALICE) as s:
            hook(s, receiver, events=["workspace.*"])
            workspace(s)
        scheduler.start_worker(threads=2, poll_every=timedelta(milliseconds=50))
        deadline = time.monotonic() + 3
        while not (receiver.received and silent.received) and time.monotonic() < deadline:
            time.sleep(0.01)
        assert len(receiver.received) == 1  # not after acme's deliveries time out
        acme = [job for job in jobs_of(scheduler.db) if job.tenant_id == "acme"]
        assert {job.lane for job in acme} == {f"webhook:{stuck.id}"}
        assert sorted(job.status for job in acme) == ["queued", "queued", "queued", "running"]
        assert len(silent.received) == 1
    finally:
        answer.set()
        scheduler.stop_worker(10)
        silent.close()


def test_webhook_events_go_out_without_webhook_urls(
    s: SchedulerSession, scheduler: Scheduler, receiver: Receiver
) -> None:
    """A webhook's URL often holds the receiver's token (Slack, Discord, n8n): no delivery carries one."""
    watcher = hook(s, receiver, events=["webhook.*"])
    slack = s.webhooks.create(WebhookIn(url="https://hooks.example.com/services/T0/B0/token-1", events=["booking.*"]))
    s.webhooks.update(slack.id, WebhookPatch(url="https://hooks.example.com/services/T0/B0/token-2"))  # only the URL
    s.webhooks.update(slack.id, WebhookPatch(description="Slack"))
    assert scheduler.run_due_jobs() == JobsRun(done=4, retried=0, failed=0)
    got = sorted((body["type"], body["subject_id"]) for body in bodies(receiver))
    assert got == sorted(
        [("webhook.created", str(watcher.id)), ("webhook.created", str(slack.id)), ("webhook.updated", str(slack.id))]
    )
    assert all("url" not in body["data"] and "url" not in (body["changes"] or {}) for body in bodies(receiver))
    assert not any(b"token" in got.body or b"127.0.0.1" in got.body for got in receiver.received)


def test_attempts_are_kept_30_days(s: SchedulerSession, receiver: Receiver, db: Database, clock: Clock) -> None:
    made = hook(s, receiver)
    for age in (timedelta(days=31), timedelta(days=29)):
        with db.session("acme") as session:
            session.add(
                WebhookAttempt(
                    id=uuid7(),
                    webhook_id=made.id,
                    message_id=uuid7(),
                    type="booking.created",
                    attempt=1,
                    attempted_at=clock.now - age,
                    duration_ms=5,
                    status_code=200,
                    response="ok",
                    succeeded=True,
                    private=False,
                )
            )
            session.commit()
    assert delivery.prune_attempts(db, clock.now) == 1
    assert [a.attempted_at for a in s.webhooks.attempts(made.id).items] == [clock.now - timedelta(days=29)]


# --- switched off after failing for a day, sealed secrets ------------------------------------------------------------


def test_a_webhook_whose_attempts_fail_20_times_in_a_row_for_a_day_is_switched_off(
    s: SchedulerSession, scheduler: Scheduler, clock: Clock, receiver: Receiver
) -> None:
    """A receiver gone for good stops taking the worker's time: after 20 failed attempts in a row, the first of them a
    day or more before, the webhook is switched off as by a 410 (its admin sees it off, and why in its attempts); each
    delivery's own schedule is kept until then."""
    receiver.replies = [Reply(500) for _ in range(100)]
    made = hook(s, receiver, events=["workspace.*"])
    for n in range(20):
        workspace(s, f"W{n}")
    assert scheduler.run_due_jobs() == JobsRun(done=0, retried=20, failed=0)
    assert s.webhooks.get(made.id).active is True  # 20 failures, but within a day
    clock.advance(timedelta(hours=23))
    assert scheduler.run_due_jobs() == JobsRun(done=0, retried=20, failed=0)
    assert s.webhooks.get(made.id).active is True  # 40, over 23 hours
    clock.advance(timedelta(hours=2))
    assert scheduler.run_due_jobs() == JobsRun(done=19, retried=0, failed=1)  # the first failure switched it off
    assert s.webhooks.get(made.id).active is False
    last = s.events.list(after=0).items[-1]
    assert (last.type, last.actor, last.subject_id, last.changes) == (
        "webhook.updated",
        "open-scheduler",
        made.id,
        {"active": True},
    )
    assert len(s.webhooks.attempts(made.id).items) == 41
    failed = [job for job in jobs_of(scheduler.db) if job.status == "failed"]
    assert [job.last_error for job in failed] == [
        "20 attempts in a row failed, the first more than a day ago: the webhook is switched off"
    ]


def test_a_success_starts_the_count_of_failures_again(
    s: SchedulerSession, scheduler: Scheduler, clock: Clock, receiver: Receiver
) -> None:
    receiver.replies = [Reply(500) for _ in range(20)]
    made = hook(s, receiver, events=["workspace.*"])
    for n in range(20):
        workspace(s, f"W{n}")
    assert scheduler.run_due_jobs() == JobsRun(done=0, retried=20, failed=0)
    clock.advance(timedelta(hours=23))
    receiver.replies = [Reply(200), *(Reply(500) for _ in range(19))]
    assert scheduler.run_due_jobs() == JobsRun(done=1, retried=19, failed=0)  # the receiver answered once
    clock.advance(timedelta(hours=2))
    receiver.replies = [Reply(500) for _ in range(19)]
    assert scheduler.run_due_jobs() == JobsRun(done=0, retried=19, failed=0)
    assert s.webhooks.get(made.id).active is True  # 38 failures since the success, over two hours


KEY = b"k" * 32


def keyed(db: Database, clock: Clock, key: bytes | None = KEY) -> Scheduler:
    found = Scheduler(db, load_entry_points=False, clock=clock, webhooks_allow_private_networks=True)
    found.secrets = SecretBox(key) if key is not None else None
    return found


def test_a_sealed_secret_signs_as_the_secret_that_was_shown(db: Database, clock: Clock, receiver: Receiver) -> None:
    scheduler = keyed(db, clock)
    with scheduler.session("acme", ALICE) as s:
        made = hook(s, receiver, events=["workspace.*"])
        workspace(s)
    with db.session("acme") as session:
        assert session.scalars(select(Webhook.secret)).one().startswith("v1.")
    assert scheduler.run_due_jobs() == JobsRun(done=1, retried=0, failed=0)
    [got] = receiver.received
    assert StandardWebhook(made.secret).verify(got.body, got.headers)["type"] == "workspace.created"


def test_a_secret_kept_before_there_was_a_key_still_signs(db: Database, clock: Clock, receiver: Receiver) -> None:
    with keyed(db, clock, None).session("acme", ALICE) as s:
        made = hook(s, receiver, events=["workspace.*"])
        workspace(s)
    assert keyed(db, clock).run_due_jobs() == JobsRun(done=1, retried=0, failed=0)
    [got] = receiver.received
    assert StandardWebhook(made.secret).verify(got.body, got.headers)["type"] == "workspace.created"


def test_a_process_without_the_key_sends_nothing_and_says_why(
    db: Database, clock: Clock, receiver: Receiver, caplog: pytest.LogCaptureFixture
) -> None:
    """A worker started without the host's key (`OPEN_SCHEDULER_SECRET_KEY`) can't sign: the delivery waits for one that
    has it, on its schedule, and the log says why; the receiver gets nothing unsigned."""
    with keyed(db, clock).session("acme", ALICE) as s:
        made = hook(s, receiver, events=["workspace.*"])
        workspace(s)
    assert keyed(db, clock, None).run_due_jobs() == JobsRun(done=0, retried=1, failed=0)
    assert receiver.received == []
    with keyed(db, clock).session("acme", ALICE) as s:
        assert s.webhooks.attempts(made.id).items == []
    [job] = jobs_of(db)
    assert job.last_error is not None and "OPEN_SCHEDULER_SECRET_KEY" in job.last_error
    assert "OPEN_SCHEDULER_SECRET_KEY" in caplog.text
    clock.advance(timedelta(seconds=6))
    assert keyed(db, clock).run_due_jobs() == JobsRun(done=1, retried=0, failed=0)

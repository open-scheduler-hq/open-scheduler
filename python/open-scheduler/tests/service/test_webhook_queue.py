"""Queueing deliveries (M3 spec §7.3, §7.4): each event that goes to an active webhook queues one delivery job in the
event's transaction. Patterns pick the types, `workspace_ids` the workspaces (an event of no workspace goes only to
webhooks reaching all of them), and without `include_private` a private booking's or series' events, and the
allowances and grants of quotas that count a private type, go nowhere. One read of the webhooks per write."""

import re
import uuid
from collections.abc import Generator
from contextlib import contextmanager
from datetime import date
from decimal import Decimal
from typing import Any

import pytest
from sqlalchemy import Engine, delete, event, select

from open_scheduler.schemas import (
    AllocationIn,
    BookingIn,
    BookingPatch,
    QuotaGrantIn,
    QuotaIn,
    QuotaPatch,
    SeriesIn,
    WebhookIn,
    WebhookOut,
    WebhookPatch,
    WorkspaceIn,
    WorkspacePatch,
)
from open_scheduler.service import SchedulerSession, events, jobs
from open_scheduler.storage import Database
from open_scheduler.storage.models import Event, Job

from .build import at, book, booking_type, place, resource, workspace

URL = "https://hooks.example.com/open-scheduler"


def deliveries(db: Database) -> list[tuple[str, str]]:
    """(webhook id, event type) of every queued delivery, in order."""
    with db.session("any") as s:
        found = s.scalars(select(Job).where(Job.kind == "webhook.delivery").order_by(Job.created_at, Job.id))
        rows = [(job.tenant_id, job.payload, job.status) for job in found]
    with db.session("acme") as s:
        types = {str(e.id): e.type for e in s.scalars(select(Event))}
    assert all(tenant == "acme" and status == "queued" for tenant, _, status in rows)
    return [(payload["webhook_id"], types[payload["event_id"]]) for _, payload, _ in rows]


def hook(s: SchedulerSession, **fields: Any) -> WebhookOut:
    return s.webhooks.create(WebhookIn(url=URL, **fields))


def forget(db: Database) -> None:
    """Forget the jobs queued so far (by the setup)."""
    with db.session("any") as s:
        s.execute(delete(Job))
        s.commit()


def test_patterns_choose_the_types(s: SchedulerSession, db: Database) -> None:
    every = hook(s)
    bookings = hook(s, events=["booking.*", "workspace.updated"])
    updates = hook(s, events=["workspace.updated"])
    forget(db)
    ws = workspace(s)
    s.workspaces.update(ws.id, WorkspacePatch(name="Garage"))
    assert sorted(deliveries(db)) == sorted(
        [
            (str(every.id), "workspace.created"),
            (str(every.id), "workspace.updated"),
            (str(bookings.id), "workspace.updated"),
            (str(updates.id), "workspace.updated"),
        ]
    )


def test_workspaces_choose_the_events_and_an_event_of_none_goes_only_to_webhooks_reaching_all(
    s: SchedulerSession, db: Database
) -> None:
    lab, garage = workspace(s, "Lab"), workspace(s, "Garage")
    every = hook(s)
    labs = hook(s, workspace_ids=[lab.id])
    forget(db)
    s.workspaces.update(lab.id, WorkspacePatch(description="Lab"))  # an event of the lab
    s.workspaces.update(garage.id, WorkspacePatch(description="Garage"))  # of the garage
    resource(s, "Microscope")  # resource types and resources belong to no workspace
    assert sorted(deliveries(db)) == sorted(
        [
            (str(every.id), "workspace.updated"),
            (str(labs.id), "workspace.updated"),
            (str(every.id), "workspace.updated"),
            (str(every.id), "resource_type.created"),
            (str(every.id), "resource.created"),
        ]
    )


def test_an_inactive_webhook_gets_nothing_and_one_switched_on_gets_what_follows(
    s: SchedulerSession, db: Database
) -> None:
    off = hook(s, active=False)
    forget(db)
    ws = workspace(s)
    assert deliveries(db) == []
    s.webhooks.update(off.id, WebhookPatch(active=True))  # its own `webhook.updated` too: it's on at the commit
    s.workspaces.update(ws.id, WorkspacePatch(name="Garage"))
    assert sorted(deliveries(db)) == sorted([(str(off.id), "webhook.updated"), (str(off.id), "workspace.updated")])
    s.webhooks.update(off.id, WebhookPatch(active=False))
    s.workspaces.update(ws.id, WorkspacePatch(name="Shed"))
    assert len(deliveries(db)) == 2


def test_a_private_booking_and_its_series_go_only_to_webhooks_with_include_private(
    s: SchedulerSession, db: Database
) -> None:
    ws = workspace(s)
    row = resource(s, "Bob")
    place(s, ws, row)
    sick = booking_type(s, ws, "Sick leave", privacy="private")
    meeting = booking_type(s, ws, "Meeting")
    public = hook(s, events=["booking.*", "series.*"])
    private = hook(s, events=["booking.*", "series.*"], include_private=True)
    forget(db)
    book(s, meeting, at(9), at(10), row)
    leave = book(s, sick, at(11), at(12), row)
    s.bookings.update(leave.id, BookingPatch(description="Fever"))
    assert sorted(deliveries(db)) == sorted(
        [
            (str(public.id), "booking.created"),
            (str(private.id), "booking.created"),
            (str(private.id), "booking.created"),
            (str(private.id), "booking.updated"),
        ]
    )
    forget(db)
    moved = book(s, meeting, at(13), at(14), row)
    s.bookings.update(moved.id, BookingPatch(booking_type_id=sick.id))  # public before, private after
    s.bookings.update(moved.id, BookingPatch(booking_type_id=meeting.id))  # private before, public after
    assert sorted(deliveries(db)) == sorted(
        [
            (str(public.id), "booking.created"),
            (str(private.id), "booking.created"),
            (str(private.id), "booking.updated"),
            (str(private.id), "booking.updated"),
        ]
    )
    forget(db)
    daily = SeriesIn(
        booking_type_id=sick.id,
        start=at(9, day=3),
        end=at(10, day=3),
        rule="FREQ=DAILY;COUNT=2",
        resources=[AllocationIn(resource_id=row.id)],
    )
    s.series.create(daily)
    assert sorted(deliveries(db)) == sorted(
        [
            (str(private.id), "series.created"),
            (str(private.id), "booking.created"),
            (str(private.id), "booking.created"),
        ]
    )


def test_grants_of_a_quota_that_counts_a_private_type_go_only_to_webhooks_with_include_private(
    s: SchedulerSession, db: Database
) -> None:
    ws = workspace(s)
    sick = booking_type(s, ws, "Sick leave", privacy="private")
    days = s.quotas.create(
        QuotaIn(
            workspace_id=ws.id,
            name="Sick days",
            booking_type_ids=[sick.id],
            unit="days",
            per="user",
            period="year",
            allowance=Decimal(10),
        )
    )
    public = hook(s, events=["quota_grant.*", "quota.*"])
    private = hook(s, events=["quota_grant.*"], include_private=True)
    forget(db)
    s.quota_grants.create(days.id, QuotaGrantIn(subject="zed", amount=Decimal(2), valid_from=date(2026, 1, 1)))
    s.quotas.update(days.id, QuotaPatch(name="Sick days off"))
    assert sorted(deliveries(db)) == sorted(
        [(str(private.id), "quota_grant.created"), (str(public.id), "quota.updated")]
    )


def test_a_write_rolled_back_after_queueing_and_a_dry_run_queue_nothing(
    s: SchedulerSession, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    ws = workspace(s)
    row = resource(s, "Bob")
    place(s, ws, row)
    meeting = booking_type(s, ws, "Meeting")
    hook(s)
    forget(db)
    append = events.append_pending

    def append_then_fail(*args: Any, **options: Any) -> int:
        append(*args, **options)
        assert jobs.queued(args[0])  # the deliveries were in the write
        raise RuntimeError("the commit never comes")

    with monkeypatch.context() as patched:
        patched.setattr(events, "append_pending", append_then_fail)
        with pytest.raises(RuntimeError):
            s.workspaces.update(ws.id, WorkspacePatch(name="Garage"))
    body = BookingIn(booking_type_id=meeting.id, start=at(9), end=at(10), resources=[AllocationIn(resource_id=row.id)])
    s.bookings.create(body, dry_run=True)
    assert deliveries(db) == []
    assert s.workspaces.get(ws.id).name == "Lab"


@contextmanager
def webhook_reads(engine: Engine) -> Generator[list[str]]:
    """The SELECTs from `os_webhook` while the block runs."""
    seen: list[str] = []

    def listen(conn: Any, cursor: Any, statement: str, *args: Any) -> None:
        if statement.lstrip().upper().startswith("SELECT") and re.search(r"\bFROM os_webhook\b", statement):
            seen.append(statement)

    event.listen(engine, "before_cursor_execute", listen)
    try:
        yield seen
    finally:
        event.remove(engine, "before_cursor_execute", listen)


def test_one_read_of_the_webhooks_per_write(s: SchedulerSession, db: Database) -> None:
    for n in range(3):
        hook(s, events=["workspace.*"], description=str(n))
    with webhook_reads(db.engine) as reads:
        s.workspaces.create(WorkspaceIn(name="Lab"))  # one event, three deliveries
    assert len(reads) == 1
    with webhook_reads(db.engine) as reads:
        s.workspaces.list()  # no event: no read
    assert reads == []


def test_the_payload_names_the_webhook_and_the_event(s: SchedulerSession, db: Database) -> None:
    made = hook(s)
    forget(db)
    ws = workspace(s)
    with db.session("any") as session:
        [job] = session.scalars(select(Job)).all()
        payload = dict(job.payload)
    with db.session("acme") as session:
        [created] = session.scalars(select(Event).where(Event.type == "workspace.created")).all()
    assert payload == {"webhook_id": str(made.id), "event_id": str(created.id)}
    assert created.subject_id == ws.id
    assert uuid.UUID(payload["event_id"]) == created.id

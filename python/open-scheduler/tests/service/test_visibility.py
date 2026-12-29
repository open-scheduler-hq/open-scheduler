"""The one module that decides what a user may see (M3 spec §4, §12): what it asks the host, how often, and what it
hides. The services' reads and writes use it."""

import uuid
from collections.abc import Generator, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from decimal import Decimal
from functools import partial
from typing import Any

import pytest
from sqlalchemy import event

from open_scheduler.engine.fields import FieldDef, FieldType
from open_scheduler.schemas import (
    BookingOut,
    BookingPatch,
    BookingTypeOut,
    QuotaIn,
    QuotaSubject,
    ResourceOut,
    WorkspaceOut,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.service.visibility import PRIVATE_BLOCK_NAMESPACE, Visibility, private_block, redact_fields
from open_scheduler.storage import Database

from .build import at, book, booking_type, place, resource, resource_type, workspace
from .test_authorization import ALICE, Recorder

NOTE = FieldDef(key="note", label="Note", type=FieldType.TEXT, private=True)
DAYS = FieldDef(key="days", label="Days", type=FieldType.NUMBER)


@pytest.fixture
def hooks() -> Recorder:
    return Recorder()


@pytest.fixture
def s(db: Database, hooks: Recorder) -> Iterator[SchedulerSession]:
    with Scheduler(db, hooks, load_entry_points=False).session("acme", ALICE) as session:
        yield session


@dataclass
class Team:
    ws: WorkspaceOut
    bob: ResourceOut  # user "bob"
    sick: BookingTypeOut  # private, with a private field
    meeting: BookingTypeOut  # public, with a private field
    plain: BookingTypeOut  # public, no private field


@pytest.fixture
def team(s: SchedulerSession) -> Team:
    ws = workspace(s, "Team")
    bob = resource(s, "Bob", type_=resource_type(s, "Person"), user_id="bob")
    place(s, ws, bob)
    sick = booking_type(s, ws, "Sick leave", privacy="private", private_label="Absent", field_defs=[NOTE, DAYS])
    meeting = booking_type(s, ws, "Meeting", field_defs=[NOTE, DAYS])
    plain = booking_type(s, ws, "Plain", field_defs=[DAYS])
    return Team(ws, bob, sick, meeting, plain)


@contextmanager
def seen(session: SchedulerSession) -> Generator[Visibility]:
    """A `Visibility` inside one read operation of `session`."""
    ctx = session._ctx  # pyright: ignore[reportPrivateUsage]
    with ctx.read() as orm:
        yield Visibility(ctx, orm)


def asked(hooks: Recorder) -> list[tuple[str, object]]:
    return [(c.action, getattr(c.target, "id", None)) for c in hooks.checks]


def test_a_scheduler_without_hooks_sees_everything_and_asks_nothing(db: Database) -> None:
    with Scheduler(db, load_entry_points=False).session("acme", ALICE) as plain:
        ws = workspace(plain, "Team")
        row = resource(plain, "Bob", user_id="bob")
        place(plain, ws, row)
        sick = booking_type(plain, ws, "Sick leave", privacy="private", field_defs=[NOTE])
        made = book(plain, sick, at(9), at(10), row, fields={"note": "flu"})
        with seen(plain) as visibility:
            assert visibility.booking(made) and visibility.booking_fields(made, [NOTE])
            assert visibility.redacted(made, [NOTE]) == made
            assert visibility.split([made.id], ws.id).listed == [made.id]


def test_private_fields_are_asked_about_only_when_the_type_has_some(
    s: SchedulerSession, hooks: Recorder, team: Team
) -> None:
    plain = book(s, team.plain, at(9), at(10), team.bob, fields={"days": 1})
    meeting = book(s, team.meeting, at(11), at(12), team.bob, fields={"note": "1:1", "days": 1})
    hooks.checks.clear()
    with seen(s) as visibility:
        assert visibility.booking_fields(plain, [DAYS])
        assert visibility.booking_fields(meeting, [NOTE, DAYS])
    assert asked(hooks) == [("booking.view_private", meeting.id)]


def test_answers_are_kept_for_the_operation_and_a_changed_booking_is_asked_again(
    s: SchedulerSession, hooks: Recorder, team: Team
) -> None:
    made = book(s, team.sick, at(9), at(10), team.bob)
    hooks.checks.clear()
    ctx = s._ctx  # pyright: ignore[reportPrivateUsage]
    with ctx.read() as orm:
        first, second = Visibility(ctx, orm), Visibility(ctx, orm)
        assert first.booking(made) and first.booking(made) and second.booking(made)
    assert asked(hooks) == [("booking.view", made.id)]
    changed = s.bookings.update(made.id, BookingPatch(description="Flu"))
    hooks.checks.clear()
    with seen(s) as visibility:  # a new operation asks again
        visibility.booking(made)
        visibility.booking(changed)  # the same id, another version
    assert asked(hooks) == [("booking.view", made.id), ("booking.view", made.id)]


def test_redacted_leaves_out_private_fields_for_users_who_may_not_see_them(
    s: SchedulerSession, hooks: Recorder, team: Team
) -> None:
    made = book(s, team.meeting, at(9), at(10), team.bob, fields={"note": "1:1", "days": 2})
    hooks.allow = lambda check: check.action != "booking.view_private"
    with seen(s) as visibility:
        hidden = visibility.redacted(made, [NOTE, DAYS])
        assert (hidden.fields, hidden.model_dump(exclude={"fields"})) == (
            {"days": 2},
            made.model_dump(exclude={"fields"}),
        )
    hooks.allow = lambda check: True
    with seen(s) as visibility:
        assert visibility.redacted(made, [NOTE, DAYS]) == made
    assert redact_fields({"note": "x", "days": 1, "gone": True}, [NOTE, DAYS]) == {"days": 1, "gone": True}


def test_resource_fields_are_asked_about_only_when_its_type_has_private_fields(
    s: SchedulerSession, hooks: Recorder
) -> None:
    salary = FieldDef(key="salary", label="Salary", type=FieldType.NUMBER, private=True)
    person = resource_type(s, "Person", field_defs=[salary, DAYS])
    bob = resource(s, "Bob", type_=person, user_id="bob", fields={"salary": 1, "days": 3})
    hooks.allow = lambda check: check.action != "resource.view_private"
    hooks.checks.clear()
    with seen(s) as visibility:
        assert visibility.redacted_resource(bob, [DAYS]) == bob  # as if its type had no private field
        assert visibility.redacted_resource(bob, [salary, DAYS]).fields == {"days": 3}
    assert asked(hooks) == [("resource.view_private", bob.id)]


def test_a_quota_subject_is_asked_about_only_when_the_quota_counts_a_private_type(
    s: SchedulerSession, hooks: Recorder, team: Team
) -> None:
    def quota(*type_ids: uuid.UUID) -> Any:
        return s.quotas.create(
            QuotaIn(
                workspace_id=team.ws.id,
                name=f"Quota {len(type_ids)}",
                booking_type_ids=list(type_ids),
                unit="days",
                per="user",
                period="year",
                allowance=Decimal(5),
            )
        )

    public, mixed = quota(team.meeting.id), quota(team.meeting.id, team.sick.id)
    hooks.allow = lambda check: check.action != "quota.view_private"
    hooks.checks.clear()
    with seen(s) as visibility:
        for shown, bob in ((public, {"bob"}), (mixed, set[str]())):
            year = partial(visibility.private_days(shown).period, (None, None))
            assert visibility.quota_subjects(shown, ["bob"], year) == bob
    [check] = hooks.checks
    assert check.action == "quota.view_private" and isinstance(check.target, QuotaSubject)
    assert (check.target.quota, check.target.subject, check.target.user_id) == (mixed, "bob", "bob")


@contextmanager
def statements(db: Database) -> Generator[list[str]]:
    """The statements run inside the block."""
    ran: list[str] = []

    def record(conn: Any, cursor: Any, statement: str, *args: Any) -> None:
        ran.append(statement)

    event.listen(db.engine, "before_cursor_execute", record)
    try:
        yield ran
    finally:
        event.remove(db.engine, "before_cursor_execute", record)


def test_split_lists_what_the_user_may_view_and_counts_the_rest_by_workspace(
    db: Database, s: SchedulerSession, hooks: Recorder, team: Team
) -> None:
    """Ids in conflicts and findings follow viewing (M3 spec §4.4), in as many queries for eight bookings as for two."""
    other = workspace(s, "Other")
    place(s, other, team.bob)
    elsewhere = booking_type(s, other, "Elsewhere", privacy="private")
    here = [book(s, team.sick, at(9 + n), at(9.5 + n), team.bob) for n in range(4)]
    there = [book(s, elsewhere, at(15 + n), at(15.5 + n), team.bob) for n in range(4)]
    refused = {here[0].id, here[1].id, there[0].id}
    hooks.allow = lambda check: check.action != "booking.view" or getattr(check.target, "id", None) not in refused
    with statements(db) as few, seen(s) as visibility:
        visibility.split([here[0].id, there[0].id], team.ws.id)
    hooks.checks.clear()
    with statements(db) as many, seen(s) as visibility:
        split = visibility.split([b.id for b in here + there] + [here[2].id], team.ws.id)
    assert sorted(split.listed) == sorted([here[2].id, here[3].id, *[b.id for b in there[1:]]])
    assert (split.private, split.other_workspaces) == (2, 1)
    assert len(many) == len(few)
    assert len(hooks.checks) == 8  # once per booking, the repeated id asked once


def test_a_private_block_shows_where_when_and_the_label_under_a_name_based_id(s: SchedulerSession, team: Team) -> None:
    made: BookingOut = book(s, team.sick, at(9), at(10), team.bob, fields={"note": "flu"})
    block = private_block(made, "Absent")
    assert block.model_dump() == {
        "id": uuid.uuid5(PRIVATE_BLOCK_NAMESPACE, str(made.id)),
        "resources": [{"resource_id": team.bob.id, "amount": made.resources[0].amount}],
        "start": made.start,
        "end": made.end,
        "label": "Absent",
    }
    moved = s.bookings.update(made.id, BookingPatch(start=at(8)))
    assert private_block(moved, "Absent").id == block.id != made.id

"""Plugin rule kinds that read the plugin's own tables (M10 spec §3.8): `RuleCheck.tables` is the write's session,
filtered to the tenant; a kind's `refused_resources` answers the allowed-resources read, as its check would refuse."""

import uuid
from collections.abc import Collection, Sequence
from datetime import UTC, datetime

import pytest
from pydantic import BaseModel
from sqlalchemy import select

from open_scheduler.errors import ValidationFailed
from open_scheduler.hooks import User
from open_scheduler.plugins import RefusalCheck, RuleCheck, RuleKind, RuleViolation, hookimpl
from open_scheduler.schemas import BookingTypeOut, FreeTimeOut, PluginRuleIn, ResourceOut, WorkspaceIn, WorkspaceOut
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database

from ..plugins.notes import NOTES, Note
from .build import at, book, booking_type, place, problems, resource, workspace

SETUP = User(id="setup")


class NoParams(BaseModel):
    pass


def _holders(tables: object, resource_ids: Collection[str]) -> set[tuple[str, str]]:
    """(user, resource) of each pass in the tenant: a note `pass:<resource id>` by the user."""
    from sqlalchemy.orm import Session

    assert isinstance(tables, Session)
    texts = [f"pass:{id}" for id in resource_ids]
    rows = tables.execute(select(Note.author, Note.text).where(Note.text.in_(texts)))
    return {(author, text.removeprefix("pass:")) for author, text in rows}


def check_pass(check: RuleCheck) -> Sequence[RuleViolation]:
    user = check.booking.candidate.booked_for or (check.booking.user.id if check.booking.user else "")
    holders = _holders(check.tables, check.resource_ids)
    return [
        RuleViolation("passes.missing", {"resource_id": id}, ("resources", index))
        for index, id in enumerate(a.resource_id for a in check.booking.candidate.allocations)
        if id in check.resource_ids and (user, id) not in holders
    ]


def refused_without_pass(check: RefusalCheck) -> Collection[str]:
    holders = _holders(check.tables, check.resource_ids)
    return {id for id in check.resource_ids if (check.user_id, id) not in holders}


class PassRules:
    OPEN_SCHEDULER_NAME = "passes"
    OPEN_SCHEDULER_REQUIRES = ">=0.1.0.dev0,<0.2"

    @hookimpl
    def rule_kinds(self) -> list[RuleKind]:
        return [RuleKind("passes.needs_pass", NoParams, check_pass, refused_without_pass)]


@pytest.fixture
def scheduler(db: Database) -> Scheduler:
    return Scheduler(db, plugins=[NOTES, PassRules()], load_entry_points=False)


def setup(s: SchedulerSession) -> tuple[WorkspaceOut, ResourceOut, ResourceOut, BookingTypeOut]:
    ws = workspace(s)
    lathe, drill = resource(s, "Lathe"), resource(s, "Drill")
    place(s, ws, lathe)
    place(s, ws, drill)
    kind = booking_type(s, ws, "Use", rules=[PluginRuleIn(kind="plugin", name="passes.needs_pass")])
    return ws, lathe, drill, kind


def grant(s: SchedulerSession, user: str, item: ResourceOut) -> None:
    """A pass: a note by `user` on a booking in a workspace of its own."""
    elsewhere = workspace(s, f"Passes {uuid.uuid4()}")
    holder = resource(s, f"Holder {uuid.uuid4()}")
    place(s, elsewhere, holder)
    carrier = book(s, booking_type(s, elsewhere, "Plain"), at(9, 30), at(10, 30), holder)
    with s.write() as raw:
        raw.add(Note(booking_id=carrier.id, author=user, text=f"pass:{item.id}"))


def test_a_rule_reads_the_plugins_rows_of_the_tenant(scheduler: Scheduler) -> None:
    with scheduler.session("acme", SETUP) as s:
        _, lathe, drill, kind = setup(s)
        grant(s, "setup", lathe)
    with scheduler.session("globex", SETUP) as s:
        other_ws, _, _, _ = setup(s)
        with s.write() as raw:  # a pass of another tenant naming acme's drill counts for nothing
            other = resource(s, "Other")
            place(s, other_ws, other)
            carrier = book(s, booking_type(s, other_ws, "Plain"), at(9), at(10), other)
            raw.add(Note(booking_id=carrier.id, author="setup", text=f"pass:{drill.id}"))
    with scheduler.session("acme", SETUP) as s:
        book(s, kind, at(9), at(10), lathe)
        with pytest.raises(ValidationFailed) as error:
            book(s, kind, at(11), at(12), drill)
        assert [code for code, _, _ in problems(error.value)] == ["passes.missing"]


def test_allowed_resources_asks_the_kind(scheduler: Scheduler) -> None:
    with scheduler.session("acme", SETUP) as s:
        ws, lathe, drill, kind = setup(s)
        grant(s, "setup", lathe)
        refused = s.principal_directory.allowed_resources(ws.id, kind.id).refused
        assert [(r.resource_id, r.rule_index, r.reject, r.overridable) for r in refused] == [(drill.id, 0, True, True)]


def test_free_time_asks_the_kind_too(scheduler: Scheduler) -> None:
    """Find & book marks what a plugin rule refuses (M10 spec §3.8), as the allowed-resources read does."""
    with scheduler.session("acme", SETUP) as s:
        ws, lathe, drill, kind = setup(s)
        grant(s, "setup", lathe)

        def free(id: uuid.UUID) -> FreeTimeOut:
            start, end = at(0, day=15), at(0, day=16)
            return s.availability.free(ws.id, [id], start=start, end=end, length="PT1H", booking_type_id=kind.id)

        assert free(drill.id).refused == [drill.id]
        assert free(lathe.id).slots


def test_a_refusal_check_knows_the_time_and_the_workspaces_zone(db: Database) -> None:
    seen: list[tuple[datetime, str]] = []

    def noting(check: RefusalCheck) -> Collection[str]:
        seen.append((check.now, check.time_zone))
        return ()

    class Noting:
        OPEN_SCHEDULER_NAME = "noting"
        OPEN_SCHEDULER_REQUIRES = ">=0.1.0.dev0,<0.2"

        @hookimpl
        def rule_kinds(self) -> list[RuleKind]:
            return [RuleKind("noting.day", NoParams, lambda _: (), noting)]

    now = datetime(2027, 3, 10, 8, tzinfo=UTC)
    scheduler = Scheduler(db, plugins=[Noting()], load_entry_points=False, clock=lambda: now)
    with scheduler.session("acme", SETUP) as s:
        ws = s.workspaces.create(WorkspaceIn(name="Lab", time_zone="Asia/Tokyo"))
        place(s, ws, resource(s, "Lathe"))
        kind = booking_type(s, ws, rules=[PluginRuleIn(kind="plugin", name="noting.day")])
        s.principal_directory.allowed_resources(ws.id, kind.id)
    assert seen == [(now, "Asia/Tokyo")]

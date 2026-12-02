"""Blocked periods: reading and writing, validation, what they cover, deletion (M2 spec §4.4)."""

import pytest
from sqlalchemy import func, select

from open_scheduler.errors import NotFound, ValidationFailed
from open_scheduler.ids import uuid7
from open_scheduler.schemas import BlockedPeriodIn, BlockedPeriodOut, BlockedPeriodPatch, WorkspaceOut
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database
from open_scheduler.storage.models import BlockedPeriod

from .build import at, book, booking_type, issue_codes, place, resource, workspace
from .conftest import ALICE


def period(s: SchedulerSession, ws: WorkspaceOut, name: str = "Closing", **kw: object) -> BlockedPeriodOut:
    kw.setdefault("start", at(0))
    kw.setdefault("end", at(0, day=1))
    return s.blocked_periods.create(BlockedPeriodIn.model_validate({"workspace_id": ws.id, "name": name, **kw}))


def test_create_read_update_delete_and_list(s: SchedulerSession) -> None:
    ws = workspace(s)
    type_ = booking_type(s, ws)
    group = place(s, ws, "Imaging")
    closing = period(
        s,
        ws,
        "Year-end closing",
        start=at(0, day=7),
        end=at(0, day=9),
        booking_type_ids=[type_.id],
        node_ids=[group.id],
        description="Inventory",
        metadata={"ticket": 7},
        external_id="bp-1",
    )
    assert s.blocked_periods.get(closing.id) == closing
    assert (closing.workspace_id, closing.start, closing.end, closing.on_violation) == (
        ws.id,
        at(0, day=7),
        at(0, day=9),
        "reject",
    )
    assert (closing.booking_type_ids, closing.node_ids, closing.description) == ([type_.id], [group.id], "Inventory")
    renovation = period(s, ws, "Renovation", start=at(0, day=20), end=at(0, day=30), on_violation="warn")
    period(s, workspace(s, "Other"), "Elsewhere")

    def listed(**kw: object) -> list[str]:
        return [p.name for p in s.blocked_periods.list(ws.id, **kw).items]  # pyright: ignore[reportArgumentType]

    assert listed() == ["Year-end closing", "Renovation"]
    assert listed(start=at(0, day=8), end=at(0, day=21)) == ["Year-end closing", "Renovation"]
    assert listed(start=at(0, day=9), end=at(0, day=20)) == []  # touching isn't overlapping
    assert listed(external_id="bp-1") == ["Year-end closing"]
    assert [p.name for p in s.blocked_periods.list(ws.id, limit=1).items] == ["Year-end closing"]
    moved = s.blocked_periods.update(closing.id, BlockedPeriodPatch(end=at(0, day=10), node_ids=[]))
    assert (moved.end, moved.node_ids, moved.name, moved.description) == (
        at(0, day=10),
        [],
        "Year-end closing",
        "Inventory",
    )
    s.blocked_periods.delete(renovation.id)
    for attempt in (
        lambda: s.blocked_periods.get(renovation.id),
        lambda: s.blocked_periods.update(renovation.id, BlockedPeriodPatch(name="x")),
        lambda: s.blocked_periods.delete(renovation.id),
        lambda: s.blocked_periods.list(uuid7()),
    ):
        with pytest.raises(NotFound):
            attempt()


def test_a_window_has_both_ends(s: SchedulerSession) -> None:
    ws = workspace(s)
    with pytest.raises(ValidationFailed) as error:
        s.blocked_periods.list(ws.id, start=at(0))
    assert issue_codes(error.value) == [("value.invalid", ("to",))]


def test_a_period_ends_after_it_starts_and_names_its_own_types_and_nodes(
    s: SchedulerSession, scheduler: Scheduler
) -> None:
    ws, other = workspace(s), workspace(s, "Other")
    mine, theirs = booking_type(s, ws), booking_type(s, other)
    node, foreign_node = place(s, ws, "Group"), place(s, other, "Group")
    with scheduler.session("other-tenant", ALICE) as elsewhere:
        foreign_workspace = workspace(elsewhere)
    with pytest.raises(ValidationFailed) as error:
        period(
            s,
            ws,
            start=at(10),
            end=at(10),
            booking_type_ids=[mine.id, theirs.id],
            node_ids=[foreign_node.id, node.id, uuid7()],
        )
    assert issue_codes(error.value) == [
        ("value.invalid", ("end",)),
        ("reference.not_found", ("booking_type_ids", 1)),
        ("reference.not_found", ("node_ids", 0)),
        ("reference.not_found", ("node_ids", 2)),
    ]
    for missing in (uuid7(), foreign_workspace.id):
        with pytest.raises(ValidationFailed) as error:
            s.blocked_periods.create(BlockedPeriodIn(workspace_id=missing, name="x", start=at(9), end=at(10)))
        assert issue_codes(error.value) == [("reference.not_found", ("workspace_id",))]
    saved = period(s, ws, start=at(9), end=at(10))
    for patch, path in (
        (BlockedPeriodPatch(start=at(10)), ("end",)),
        (BlockedPeriodPatch(end=at(8)), ("end",)),
        (BlockedPeriodPatch(booking_type_ids=[theirs.id]), ("booking_type_ids", 0)),
        (BlockedPeriodPatch(node_ids=[foreign_node.id]), ("node_ids", 0)),
    ):
        with pytest.raises(ValidationFailed) as error:
            s.blocked_periods.update(saved.id, patch)
        assert [where for _, where in issue_codes(error.value)] == [path]


def test_a_node_covers_its_resource_and_everything_below_it(s: SchedulerSession) -> None:
    ws = workspace(s)
    imaging = place(s, ws, "Imaging")
    lasers = place(s, ws, "Lasers", parent=imaging)
    scope, laser, robot = resource(s, "Microscope"), resource(s, "Laser"), resource(s, "Robot")
    place(s, ws, scope, parent=imaging)
    place(s, ws, laser, parent=lasers)
    robot_node = place(s, ws, robot)
    type_ = booking_type(s, ws)
    period(s, ws, "Renovation", node_ids=[imaging.id])
    for item in (scope, laser):
        with pytest.raises(ValidationFailed) as error:
            book(s, type_, at(9), at(10), item)
        assert issue_codes(error.value) == [("booking.blocked", ("resources", 0))]
    assert book(s, type_, at(9), at(10), robot).warnings == []
    period(s, ws, "Robot service", node_ids=[robot_node.id])  # a resource's own node covers it
    with pytest.raises(ValidationFailed):
        book(s, type_, at(11), at(12), robot)


def test_a_period_stops_only_its_types(s: SchedulerSession) -> None:
    ws = workspace(s)
    alice = resource(s, "Alice")
    place(s, ws, alice)
    vacation, shift = booking_type(s, ws, "Vacation"), booking_type(s, ws, "Shift")
    period(s, ws, "Closing", booking_type_ids=[vacation.id])
    with pytest.raises(ValidationFailed):
        book(s, vacation, at(9), at(10), alice)
    assert book(s, shift, at(9), at(10), alice).warnings == []


def test_ids_deleted_later_cover_nothing(s: SchedulerSession) -> None:
    ws = workspace(s)
    robot = resource(s, "Robot")
    place(s, ws, robot)
    group = place(s, ws, "Old group")
    old, type_ = booking_type(s, ws, "Old"), booking_type(s, ws)
    by_node = period(s, ws, "By node", node_ids=[group.id])
    period(s, ws, "By type", booking_type_ids=[old.id])
    s.nodes.delete(group.id)
    s.booking_types.delete(old.id)
    assert book(s, type_, at(9), at(10), robot).warnings == []  # not "the whole tree" or "every type"
    assert s.blocked_periods.get(by_node.id).node_ids == [group.id]


def test_deleting_a_workspace_deletes_its_blocked_periods(s: SchedulerSession, db: Database) -> None:
    ws = workspace(s)
    saved = period(s, ws)
    s.workspaces.delete(ws.id)
    with pytest.raises(NotFound):
        s.blocked_periods.get(saved.id)
    with db.session("acme") as session:
        assert session.scalar(select(func.count()).select_from(BlockedPeriod)) == 0

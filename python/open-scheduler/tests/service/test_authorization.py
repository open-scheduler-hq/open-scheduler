"""The authorize hook: which action each operation asks for, with which target (spec §4.7)."""

from collections.abc import Callable, Iterator

import pytest
from starlette.requests import Request

from open_scheduler.errors import Forbidden, NotFound
from open_scheduler.hooks import AuthCheck, User, Write
from open_scheduler.ids import uuid7
from open_scheduler.schemas import (
    BlockedPeriodIn,
    BlockedPeriodPatch,
    BookingDraft,
    BookingOut,
    BookingPatch,
    BookingTypePatch,
    NodePatch,
    ResourcePatch,
    ResourceTypePatch,
    WorkspaceOut,
    WorkspacePatch,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database

from .build import at, book, booking_type, place, resource, resource_type, workspace

ALICE = User(id="alice", display_name="Alice")


class Recorder:
    def __init__(self) -> None:
        self.checks: list[AuthCheck] = []
        self.allow: Callable[[AuthCheck], bool] = lambda check: True

    def get_tenant_id(self, request: Request) -> str:
        return "acme"

    def get_current_user(self, request: Request) -> User | None:
        return ALICE

    def authorize(self, check: AuthCheck) -> bool:
        self.checks.append(check)
        return self.allow(check)


@pytest.fixture
def hooks() -> Recorder:
    return Recorder()


@pytest.fixture
def s(db: Database, hooks: Recorder) -> Iterator[SchedulerSession]:
    with Scheduler(db, hooks, load_entry_points=False).session("acme", ALICE) as session:
        yield session


def deny(hooks: Recorder, action: str) -> None:
    hooks.allow = lambda check: check.action != action
    hooks.checks.clear()


def test_tenant_admin_covers_workspaces_types_and_resources(s: SchedulerSession, hooks: Recorder) -> None:
    rt = resource_type(s)
    scope = resource(s, "Microscope", type_=rt)
    deny(hooks, "tenant.admin")
    with pytest.raises(Forbidden):
        workspace(s)
    assert {c.action for c in hooks.checks} == {"tenant.admin"}
    assert all(c.target is None and c.tenant_id == "acme" and c.user == ALICE for c in hooks.checks)
    # Resource types and resources ask their own actions (M10 spec §3.1), with a `Write` as the target.
    for action, attempts in (
        (
            "resource_type.write",
            (
                lambda: resource_type(s),
                lambda: s.resource_types.update(rt.id, ResourceTypePatch(name="x")),
                lambda: s.resource_types.delete(rt.id),
            ),
        ),
        (
            "resource.write",
            (
                lambda: resource(s, "x", type_=rt),
                lambda: s.resources.update(scope.id, ResourcePatch(name="x")),
                lambda: s.resources.delete(scope.id),
            ),
        ),
    ):
        deny(hooks, action)
        for attempt in attempts:
            with pytest.raises(Forbidden):
                attempt()
        asked = [c for c in hooks.checks if c.action == action]
        assert len(asked) == len(attempts)
        assert all(isinstance(c.target, Write) and c.tenant_id == "acme" and c.user == ALICE for c in asked)
    assert s.resources.get(scope.id).name == "Microscope"  # reading needs only a user
    assert len(s.resource_types.list().items) == 1


def test_workspace_view(s: SchedulerSession, hooks: Recorder) -> None:
    ws = workspace(s)
    hidden = workspace(s, "Hidden")
    scope = resource(s, "Microscope")
    place(s, ws, scope)
    type_ = booking_type(s, ws)
    booking = book(s, type_, at(9), at(10), scope)
    period = s.blocked_periods.create(BlockedPeriodIn(workspace_id=ws.id, name="Closing", start=at(0), end=at(1)))
    hooks.allow = lambda c: (
        not (c.action == "workspace.view" and isinstance(c.target, WorkspaceOut) and c.target.id == hidden.id)
    )
    assert [w.id for w in s.workspaces.list().items] == [ws.id]
    deny(hooks, "workspace.view")
    for attempt in (
        lambda: s.workspaces.get(ws.id),
        lambda: s.nodes.list(ws.id),
        lambda: s.booking_types.list(ws.id),
        lambda: s.booking_types.get(type_.id),
        lambda: s.bookings.list(ws.id, start=at(0), end=at(24)),
        lambda: s.bookings.get(booking.id),
        lambda: s.timeline(ws.id, start=at(0), end=at(24)),
        lambda: s.blocked_periods.list(ws.id),
        lambda: s.blocked_periods.get(period.id),
    ):
        with pytest.raises(Forbidden):
            attempt()
    assert all(isinstance(c.target, WorkspaceOut) and c.target.id == ws.id for c in hooks.checks)


def test_workspace_admin(s: SchedulerSession, hooks: Recorder) -> None:
    ws = workspace(s)
    group = place(s, ws, "Group")
    type_ = booking_type(s, ws)
    period = s.blocked_periods.create(BlockedPeriodIn(workspace_id=ws.id, name="Closing", start=at(0), end=at(1)))
    # Nodes and booking types ask their own actions (M10 spec §3.1); the workspace and its blocked periods keep
    # `workspace.admin`.
    for action, attempts in (
        (
            "node.write",
            (
                lambda: place(s, ws, "Other"),
                lambda: s.nodes.update(group.id, NodePatch(label="x")),
                lambda: s.nodes.delete(group.id),
            ),
        ),
        (
            "booking_type.write",
            (
                lambda: booking_type(s, ws, "Other"),
                lambda: s.booking_types.update(type_.id, BookingTypePatch(name="x")),
                lambda: s.booking_types.delete(type_.id),
            ),
        ),
        (
            "workspace.admin",
            (
                lambda: s.workspaces.update(ws.id, WorkspacePatch(name="x")),
                lambda: s.blocked_periods.create(BlockedPeriodIn(workspace_id=ws.id, name="x", start=at(0), end=at(1))),
                lambda: s.blocked_periods.update(period.id, BlockedPeriodPatch(name="x")),
                lambda: s.blocked_periods.delete(period.id),
                lambda: s.workspaces.delete(ws.id),
            ),
        ),
    ):
        deny(hooks, action)
        for attempt in attempts:
            with pytest.raises(Forbidden):
                attempt()
        assert {c.action for c in hooks.checks} == {action}


def test_booking_actions_and_targets(s: SchedulerSession, hooks: Recorder) -> None:
    ws = workspace(s)
    scope = resource(s, "Microscope")
    place(s, ws, scope)
    type_ = booking_type(s, ws, default_amount=1)
    hooks.checks.clear()
    created = book(s, type_, at(9), at(10), scope)
    [create] = [c for c in hooks.checks if c.action == "booking.create"]
    assert isinstance(create.target, BookingDraft)
    assert (create.target.workspace_id, create.target.start, create.target.resources[0].amount) == (ws.id, at(9), None)

    hooks.checks.clear()
    s.bookings.update(created.id, BookingPatch(start=at(8)))
    updates = [c for c in hooks.checks if c.action == "booking.update"]
    assert [type(c.target) for c in updates] == [BookingOut, BookingDraft]
    assert isinstance(updates[1].target, BookingDraft) and updates[1].target.start == at(8)

    deny(hooks, "booking.update")
    with pytest.raises(Forbidden):
        s.bookings.update(created.id, BookingPatch(start=at(7)))
    hooks.allow = lambda c: not (c.action == "booking.update" and isinstance(c.target, BookingDraft))
    with pytest.raises(Forbidden):
        s.bookings.update(created.id, BookingPatch(start=at(7)))
    assert s.bookings.get(created.id).start == at(8)

    deny(hooks, "booking.delete")
    with pytest.raises(Forbidden):
        s.bookings.delete(created.id)
    assert isinstance(hooks.checks[-1].target, BookingOut)
    deny(hooks, "booking.create")
    with pytest.raises(Forbidden):
        book(s, type_, at(11), at(12), scope)


def test_not_found_comes_before_forbidden(s: SchedulerSession, hooks: Recorder) -> None:
    hooks.allow = lambda check: False
    with pytest.raises(NotFound):
        s.workspaces.get(uuid7())
    with pytest.raises(NotFound):
        s.bookings.delete(uuid7())

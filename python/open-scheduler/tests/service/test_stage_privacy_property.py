"""Approval stages show no private data (M8 spec §3.2; part B plan, Task 3). Over any type with a private field, public
or private, any stages, any naming of the user in the resources' field, and any role without `booking.view_private`:
every read the user can take shows no private field value, before and after they try to approve. Being a stage's
approver lets a user act on a request, never see more of it; nor does standing in for someone who may see it (Task 4,
review G1): the user is sometimes the current substitute of Dana (named in some fields) or of the owner, Alice, in the
workspace or tenant-wide, and the host answers `get_user`.

Each example works in a tenant of its own on the test's database; `decide()` answers the user's checks."""

import itertools
import json
from collections.abc import Callable
from datetime import date, timedelta
from typing import Any

from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st
from pydantic import BaseModel

from open_scheduler.engine import Blocks
from open_scheduler.engine.fields import FieldDef, FieldType
from open_scheduler.errors import SchedulerError
from open_scheduler.hooks import User
from open_scheduler.schemas import (
    ApprovalStageIn,
    ApprovalSubstituteIn,
    BookingIn,
    FieldApprovers,
    PermissionApprovers,
    Principal,
    RoleAssignmentIn,
    RoleIn,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database

from .build import alloc, at, booking_type, place, resource, resource_type, workspace
from .rules import Decided

SECRET = "diagnosis-7f3a"
MANAGER = FieldDef(key="manager", label="Manager", type=FieldType.PRINCIPALS)
DIAGNOSIS = FieldDef(key="diagnosis", label="Diagnosis", type=FieldType.TEXT, private=True)
LEAD = ApprovalStageIn(key="lead", label="Lead", approvers=FieldApprovers(field="manager"))
HR = ApprovalStageIn(key="hr", label="HR", approvers=PermissionApprovers(permission="booking.approve"))
STAGES = ([], [LEAD], [HR], [LEAD, HR], [HR, LEAD])
NAMINGS: tuple[list[dict[str, str]], ...] = (
    [],
    [{"kind": "user", "id": "carol"}],
    [{"kind": "group", "id": "leads"}],
    [{"kind": "user", "id": "carol"}, {"kind": "user", "id": "dana"}],
)
# Roles without `booking.view_private`: presets short of owner, and two of the tenant's own.
ROLES: dict[str, tuple[str, ...] | None] = {
    "viewer": None,
    "member": None,
    "approver": None,
    "admin": None,
    "admins only": ("workspace.view", "workspace.admin"),
    "auditor": ("tenant.admin", "workspace.view", "booking.approve"),  # tenant-wide: reads the event log
}
WINDOW = (at(0), at(0, day=3))
TENANTS = itertools.count()
STAND_INS = (None, ("dana", True), ("dana", False), ("alice", True), ("alice", False))  # whom, in the workspace or not


class DecidedUsers(Decided):
    """`decide()`, with a `get_user` that knows everyone, so substitution through a permission is offered."""

    def get_user(self, tenant_id: str, user_id: str) -> User | None:
        return User(id=user_id)


def dumped(value: object) -> str:
    if isinstance(value, BaseModel):
        return value.model_dump_json()
    return json.dumps(
        value, default=lambda item: item.model_dump(mode="json") if isinstance(item, BaseModel) else str(item)
    )


def build(
    s: SchedulerSession,
    private: bool,
    stages: list[ApprovalStageIn],
    naming: list[Any],
    role: str,
    stand_in: tuple[str, bool] | None = None,
) -> Any:
    ws = workspace(s, "Team")
    person = resource_type(s, "Person", field_defs=[MANAGER])
    bob = resource(s, "Bob", type_=person, user_id="bob", fields={"manager": naming})
    place(s, ws, bob)
    sick = booking_type(
        s,
        ws,
        "Sick",
        blocks=Blocks.EVERYWHERE,
        privacy="private" if private else "public",
        approval="required",
        approval_stages=stages,
        field_defs=[DIAGNOSIS],
    )
    presets = {r.preset: r for r in s.roles.presets()}
    permissions = ROLES[role]
    if permissions is None:
        given_role, scope = presets[role], ws.id
    else:
        given_role = s.roles.create(RoleIn(name=role.title(), permissions=list(permissions)))
        scope = None if "tenant.admin" in permissions else ws.id
    s.role_assignments.create(
        RoleAssignmentIn(role_id=given_role.id, principal=Principal(kind="user", id="carol"), workspace_id=scope)
    )
    if stand_in is not None:
        whom, here = stand_in
        if whom == "alice":  # the owner: sees every private field, approves everything
            owner = presets["owner"]
            s.role_assignments.create(RoleAssignmentIn(role_id=owner.id, principal=Principal(kind="user", id="alice")))
        today = date.today()
        row = ApprovalSubstituteIn(
            user_id=whom,
            substitute_id="carol",
            workspace_id=ws.id if here else None,
            start=today - timedelta(days=2),
            end=today + timedelta(days=2),
        )
        s.approval_substitutes.create(row)
    made = s.bookings.create(
        BookingIn(
            booking_type_id=sick.id,
            start=at(9, day=1),
            end=at(17, day=1),
            resources=[alloc(bob)],
            booked_for="bob",
            fields={"diagnosis": SECRET},
        )
    )
    return ws, made


def reads(carol: SchedulerSession, ws_id: Any, id: Any, role: str) -> list[object]:
    """Every read the user can take of the request; a refused one reads nothing."""
    found: list[object] = []
    attempts: list[Callable[[], object]] = [
        lambda: carol.bookings.get(id),
        lambda: carol.bookings.list(ws_id, start=WINDOW[0], end=WINDOW[1]),
        lambda: carol.bookings.list(None, approvable=True),
        lambda: carol.bookings.list(ws_id, approvable=True),
        lambda: carol.timeline(ws_id, start=WINDOW[0], end=WINDOW[1]),
        lambda: carol.bookings.history(id),
    ]
    if role == "auditor":
        attempts.append(lambda: carol.events.list(after=0, limit=500))
    for attempt in attempts:
        try:
            found.append(attempt())
        except SchedulerError:
            continue
    return found


@settings(
    max_examples=40, deadline=None, suppress_health_check=[HealthCheck.function_scoped_fixture, HealthCheck.too_slow]
)
@given(
    private=st.booleans(),
    stages=st.sampled_from(STAGES),
    naming=st.sampled_from(NAMINGS),
    role=st.sampled_from(list(ROLES)),
    approvals=st.integers(0, 2),
    stand_in=st.sampled_from(STAND_INS),
)
def test_a_stage_approver_sees_no_private_field(
    db: Database,
    private: bool,
    stages: list[ApprovalStageIn],
    naming: list[Any],
    role: str,
    approvals: int,
    stand_in: tuple[str, bool] | None,
) -> None:
    tenant = f"stage-privacy-{next(TENANTS)}"
    with Scheduler(db, load_entry_points=False).session(tenant, User(id="setup")) as setup:
        ws, made = build(setup, private, stages, naming, role, stand_in)
        assert SECRET in dumped(setup.bookings.get(made.id))  # the control: it's there to leak
    viewers = Scheduler(db, DecidedUsers(), load_entry_points=False)
    with viewers.session(tenant, User(id="carol", groups=("leads",))) as carol:
        try:
            start = carol.timeline(ws.id, start=WINDOW[0], end=WINDOW[1]).last_seq
            state = carol.live.open(ws.id)
        except SchedulerError:
            start, state = 0, None
        seen = reads(carol, ws.id, made.id, role)
        for _ in range(approvals):
            try:
                seen.append(carol.bookings.approve(made.id, "ok"))
            except SchedulerError:
                break
        seen += reads(carol, ws.id, made.id, role)
        if state is not None:
            seq = start
            while True:
                batch = carol.live.changes(state, seq)
                seen.append([ops for _, ops in batch.items])
                if batch.last_seq == seq:
                    break
                seq = batch.last_seq
    for item in seen:
        assert SECRET not in dumped(item), (role, private, [s.key for s in stages], naming, stand_in, item)


def test_the_owners_substitute_approves_and_still_sees_no_private_field(db: Database) -> None:
    """The control for substitution: Carol, a member, approves for the owner through the permission stage, and none
    of her reads carries the private value the owner could see."""
    tenant = f"stage-privacy-{next(TENANTS)}"
    with Scheduler(db, load_entry_points=False).session(tenant, User(id="setup")) as setup:
        ws, made = build(setup, False, [HR], [], "member", ("alice", True))  # a public type, a private field
    with Scheduler(db, DecidedUsers(), load_entry_points=False).session(tenant, User(id="carol")) as carol:
        seen = reads(carol, ws.id, made.id, "member")
        approved = carol.bookings.approve(made.id, "ok")
        assert approved.status == "confirmed"
        assert carol.bookings.history(made.id).items[-1].on_behalf_of == "alice"
        seen += [approved, *reads(carol, ws.id, made.id, "member")]
    for item in seen:
        assert SECRET not in dumped(item), item

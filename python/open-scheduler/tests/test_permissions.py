"""The built-in permission model, `decide()` (M3 spec §3.3): an example per row and per refusal, and the properties
that hold for every check."""

import uuid
from dataclasses import replace
from datetime import UTC, datetime

import pytest
from hypothesis import given
from hypothesis import strategies as st

from open_scheduler.hooks import ACTIONS, AuthCheck, BookingFacts, User
from open_scheduler.permissions import PERMISSIONS, decide
from open_scheduler.schemas import PrincipalOut, RoleAssignmentOut, RoleOut

ALICE = User(id="alice")
WS = uuid.UUID(int=1)
T = datetime(2026, 12, 1, tzinfo=UTC)
BOOKING_WRITES = ("booking.create", "booking.update", "booking.delete", "booking.cancel")
MEMBER = ("workspace.view", "booking.book_own")


def role(*permissions: str) -> RoleOut:
    return RoleOut(
        id=uuid.UUID(int=2),
        name="Role",
        permissions=list(permissions),
        preset=None,
        description=None,
        metadata={},
        external_id=None,
        created_at=T,
        updated_at=T,
    )


def assignment(given: RoleOut, workspace_id: uuid.UUID | None = WS) -> RoleAssignmentOut:
    return RoleAssignmentOut(
        id=uuid.UUID(int=3),
        role_id=given.id,
        role=given,
        principal=PrincipalOut(kind="user", id="bob"),
        workspace_id=workspace_id,
        created_at=T,
        updated_at=T,
    )


def check(
    action: str,
    *permissions: str,
    workspace_id: uuid.UUID | None = WS,
    target: object | None = None,
    own: bool = False,
    involved: bool = False,
) -> AuthCheck:
    facts = BookingFacts(own=own, involved=involved or own) if action.startswith("booking.") else None
    return AuthCheck(
        "acme", ALICE, action, target, workspace_id=workspace_id, booking=facts, permissions=frozenset(permissions)
    )


def without(*names: str) -> tuple[str, ...]:
    return tuple(p for p in PERMISSIONS if p not in names)


# --- one example per row ----------------------------------------------------------------------------------------------


@pytest.mark.parametrize("action", ["workspace.view", "workspace.admin"])
def test_a_workspace_permission_allows_the_action_of_its_name(action: str) -> None:
    assert decide(check(action, action))
    assert not decide(check(action, *without(action)))


def test_tenant_admin_counts_only_tenant_wide() -> None:
    assert decide(check("tenant.admin", "tenant.admin", workspace_id=None))
    assert not decide(check("tenant.admin", *without("tenant.admin"), workspace_id=None))
    assert not decide(check("tenant.admin", "tenant.admin"))  # permissions in a workspace: maybe from its assignments


def test_booking_in_a_workspace_needs_viewing_and_booking() -> None:
    assert decide(check("workspace.book", "workspace.view", "booking.book_own"))
    assert decide(check("workspace.book", "workspace.view", "booking.book_any"))
    assert not decide(check("workspace.book", *without("booking.book_own", "booking.book_any")))
    assert not decide(check("workspace.book", *without("workspace.view")))


@pytest.mark.parametrize("action", BOOKING_WRITES)
def test_booking_writes_need_the_booking_to_be_your_own_or_book_any(action: str) -> None:
    assert decide(check(action, *MEMBER, own=True))
    assert not decide(check(action, *MEMBER, involved=True))  # someone else's, though they're involved
    assert decide(check(action, "workspace.view", "booking.book_any"))
    assert not decide(check(action, *without("workspace.view"), own=True))
    assert not decide(check(action, *without("booking.book_own", "booking.book_any"), own=True))


def test_approving_needs_not_being_involved_or_self_approve() -> None:
    approver = ("workspace.view", "booking.approve")
    assert decide(check("booking.approve", *approver))
    assert not decide(check("booking.approve", *approver, involved=True))
    assert decide(check("booking.approve", "workspace.view", "booking.self_approve", involved=True))
    assert decide(check("booking.approve", *approver, "booking.self_approve", involved=True))
    assert not decide(check("booking.approve", "workspace.view", "booking.self_approve"))  # only their own
    assert not decide(check("booking.approve", *without("workspace.view")))


def test_overriding_rules_needs_override_rules() -> None:
    assert decide(check("booking.override", "workspace.view", "booking.override_rules"))
    assert not decide(check("booking.override", *without("booking.override_rules"), own=True))
    assert not decide(check("booking.override", *without("workspace.view")))


def test_writing_a_role_needs_tenant_admin_and_every_permission_of_the_role() -> None:
    admin = ("tenant.admin", "workspace.view", "workspace.admin")
    assert decide(check("role.write", *admin, workspace_id=None, target=role("workspace.view")))
    assert decide(check("role.write", "tenant.admin", workspace_id=None, target=role("tenant.admin")))
    assert decide(check("role.write", "tenant.admin", workspace_id=None, target=role()))
    adds_one_they_lack = role("workspace.view", "booking.view_private")
    assert not decide(check("role.write", *admin, workspace_id=None, target=adds_one_they_lack))
    assert not decide(check("role.write", *without("tenant.admin"), workspace_id=None, target=role()))
    assert not decide(check("role.write", *PERMISSIONS, workspace_id=None, target=None))  # not a role
    assert not decide(check("role.write", *PERMISSIONS, target=role()))  # permissions in a workspace


def test_assigning_a_role_needs_the_scopes_admin_and_every_permission_of_the_role() -> None:
    member = role(*MEMBER)
    workspace_admin = ("workspace.view", "workspace.admin", "booking.book_own")
    assert decide(check("role.assign", *workspace_admin, target=assignment(member)))
    above_them = role("workspace.view", "booking.view_private")
    assert not decide(check("role.assign", *workspace_admin, target=assignment(above_them)))
    assert not decide(check("role.assign", *MEMBER, target=assignment(member)))
    tenant_wide = assignment(member, workspace_id=None)
    assert not decide(check("role.assign", *workspace_admin, workspace_id=None, target=tenant_wide))
    assert decide(check("role.assign", "tenant.admin", *MEMBER, workspace_id=None, target=tenant_wide))
    assert not decide(check("role.assign", *PERMISSIONS, target=tenant_wide))  # asked about another scope
    assert not decide(check("role.assign", *PERMISSIONS, target=member))  # not an assignment


@pytest.mark.parametrize("action", ["booking.fly", "workspace.delete", "tenant", ""])
def test_anything_else_is_refused(action: str) -> None:
    assert not decide(check(action, *PERMISSIONS, own=True))
    assert not decide(check(action, *PERMISSIONS, workspace_id=None, own=True))


# --- properties -------------------------------------------------------------------------------------------------------

permission_sets = st.frozensets(st.sampled_from(PERMISSIONS))
scopes = st.sampled_from([None, WS])


@st.composite
def checks(draw: st.DrawFn) -> AuthCheck:
    action = draw(st.sampled_from(ACTIONS))
    scope = draw(scopes)
    target: object | None = None
    if action == "role.write":
        target = role(*draw(permission_sets))
    elif action == "role.assign":
        target = assignment(role(*draw(permission_sets)), workspace_id=draw(st.sampled_from([scope, None, WS])))
    facts = None
    if action.startswith("booking."):
        own = draw(st.booleans())
        facts = BookingFacts(own=own, involved=own or draw(st.booleans()))
    return AuthCheck(
        "acme", ALICE, action, target, workspace_id=scope, booking=facts, permissions=draw(permission_sets)
    )


@given(checks(), permission_sets)
def test_more_permissions_never_refuse_what_fewer_allowed(asked: AuthCheck, more: frozenset[str]) -> None:
    if decide(asked):
        assert decide(replace(asked, permissions=asked.permissions | more))


@given(checks())
def test_without_workspace_view_nothing_is_booked_or_approved(asked: AuthCheck) -> None:
    if asked.action.startswith("booking.") or asked.action == "workspace.book":
        assert not decide(replace(asked, permissions=asked.permissions - {"workspace.view"}))


@given(permission_sets, st.booleans(), scopes)
def test_an_involved_user_never_approves_without_self_approve(
    permissions: frozenset[str], own: bool, scope: uuid.UUID | None
) -> None:
    facts = BookingFacts(own=own, involved=True)
    asked = AuthCheck(
        "acme", ALICE, "booking.approve", None, workspace_id=scope, booking=facts, permissions=permissions
    )
    assert not decide(replace(asked, permissions=permissions - {"booking.self_approve"}))


@given(permission_sets, permission_sets, scopes)
def test_nobody_writes_or_assigns_a_role_with_a_permission_they_lack(
    held: frozenset[str], given_role: frozenset[str], scope: uuid.UUID | None
) -> None:
    if given_role <= held:
        return
    target = role(*given_role)
    assert not decide(check("role.write", *held, workspace_id=None, target=target))
    assert not decide(check("role.assign", *held, workspace_id=scope, target=assignment(target, scope)))

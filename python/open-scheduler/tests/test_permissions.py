"""The built-in permission model, `decide()` (M3 spec §3.3): an example per row and per refusal, and the properties
that hold for every check."""

import uuid
from collections.abc import Iterable, Sequence
from dataclasses import replace
from datetime import UTC, datetime
from decimal import Decimal

import pytest
from hypothesis import given
from hypothesis import strategies as st

from open_scheduler.hooks import ACTIONS, TARGETED_WRITES, WIDENABLE, AuthCheck, BookingFacts, User, Write, WriteOp
from open_scheduler.permissions import PERMISSIONS, PRESETS, decide
from open_scheduler.schemas import (
    ApprovalSubstituteShared,
    BookingTypeOut,
    PrincipalOut,
    QuotaOut,
    QuotaSubject,
    ResourceOut,
    RoleAssignmentOut,
    RoleOut,
)

ALICE = User(id="alice")
WS = uuid.UUID(int=1)
T = datetime(2026, 12, 1, tzinfo=UTC)
BOOKING_WRITES = ("booking.create", "booking.update", "booking.delete", "booking.cancel")
MEMBER = ("workspace.view", "booking.book_own")
WORKSPACE_BOOKING = ("workspace.book", "workspace.book_others", "workspace.approve", "workspace.override")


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


def quota_subject(user_id: str | None) -> QuotaSubject:
    """A subject of a quota in `WS`: a user's, a person row's (`user_id`: the user it is) or the workspace's (None)."""
    quota = QuotaOut(
        id=uuid.UUID(int=4),
        workspace_id=WS,
        name="Vacation",
        booking_type_ids=[uuid.UUID(int=5)],
        unit="days",
        per="user",
        period="year",
        year_start_month=1,
        allowance=Decimal(25),
        on_exceed="reject",
        description=None,
        metadata={},
        external_id=None,
        created_at=T,
        updated_at=T,
    )
    return QuotaSubject(quota=quota, subject=user_id or str(WS), user_id=user_id)


def person(user_id: str | None) -> ResourceOut:
    return ResourceOut(
        id=uuid.UUID(int=6),
        resource_type_id=uuid.UUID(int=7),
        name="Person",
        capacity=Decimal(1),
        fields={},
        calendar_id=None,
        user_id=user_id,
        description=None,
        metadata={},
        external_id=None,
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
    private: bool = False,
) -> AuthCheck:
    facts = BookingFacts(own=own, involved=involved or own, private=private) if action.startswith("booking.") else None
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


def stage(*permissions: str, involved: bool = False, **facts: object) -> AuthCheck:
    """`booking.approve` with stage facts (M8 spec §3.2)."""
    known = replace(BookingFacts(own=False, involved=involved), **facts)  # pyright: ignore[reportArgumentType]
    return replace(check("booking.approve", *permissions), booking=known)


def test_a_stage_is_approved_by_its_approvers_its_permission_or_an_admin() -> None:
    viewing = ("workspace.view",)
    assert decide(stage(*viewing, stage_approver=True, stage_permission=None))
    assert not decide(stage(*viewing, "booking.approve", stage_permission=None))  # the field names someone else
    assert decide(stage(*viewing, "hr.approve", stage_permission="hr.approve"))  # a plugin's permission
    assert not decide(stage(*viewing, "booking.approve", stage_permission="hr.approve"))
    assert decide(stage(*viewing, "workspace.admin", stage_permission=None))  # escalation
    assert not decide(stage(*viewing, "workspace.admin", stage_permission=None, escalation=False))
    assert not decide(stage(stage_approver=True, stage_permission=None))  # still needs workspace.view


def test_the_involved_approve_with_self_approve_at_any_stage() -> None:
    viewing = ("workspace.view",)
    assert not decide(stage(*viewing, involved=True, stage_approver=True, stage_permission=None))
    assert not decide(stage(*viewing, "workspace.admin", involved=True, stage_permission=None))
    assert decide(stage(*viewing, "booking.self_approve", involved=True, stage_permission=None))


def test_a_stage_approver_is_offered_approve_in_the_workspace() -> None:
    hinted = replace(
        check("workspace.approve", "workspace.view"), booking=BookingFacts(False, False, stage_approver=True)
    )
    assert decide(hinted)
    assert not decide(replace(hinted, permissions=frozenset()))  # without workspace.view


def test_overriding_rules_needs_override_rules() -> None:
    assert decide(check("booking.override", "workspace.view", "booking.override_rules"))
    assert not decide(check("booking.override", *without("booking.override_rules"), own=True))
    assert not decide(check("booking.override", *without("workspace.view")))


@pytest.mark.parametrize(
    ("preset", "hints"),
    [
        ("viewer", (False, False, False)),
        ("member", (False, False, False)),
        ("planner", (True, False, False)),
        ("approver", (False, True, False)),
        ("admin", (True, True, True)),
        ("owner", (True, True, True)),
    ],
)
def test_the_workspace_hints_follow_the_presets(preset: str, hints: tuple[bool, bool, bool]) -> None:
    """`workspace.book_others`, `.approve` and `.override` tell a UI what to offer (M5 spec §3.2)."""
    asked = ("workspace.book_others", "workspace.approve", "workspace.override")
    assert tuple(decide(check(action, *PRESETS[preset])) for action in asked) == hints


def test_the_workspace_hints_need_viewing_and_their_permission() -> None:
    assert decide(check("workspace.book_others", "workspace.view", "booking.book_any"))
    assert decide(check("workspace.approve", "workspace.view", "booking.approve"))
    assert decide(check("workspace.approve", "workspace.view", "booking.self_approve"))
    assert decide(check("workspace.override", "workspace.view", "booking.override_rules"))
    for action in ("workspace.book_others", "workspace.approve", "workspace.override"):
        assert action in ACTIONS  # so a plugin's rule never answers it
        assert not decide(check(action, *without("workspace.view")))
    assert not decide(check("workspace.book_others", *without("booking.book_any")))
    assert decide(check("workspace.approve", "workspace.view", "workspace.admin"))  # escalation (M8 spec §3.1)
    assert not decide(
        check("workspace.approve", *without("booking.approve", "booking.self_approve", "workspace.admin"))
    )
    assert not decide(check("workspace.override", *without("booking.override_rules")))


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


def test_viewing_a_booking_needs_workspace_view_and_for_a_private_one_involvement_or_view_private() -> None:
    assert decide(check("booking.view", "workspace.view"))
    assert not decide(check("booking.view", *without("workspace.view"), involved=True))
    assert not decide(check("booking.view", "workspace.view", private=True))
    assert decide(check("booking.view", "workspace.view", private=True, involved=True))
    assert decide(check("booking.view", "workspace.view", "booking.view_private", private=True))


def test_private_fields_need_involvement_or_view_private() -> None:
    assert not decide(check("booking.view_private", "workspace.view"))  # a public type's private fields too
    assert decide(check("booking.view_private", "workspace.view", involved=True))
    assert decide(check("booking.view_private", "workspace.view", "booking.view_private", private=True))
    assert not decide(check("booking.view_private", *without("workspace.view"), involved=True))


def test_a_view_check_without_facts_counts_as_someone_elses_private_booking() -> None:
    for action in ("booking.view", "booking.view_private"):
        asked = replace(check(action, "workspace.view"), booking=None)
        assert not decide(asked)
        assert decide(replace(asked, permissions=frozenset({"workspace.view", "booking.view_private"})))


def test_publishing_private_data_needs_view_private_in_the_workspace() -> None:
    assert decide(check("workspace.view_private", "workspace.view", "booking.view_private"))
    assert not decide(check("workspace.view_private", *without("booking.view_private")))
    assert not decide(check("workspace.view_private", *without("workspace.view")))


def test_a_quota_subjects_numbers_show_to_the_subject_and_to_view_private() -> None:
    assert decide(check("quota.view_private", target=quota_subject("alice")))  # her own: nothing else needed
    assert not decide(check("quota.view_private", *without("booking.view_private"), target=quota_subject("bob")))
    assert decide(check("quota.view_private", "workspace.view", "booking.view_private", target=quota_subject("bob")))
    assert not decide(check("quota.view_private", "booking.view_private", target=quota_subject("bob")))
    assert not decide(check("quota.view_private", *without("booking.view_private"), target=quota_subject(None)))


def test_an_own_balance_shows_to_the_subject_admins_and_view_private() -> None:
    """`quota.view_balance` for a quota with `balances: "own"`."""
    assert decide(check("quota.view_balance", "workspace.view", target=quota_subject("alice")))
    assert not decide(check("quota.view_balance", target=quota_subject("alice")))  # not even her own, unseen
    assert decide(check("quota.view_balance", "workspace.view", "workspace.admin", target=quota_subject("bob")))
    assert decide(check("quota.view_balance", "workspace.view", "booking.view_private", target=quota_subject("bob")))
    assert not decide(check("quota.view_balance", "workspace.admin", target=quota_subject("bob")))
    viewer = [p for p in PERMISSIONS if p not in ("workspace.admin", "booking.view_private", "tenant.admin")]
    assert not decide(check("quota.view_balance", *viewer, target=quota_subject("bob")))
    assert not decide(check("quota.view_balance", *viewer, target=quota_subject(None)))


def test_a_resources_private_fields_show_to_tenant_admins_and_to_the_user_it_is() -> None:
    assert decide(check("resource.view_private", target=person("alice"), workspace_id=None))
    assert decide(check("resource.view_private", "tenant.admin", target=person("bob"), workspace_id=None))
    assert not decide(check("resource.view_private", *without("tenant.admin"), target=person("bob"), workspace_id=None))
    assert not decide(check("resource.view_private", *without("tenant.admin"), target=person(None), workspace_id=None))
    assert not decide(check("resource.view_private", "tenant.admin", target=person("bob")))  # only tenant-wide


@pytest.mark.parametrize("action", ["booking.fly", "workspace.delete", "tenant", ""])
def test_anything_else_is_refused(action: str) -> None:
    assert not decide(check(action, *PERMISSIONS, own=True))
    assert not decide(check(action, *PERMISSIONS, workspace_id=None, own=True))


def substitute_row(user_id: str, workspace_id: uuid.UUID | None = WS) -> ApprovalSubstituteShared:
    return ApprovalSubstituteShared(
        id=uuid.uuid4(), user_id=user_id, substitute_id="ed", workspace_id=workspace_id, start=T.date(), end=T.date(),
        created_by=user_id, created_at=T,
    )  # fmt: skip


def test_substitute_manage_gives_only_what_one_holds() -> None:
    """M8 spec §3.3: one's own row; another's with what approving there takes, or tenant-wide
    with `tenant.admin`."""
    approver = ("workspace.view", "workspace.admin", "booking.approve")
    assert decide(check("substitute.manage", target=substitute_row("alice")))  # one's own, holding nothing
    assert decide(check("substitute.manage", target=substitute_row("alice", None), workspace_id=None))
    assert decide(check("substitute.manage", *approver, target=substitute_row("bob")))
    for missing in approver:
        held = [p for p in approver if p != missing]
        assert not decide(check("substitute.manage", *held, target=substitute_row("bob"))), missing
    tenant_wide = substitute_row("bob", None)
    assert decide(check("substitute.manage", "tenant.admin", target=tenant_wide, workspace_id=None))
    assert not decide(check("substitute.manage", *without("tenant.admin"), target=tenant_wide, workspace_id=None))
    assert not decide(check("substitute.manage", *PERMISSIONS, target=substitute_row("bob", None)))  # not its scope
    assert not decide(check("substitute.manage", *PERMISSIONS))  # no row


# --- properties -------------------------------------------------------------------------------------------------------

permission_sets = st.frozensets(st.sampled_from(PERMISSIONS))
scopes = st.sampled_from([None, WS])


@st.composite
def checks(draw: st.DrawFn) -> AuthCheck:
    action = draw(st.sampled_from(ACTIONS))
    scope = draw(scopes)
    target: object | None = None
    users = st.sampled_from(["alice", "bob", None])
    if action == "role.write":
        target = role(*draw(permission_sets))
    elif action == "role.assign":
        target = assignment(role(*draw(permission_sets)), workspace_id=draw(st.sampled_from([scope, None, WS])))
    elif action in ("quota.view_private", "quota.view_balance"):
        target = quota_subject(draw(users))
    elif action == "resource.view_private":
        target = person(draw(users))
    elif action == "substitute.manage":
        target = substitute_row(draw(st.sampled_from(["alice", "bob"])), draw(st.sampled_from([scope, None, WS])))
    facts = None
    if action.startswith("booking."):
        own = draw(st.booleans())
        facts = BookingFacts(own=own, involved=own or draw(st.booleans()), private=draw(st.booleans()))
    return AuthCheck(
        "acme", ALICE, action, target, workspace_id=scope, booking=facts, permissions=draw(permission_sets)
    )


@given(checks(), permission_sets)
def test_more_permissions_never_refuse_what_fewer_allowed(asked: AuthCheck, more: frozenset[str]) -> None:
    if decide(asked):
        assert decide(replace(asked, permissions=asked.permissions | more))


@given(checks())
def test_without_workspace_view_nothing_is_booked_or_approved(asked: AuthCheck) -> None:
    if asked.action.startswith("booking.") or asked.action in WORKSPACE_BOOKING:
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


@given(permission_sets, scopes, st.sampled_from(["booking.view", "booking.view_private"]))
def test_nobody_sees_private_data_of_a_booking_they_arent_involved_in_without_view_private(
    permissions: frozenset[str], scope: uuid.UUID | None, action: str
) -> None:
    facts = BookingFacts(own=False, involved=False, private=True)
    asked = AuthCheck("acme", ALICE, action, None, workspace_id=scope, booking=facts, permissions=permissions)
    assert not decide(replace(asked, permissions=permissions - {"booking.view_private"}))


@given(permission_sets, st.booleans(), st.booleans())
def test_a_public_booking_shows_to_everyone_who_views_its_workspace(
    permissions: frozenset[str], own: bool, involved: bool
) -> None:
    facts = BookingFacts(own=own, involved=own or involved, private=False)
    held = permissions | {"workspace.view"}
    assert decide(AuthCheck("acme", ALICE, "booking.view", None, workspace_id=WS, booking=facts, permissions=held))


TENANT_WRITES = ("resource.write", "resource_type.write", "calendar.write", "file.write")
WORKSPACE_WRITES = ("node.write", "booking_type.write", "quota.write")
YESTERDAY = {**dict.fromkeys(TENANT_WRITES, "tenant.admin"), **dict.fromkeys(WORKSPACE_WRITES, "workspace.admin")}


def write_check(action: str, held: frozenset[str], workspace_id: uuid.UUID | None) -> AuthCheck:
    target = Write(op="update", record=None, workspace_id=workspace_id)
    return AuthCheck("acme", ALICE, action, target, workspace_id=workspace_id, permissions=held)


def test_the_targeted_actions_are_core_actions_and_widenable() -> None:
    """M10 spec §3.1."""
    assert {*TENANT_WRITES, *WORKSPACE_WRITES} == TARGETED_WRITES
    assert set(ACTIONS) >= TARGETED_WRITES and "principals.search" in ACTIONS
    assert {*TARGETED_WRITES, "principals.search", "resource.view_private"} == WIDENABLE


@pytest.mark.parametrize("action", sorted(YESTERDAY))
@pytest.mark.parametrize("preset", [*PRESETS, None])
@pytest.mark.parametrize("scope", ["tenant", "workspace"])
def test_targeted_writes_default_to_yesterdays_decision(action: str, preset: str | None, scope: str) -> None:
    """M10 spec §3.1: the new action answers as the old one did, for every preset, tenant-wide and in a workspace."""
    held = frozenset(PRESETS[preset]) if preset else frozenset()
    if scope == "workspace" and action in TENANT_WRITES:
        assert decide(write_check(action, held, WS)) is False  # tenant-wide only, as `tenant.admin`
        return
    if scope == "tenant" and action in WORKSPACE_WRITES:
        assert decide(write_check(action, held, None)) is False  # a workspace write needs its workspace
        return
    workspace_id = None if action in TENANT_WRITES else WS
    old = AuthCheck("acme", ALICE, YESTERDAY[action], None, workspace_id=workspace_id, permissions=held)
    assert decide(write_check(action, held, workspace_id)) is decide(old)


@pytest.mark.parametrize("preset", [*PRESETS, None])
def test_principals_search_is_an_admin_tenant_wide_or_in_the_workspace(preset: str | None) -> None:
    """M10 spec §3.1."""
    held = frozenset(PRESETS[preset]) if preset else frozenset()
    tenant = AuthCheck("acme", ALICE, "principals.search", None, permissions=held)
    there = AuthCheck("acme", ALICE, "principals.search", None, workspace_id=WS, permissions=held)
    assert decide(tenant) is ("tenant.admin" in held)
    assert decide(there) is ("workspace.admin" in held)


@given(
    action=st.sampled_from(sorted({*ACTIONS, "notes.add"})),
    held=st.frozensets(st.sampled_from([*PERMISSIONS, "booking_type.manage:course"])),
    workspace_id=st.sampled_from([None, WS]),
    answer=st.booleans(),
)
def test_widen_never_narrows_and_reaches_only_the_widenable_actions(
    action: str, held: frozenset[str], workspace_id: uuid.UUID | None, answer: bool
) -> None:
    """M10 spec §3.2: only §3.1's actions, only after a refusal, never narrowing."""
    asked: list[AuthCheck] = []

    def widen(check: AuthCheck) -> bool:
        asked.append(check)
        return answer

    target = Write(op="update", record=None, workspace_id=workspace_id) if action in TARGETED_WRITES else None
    check = AuthCheck("acme", ALICE, action, target, workspace_id=workspace_id, permissions=held)
    core = decide(check)
    widened = decide(replace(check, widen=widen))
    assert widened >= core
    if action not in WIDENABLE or core:
        assert widened is core and asked == []
    else:
        assert widened is answer and len(asked) == 1 and asked[0].action == action


@pytest.mark.parametrize(
    "action",
    ["tenant.admin", "role.write", "role.assign", "booking.view_private", "workspace.view_private", "booking.approve"],
)
def test_these_actions_are_never_widened(action: str) -> None:
    """M10 spec §3.2."""
    check = AuthCheck("acme", ALICE, action, None, workspace_id=WS, widen=lambda c: True)
    assert decide(check) is False


# --- kind-scoped managers (M10 spec §3.6) ---------------------------------------------------------------------------

COURSE = frozenset({"booking_type.manage:course"})


def bt(kind: str, prototype: bool = False, n: int = 10) -> BookingTypeOut:
    """A booking type of `kind` in `WS`."""
    return BookingTypeOut.model_validate(
        {
            "id": uuid.UUID(int=n),
            "workspace_id": WS,
            "name": f"A {kind}",
            "color": "#336699",
            "field_defs": [],
            "blocks": "shared",
            "default_amount": None,
            "on_conflict": "reject",
            "granularity": "any",
            "minute_step": 1,
            "rules": [],
            "approval": "none",
            "privacy": "public",
            "private_label": "",
            "kind": kind,
            "prototype": prototype,
            "description": None,
            "metadata": {},
            "external_id": None,
            "created_at": T,
            "updated_at": T,
        }
    )


def qt(counted: Sequence[BookingTypeOut], prototype: bool = False) -> QuotaOut:
    """A quota in `WS` counting `counted`."""
    return QuotaOut(
        id=uuid.UUID(int=40),
        workspace_id=WS,
        name="Quota",
        booking_type_ids=[t.id for t in counted],
        unit="days",
        per="user",
        period="year",
        year_start_month=1,
        allowance=Decimal(25),
        on_exceed="reject",
        prototype=prototype,
        description=None,
        metadata={},
        external_id=None,
        created_at=T,
        updated_at=T,
    )


def bt_write(op: WriteOp, record: BookingTypeOut | None, changes: Iterable[str] = ()) -> AuthCheck:
    target = Write(op=op, record=record, changes=frozenset(changes), workspace_id=WS)
    return AuthCheck("acme", ALICE, "booking_type.write", target, workspace_id=WS, permissions=COURSE)


def q_write(
    op: WriteOp,
    record: object,
    counted: Sequence[BookingTypeOut],
    changes: Iterable[str] = (),
    *,
    quota: QuotaOut | None = None,
    source: Sequence[BookingTypeOut] = (),
) -> AuthCheck:
    target = Write(
        op=op,
        record=record,
        changes=frozenset(changes),
        workspace_id=WS,
        quota=quota,
        counted=tuple(counted),
        source_counted=tuple(source),
    )
    return AuthCheck("acme", ALICE, "quota.write", target, workspace_id=WS, permissions=COURSE)


def test_kind_scope_on_booking_types() -> None:
    """M10 spec §3.6."""
    course, proto, trip = bt("course"), bt("course", prototype=True), bt("trip")
    assert decide(bt_write("update", course, {"name", "color", "archived", "field_defs"}))
    assert decide(bt_write("update", course))
    for key in ("blocks", "kind", "prototype", "rules", "privacy", "approval", "handover"):
        assert not decide(bt_write("update", course, {key}))
    assert not decide(bt_write("update", trip, {"name"}))
    assert not decide(bt_write("update", proto, {"name"}))
    assert decide(bt_write("copy", proto, {"name"}))
    assert not decide(bt_write("copy", course, {"name"}))
    assert not decide(bt_write("copy", bt("trip", prototype=True), {"name"}))
    assert not decide(bt_write("copy", proto, {"name", "external_id"}))
    assert not decide(bt_write("create", None, {"name"}))
    assert not decide(bt_write("delete", course))


def test_kind_scope_on_quotas() -> None:
    """M10 spec §3.6: a quota's allowance; copies of a prototype quota; never grants, allowance rows or runs."""
    course, proto_type, trip = bt("course"), bt("course", prototype=True, n=11), bt("trip", n=12)
    quota, proto = qt([course]), qt([proto_type], prototype=True)
    assert decide(q_write("update", quota, [course], {"allowance"}))
    assert not decide(q_write("update", quota, [course], {"allowance", "per"}))
    assert not decide(q_write("update", qt([course, trip]), [course, trip], {"allowance"}))
    assert not decide(q_write("update", qt([]), [], {"allowance"}))
    assert not decide(q_write("update", proto, [proto_type], {"allowance"}))
    assert decide(q_write("copy", proto, [course], {"booking_type_id", "allowance"}, source=[proto_type]))
    assert not decide(q_write("copy", proto, [course], {"booking_type_id"}, source=[bt("trip", prototype=True)]))
    assert not decide(q_write("copy", quota, [course], {"booking_type_id"}, source=[course]))
    assert not decide(q_write("copy", proto, [course], {"booking_type_id", "name"}, source=[proto_type]))
    for op, record in (("create", None), ("delete", quota), ("run", quota)):
        assert not decide(q_write(op, record, [course]))  # type: ignore[arg-type]
    assert not decide(q_write("create", None, [course], quota=quota))  # a grant or allowance create
    assert not decide(q_write("update", object(), [course], {"amount"}, quota=quota))  # a grant or allowance update


def test_workspace_admins_do_everything_kind_scoped_managers_do() -> None:
    course = bt("course")
    admin = frozenset({"workspace.admin"})
    for one in (
        bt_write("update", course, {"blocks"}),
        bt_write("create", None),
        bt_write("delete", course),
        q_write("delete", qt([course]), [course]),
    ):
        assert decide(replace(one, permissions=admin))


def test_kind_scoped_permissions_are_held_by_workspace_admins_or_literally() -> None:
    """M10 spec §3.6 with M3 spec §3.3: `workspace.admin` holds every kind-scoped permission."""
    scoped = role("workspace.view", "booking_type.manage:course")

    def write(*held: str) -> bool:
        return decide(check("role.write", *held, workspace_id=None, target=scoped))

    assert write("tenant.admin", "workspace.view", "workspace.admin")
    assert not write("tenant.admin", "workspace.view")
    assert write("tenant.admin", "workspace.view", "booking_type.manage:course")
    assert not write("tenant.admin", "workspace.view", "booking_type.manage:trip")
    given = assignment(scoped, WS)
    assert decide(check("role.assign", "workspace.admin", "workspace.view", target=given))
    assert not decide(check("role.assign", "workspace.view", "booking_type.manage:trip", target=given))

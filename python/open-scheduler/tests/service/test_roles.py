"""Roles and role assignments (M3 spec §3.2, §3.4, §3.6): their reads and writes, the checks they ask, the presets,
and the guard that keeps a tenant's last admin."""

import threading
from collections.abc import Iterable, Iterator
from typing import Any, get_args

import pytest
from pydantic import ValidationError
from sqlalchemy import text

from open_scheduler.errors import Forbidden, NotFound, SchedulerError, ValidationFailed
from open_scheduler.hooks import User
from open_scheduler.permissions import PERMISSIONS, PRESET_NAMES, PRESETS
from open_scheduler.schemas import (
    PresetName,
    Principal,
    RoleAssignmentIn,
    RoleAssignmentOut,
    RoleIn,
    RoleOut,
    RolePatch,
    WorkspaceOut,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database

from .build import issue_codes, problems, workspace
from .test_authorization import ALICE, Recorder, deny
from .test_decide_flows import DecideHooks

ADMIN_PERMISSIONS = [p for p in PERMISSIONS if p not in ("tenant.admin", "booking.view_private")]


@pytest.fixture
def hooks() -> Recorder:
    return Recorder()


@pytest.fixture
def s(db: Database, hooks: Recorder) -> Iterator[SchedulerSession]:
    with Scheduler(db, hooks, load_entry_points=False).session("acme", ALICE) as session:
        yield session


@pytest.fixture
def ws(s: SchedulerSession) -> WorkspaceOut:
    return workspace(s, "Team")


def role(s: SchedulerSession, name: str, *permissions: str, **kw: Any) -> RoleOut:
    return s.roles.create(RoleIn(name=name, permissions=list(permissions), **kw))


def give(
    s: SchedulerSession, given: RoleOut, kind: str, id: str | None = None, ws: WorkspaceOut | None = None
) -> RoleAssignmentOut:
    principal = Principal(kind=kind, id=id)  # pyright: ignore[reportArgumentType]
    return s.role_assignments.create(
        RoleAssignmentIn(role_id=given.id, principal=principal, workspace_id=ws.id if ws else None)
    )


def code_of(error: pytest.ExceptionInfo[SchedulerError]) -> tuple[int, str]:
    return error.value.status, error.value.code


# --- roles ------------------------------------------------------------------------------------------------------------


def test_create_read_list_change_and_delete_a_role(s: SchedulerSession) -> None:
    hr = role(
        s, "HR", "workspace.view", "booking.view_private", description="People", metadata={"a": 1}, external_id="hr"
    )
    assert (hr.name, hr.permissions, hr.preset, hr.description, hr.metadata, hr.external_id) == (
        "HR",
        ["workspace.view", "booking.view_private"],
        None,
        "People",
        {"a": 1},
        "hr",
    )
    assert s.roles.get(hr.id) == hr
    assert [r.id for r in s.roles.list().items] == [hr.id]
    assert [r.id for r in s.roles.list(external_id="hr").items] == [hr.id]
    assert s.roles.list(preset="member").items == []
    changed = s.roles.update(hr.id, RolePatch(name="People", permissions=["workspace.admin", "workspace.view"]))
    assert (changed.name, changed.permissions, changed.description) == (
        "People",
        ["workspace.admin", "workspace.view"],  # in the order sent
        "People",
    )
    s.roles.delete(hr.id)
    with pytest.raises(NotFound):
        s.roles.get(hr.id)


def test_permissions_are_known_and_listed_once(s: SchedulerSession) -> None:
    with pytest.raises(ValidationFailed) as refused:
        role(s, "Odd", "workspace.view", "fly", "workspace.view")
    assert problems(refused.value) == [
        ("value.invalid", ("permissions", 1), {"allowed": list(PERMISSIONS)}),
        ("value.invalid", ("permissions", 2), {"reason": "duplicate"}),
    ]
    viewer = role(s, "Viewer", "workspace.view")
    with pytest.raises(ValidationFailed) as changed:
        s.roles.update(viewer.id, RolePatch(permissions=["admin"]))
    assert issue_codes(changed.value) == [("value.invalid", ("permissions", 0))]
    assert s.roles.list().items == [viewer]


def test_a_role_name_is_unique(s: SchedulerSession) -> None:
    hr = role(s, "HR", "workspace.view")
    with pytest.raises(SchedulerError) as created:
        role(s, "HR")
    assert code_of(created) == (409, "role.name_taken")
    assert created.value.params == {"name": "HR"}
    other = role(s, "Other")
    with pytest.raises(SchedulerError) as renamed:
        s.roles.update(other.id, RolePatch(name="HR"))
    assert code_of(renamed) == (409, "role.name_taken")
    assert s.roles.update(hr.id, RolePatch(name="HR")).name == "HR"  # its own name


def test_presets_create_the_six_roles_once(s: SchedulerSession) -> None:
    made = s.roles.presets()
    assert all(r.created and r.gained == [] for r in made)
    assert [(r.preset, r.name, r.permissions) for r in made] == [
        ("viewer", "Viewer", ["workspace.view"]),
        ("member", "Member", ["workspace.view", "booking.book_own"]),
        ("planner", "Planner", ["workspace.view", "booking.book_own", "booking.book_any"]),
        ("approver", "Approver", ["workspace.view", "booking.book_own", "booking.approve", "booking.handover"]),
        ("admin", "Admin", ADMIN_PERMISSIONS),
        ("owner", "Owner", list(PERMISSIONS)),
    ]
    assert [(r.id, r.created) for r in s.roles.presets()] == [(r.id, False) for r in made]
    planner, member = made[2], made[1]
    s.roles.delete(planner.id)
    s.roles.update(member.id, RolePatch(name="Members"))
    again = s.roles.presets()
    assert [r.preset for r in again] == [r.preset for r in made]
    assert again[2].id != planner.id and (again[2].name, again[2].created) == ("Planner", True)  # made again
    assert again[1].name == "Members"  # left alone
    assert [r.preset for r in s.roles.list(preset="owner").items] == ["owner"]
    assert len(s.roles.list().items) == 6


def test_presets_are_all_or_nothing(s: SchedulerSession) -> None:
    mine = role(s, "Admin", "workspace.view")
    with pytest.raises(SchedulerError) as refused:
        s.roles.presets()
    assert code_of(refused) == (409, "role.name_taken")
    assert refused.value.params == {"name": "Admin"}
    assert s.roles.list().items == [mine]


def test_the_presets_are_named_once_everywhere() -> None:
    assert list(get_args(PresetName)) == list(PRESETS) == list(PRESET_NAMES)
    assert all(set(permissions) <= set(PERMISSIONS) for permissions in PRESETS.values())


def test_clients_cant_set_a_preset() -> None:
    with pytest.raises(ValidationError):
        RoleIn.model_validate({"name": "Fake owner", "permissions": [], "preset": "owner"})
    with pytest.raises(ValidationError):
        RolePatch.model_validate({"preset": "owner"})


def test_role_write_is_asked_with_the_stored_and_the_new_role(s: SchedulerSession, hooks: Recorder) -> None:
    hooks.checks.clear()
    hr = role(s, "HR", "workspace.view")
    [created] = hooks.checks
    assert (created.action, created.target, created.workspace_id) == ("role.write", hr, None)
    hooks.checks.clear()
    changed = s.roles.update(hr.id, RolePatch(permissions=["workspace.view", "workspace.admin"]))
    assert [(c.action, c.target) for c in hooks.checks] == [("role.write", hr), ("role.write", changed)]
    hooks.checks.clear()
    s.roles.delete(hr.id)
    assert [(c.action, c.target) for c in hooks.checks] == [("role.write", changed)]
    hooks.checks.clear()
    s.roles.presets()  # M4 spec §5.2: tenant.admin, once, whatever the presets hold
    assert [(c.action, c.target, c.workspace_id) for c in hooks.checks] == [("tenant.admin", None, None)]
    hooks.checks.clear()
    s.roles.presets()
    assert [(c.action, c.target, c.workspace_id) for c in hooks.checks] == [("tenant.admin", None, None)]
    deny(hooks, "role.write")
    with pytest.raises(Forbidden):
        role(s, "Refused", "workspace.view")
    assert all(r.name != "Refused" for r in s.roles.list().items)


def test_reading_roles_asks_nothing(s: SchedulerSession, hooks: Recorder) -> None:
    hr = role(s, "HR")
    hooks.checks.clear()
    s.roles.get(hr.id)
    s.roles.list()
    assert hooks.checks == []


def test_an_assigned_role_cant_be_deleted(s: SchedulerSession) -> None:
    hr = role(s, "HR", "workspace.view")
    given = give(s, hr, "group", "hr")
    with pytest.raises(SchedulerError) as refused:
        s.roles.delete(hr.id)
    assert code_of(refused) == (409, "role.in_use")
    s.role_assignments.delete(given.id)
    s.roles.delete(hr.id)


# --- assignments ------------------------------------------------------------------------------------------------------


def test_assign_read_list_and_delete(s: SchedulerSession, ws: WorkspaceOut) -> None:
    other = workspace(s, "Other")
    viewer = role(s, "Viewer", "workspace.view")
    bobs = give(s, viewer, "user", "bob", ws)
    staff = give(s, viewer, "group", "staff")
    everyone = give(s, viewer, "everyone", ws=other)
    assert (bobs.role, bobs.role_id, bobs.workspace_id) == (viewer, viewer.id, ws.id)
    assert (bobs.principal.kind, bobs.principal.id) == ("user", "bob")
    assert (everyone.principal.kind, everyone.principal.id) == ("everyone", None)
    assert s.role_assignments.get(staff.id) == staff

    def listed(**filters: Any) -> list[RoleAssignmentOut]:
        return s.role_assignments.list(**filters).items

    assert listed() == [bobs, staff, everyone]
    assert listed(workspace_id=ws.id) == [bobs]
    assert listed(tenant_wide=True) == [staff]
    assert listed(role_id=viewer.id, principal_kind="group") == [staff]
    assert listed(principal_kind="user", principal_id="bob") == [bobs]
    s.role_assignments.delete(bobs.id)
    with pytest.raises(NotFound):
        s.role_assignments.get(bobs.id)


def test_an_assignment_is_made_once_per_role_principal_and_scope(s: SchedulerSession, ws: WorkspaceOut) -> None:
    viewer = role(s, "Viewer", "workspace.view")
    give(s, viewer, "user", "bob", ws)
    give(s, viewer, "everyone")
    for again in (lambda: give(s, viewer, "user", "bob", ws), lambda: give(s, viewer, "everyone")):
        with pytest.raises(SchedulerError) as refused:
            again()
        assert code_of(refused) == (409, "role_assignment.exists")
    give(s, viewer, "user", "bob")  # tenant-wide is another scope
    give(s, viewer, "group", "bob", ws)  # a group is another principal


@pytest.mark.parametrize(
    "principal",
    [{"kind": "user"}, {"kind": "group", "id": ""}, {"kind": "everyone", "id": "x"}, {"kind": "user", "id": "x" * 256}],
)
def test_principals_are_checked(principal: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        RoleAssignmentIn.model_validate({"role_id": "00000000-0000-0000-0000-000000000001", "principal": principal})


def test_an_assignment_names_a_role_and_a_workspace_that_exist(s: SchedulerSession, ws: WorkspaceOut) -> None:
    viewer = role(s, "Viewer", "workspace.view")
    missing = RoleAssignmentIn(role_id=ws.id, principal=Principal(kind="everyone"), workspace_id=viewer.id)
    with pytest.raises(ValidationFailed) as refused:
        s.role_assignments.create(missing)
    assert issue_codes(refused.value) == [
        ("reference.not_found", ("role_id",)),
        ("reference.not_found", ("workspace_id",)),
    ]


def test_role_assign_is_asked_with_the_assignment_and_its_scope(
    s: SchedulerSession, hooks: Recorder, ws: WorkspaceOut
) -> None:
    viewer = role(s, "Viewer", "workspace.view")
    hooks.checks.clear()
    in_ws = give(s, viewer, "user", "bob", ws)
    tenant_wide = give(s, viewer, "user", "bob")
    s.role_assignments.delete(in_ws.id)
    assert [(c.action, c.target, c.workspace_id) for c in hooks.checks] == [
        ("role.assign", in_ws, ws.id),
        ("role.assign", tenant_wide, None),
        ("role.assign", in_ws, ws.id),
    ]
    deny(hooks, "role.assign")
    with pytest.raises(Forbidden):
        give(s, viewer, "group", "staff")
    with pytest.raises(Forbidden):
        s.role_assignments.delete(tenant_wide.id)


def test_reading_assignments_needs_the_scopes_admin(s: SchedulerSession, hooks: Recorder, ws: WorkspaceOut) -> None:
    viewer = role(s, "Viewer", "workspace.view")
    in_ws = give(s, viewer, "user", "bob", ws)
    tenant_wide = give(s, viewer, "user", "bob")
    deny(hooks, "workspace.admin")
    for attempt in (lambda: s.role_assignments.list(workspace_id=ws.id), lambda: s.role_assignments.get(in_ws.id)):
        with pytest.raises(Forbidden):
            attempt()
    assert [r.id for r in s.role_assignments.list().items] == [in_ws.id, tenant_wide.id]  # tenant.admin suffices
    deny(hooks, "tenant.admin")
    for attempt in (
        lambda: s.role_assignments.list(),
        lambda: s.role_assignments.list(tenant_wide=True),
        lambda: s.role_assignments.get(tenant_wide.id),
    ):
        with pytest.raises(Forbidden):
            attempt()
    assert s.role_assignments.get(in_ws.id) == in_ws  # workspace.admin suffices there
    with pytest.raises(ValidationFailed) as both:
        s.role_assignments.list(workspace_id=ws.id, tenant_wide=True)
    assert issue_codes(both.value) == [("value.invalid", ("tenant_wide",))]


def test_deleting_a_workspace_deletes_its_assignments(s: SchedulerSession, ws: WorkspaceOut) -> None:
    viewer = role(s, "Viewer", "workspace.view")
    give(s, viewer, "user", "bob", ws)
    tenant_wide = give(s, viewer, "user", "bob")
    s.workspaces.delete(ws.id)
    assert [a.id for a in s.role_assignments.list().items] == [tenant_wide.id]


# --- the last admin ---------------------------------------------------------------------------------------------------


def test_the_last_tenant_wide_admin_assignment_stays(s: SchedulerSession, ws: WorkspaceOut) -> None:
    owner = next(r for r in s.roles.presets() if r.preset == "owner")
    alices = give(s, owner, "user", "alice")
    bobs = give(s, owner, "user", "bob")
    give(s, owner, "user", "chris", ws)  # in one workspace: not an admin of the tenant
    s.role_assignments.delete(alices.id)
    with pytest.raises(SchedulerError) as refused:
        s.role_assignments.delete(bobs.id)
    assert code_of(refused) == (409, "role_assignment.last_admin")
    assert s.role_assignments.get(bobs.id) == bobs


class Directory(Recorder):
    """Hooks of a host that knows its people and groups. It is never asked while the library has a transaction open."""

    def __init__(self, db: Database) -> None:
        super().__init__()
        self._db = db
        self.people = {"alice", "bob"}
        self.groups: dict[str, set[str]] = {"board": set()}
        self.asked = 0

    def _ask(self) -> None:
        self.asked += 1
        with self._db.session("acme") as s, s.begin():  # a write of the host's own: the library's would block it
            s.execute(text("UPDATE os_role SET description = description"))

    def get_user(self, tenant_id: str, user_id: str) -> User | None:
        self._ask()
        return User(id=user_id) if user_id in self.people else None

    def group_members(self, tenant_id: str, group: str) -> Iterable[str]:
        self._ask()
        return self.groups.get(group, set())

    def all_users(self, tenant_id: str) -> Iterable[str]:
        self._ask()
        return self.people


@pytest.fixture
def directory(db: Database) -> Directory:
    return Directory(db)


@pytest.fixture
def known(db: Database, directory: Directory) -> Iterator[SchedulerSession]:
    """A session whose host knows who its people are and who is in its groups."""
    with Scheduler(db, directory, load_entry_points=False).session("acme", ALICE) as session:
        yield session


def test_an_admin_assignment_that_names_no_one_keeps_nobody_an_admin(
    known: SchedulerSession, directory: Directory
) -> None:
    owner = next(r for r in known.roles.presets() if r.preset == "owner")
    alices = give(known, owner, "user", "alice")
    give(known, owner, "group", "board")
    give(known, owner, "user", "gone")  # disabled, or no member any more
    for attempt in (lambda: known.role_assignments.delete(alices.id), lambda: known.purge_user("alice")):
        with pytest.raises(SchedulerError) as refused:
            attempt()
        assert code_of(refused) == (409, "role_assignment.last_admin")
    assert known.role_assignments.get(alices.id) == alices
    directory.groups["board"] = {"bob"}
    known.role_assignments.delete(alices.id)


def test_a_host_that_only_looks_people_up_may_not_know_an_admin_yet(db: Database) -> None:
    class Seen(Recorder):  # as an engine that knows the people whose tokens it has seen
        def get_user(self, tenant_id: str, user_id: str) -> User | None:
            return ALICE if user_id == "alice" else None

    with Scheduler(db, Seen(), load_entry_points=False).session("acme", ALICE) as s:
        owner = next(r for r in s.roles.presets() if r.preset == "owner")
        alices = give(s, owner, "user", "alice")
        give(s, owner, "user", "bob")
        s.role_assignments.delete(alices.id)


def test_a_host_that_knows_its_groups_but_looks_no_one_up_takes_a_user_for_somebody(db: Database) -> None:
    class Groups(Recorder):
        def group_members(self, tenant_id: str, group: str) -> Iterable[str]:
            return []

        def all_users(self, tenant_id: str) -> Iterable[str]:
            return []

    with Scheduler(db, Groups(), load_entry_points=False).session("acme", ALICE) as s:
        owner = next(r for r in s.roles.presets() if r.preset == "owner")
        alices, bobs = give(s, owner, "user", "alice"), give(s, owner, "user", "bob")
        give(s, owner, "group", "board")
        s.role_assignments.delete(alices.id)
        with pytest.raises(SchedulerError) as refused:
            s.role_assignments.delete(bobs.id)
        assert code_of(refused) == (409, "role_assignment.last_admin")


def test_everyone_counts_as_admins_only_where_there_is_anyone(known: SchedulerSession, directory: Directory) -> None:
    owner = next(r for r in known.roles.presets() if r.preset == "owner")
    alices = give(known, owner, "user", "alice")
    give(known, owner, "everyone")
    directory.people = set()
    with pytest.raises(SchedulerError) as refused:
        known.role_assignments.delete(alices.id)
    assert code_of(refused) == (409, "role_assignment.last_admin")
    directory.people = {"bob"}
    known.role_assignments.delete(alices.id)


def test_a_role_keeps_tenant_admin_while_the_others_that_have_it_name_no_one(
    known: SchedulerSession, directory: Directory
) -> None:
    boss = role(known, "Boss", "tenant.admin", "workspace.view")
    give(known, boss, "user", "alice")
    give(known, role(known, "Deputy", "tenant.admin"), "group", "board")
    with pytest.raises(SchedulerError) as refused:
        known.roles.update(boss.id, RolePatch(permissions=["workspace.view"]))
    assert code_of(refused) == (409, "role_assignment.last_admin")
    directory.groups["board"] = {"bob"}
    assert known.roles.update(boss.id, RolePatch(permissions=["workspace.view"])).permissions == ["workspace.view"]


def test_assignments_that_name_no_one_may_go_and_others_ask_no_host(
    known: SchedulerSession, directory: Directory, ws: WorkspaceOut
) -> None:
    owner = next(r for r in known.roles.presets() if r.preset == "owner")
    give(known, owner, "user", "gone")
    board = give(known, owner, "group", "board")
    known.role_assignments.delete(board.id)  # nobody was an admin through it
    assert directory.asked > 0
    directory.asked = 0
    known.role_assignments.delete(give(known, role(known, "Reader", "workspace.view"), "user", "bob").id)
    known.role_assignments.delete(give(known, owner, "user", "bob", ws).id)
    assert directory.asked == 0


def test_the_last_admin_role_keeps_tenant_admin(s: SchedulerSession) -> None:
    boss = role(s, "Boss", "tenant.admin", "workspace.view")
    give(s, boss, "user", "alice")
    assert s.roles.update(boss.id, RolePatch(permissions=["tenant.admin"])).permissions == ["tenant.admin"]
    with pytest.raises(SchedulerError) as refused:
        s.roles.update(boss.id, RolePatch(permissions=["workspace.view"]))
    assert code_of(refused) == (409, "role_assignment.last_admin")
    deputy = role(s, "Deputy", "tenant.admin")
    give(s, deputy, "group", "board")
    assert s.roles.update(boss.id, RolePatch(permissions=["workspace.view"])).permissions == ["workspace.view"]


def test_no_guard_while_the_tenant_has_no_admin_assignment(s: SchedulerSession, ws: WorkspaceOut) -> None:
    boss = role(s, "Boss", "tenant.admin")
    give(s, boss, "user", "alice", ws)  # only in a workspace
    assert s.roles.update(boss.id, RolePatch(permissions=["workspace.view"])).permissions == ["workspace.view"]
    viewer = role(s, "Viewer", "workspace.view")
    s.role_assignments.delete(give(s, viewer, "everyone").id)


# --- the first owner --------------------------------------------------------------------------------------------------


def owners(s: SchedulerSession) -> list[str | None]:
    owner = s.roles.list(preset="owner").items[0]
    return [a.principal.id for a in s.role_assignments.list(role_id=owner.id, tenant_wide=True).items]


def test_bootstrap_makes_the_first_owner_without_asking_the_hook(
    db: Database, s: SchedulerSession, hooks: Recorder
) -> None:
    hooks.allow = lambda check: False
    scheduler = Scheduler(db, hooks, load_entry_points=False)
    first = scheduler.bootstrap_owner("acme", "alice")
    assert (first.presets_created, first.assigned, first.restored, first.missing) == (tuple(PRESETS), True, (), ())
    made = first.assignment
    assert (made.principal.kind, made.principal.id, made.workspace_id, made.role.preset) == (
        "user",
        "alice",
        None,
        "owner",
    )
    assert hooks.checks == []
    again = scheduler.bootstrap_owner("acme", "alice")
    assert (again.presets_created, again.assigned, again.restored) == ((), False, ())
    assert again.assignment == made
    hooks.allow = lambda check: True
    assert owners(s) == ["alice"]
    assert len(s.roles.list().items) == len(PRESETS)


def test_bootstrap_creates_only_the_missing_presets_and_keeps_other_roles(db: Database, s: SchedulerSession) -> None:
    s.roles.presets()
    s.roles.delete(s.roles.list(preset="planner").items[0].id)
    hr = role(s, "HR", "workspace.view", "booking.view_private")
    give(s, s.roles.list(preset="owner").items[0], "user", "alice")
    done = Scheduler(db, load_entry_points=False).bootstrap_owner("acme", "bob")  # a second owner
    assert (done.presets_created, done.assigned) == (("planner",), True)
    assert s.roles.get(hr.id) == hr
    assert owners(s) == ["alice", "bob"]


def test_bootstrap_gives_the_owner_role_back_tenant_admin_and_nothing_else(db: Database, s: SchedulerSession) -> None:
    """The way back in when no owner is left: the only tenant admin can't sign in any more, and the tenant had taken
    `tenant.admin` and `booking.view_private` from `owner`."""
    owner = {r.preset: r for r in s.roles.presets()}["owner"]
    give(s, role(s, "Keeper", "tenant.admin"), "user", "gone")
    trimmed = [p for p in PERMISSIONS if p not in ("tenant.admin", "booking.view_private")]
    s.roles.update(owner.id, RolePatch(permissions=trimmed))
    done = Scheduler(db, load_entry_points=False).bootstrap_owner("acme", "alice")
    assert (done.presets_created, done.assigned, done.restored) == ((), True, ("tenant.admin",))
    assert done.missing == ("booking.view_private",)  # what the tenant chose, kept
    assert sorted(done.assignment.role.permissions) == sorted([*trimmed, "tenant.admin"])
    assert s.roles.get(owner.id).permissions == done.assignment.role.permissions
    again = Scheduler(db, load_entry_points=False).bootstrap_owner("acme", "alice")
    assert (again.assigned, again.restored) == (False, ())


def test_bootstrap_can_give_the_owner_role_back_every_permission(db: Database) -> None:
    """An owner who takes a permission off the owner role can't put it back: `role.write` needs every permission of
    the role as it would be saved. Bootstrap says what the role lacks, and with `reset_role` gives it all back."""
    scheduler = Scheduler(db, DecideHooks(), load_entry_points=False)
    scheduler.bootstrap_owner("acme", "alice")
    with scheduler.session("acme", ALICE) as s:
        owner = s.roles.list(preset="owner").items[0]
        s.roles.update(owner.id, RolePatch(permissions=[p for p in PERMISSIONS if p != "workspace.admin"]))
        with pytest.raises(Forbidden):
            s.roles.update(owner.id, RolePatch(permissions=list(PERMISSIONS)))
    kept = scheduler.bootstrap_owner("acme", "alice")
    assert (kept.assigned, kept.restored, kept.missing) == (False, (), ("workspace.admin",))
    reset = scheduler.bootstrap_owner("acme", "alice", reset_role=True)
    assert (reset.assigned, reset.restored, reset.missing) == (False, ("workspace.admin",), ())
    with scheduler.session("acme", ALICE) as s:
        assert sorted(s.roles.get(owner.id).permissions) == sorted(PERMISSIONS)
        s.roles.update(owner.id, RolePatch(description="Everything"))  # she may write it again


def test_bootstrap_changes_nothing_when_a_missing_presets_name_is_taken(db: Database, s: SchedulerSession) -> None:
    taken = role(s, "Owner", "workspace.view")
    with pytest.raises(SchedulerError) as error:
        Scheduler(db, load_entry_points=False).bootstrap_owner("acme", "alice")
    assert (code_of(error), error.value.params) == ((409, "role.name_taken"), {"name": "Owner"})
    assert s.roles.list().items == [taken]
    assert s.role_assignments.list().items == []


@pytest.mark.parametrize(("tenant", "user"), [("", "alice"), ("x" * 65, "alice"), ("acme", ""), ("acme", "x" * 256)])
def test_bootstrap_checks_the_tenant_and_the_user(db: Database, tenant: str, user: str) -> None:
    with pytest.raises(ValueError):  # pydantic's ValidationError is one
        Scheduler(db, load_entry_points=False).bootstrap_owner(tenant, user)


def test_owners_bootstrapped_at_once_in_a_new_tenant_take_turns(db: Database) -> None:
    """Two processes bootstrapping owners of a tenant that has no roles yet (an app's first-run setup, retried while
    the first try runs) both succeed, with one set of presets: on PostgreSQL there's no role row to lock yet, so the
    role writes take a lock of the tenant's own first (found by the M7 part C setup test)."""
    for round_ in range(3):
        tenant = f"fresh-{round_}"
        barrier = threading.Barrier(4)
        failures: list[BaseException] = []

        def bootstrap(
            user: str,
            tenant: str = tenant,
            barrier: threading.Barrier = barrier,
            failures: list[BaseException] = failures,
        ) -> None:
            scheduler = Scheduler(db, load_entry_points=False)
            barrier.wait()
            try:
                scheduler.bootstrap_owner(tenant, user)
            except BaseException as error:
                failures.append(error)

        threads = [threading.Thread(target=bootstrap, args=(f"user-{n}",)) for n in range(4)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        assert failures == []
        with Scheduler(db, load_entry_points=False).session(tenant, User(id="user-0")) as s:
            presets = [role.preset for role in s.roles.list().items if role.preset is not None]
            assert sorted(map(str, presets)) == sorted(PRESETS)

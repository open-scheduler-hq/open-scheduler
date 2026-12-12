"""Who holds a permission in a workspace (M7 spec §2.4): users named in role assignments of roles holding it,
tenant-wide or in the workspace; the members of named groups and everyone, through the host's `UserDirectory`; and
whom the host's `PermissionHolders` adds. Library ids never; another tenant's assignments never."""

import uuid
from collections.abc import Iterable, Iterator
from typing import Literal

import pytest
from starlette.requests import Request

from open_scheduler.hooks import AuthCheck, User
from open_scheduler.permissions import decide
from open_scheduler.schemas import Principal, RoleAssignmentIn, RoleIn, RoleOut, WorkspaceOut
from open_scheduler.service import Principals, Scheduler, SchedulerSession
from open_scheduler.storage import Database

from .build import workspace

APPROVE = "booking.approve"


class Host:
    """`decide()` as the rule; a directory of groups and everyone; extra holders per permission."""

    def __init__(self) -> None:
        self.groups: dict[str, list[str]] = {}
        self.everyone: list[str] = []
        self.extra: dict[str, list[str]] = {}
        self.asked: list[tuple[str, uuid.UUID, str]] = []

    def get_tenant_id(self, request: Request) -> str:
        return "acme"

    def get_current_user(self, request: Request) -> User | None:
        return None

    def authorize(self, check: AuthCheck) -> bool:
        return decide(check)


class Directory(Host):
    def group_members(self, tenant_id: str, group: str) -> Iterable[str]:
        return self.groups.get(group, [])

    def all_users(self, tenant_id: str) -> Iterable[str]:
        return self.everyone


class Granting(Host):
    def permission_holders(self, tenant_id: str, workspace_id: uuid.UUID, permission: str) -> Iterable[str]:
        self.asked.append((tenant_id, workspace_id, permission))
        return self.extra.get(permission, [])


@pytest.fixture
def setup(db: Database) -> Iterator[SchedulerSession]:
    with Scheduler(db, load_entry_points=False).session("acme", User(id="setup")) as session:
        yield session


def role(s: SchedulerSession, name: str, *permissions: str) -> RoleOut:
    return s.roles.create(RoleIn(name=name, permissions=list(permissions)))


def give(
    s: SchedulerSession,
    given: RoleOut,
    kind: Literal["user", "group", "everyone"],
    id: str,
    ws: WorkspaceOut | None = None,
) -> None:
    principal = Principal(kind=kind, id=None if kind == "everyone" else id)
    workspace_id = ws.id if ws else None
    s.role_assignments.create(RoleAssignmentIn(role_id=given.id, principal=principal, workspace_id=workspace_id))


def test_users_named_tenant_wide_or_in_the_workspace_hold_it(db: Database, setup: SchedulerSession) -> None:
    ws, other = workspace(setup, "Team"), workspace(setup, "Other")
    approvers = role(setup, "Approvers", "workspace.view", APPROVE)
    viewers = role(setup, "Viewers", "workspace.view")
    give(setup, approvers, "user", "ann")  # tenant-wide
    give(setup, approvers, "user", "ben", ws)
    give(setup, approvers, "user", "cid", other)  # another workspace
    give(setup, viewers, "user", "dot", ws)  # without the permission
    give(setup, approvers, "group", "leads", ws)  # no directory: no one
    give(setup, approvers, "everyone", "", ws)
    scheduler = Scheduler(db, Host(), load_entry_points=False)
    assert scheduler.holders("acme", ws.id, APPROVE) == {"ann", "ben"}
    assert scheduler.holders("acme", other.id, APPROVE) == {"ann", "cid"}
    assert scheduler.holders("acme", ws.id, "booking.view_private") == set()


def test_a_directory_adds_the_members_of_groups_and_everyone(db: Database, setup: SchedulerSession) -> None:
    ws, other = workspace(setup, "Team"), workspace(setup, "Other")
    approvers = role(setup, "Approvers", "workspace.view", APPROVE)
    give(setup, approvers, "group", "leads", ws)
    give(setup, approvers, "group", "outsiders", other)
    give(setup, approvers, "everyone", "", other)
    host = Directory()
    host.groups = {"leads": ["lea", "open-scheduler", "plugin:x"], "outsiders": ["out"]}
    host.everyone = ["lea", "zoe"]
    scheduler = Scheduler(db, host, load_entry_points=False)
    assert scheduler.holders("acme", ws.id, APPROVE) == {"lea"}
    assert scheduler.holders("acme", other.id, APPROVE) == {"out", "lea", "zoe"}


def test_the_host_adds_holders_of_its_own(db: Database, setup: SchedulerSession) -> None:
    ws = workspace(setup, "Team")
    host = Granting()
    host.extra = {APPROVE: ["max", "plugin:y"]}
    scheduler = Scheduler(db, host, load_entry_points=False)
    assert scheduler.holders("acme", ws.id, APPROVE) == {"max"}
    assert host.asked == [("acme", ws.id, APPROVE)]


def test_another_tenants_assignments_count_not(db: Database, setup: SchedulerSession) -> None:
    ws = workspace(setup, "Team")
    with Scheduler(db, load_entry_points=False).session("other", User(id="setup")) as there:
        their_ws = workspace(there, "Theirs")
        give(there, role(there, "Approvers", "workspace.view", APPROVE), "user", "spy")
    scheduler = Scheduler(db, Host(), load_entry_points=False)
    assert scheduler.holders("acme", ws.id, APPROVE) == set()
    assert scheduler.holders("acme", their_ws.id, APPROVE) == set()
    assert scheduler.holders("other", their_ws.id, APPROVE) == {"spy"}


# --- principals -------------------------------------------------------------------------------------------------------


def test_principals_without_a_workspace_are_the_tenant_wide_ones(db: Database, setup: SchedulerSession) -> None:
    ws = workspace(setup, "Team")
    admins = role(setup, "Admins", "tenant.admin")
    viewers = role(setup, "Viewers", "workspace.view")
    give(setup, admins, "user", "ann")
    give(setup, admins, "group", "leads")
    give(setup, admins, "user", "ben", ws)  # in a workspace: not tenant-wide
    give(setup, viewers, "user", "cid")  # without the permission
    found = Scheduler(db, Host(), load_entry_points=False).principals("acme", "tenant.admin")
    assert found == Principals(users=frozenset({"ann"}), groups=frozenset({"leads"}), everyone=False)


def test_principals_of_a_workspace_add_its_own(db: Database, setup: SchedulerSession) -> None:
    ws, other = workspace(setup, "Team"), workspace(setup, "Other")
    approvers = role(setup, "Approvers", "workspace.view", APPROVE)
    give(setup, approvers, "user", "ann")
    give(setup, approvers, "user", "ben", ws)
    give(setup, approvers, "group", "outsiders", other)
    give(setup, approvers, "everyone", "", ws)
    scheduler = Scheduler(db, Host(), load_entry_points=False)
    assert scheduler.principals("acme", APPROVE, workspace_id=ws.id) == Principals(
        users=frozenset({"ann", "ben"}), groups=frozenset(), everyone=True
    )
    assert scheduler.principals("acme", APPROVE) == Principals(
        users=frozenset({"ann"}), groups=frozenset(), everyone=False
    )


def test_principals_name_no_library_id_and_no_other_tenants(db: Database, setup: SchedulerSession) -> None:
    admins = role(setup, "Admins", "tenant.admin")
    give(setup, admins, "user", "open-scheduler")
    give(setup, admins, "user", "plugin:x")
    give(setup, admins, "user", "ann")
    with Scheduler(db, load_entry_points=False).session("other", User(id="setup")) as there:
        give(there, role(there, "Admins", "tenant.admin"), "user", "spy")
    scheduler = Scheduler(db, Host(), load_entry_points=False)
    assert scheduler.principals("acme", "tenant.admin").users == frozenset({"ann"})
    assert scheduler.principals("other", "tenant.admin").users == frozenset({"spy"})

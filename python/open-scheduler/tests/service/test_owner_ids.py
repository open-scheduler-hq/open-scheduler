"""`Scheduler.owner_ids`: who the tenant's owners are, for a host deciding who may delete it (M10 spec §3.14): users
given the preset `owner` role tenant-wide, directly."""

from open_scheduler.hooks import User
from open_scheduler.schemas import Principal, RoleAssignmentIn, WorkspaceIn
from open_scheduler.service import Scheduler
from open_scheduler.storage import Database


def test_owners_are_users_given_the_owner_role_tenant_wide(db: Database) -> None:
    scheduler = Scheduler(db, load_entry_points=False)
    scheduler.bootstrap_owner("acme", "alice")
    scheduler.bootstrap_owner("globex", "bob")
    with scheduler.session("acme", User(id="alice")) as s:
        owner = next(r for r in s.roles.list().items if r.preset == "owner")
        ws = s.workspaces.create(WorkspaceIn(name="Team"))
        for principal, workspace in (
            (Principal(kind="user", id="carol"), None),
            (Principal(kind="group", id="admins"), None),
            (Principal(kind="user", id="dave"), ws.id),
        ):
            s.role_assignments.create(RoleAssignmentIn(role_id=owner.id, principal=principal, workspace_id=workspace))
    assert scheduler.owner_ids("acme") == {"alice", "carol"}
    assert scheduler.owner_ids("globex") == {"bob"}
    assert scheduler.owner_ids("initech") == set()

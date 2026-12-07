"""Giving only what one holds (M7 spec §6.4; part D plan, decision 16): a group's grant is every role assignment
naming it, each asked `role.assign`; an invitation's roles are checked by dry runs, which leave nothing."""

import uuid

import pytest

from open_scheduler.errors import Forbidden
from open_scheduler.hooks import User
from open_scheduler.schemas import Principal, RoleAssignmentIn, RoleIn
from open_scheduler.service import Scheduler
from open_scheduler.storage import Database
from open_scheduler_app.giving import RoleGrant, check_groups, check_roles, group_assignments, library_user
from open_scheduler_app.hooks import AppHooks
from open_scheduler_app.storage import MembershipRow, writing
from open_scheduler_app.web import Caller

from .conftest import FakeClock
from .helpers import make_organization, make_user


@pytest.fixture
def scheduler(database: Database) -> Scheduler:
    return Scheduler(database, AppHooks(database), load_entry_points=False)


def test_the_library_user_of_a_caller() -> None:
    user_id = uuid.uuid4()
    caller = Caller(user_id=user_id, display_name="Alice", groups=("g1",))
    assert library_user(caller) == User(id=str(user_id), display_name="Alice", groups=("g1",))


def test_a_groups_grant_and_who_may_give_it(database: Database, clock: FakeClock, scheduler: Scheduler) -> None:
    alice = make_user(database, clock, "alice@x.example")
    bob = make_user(database, clock, "bob@x.example")
    acme = make_organization(database, clock, "Acme", alice).id
    with writing(database) as s:
        s.add(MembershipRow(organization_id=acme, user_id=bob.id, joined_at=clock.now()))
    scheduler.bootstrap_owner(str(acme), str(alice.id))
    tenant = str(acme)
    lab, empty = uuid.uuid4(), uuid.uuid4()
    with scheduler.session(tenant, User(id=str(alice.id))) as ss:
        admin = ss.roles.create(RoleIn(name="Acme admin", permissions=["tenant.admin", "workspace.view"]))  # type: ignore[arg-type]
        ss.role_assignments.create(RoleAssignmentIn(role_id=admin.id, principal=Principal(kind="user", id=str(bob.id))))  # type: ignore[arg-type]
        for number in range(101):
            role = ss.roles.create(RoleIn(name=f"Viewer {number}", permissions=["workspace.view"]))  # type: ignore[arg-type]
            ss.role_assignments.create(
                RoleAssignmentIn(role_id=role.id, principal=Principal(kind="group", id=str(lab)))
            )  # type: ignore[arg-type]
        assert len(group_assignments(ss, lab)) == 101
        assert group_assignments(ss, empty) == []
        check_groups(ss, [lab, empty])
    with scheduler.session(tenant, User(id=str(bob.id))) as ss:
        check_groups(ss, [lab])  # he holds workspace.view
    with scheduler.session(tenant, User(id=str(alice.id))) as ss:
        private = ss.roles.create(RoleIn(name="Private data", permissions=["workspace.view", "booking.view_private"]))  # type: ignore[arg-type]
        ss.role_assignments.create(RoleAssignmentIn(role_id=private.id, principal=Principal(kind="group", id=str(lab))))  # type: ignore[arg-type]
    with scheduler.session(tenant, User(id=str(bob.id))) as ss, pytest.raises(Forbidden):
        check_groups(ss, [lab])  # its 102nd assignment


def test_roles_are_checked_by_dry_runs(database: Database, clock: FakeClock, scheduler: Scheduler) -> None:
    alice = make_user(database, clock, "alice@x.example")
    bob = make_user(database, clock, "bob@x.example")
    acme = make_organization(database, clock, "Acme", alice).id
    scheduler.bootstrap_owner(str(acme), str(alice.id))
    tenant = str(acme)
    with scheduler.session(tenant, User(id=str(alice.id))) as ss:
        admin = ss.roles.create(RoleIn(name="Acme admin", permissions=["tenant.admin", "workspace.view"]))  # type: ignore[arg-type]
        private = ss.roles.create(RoleIn(name="Private data", permissions=["workspace.view", "booking.view_private"]))  # type: ignore[arg-type]
        ss.role_assignments.create(RoleAssignmentIn(role_id=admin.id, principal=Principal(kind="user", id=str(bob.id))))  # type: ignore[arg-type]
        before = len(ss.role_assignments.list(limit=500).items)
        check_roles(ss, [RoleGrant(private.id), RoleGrant(admin.id)], placeholder=f"invitation-{uuid.uuid4()}")
        assert len(ss.role_assignments.list(limit=500).items) == before  # nothing stays
    with scheduler.session(tenant, User(id=str(bob.id))) as ss:
        check_roles(ss, [RoleGrant(admin.id)], placeholder="invitation-x")
        with pytest.raises(Forbidden):
            check_roles(ss, [RoleGrant(admin.id), RoleGrant(private.id)], placeholder="invitation-x")

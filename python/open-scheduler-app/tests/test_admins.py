"""Who counts as an organization's admin (part D plan, decision 17): the active members the library's admin
principals name, counted again inside the app's write, which locks the organization."""

import uuid

import pytest
from sqlalchemy import update

from open_scheduler.hooks import User
from open_scheduler.schemas import Principal, RoleAssignmentIn, RoleIn
from open_scheduler.service import Principals, Scheduler
from open_scheduler.storage import Database
from open_scheduler_app.admins import admin_people, admin_principals, is_admin, keep_an_admin, lock_organization
from open_scheduler_app.errors import AppError
from open_scheduler_app.hooks import AppHooks
from open_scheduler_app.storage import GroupMemberRow, GroupRow, MembershipRow, UserRow, reading, writing

from .conftest import FakeClock
from .helpers import make_organization, make_user

NOBODY = Principals(frozenset(), frozenset(), everyone=False)


@pytest.fixture
def scheduler(database: Database) -> Scheduler:
    return Scheduler(database, AppHooks(database), load_entry_points=False)


def test_the_people_the_principals_name(database: Database, clock: FakeClock) -> None:
    alice = make_user(database, clock, "alice@x.example")
    bob = make_user(database, clock, "bob@x.example")
    carol = make_user(database, clock, "carol@x.example")
    outsider = make_user(database, clock, "dave@x.example")
    acme = make_organization(database, clock, "Acme", alice).id
    globex = make_organization(database, clock, "Globex", outsider).id
    lab, theirs = uuid.uuid4(), uuid.uuid4()
    with writing(database) as s:
        for user in (bob, carol):
            s.add(MembershipRow(organization_id=acme, user_id=user.id, joined_at=clock.now()))
        s.add(GroupRow(id=lab, organization_id=acme, name="Lab", created_at=clock.now()))
        s.add(GroupRow(id=theirs, organization_id=globex, name="Theirs", created_at=clock.now()))
        s.flush()
        s.add_all([GroupMemberRow(group_id=lab, user_id=bob.id), GroupMemberRow(group_id=lab, user_id=outsider.id)])
        s.add(GroupMemberRow(group_id=theirs, user_id=carol.id))
    with reading(database) as s:
        assert admin_people(s, acme, NOBODY) == set()
        users = Principals(frozenset({str(alice.id), str(outsider.id), "not-a-uuid"}), frozenset(), everyone=False)
        assert admin_people(s, acme, users) == {alice.id}
        groups = Principals(frozenset(), frozenset({str(lab), str(theirs), "x"}), everyone=False)
        assert admin_people(s, acme, groups) == {bob.id}
        assert admin_people(s, acme, Principals(frozenset(), frozenset(), everyone=True)) == {
            alice.id,
            bob.id,
            carol.id,
        }
    with writing(database) as s:
        s.execute(update(UserRow).where(UserRow.id == bob.id).values(disabled_at=clock.now()))
    with reading(database) as s:
        assert admin_people(s, acme, groups) == set()


def test_keeping_an_admin(database: Database, clock: FakeClock) -> None:
    alice = make_user(database, clock, "alice@x.example")
    acme = make_organization(database, clock, "Acme", alice).id
    principals = Principals(frozenset({str(alice.id)}), frozenset(), everyone=False)
    with pytest.raises(AppError) as error, writing(database) as s:
        lock_organization(s, acme)
        before = admin_people(s, acme, principals)
        membership = s.get(MembershipRow, (acme, alice.id))
        s.delete(membership)
        keep_an_admin(s, acme, principals, before)
    assert (error.value.status, error.value.code) == (409, "member.last_admin")
    with reading(database) as s:
        assert s.get(MembershipRow, (acme, alice.id)) is not None  # rolled back
    with writing(database) as s:
        keep_an_admin(s, acme, NOBODY, set())  # nobody before: nothing to keep
    with pytest.raises(AppError) as error, writing(database) as s:
        lock_organization(s, uuid.uuid4())
    assert (error.value.status, error.value.code) == (404, "organization.not_found")


def test_is_admin_asks_the_library(database: Database, clock: FakeClock, scheduler: Scheduler) -> None:
    alice = make_user(database, clock, "alice@x.example")
    bob = make_user(database, clock, "bob@x.example")
    acme = make_organization(database, clock, "Acme", alice).id
    with writing(database) as s:
        s.add(MembershipRow(organization_id=acme, user_id=bob.id, joined_at=clock.now()))
    assert not is_admin(scheduler, database, acme, alice.id)
    scheduler.bootstrap_owner(str(acme), str(alice.id))
    assert is_admin(scheduler, database, acme, alice.id) and not is_admin(scheduler, database, acme, bob.id)
    assert admin_principals(scheduler, acme).users == frozenset({str(alice.id)})
    with scheduler.session(str(acme), User(id=str(alice.id))) as ss:
        viewer = ss.roles.create(RoleIn(name="Reader", permissions=["workspace.view"]))  # type: ignore[arg-type]
        ss.role_assignments.create(
            RoleAssignmentIn(role_id=viewer.id, principal=Principal(kind="user", id=str(bob.id)))
        )  # type: ignore[arg-type]
    assert not is_admin(scheduler, database, acme, bob.id)

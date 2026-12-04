"""Role writes racing (M3 spec §3.4): the last-admin guard locks the role rows, then every tenant-wide assignment of a
role with `tenant.admin`, so two writes that would each leave one admin can't together leave none.

On SQLite these pass by construction, because one write transaction runs at a time; PostgreSQL is where the locks
are tested.
"""

from collections.abc import Iterator

import pytest
from sqlalchemy import select

from open_scheduler.schemas import Principal, RoleAssignmentIn, RoleIn, RolePatch
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database
from open_scheduler.storage.models import Event

from ..plugins.notes import NOTES
from .conftest import ALICE
from .test_concurrency import race


@pytest.fixture
def scheduler(db: Database) -> Scheduler:
    return Scheduler(db, load_entry_points=False)


@pytest.fixture
def s(scheduler: Scheduler) -> Iterator[SchedulerSession]:
    with scheduler.session("acme", ALICE) as session:
        yield session


def test_two_deletes_of_the_last_two_admin_assignments_leave_one(scheduler: Scheduler, s: SchedulerSession) -> None:
    owner = next(r for r in s.roles.presets() if r.preset == "owner")
    given = [
        s.role_assignments.create(RoleAssignmentIn(role_id=owner.id, principal=Principal(kind="user", id=user)))
        for user in ("alice", "bob")
    ]
    results = race(scheduler, [lambda other, a=a: other.role_assignments.delete(a.id) for a in given])
    assert results == ["LastAdmin", "ok"]
    assert len(s.role_assignments.list(tenant_wide=True).items) == 1


def test_an_assignment_delete_and_a_role_change_leave_an_admin(scheduler: Scheduler, s: SchedulerSession) -> None:
    owner = next(r for r in s.roles.presets() if r.preset == "owner")
    boss = s.roles.create(RoleIn(name="Boss", permissions=["tenant.admin"]))
    alices = s.role_assignments.create(RoleAssignmentIn(role_id=owner.id, principal=Principal(kind="user", id="alice")))
    s.role_assignments.create(RoleAssignmentIn(role_id=boss.id, principal=Principal(kind="user", id="bob")))
    results = race(
        scheduler,
        [
            lambda other: other.role_assignments.delete(alices.id),
            lambda other: other.roles.update(boss.id, RolePatch(permissions=["workspace.view"])),
        ],
    )
    assert results == ["LastAdmin", "ok"]


def test_two_catch_ups_at_once_add_each_permission_once(scheduler: Scheduler, s: SchedulerSession) -> None:
    """M4 spec §5.2: a catch-up locks the roles, so the second waits for the first and then gains nothing."""
    s.roles.presets()
    with_notes = Scheduler(scheduler.db, plugins=[NOTES], load_entry_points=False)
    assert race(with_notes, [lambda other: other.roles.presets()] * 2) == ["ok", "ok"]
    held = [r.permissions.count("notes.add") for r in s.roles.list().items]
    assert sorted(held) == [0, 1, 1, 1, 1, 1]  # all but viewer, once each
    with scheduler.db.session("acme") as session:
        updated = session.scalars(select(Event.subject_id).where(Event.type == "role.updated")).all()
    assert len(updated) == len(set(updated)) == 5

"""Purging a user (M7 spec §3.6): their role assignments, their place in notices, and what plugins keep of them (the
`ics` plugin's feeds) go; bookings, the event log, quotas and resources stay. `Scheduler.purge_user` acts as the
library; `SchedulerSession.purge_user` as the caller, who must be allowed to unassign each assignment. It refuses the
last admin, and it is all or nothing."""

import threading
import uuid
from collections.abc import Iterator
from dataclasses import dataclass, field
from datetime import UTC, datetime

import pytest
from sqlalchemy import func, insert, select, update
from sqlalchemy.exc import OperationalError

from open_scheduler.data_out.ics_feeds import IcsFeed, IcsSecret
from open_scheduler.engine.fields import PURGED_PRINCIPAL, FieldDef, FieldType
from open_scheduler.engine.rules import AllowedUsersRule, allowed_users_refusal
from open_scheduler.errors import Forbidden, LastAdmin, ValidationFailed
from open_scheduler.hooks import SYSTEM_USER_ID, User
from open_scheduler.ids import uuid7
from open_scheduler.plugins import PurgeContext, hookimpl
from open_scheduler.schemas import Principal, PurgeReport, RoleAssignmentIn, RoleIn, RoleOut, WorkspaceOut
from open_scheduler.service import Scheduler, SchedulerSession, purge
from open_scheduler.storage import Database, OSSession
from open_scheduler.storage.models import Event, Notice, NoticeRecipient, Resource, Role, RoleAssignment

from . import notice_build as nb
from .build import resource, resource_type, workspace

NOW = datetime(2026, 12, 7, tzinfo=UTC)
TENANT = nb.TENANT


@dataclass
class Tenant:
    ws: WorkspaceOut
    presets: dict[str, RoleOut]
    notices: dict[str, uuid.UUID] = field(default_factory=lambda: {})


def scheduler(db: Database, *plugins: object) -> Scheduler:
    return Scheduler(db, nb.Host(), plugins=plugins, load_entry_points=False, clock=lambda: NOW)


@pytest.fixture
def setup(db: Database) -> Iterator[SchedulerSession]:
    with Scheduler(db, load_entry_points=False).session(TENANT, User(id="setup")) as s:
        yield s


def assign(s: SchedulerSession, role: RoleOut, kind: str, id: str | None, ws: WorkspaceOut | None = None) -> uuid.UUID:
    principal = Principal(kind=kind, id=id)  # pyright: ignore[reportArgumentType]
    made = s.role_assignments.create(
        RoleAssignmentIn(role_id=role.id, principal=principal, workspace_id=ws.id if ws else None)
    )
    return made.id


def notice(db: Database, users: tuple[str, ...], tenant: str = TENANT) -> uuid.UUID:
    with db.session(tenant) as s:
        made = Notice(
            id=uuid7(), tenant_id=tenant, kind="booking.changed", workspace_id=None, subject_kind="booking",
            subject_id=uuid7(), event_id=uuid7(), event_seq=1, write_id=None, actor="alice", comment=None, values={},
            created_at=NOW, updated_at=NOW,
        )  # fmt: skip
        s.add(made)
        s.flush()
        for user in users:
            s.add(NoticeRecipient(tenant_id=tenant, notice_id=made.id, user_id=user, created_at=NOW, updated_at=NOW))
        s.commit()
        return made.id


def feed(db: Database, owner: str, tenant: str = TENANT) -> uuid.UUID:
    with db.session(tenant) as s:
        row = IcsFeed(
            id=uuid7(), tenant_id=tenant, owner=owner, name=f"{owner}'s", workspace_ids=[], mine=True, resource_ids=[],
            booking_type_ids=[], statuses=[], details=False, include_private=False, locale="en",
            last_fetched_at=None, created_at=NOW, updated_at=NOW,
        )  # fmt: skip
        s.add(row)
        s.flush()
        s.add(IcsSecret(hash=uuid7().hex + uuid7().hex, tenant_id=tenant, feed_id=row.id, owner=owner))
        s.commit()
        return row.id


@pytest.fixture
def tenant(db: Database, setup: SchedulerSession) -> Tenant:
    """Alice owns the tenant. Bob is a viewer tenant-wide and a member of Team; the group staff views tenant-wide.
    Bob has a notice of his own and one shared with Chris; one notice has no recipient; Bob and Chris have a feed."""
    presets = {str(r.preset): setup.roles.get(r.id) for r in setup.roles.presets()}
    ws = workspace(setup, "Team")
    assign(setup, presets["owner"], "user", "alice")
    assign(setup, presets["viewer"], "user", "bob")
    assign(setup, presets["member"], "user", "bob", ws)
    assign(setup, presets["viewer"], "group", "staff")
    made = Tenant(ws, presets)
    made.notices = {
        "bob": notice(db, ("bob",)),
        "shared": notice(db, ("bob", "chris")),
        "nobody": notice(db, ()),
    }
    return made


def assignments(db: Database, tenant: str = TENANT) -> list[tuple[str, str | None]]:
    with db.session(tenant) as s:
        rows = s.scalars(select(RoleAssignment).order_by(RoleAssignment.id))
        return [(r.principal_kind, r.principal_id) for r in rows]


def recipients(db: Database, tenant: str = TENANT) -> dict[uuid.UUID, set[str]]:
    with db.session(tenant) as s:
        found: dict[uuid.UUID, set[str]] = {n: set() for n in s.scalars(select(Notice.id))}
        for row in s.scalars(select(NoticeRecipient)):
            found[row.notice_id].add(row.user_id)
        return found


def feeds(db: Database, tenant: str = TENANT) -> list[str]:
    with db.session(tenant) as s:
        return sorted(s.scalars(select(IcsFeed.owner)))


def secrets(db: Database) -> list[str]:
    with db.system_session() as s:
        return sorted(s.scalars(select(IcsSecret.owner)))


def test_the_library_purges_assignments_notices_and_feeds(db: Database, tenant: Tenant) -> None:
    feed(db, "bob")
    feed(db, "chris")
    report = scheduler(db).purge_user(TENANT, "bob")
    assert report == PurgeReport(user_id="bob", role_assignments=2, notices=2, plugins={"ics": 1})
    assert assignments(db) == [("user", "alice"), ("group", "staff")]
    assert recipients(db) == {tenant.notices["shared"]: {"chris"}, tenant.notices["nobody"]: set()}
    assert feeds(db) == ["chris"] and secrets(db) == ["chris"]
    with db.session(TENANT) as s:
        deleted = s.scalars(select(Event).where(Event.type == "role_assignment.deleted")).all()
        assert [e.actor for e in deleted] == [SYSTEM_USER_ID, SYSTEM_USER_ID]


def test_a_switched_off_plugin_that_purges_is_reported_as_skipped(db: Database, tenant: Tenant) -> None:
    """With `ics` disabled, its feeds stay: the report says so rather than nothing (an erasure request must know)."""
    feed(db, "bob")
    off = Scheduler(db, nb.Host(), disabled_plugins=["ics"], load_entry_points=False, clock=lambda: NOW)
    report = off.purge_user(TENANT, "bob")
    assert (report.plugins, report.skipped) == ({}, ["ics"])
    assert feeds(db) == ["bob"]
    assert scheduler(db).purge_user(TENANT, "bob").skipped == []


def test_purging_twice_reports_nothing_the_second_time(db: Database, tenant: Tenant) -> None:
    feed(db, "bob")
    scheduler(db).purge_user(TENANT, "bob")
    again = scheduler(db).purge_user(TENANT, "bob")
    assert again == PurgeReport(user_id="bob", role_assignments=0, notices=0, plugins={"ics": 0})


def test_another_tenants_user_of_the_same_id_is_untouched(db: Database, tenant: Tenant) -> None:
    with Scheduler(db, load_entry_points=False).session("globex", User(id="setup")) as other:
        presets = {str(r.preset): other.roles.get(r.id) for r in other.roles.presets()}
        assign(other, presets["owner"], "user", "zed")
        assign(other, presets["viewer"], "user", "bob")
    theirs = notice(db, ("bob",), tenant="globex")
    feed(db, "bob", tenant="globex")
    scheduler(db).purge_user(TENANT, "bob")
    assert assignments(db, "globex") == [("user", "zed"), ("user", "bob")]
    assert recipients(db, "globex") == {theirs: {"bob"}}
    assert feeds(db, "globex") == ["bob"]


def test_the_last_admin_is_refused_and_nothing_goes(db: Database, tenant: Tenant) -> None:
    notice(db, ("alice",))
    feed(db, "alice")
    before = (assignments(db), recipients(db), feeds(db))
    with pytest.raises(LastAdmin):
        scheduler(db).purge_user(TENANT, "alice")
    assert (assignments(db), recipients(db), feeds(db)) == before


def test_another_admin_or_a_groups_admin_assignment_lets_an_admin_go(
    db: Database, setup: SchedulerSession, tenant: Tenant
) -> None:
    assign(setup, tenant.presets["owner"], "user", "dana")
    assert scheduler(db).purge_user(TENANT, "alice").role_assignments == 1
    assign(setup, tenant.presets["owner"], "group", "admins")
    assert scheduler(db).purge_user(TENANT, "dana").role_assignments == 1
    assert ("group", "admins") in assignments(db)


def test_two_purges_racing_for_the_last_two_admins_let_one_through(
    db: Database, setup: SchedulerSession, tenant: Tenant
) -> None:
    if db.dialect_name != "postgresql":
        pytest.skip("PostgreSQL only: SQLite runs one write at a time")
    assign(setup, tenant.presets["owner"], "user", "dana")
    results: dict[str, object] = {}
    barrier = threading.Barrier(2)

    def purge(user: str) -> None:
        barrier.wait()
        try:
            results[user] = scheduler(db).purge_user(TENANT, user)
        except LastAdmin as error:
            results[user] = error

    threads = [threading.Thread(target=purge, args=(user,)) for user in ("alice", "dana")]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    outcomes = sorted(type(r).__name__ for r in results.values())
    assert outcomes == ["LastAdmin", "PurgeReport"]


# --- as the caller -------------------------------------------------------------------------------------------------


def test_the_caller_purges_as_themselves(db: Database, tenant: Tenant) -> None:
    with nb.as_user(scheduler(db), "alice") as alice:
        report = alice.purge_user("bob")
    assert report.role_assignments == 2
    with db.session(TENANT) as s:
        deleted = s.scalars(select(Event).where(Event.type == "role_assignment.deleted")).all()
        assert {e.actor for e in deleted} == {"alice"}


def test_a_caller_who_couldnt_unassign_a_role_is_refused_and_nothing_goes(
    db: Database, setup: SchedulerSession, tenant: Tenant
) -> None:
    """Tess administers the tenant without `booking.view_private`, which the owner role holds: she can't take Alice's
    owner assignment, so she can't purge Alice either."""
    admins = setup.roles.create(RoleIn(name="Admins", permissions=["tenant.admin", "workspace.view"]))
    assign(setup, admins, "user", "tess")
    assign(setup, tenant.presets["owner"], "user", "dana")  # Alice isn't the last admin
    notice(db, ("alice",))
    before = (assignments(db), recipients(db))
    with nb.as_user(scheduler(db), "tess") as tess, pytest.raises(Forbidden):
        tess.purge_user("alice")
    assert (assignments(db), recipients(db)) == before


def test_purging_needs_tenant_admin(db: Database, tenant: Tenant) -> None:
    with nb.as_user(scheduler(db), "bob") as bob, pytest.raises(Forbidden):
        bob.purge_user("chris")


# --- plugins -------------------------------------------------------------------------------------------------------


@dataclass
class Keeper:
    """A plugin that keeps something of users: `purge_user` returns `count`, or raises `error`."""

    count: int | None = 3
    error: Exception | None = None
    seen: list[tuple[PurgeContext, str]] = field(default_factory=lambda: [])

    OPEN_SCHEDULER_NAME = "keeper"
    OPEN_SCHEDULER_REQUIRES = ">=0"

    @hookimpl
    def purge_user(self, context: PurgeContext, user_id: str) -> int | None:
        self.seen.append((context, user_id))
        if self.error is not None:
            raise self.error
        return self.count


def test_a_plugins_purge_runs_in_the_write_and_counts(db: Database, tenant: Tenant) -> None:
    keeper = Keeper()
    report = scheduler(db, keeper).purge_user(TENANT, "bob")
    assert report.plugins == {"ics": 0, "keeper": 3}
    [(context, user)] = keeper.seen
    assert (context.tenant_id, context.now, user) == (TENANT, NOW, "bob")


def test_a_plugin_returning_none_counts_zero(db: Database, tenant: Tenant) -> None:
    assert scheduler(db, Keeper(count=None)).purge_user(TENANT, "bob").plugins["keeper"] == 0


def test_a_plugin_that_raises_rolls_the_whole_purge_back(db: Database, tenant: Tenant) -> None:
    feed(db, "bob")
    before = (assignments(db), recipients(db), feeds(db))
    with pytest.raises(RuntimeError, match="disk full"):
        scheduler(db, Keeper(error=RuntimeError("disk full"))).purge_user(TENANT, "bob")
    assert (assignments(db), recipients(db), feeds(db)) == before


# --- ids -----------------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("user_id", [SYSTEM_USER_ID, "plugin:ics", "", "x" * 256])
def test_ids_that_cant_be_users_are_refused(db: Database, tenant: Tenant, user_id: str) -> None:
    with pytest.raises(ValueError):
        scheduler(db).purge_user(TENANT, user_id)
    with nb.as_user(scheduler(db), "alice") as alice, pytest.raises(ValidationFailed) as refused:
        alice.purge_user(user_id)  # the API's 422, not a 500
    assert [issue.path for issue in refused.value.issues] == [("id",)]


def test_a_user_with_more_notices_than_a_statement_takes_parameters_is_purged(db: Database, tenant: Tenant) -> None:
    """70,000 notices, past SQLite's 32,766 variables and PostgreSQL's 65,535 parameters, which a
    list of the user's notice ids in one statement would need."""
    many = 70_000
    notices = [
        {
            "id": uuid7(), "tenant_id": TENANT, "kind": "booking.changed", "workspace_id": None,
            "subject_kind": "booking", "subject_id": uuid7(), "event_id": uuid7(), "event_seq": 1, "write_id": None,
            "actor": "alice", "comment": None, "values": {}, "created_at": NOW, "updated_at": NOW,
        }
        for _ in range(many)
    ]  # fmt: skip
    rows = [
        {"tenant_id": TENANT, "notice_id": n["id"], "user_id": "dana", "created_at": NOW, "updated_at": NOW}
        for n in notices
    ]
    with db.engine.connect() as connection:
        before = connection.scalar(select(func.count()).select_from(Notice))
    with db.engine.begin() as connection:  # the tenant session takes no bulk inserts
        for start in range(0, many, 5_000):
            connection.execute(insert(Notice), notices[start : start + 5_000])
            connection.execute(insert(NoticeRecipient), rows[start : start + 5_000])
    report = scheduler(db).purge_user(TENANT, "dana")
    assert report.notices == many
    with db.engine.connect() as connection:
        theirs = select(func.count()).select_from(NoticeRecipient).where(NoticeRecipient.user_id == "dana")
        assert connection.scalar(theirs) == 0
        assert connection.scalar(select(func.count()).select_from(Notice)) == before


class ByIdOnly:
    """A plugin whose `purge_user` takes only the user id, as pluggy lets a hook implementation take a subset."""

    OPEN_SCHEDULER_NAME = "byid"
    OPEN_SCHEDULER_REQUIRES = ">=0"

    def __init__(self) -> None:
        self.seen: list[str] = []

    @hookimpl
    def purge_user(self, user_id: str) -> int:
        self.seen.append(user_id)
        return 1


def test_a_plugins_purge_may_take_only_the_user_id(db: Database, tenant: Tenant) -> None:
    plugin = ByIdOnly()
    report = scheduler(db, plugin).purge_user(TENANT, "bob")
    assert report.plugins == {"byid": 1, "ics": 0}
    assert plugin.seen == ["bob"]


# --- principals fields (M8 spec §2.1) -------------------------------------------------------------------------------


QUALIFIED = FieldDef(key="qualified", label="Qualified", type=FieldType.PRINCIPALS)
BOB = {"kind": "user", "id": "bob"}
CHRIS = {"kind": "user", "id": "chris"}
STAFF = {"kind": "group", "id": "bob"}  # a group whose id happens to be "bob": not the user, so it stays


def _resource_fields(db: Database, tenant: str = TENANT) -> dict[str, dict[str, object]]:
    with db.session(tenant) as s:
        return {r.name: dict(r.fields) for r in s.scalars(select(Resource))}


def test_purging_removes_the_user_from_principals_fields(db: Database, tenant: Tenant, setup: SchedulerSession) -> None:
    kind = resource_type(setup, "Microscope", field_defs=[QUALIFIED])
    one = resource(setup, "One", type_=kind, fields={"qualified": [BOB, CHRIS, STAFF]})
    resource(setup, "Two", type_=kind, fields={"qualified": [BOB]})
    resource(setup, "Three", type_=kind, fields={"qualified": [CHRIS]})
    odd = resource(setup, "Odd", type_=kind)
    with db.session(TENANT) as s:  # a value of the wrong shape, as no allowed change leaves: skipped
        s.execute(update(Resource).where(Resource.id == odd.id).values(fields={"qualified": "bob"}))
        s.commit()
    with Scheduler(db, load_entry_points=False).session("other", User(id="setup")) as elsewhere:
        theirs = resource_type(elsewhere, "Microscope", field_defs=[QUALIFIED])
        resource(elsewhere, "Theirs", type_=theirs, fields={"qualified": [BOB]})
    report = scheduler(db).purge_user(TENANT, "bob")
    assert report.resources == 2
    assert _resource_fields(db) == {
        "One": {"qualified": [CHRIS, STAFF]},
        "Two": {"qualified": [PURGED_PRINCIPAL]},  # never left empty
        "Three": {"qualified": [CHRIS]},
        "Odd": {"qualified": "bob"},
    }
    assert _resource_fields(db, "other") == {"Theirs": {"qualified": [BOB]}}
    with db.session(TENANT) as s:
        changed = s.scalars(select(Event).where(Event.type == "resource.updated").order_by(Event.seq)).all()
        assert sorted(str(e.subject_id) for e in changed) == sorted([str(one.id), str(_id(db, "Two"))])
    assert setup.resources.get(one.id).updated_at > one.updated_at


def test_a_resource_only_the_purged_user_could_book_stays_closed(db: Database, setup: SchedulerSession) -> None:
    """An empty field lets anyone book under `if_empty: "anyone"`, so a purge that would empty a list leaves an entry
    that matches no one instead: the resource stays closed until an admin edits the field."""
    kind = resource_type(setup, "Laser", field_defs=[QUALIFIED])
    resource(setup, "Laser", type_=kind, fields={"qualified": [BOB]})
    scheduler(db).purge_user(TENANT, "bob")
    assert _resource_fields(db) == {"Laser": {"qualified": [PURGED_PRINCIPAL]}}
    rule = AllowedUsersRule(field="qualified")
    assert allowed_users_refusal(rule, [QUALIFIED], _resource_fields(db)["Laser"], "carol", ()) is True
    assert allowed_users_refusal(rule, [QUALIFIED], _resource_fields(db)["Laser"], "open-scheduler", ()) is True


def _id(db: Database, name: str) -> uuid.UUID:
    with db.session(TENANT) as s:
        found = s.scalar(select(Resource.id).where(Resource.name == name))
        assert found is not None
        return found


def test_removing_a_user_named_only_in_fields_isnt_a_404(db: Database, setup: SchedulerSession) -> None:
    kind = resource_type(setup, "Microscope", field_defs=[QUALIFIED])
    resource(setup, "Scope", type_=kind, fields={"qualified": [{"kind": "user", "id": "zoe"}]})
    with Scheduler(db, load_entry_points=False).session(TENANT, User(id="setup")) as s:
        report = s.remove_user("zoe")
    assert report.resources == 1 and report.role_assignments == 0


# --- a group's removal from principals fields -------------------------------------------------------------------------


def test_purging_a_group_removes_it_from_principals_fields(db: Database, setup: SchedulerSession) -> None:
    """A host that deletes a group takes it out of the fields too, as a purge does a user: else a field stage waits for
    a group nobody is in, and its holders of `booking.approve` never get it."""
    kind = resource_type(setup, "Microscope", field_defs=[QUALIFIED])
    one = resource(setup, "One", type_=kind, fields={"qualified": [BOB, CHRIS, STAFF]})
    resource(setup, "Two", type_=kind, fields={"qualified": [STAFF]})
    resource(setup, "Three", type_=kind, fields={"qualified": [BOB]})  # the user "bob", not the group: stays
    with Scheduler(db, load_entry_points=False).session("other", User(id="setup")) as elsewhere:
        theirs = resource_type(elsewhere, "Microscope", field_defs=[QUALIFIED])
        resource(elsewhere, "Theirs", type_=theirs, fields={"qualified": [STAFF]})
    assert scheduler(db).purge_group(TENANT, "bob") == 2
    assert _resource_fields(db) == {
        "One": {"qualified": [BOB, CHRIS]},
        "Two": {"qualified": [PURGED_PRINCIPAL]},  # never left empty, as for a user
        "Three": {"qualified": [BOB]},
    }
    assert _resource_fields(db, "other") == {"Theirs": {"qualified": [STAFF]}}
    with db.session(TENANT) as s:
        changed = s.scalars(select(Event).where(Event.type == "resource.updated").order_by(Event.seq)).all()
        assert sorted(str(e.subject_id) for e in changed) == sorted([str(one.id), str(_id(db, "Two"))])
    assert scheduler(db).purge_group(TENANT, "bob") == 0


@pytest.mark.parametrize("group_id", ["", "x" * 256, "a\x00b"])
def test_ids_that_cant_be_groups_are_refused(db: Database, group_id: str) -> None:
    with pytest.raises(ValueError, match="can't be purged"):
        scheduler(db).purge_group(TENANT, group_id)


def test_a_purge_the_host_repeats_asks_first_in_its_own_write(db: Database, setup: SchedulerSession) -> None:
    """What the host writes in its answer, such as a note that this purge was due, goes or stays with the purge."""
    assign(setup, setup.roles.create(RoleIn(name="Reader", permissions=["workspace.view"])), "user", "bob")
    asked: list[None] = []

    class Fails:
        OPEN_SCHEDULER_NAME = "fails"
        OPEN_SCHEDULER_REQUIRES = ">=0"

        @hookimpl
        def purge_user(self, context: PurgeContext, user_id: str) -> int:
            raise RuntimeError("no")

    def due(s: OSSession) -> bool:
        asked.append(None)
        s.connection().execute(update(Role).where(Role.name == "Reader").values(name="Purged"))
        return True

    def noted() -> bool:
        with db.session(TENANT) as s:
            return s.scalar(select(Role.id).where(Role.name == "Purged")) is not None

    refused = scheduler(db).purge_user(TENANT, "bob", only_if=lambda s: False)
    assert (refused.role_assignments, refused.plugins) == (0, {})
    with pytest.raises(RuntimeError):
        scheduler(db, Fails()).purge_user(TENANT, "bob", only_if=due)
    assert not noted()
    assert scheduler(db).purge_user(TENANT, "bob", only_if=due).role_assignments == 1
    assert noted() and asked == [None] * 2


class Deadlocked(Exception):
    """The driver's error, as far as we look at it."""

    sqlstate = "40P01"


def test_a_groups_purge_runs_again_after_a_deadlock(
    db: Database, setup: SchedulerSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    kind = resource_type(setup, "Microscope", field_defs=[QUALIFIED])
    resource(setup, "Scope", type_=kind, fields={"qualified": [{"kind": "group", "id": "lab"}]})
    real, tries = purge._remove_from_principal_fields, list[int]()  # pyright: ignore[reportPrivateUsage]

    def once(s: OSSession, entry: dict[str, str]) -> int:
        tries.append(real(s, entry))
        if len(tries) == 1:
            raise OperationalError("UPDATE os_resource", {}, Deadlocked())
        return tries[-1]

    monkeypatch.setattr(purge, "_remove_from_principal_fields", once)
    assert scheduler(db).purge_group(TENANT, "lab") == 1
    assert tries == [1, 1]  # the first try's change was rolled back

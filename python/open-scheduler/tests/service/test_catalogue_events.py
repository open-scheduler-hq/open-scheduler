"""The catalogue's events (M3 spec §5.2): one event per changed record, with the record's API output after the change
(before it, for `deleted`) and, for updates, each changed property's previous value. An update that changes nothing
appends nothing; a delete that removes other records with it appends only its own `deleted`, except that records it
only changes (siblings a removed node shifts) get their own `updated`."""

import uuid
from collections.abc import Iterator
from datetime import date
from decimal import Decimal

import pytest
from sqlalchemy import func, select

from open_scheduler.engine.fields import FieldDef, FieldType
from open_scheduler.schemas import (
    BlockedPeriodIn,
    BlockedPeriodPatch,
    BookingTypePatch,
    CalendarPatch,
    NodePatch,
    Principal,
    QuotaAllowanceIn,
    QuotaAllowancePatch,
    QuotaGrantIn,
    QuotaGrantPatch,
    QuotaIn,
    QuotaPatch,
    ResourcePatch,
    ResourceTypePatch,
    RoleAssignmentIn,
    RoleIn,
    RolePatch,
    WorkspacePatch,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database
from open_scheduler.storage.models import Event

from .build import at, booking_type, calendar, place, resource, resource_type, workspace
from .privacy_build import hookless

NOTE = FieldDef(key="note", label="Note", type=FieldType.TEXT, private=True)
TEAM = FieldDef(key="team", label="Team", type=FieldType.TEXT)


@pytest.fixture
def setup(db: Database) -> Iterator[SchedulerSession]:
    with hookless(db) as session:
        yield session


def since(db: Database, seq: int) -> list[Event]:
    with db.session("acme") as s:
        return list(s.scalars(select(Event).where(Event.seq > seq).order_by(Event.seq)))


def last(db: Database) -> int:
    with db.session("acme") as s:
        return s.scalar(select(func.max(Event.seq))) or 0


def test_an_event_holds_the_record_as_the_api_shows_it(db: Database, setup: SchedulerSession) -> None:
    lab = workspace(setup, "Lab")
    (made,) = since(db, 0)
    assert (made.type, made.subject_kind, made.subject_id, made.workspace_id, made.actor) == (
        "workspace.created",
        "workspace",
        lab.id,
        lab.id,
        "setup",
    )
    assert (made.data, made.changes) == (lab.model_dump(mode="json"), None)
    renamed = setup.workspaces.update(lab.id, WorkspacePatch(name="Labs", description="Rooms"))
    (changed,) = since(db, made.seq)
    assert (changed.type, changed.data) == ("workspace.updated", renamed.model_dump(mode="json"))
    assert changed.changes == {"name": "Lab", "description": None}
    setup.workspaces.update(lab.id, WorkspacePatch(name="Labs"))  # changes nothing
    assert since(db, changed.seq) == []
    setup.workspaces.delete(lab.id)
    (gone,) = since(db, changed.seq)
    assert (gone.type, gone.data, gone.changes) == ("workspace.deleted", renamed.model_dump(mode="json"), None)


def test_every_kind_appends_created_updated_and_deleted(db: Database, setup: SchedulerSession) -> None:
    lab = workspace(setup)
    device = resource_type(setup, field_defs=[TEAM])
    scope = resource(setup, "Scope", type_=device, fields={"team": "A"})
    office = calendar(setup)
    node = place(setup, lab, scope)
    leave = booking_type(setup, lab, "Leave")
    period = setup.blocked_periods.create(BlockedPeriodIn(workspace_id=lab.id, name="Closed", start=at(0), end=at(24)))
    days = setup.quotas.create(
        QuotaIn(
            workspace_id=lab.id,
            name="Days",
            booking_type_ids=[leave.id],
            unit="days",
            per="user",
            period="year",
            allowance=Decimal(10),
        )
    )
    allowance = setup.quota_allowances.create(
        days.id, QuotaAllowanceIn(subject="bob", amount=Decimal(12), valid_from=date(2026, 1, 1))
    )
    grant = setup.quota_grants.create(
        days.id, QuotaGrantIn(subject="bob", amount=Decimal(2), valid_from=date(2026, 1, 1))
    )
    helpers = setup.roles.create(RoleIn(name="Helpers", permissions=["workspace.view"]))
    given = setup.role_assignments.create(
        RoleAssignmentIn(role_id=helpers.id, principal=Principal(kind="user", id="bob"), workspace_id=lab.id)
    )
    assert [(e.type, e.subject_id, e.workspace_id) for e in since(db, 0)] == [
        ("workspace.created", lab.id, lab.id),
        ("resource_type.created", device.id, None),
        ("resource.created", scope.id, None),
        ("calendar.created", office.id, None),
        ("node.created", node.id, lab.id),
        ("booking_type.created", leave.id, lab.id),
        ("blocked_period.created", period.id, lab.id),
        ("quota.created", days.id, lab.id),
        ("quota_allowance.created", allowance.id, lab.id),
        ("quota_grant.created", grant.id, lab.id),
        ("role.created", helpers.id, None),
        ("role_assignment.created", given.id, lab.id),
    ]

    seq = last(db)
    setup.resource_types.update(device.id, ResourceTypePatch(name="Devices"))
    setup.resources.update(scope.id, ResourcePatch(name="Scope 2"))
    setup.calendars.update(office.id, CalendarPatch(name="Offices"))
    setup.nodes.update(node.id, NodePatch(position=0))  # already first: nothing changes
    setup.booking_types.update(leave.id, BookingTypePatch(color="#ff0000"))
    setup.blocked_periods.update(period.id, BlockedPeriodPatch(name="Shut"))
    setup.quotas.update(days.id, QuotaPatch(allowance=Decimal(11)))
    setup.quota_allowances.update(allowance.id, QuotaAllowancePatch(amount=Decimal(13)))
    setup.quota_grants.update(grant.id, QuotaGrantPatch(amount=Decimal(3)))
    setup.roles.update(helpers.id, RolePatch(name="Aides"))
    setup.roles.update(helpers.id, RolePatch(name="Aides"))  # nothing
    assert [(e.type, e.changes) for e in since(db, seq)] == [
        ("resource_type.updated", {"name": "Device"}),
        ("resource.updated", {"name": "Scope"}),
        ("calendar.updated", {"name": "Office"}),
        ("booking_type.updated", {"color": leave.color}),
        ("blocked_period.updated", {"name": "Closed"}),
        ("quota.updated", {"allowance": 10}),
        ("quota_allowance.updated", {"amount": 12}),
        ("quota_grant.updated", {"amount": 2}),
        ("role.updated", {"name": "Helpers"}),
    ]

    seq = last(db)
    setup.role_assignments.delete(given.id)
    setup.roles.delete(helpers.id)
    setup.quota_grants.delete(grant.id)
    setup.quota_allowances.delete(allowance.id)
    setup.quotas.delete(days.id)
    setup.blocked_periods.delete(period.id)
    setup.booking_types.delete(leave.id)
    setup.nodes.delete(node.id)
    setup.calendars.delete(office.id)
    setup.resources.delete(scope.id)
    setup.resource_types.delete(device.id)
    setup.workspaces.delete(lab.id)
    gone = since(db, seq)
    assert [(e.type, e.subject_id) for e in gone] == [
        ("role_assignment.deleted", given.id),
        ("role.deleted", helpers.id),
        ("quota_grant.deleted", grant.id),
        ("quota_allowance.deleted", allowance.id),
        ("quota.deleted", days.id),
        ("blocked_period.deleted", period.id),
        ("booking_type.deleted", leave.id),
        ("node.deleted", node.id),
        ("calendar.deleted", office.id),
        ("resource.deleted", scope.id),
        ("resource_type.deleted", device.id),
        ("workspace.deleted", lab.id),
    ]
    assert [e.data["name"] for e in gone if "name" in e.data] == [
        "Aides",
        "Days",
        "Shut",
        "Leave",
        "Offices",
        "Scope 2",
        "Devices",
        "Lab",
    ]


def test_a_delete_appends_only_its_own_event_for_what_it_removes(db: Database, setup: SchedulerSession) -> None:
    lab = workspace(setup)
    group = place(setup, lab, "Group")
    place(setup, lab, resource(setup, "Scope"), parent=group)
    leave = booking_type(setup, lab, "Leave")
    days = setup.quotas.create(
        QuotaIn(workspace_id=lab.id, name="Days", booking_type_ids=[leave.id], unit="days", per="user", period="year")
    )
    setup.quota_grants.create(days.id, QuotaGrantIn(subject="bob", amount=Decimal(2), valid_from=date(2026, 1, 1)))
    seq = last(db)
    setup.quotas.delete(days.id)  # its grant goes with it
    setup.nodes.delete(group.id)  # its subtree goes with it
    assert [e.type for e in since(db, seq)] == ["quota.deleted", "node.deleted"]
    booking_type(setup, lab, "Sick")
    seq = last(db)
    setup.workspaces.delete(lab.id)  # its types and everything else go with it
    assert [e.type for e in since(db, seq)] == ["workspace.deleted"]


def test_records_a_write_only_changes_get_their_own_updated(db: Database, setup: SchedulerSession) -> None:
    """Moving or removing a node shifts its siblings; removing a resource lifts the children of its nodes."""
    lab = workspace(setup)
    first, second, third = (place(setup, lab, name) for name in ("A", "B", "C"))
    seq = last(db)
    setup.nodes.update(third.id, NodePatch(position=0))
    assert [(e.type, e.subject_id, e.changes) for e in since(db, seq)] == [
        ("node.updated", third.id, {"position": 2}),
        ("node.updated", first.id, {"position": 0}),
        ("node.updated", second.id, {"position": 1}),
    ]
    seq = last(db)
    setup.nodes.delete(third.id)
    assert [(e.type, e.subject_id, e.changes) for e in since(db, seq)] == [
        ("node.deleted", third.id, None),
        ("node.updated", first.id, {"position": 1}),
        ("node.updated", second.id, {"position": 2}),
    ]
    scope = resource(setup, "Scope")
    holder = place(setup, lab, scope)
    child = place(setup, lab, "Lenses", parent=holder)
    seq = last(db)
    setup.resources.delete(scope.id)
    assert [(e.type, e.subject_id, e.changes) for e in since(db, seq)] == [
        ("resource.deleted", scope.id, None),
        ("node.updated", child.id, {"parent_id": str(holder.id), "position": 0}),
    ]


def test_presets_and_the_owner_bootstrap_append_each_role_they_create(db: Database, setup: SchedulerSession) -> None:
    setup.roles.presets()
    made = since(db, 0)
    assert [e.type for e in made] == ["role.created"] * 6
    assert {e.data["preset"] for e in made} == {"owner", "admin", "planner", "approver", "member", "viewer"}
    setup.roles.presets()  # all six exist
    assert since(db, made[-1].seq) == []
    Scheduler(db, load_entry_points=False).bootstrap_owner("other", "olga")
    with db.session("other") as s:
        appended = list(s.scalars(select(Event).order_by(Event.seq)))
    assert [e.type for e in appended] == ["role.created"] * 6 + ["role_assignment.created"]
    assert {e.actor for e in appended} == {"olga"}


def test_facts_say_what_reading_the_log_must_hide(db: Database, setup: SchedulerSession) -> None:
    """Resources: the keys of their types' private fields. Allowances and grants: whether their quota counts a private
    type, the user their subject is, and the quota."""
    person = resource_type(setup, "Person", field_defs=[TEAM, NOTE])
    bob = resource(setup, "Bob", type_=person, fields={"team": "A", "note": "Owes a key"}, user_id="bob")
    plain = resource_type(setup, "Desk")
    setup.resources.update(bob.id, ResourcePatch(resource_type_id=plain.id, fields={}))
    lab = workspace(setup)
    place(setup, lab, bob)
    sick = booking_type(setup, lab, "Sick", privacy="private")
    meeting = booking_type(setup, lab, "Meeting")
    days = setup.quotas.create(
        QuotaIn(
            workspace_id=lab.id, name="Days", booking_type_ids=[sick.id], unit="days", per="resource", period="year"
        )
    )
    rooms = setup.quotas.create(
        QuotaIn(
            workspace_id=lab.id, name="Rooms", booking_type_ids=[meeting.id], unit="hours", per="user", period="year"
        )
    )
    setup.quota_grants.create(
        days.id, QuotaGrantIn(subject=str(bob.id), amount=Decimal(2), valid_from=date(2026, 1, 1))
    )
    setup.quota_allowances.create(
        rooms.id, QuotaAllowanceIn(subject="chris", amount=Decimal(5), valid_from=date(2026, 1, 1))
    )
    facts = [
        (e.type, e.facts) for e in since(db, 0) if e.subject_kind in ("resource", "quota_grant", "quota_allowance")
    ]
    assert facts == [
        ("resource.created", {"private_keys": ["note"]}),
        ("resource.updated", {"private_keys": ["note"]}),  # the private keys of the type before and after
        (
            "quota_grant.created",
            {"counts_private": True, "balances_own": False, "user_id": "bob", "quota": days.model_dump(mode="json")},
        ),
        (
            "quota_allowance.created",
            {
                "counts_private": False,
                "balances_own": False,
                "user_id": "chris",
                "quota": rooms.model_dump(mode="json"),
            },
        ),
    ]
    resource_event = next(e for e in since(db, 0) if e.type == "resource.created")
    assert resource_event.data["fields"] == {"team": "A", "note": "Owes a key"}  # in full: reading the log hides it
    assert uuid.UUID(resource_event.data["id"]) == bob.id

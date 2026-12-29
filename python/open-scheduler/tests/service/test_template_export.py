"""Exporting a workspace as a template (M4 spec §13.4): its setup in the template format, tenant-wide records with their
ids, workspace-scoped ones with refs made from their names; never bookings, people's allowances and grants, or private
values the user can't read."""

import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any

import pytest

from open_scheduler.engine.fields import FieldDef
from open_scheduler.errors import Forbidden, NotFound, ValidationFailed
from open_scheduler.hooks import User
from open_scheduler.schemas import (
    BlockedPeriodIn,
    BookingTypeIn,
    BookingTypePatch,
    CalendarIn,
    CalendarOut,
    DurationRuleIn,
    HoursIn,
    NodeIn,
    NoticeRuleIn,
    OverlapRuleIn,
    PluginRuleIn,
    Principal,
    QuotaAllowanceIn,
    QuotaGrantIn,
    QuotaIn,
    ResourceIn,
    ResourceOut,
    ResourceTypeIn,
    ResourceTypeOut,
    RoleAssignmentIn,
    RoleIn,
    RuleIn,
    WeekPatternIn,
    WorkspaceIn,
    WorkspaceOut,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.service.template_export import ref_for
from open_scheduler.storage import Database

from ..plugins.kinds import KINDS
from .test_decide_flows import DecideHooks

CODE = FieldDef(key="code", label="Code", type="kinds.code", settings={"pattern": "[A-Z]+"})
NOTE = FieldDef(key="note", label="Note", type="text", private=True)
CODE_JSON = {"key": "code", "label": "Code", "type": "kinds.code", "settings": {"pattern": "[A-Z]+"}}
NOTE_JSON = {"key": "note", "label": "Note", "type": "text", "private": True}
MARCH_1, MARCH_2 = datetime(2027, 3, 1, tzinfo=UTC), datetime(2027, 3, 2, tzinfo=UTC)


@dataclass(frozen=True)
class Office:
    workspace: WorkspaceOut
    hours: CalendarOut
    late: CalendarOut
    room: ResourceTypeOut
    room_2: ResourceTypeOut
    room_a: ResourceOut
    room_b: ResourceOut


def build_office(s: SchedulerSession) -> Office:
    """Rooms: Floor 1 (Room A, Wing), Room B (Corner, a group under a resource's node); two resource types named
    "Room"; a booking type whose overlap rule names itself, with a plugin rule and a plugin field type; a quota with a
    person's allowance and grant; a blocked period on Wing and one on Room B's node."""
    hours = s.calendars.create(
        CalendarIn(
            name="Hours",
            time_zone="Europe/Berlin",
            weeks=[WeekPatternIn(days={"mon": [HoursIn(start="08:00", end="18:00")]})],
        )
    )
    late = s.calendars.create(CalendarIn(name="Late", parent_id=hours.id))
    room = s.resource_types.create(
        ResourceTypeIn(name="Room", calendar_id=late.id, field_defs=[CODE, NOTE], external_id="room-type")
    )
    room_2 = s.resource_types.create(ResourceTypeIn(name="Room", capacity_unit="seats", default_capacity=Decimal(4)))
    room_a = s.resources.create(
        ResourceIn(resource_type_id=room.id, name="Room A", fields={"code": "AB", "note": "secret"}, user_id="ann")
    )
    room_b = s.resources.create(ResourceIn(resource_type_id=room_2.id, name="Room B", capacity=Decimal(6)))
    workspace = s.workspaces.create(
        WorkspaceIn(
            name="Rooms", time_zone="Europe/Berlin", description="Rooms by floor", metadata={"k": "v"}, external_id="r"
        )
    )
    floor = s.nodes.create(workspace.id, NodeIn(label="Floor 1"))
    s.nodes.create(workspace.id, NodeIn(parent_id=floor.id, resource_id=room_a.id))
    wing = s.nodes.create(workspace.id, NodeIn(parent_id=floor.id, label="Wing"))
    node_b = s.nodes.create(workspace.id, NodeIn(resource_id=room_b.id))
    s.nodes.create(workspace.id, NodeIn(parent_id=node_b.id, label="Corner"))
    weekdays = PluginRuleIn(kind="plugin", name="kinds.weekdays", params={"days": ["tue", "mon"]})
    meeting = s.booking_types.create(
        BookingTypeIn(
            workspace_id=workspace.id,
            name="Meeting",
            field_defs=[CODE],
            external_id="meeting",
            rules=[weekdays, DurationRuleIn(kind="duration", max="PT2H")],
        )
    )
    itself = OverlapRuleIn(kind="overlap", booking_type_ids=[meeting.id])
    s.booking_types.update(meeting.id, BookingTypePatch(rules=[itself, *meeting.rules]))
    s.booking_types.create(
        BookingTypeIn(workspace_id=workspace.id, name="Räume", rules=[NoticeRuleIn(kind="notice", min="PT1H")])
    )
    quota = s.quotas.create(
        QuotaIn(
            workspace_id=workspace.id,
            name="Hours a month",
            booking_type_ids=[meeting.id],
            unit="hours",
            per="resource",
            period="month",
            allowance=Decimal(10),
            external_id="hours",
        ),
        counts_from=date(2026, 6, 1),  # a day of this workspace's past: no template takes it along
    )
    s.quota_allowances.create(
        quota.id, QuotaAllowanceIn(subject=str(room_a.id), amount=Decimal(20), valid_from=date(2027, 1, 1))
    )
    s.quota_grants.create(
        quota.id, QuotaGrantIn(subject=str(room_a.id), amount=Decimal(3), valid_from=date(2027, 1, 1), note="extra")
    )
    s.blocked_periods.create(
        BlockedPeriodIn(
            workspace_id=workspace.id,
            name="Closing",
            start=MARCH_1,
            end=MARCH_2,
            booking_type_ids=[meeting.id],
            node_ids=[wing.id],
        )
    )
    s.blocked_periods.create(
        BlockedPeriodIn(workspace_id=workspace.id, name="Repairs", start=MARCH_1, end=MARCH_2, node_ids=[node_b.id])
    )
    return Office(workspace, hours, late, room, room_2, room_a, room_b)


def expected(o: Office) -> dict[str, Any]:
    """The office's export without resources."""
    closing = {"ref": "closing", "name": "Closing", "start": "2027-03-01T00:00:00Z", "end": "2027-03-02T00:00:00Z"}
    return {
        "format": 1,
        "name": "Rooms",
        "description": "Rooms by floor",
        "parameters": [],
        "workspace": {
            "name": "Rooms",
            "time_zone": "Europe/Berlin",
            "description": "Rooms by floor",
            "metadata": {"k": "v"},
        },
        "calendars": [
            {
                "ref": "hours",
                "id": str(o.hours.id),
                "name": "Hours",
                "time_zone": "Europe/Berlin",
                "weeks": [{"days": {"mon": [{"start": "08:00", "end": "18:00"}]}}],
            },
            {"ref": "late", "id": str(o.late.id), "name": "Late", "parent": {"$ref": "hours"}},
        ],
        "resource_types": [
            {
                "ref": "room",
                "id": str(o.room.id),
                "external_id": "room-type",
                "name": "Room",
                "field_defs": [CODE_JSON, NOTE_JSON],
                "calendar": {"$ref": "late"},
            },
            {"ref": "room_2", "id": str(o.room_2.id), "name": "Room", "capacity_unit": "seats", "default_capacity": 4},
        ],
        "resources": [],
        "tree": [{"label": "Floor 1", "children": [{"ref": "wing", "label": "Wing"}]}, {"label": "Corner"}],
        "booking_types": [
            {
                "ref": "meeting",
                "name": "Meeting",
                "field_defs": [CODE_JSON],
                "rules": [
                    {"kind": "overlap", "booking_types": [{"$ref": "meeting"}]},
                    {"kind": "plugin", "name": "kinds.weekdays", "params": {"days": ["mon", "tue"]}},
                    {"kind": "duration", "max": "PT2H"},
                ],
            },
            {"ref": "raume", "name": "Räume", "rules": [{"kind": "notice", "min": "PT1H"}]},
        ],
        "quotas": [
            {
                "ref": "hours_a_month",
                "name": "Hours a month",
                "booking_types": [{"$ref": "meeting"}],
                "unit": "hours",
                "per": "resource",
                "period": "month",
                "allowance": 10,
            }
        ],
        "blocked_periods": [{**closing, "booking_types": [{"$ref": "meeting"}], "nodes": [{"$ref": "wing"}]}],
    }


@pytest.fixture
def scheduler(db: Database) -> Scheduler:
    return Scheduler(db, load_entry_points=False, plugins=[KINDS])


@pytest.fixture
def alice(scheduler: Scheduler) -> Iterator[SchedulerSession]:
    with scheduler.session("acme", User(id="alice")) as session:
        yield session


@pytest.fixture
def office(alice: SchedulerSession) -> Office:
    return build_office(alice)


def test_the_export_of_a_known_workspace(alice: SchedulerSession, office: Office) -> None:
    assert alice.templates.export(office.workspace.id) == expected(office)


def test_with_resources_the_tree_keeps_their_nodes_and_their_blocked_periods(
    alice: SchedulerSession, office: Office
) -> None:
    document = alice.templates.export(office.workspace.id, resources=True)
    assert document["resources"] == [
        {
            "ref": "room_a",
            "id": str(office.room_a.id),
            "type": {"$ref": "room"},
            "name": "Room A",
            "capacity": 1,  # its type's default, copied when it was made: its own
            "fields": {"code": "AB", "note": "secret"},  # Alice may read the private note; never the user id
        },
        {"ref": "room_b", "id": str(office.room_b.id), "type": {"$ref": "room_2"}, "name": "Room B", "capacity": 6},
    ]
    assert document["tree"] == [
        {"label": "Floor 1", "children": [{"resource": {"$ref": "room_a"}}, {"ref": "wing", "label": "Wing"}]},
        {"ref": "room_b_node", "resource": {"$ref": "room_b"}, "children": [{"label": "Corner"}]},
    ]
    repairs = {"ref": "repairs", "name": "Repairs", "start": "2027-03-01T00:00:00Z", "end": "2027-03-02T00:00:00Z"}
    assert document["blocked_periods"][1:] == [{**repairs, "nodes": [{"$ref": "room_b_node"}]}]
    assert {k: v for k, v in document.items() if k not in ("resources", "tree", "blocked_periods")} == {
        k: v for k, v in expected(office).items() if k not in ("resources", "tree", "blocked_periods")
    }


def test_a_workspace_admin_gets_no_private_values(db: Database, scheduler: Scheduler, office: Office) -> None:
    with scheduler.session("acme", User(id="setup")) as setup:
        role = setup.roles.create(RoleIn(name="Rooms admin", permissions=["workspace.view", "workspace.admin"]))
        wade = Principal(kind="user", id="wade")
        setup.role_assignments.create(
            RoleAssignmentIn(role_id=role.id, principal=wade, workspace_id=office.workspace.id)
        )
    hooks = DecideHooks()
    with Scheduler(db, hooks, load_entry_points=False, plugins=[KINDS]).session("acme", User(id="wade")) as s:
        document = s.templates.export(office.workspace.id, resources=True)
    assert document["resources"][0]["fields"] == {"code": "AB"}
    assert "secret" not in str(document)


def test_with_a_locale_every_text_is_localized(alice: SchedulerSession, office: Office) -> None:
    document = alice.templates.export(office.workspace.id, locale="de")
    assert (document["name"], document["description"]) == ({"de": "Rooms"}, {"de": "Rooms by floor"})
    assert document["workspace"]["name"] == {"de": "Rooms"}
    assert document["resource_types"][0]["field_defs"][0]["label"] == {"de": "Code"}
    assert document["tree"][0] == {"label": {"de": "Floor 1"}, "children": [{"ref": "wing", "label": {"de": "Wing"}}]}
    assert document["booking_types"][0]["rules"][1]["name"] == "kinds.weekdays"  # a rule's kind is no text
    assert document["blocked_periods"][0]["name"] == {"de": "Closing"}
    assert document["quotas"][0]["name"] == {"de": "Hours a month"}


@pytest.mark.parametrize("locale", ["engl", "", "d", "de-", "1x", "de\n"])
def test_a_locale_no_document_can_hold_is_refused(alice: SchedulerSession, office: Office, locale: str) -> None:
    """Called without HTTP too: a document with such texts is one applying refuses."""
    with pytest.raises(ValidationFailed) as raised:
        alice.templates.export(office.workspace.id, locale=locale)
    assert [(i.code, i.path, i.params) for i in raised.value.issues] == [
        ("value.invalid", ("locale",), {"reason": "string_pattern_mismatch"})
    ]


def test_a_viewer_may_not_export_and_an_unknown_workspace_is_not_found(
    db: Database, scheduler: Scheduler, office: Office
) -> None:
    with scheduler.session("acme", User(id="setup")) as setup:
        viewer = {r.preset: r.id for r in setup.roles.presets()}["viewer"]
        vic = Principal(kind="user", id="vic")
        setup.role_assignments.create(RoleAssignmentIn(role_id=viewer, principal=vic, workspace_id=office.workspace.id))
    with Scheduler(db, DecideHooks(), load_entry_points=False, plugins=[KINDS]).session("acme", User(id="vic")) as s:
        with pytest.raises(Forbidden):
            s.templates.export(office.workspace.id)
        with pytest.raises(NotFound):
            s.templates.export(uuid.uuid4())


@pytest.mark.parametrize(
    ("name", "taken", "made"),
    [
        ("Räume", set[str](), "raume"),
        ("Room", {"room"}, "room_2"),
        ("Room", {"room", "room_2"}, "room_3"),
        ("  Desk -- 1 ", set[str](), "desk_1"),
        ("日本", set[str](), "calendar"),
        ("x" * 80, set[str](), "x" * 60),
        ("Ünïcödé Straße", set[str](), "unicode_stra_e"),
    ],
)
def test_refs_come_from_names(name: str, taken: set[str], made: str) -> None:
    before = set(taken)
    assert ref_for(name, "calendar", taken) == made
    assert taken == before | {made}


def test_what_names_only_deleted_types_or_nodes_is_left_out(alice: SchedulerSession, office: Office) -> None:
    """Deleting a booking type or a node leaves its id where rules, quotas and blocked periods named it. What named
    only deleted ones applies to no booking, so the export leaves it out; it never turns "these" into "every"."""
    ws = office.workspace.id
    gone = alice.booking_types.create(BookingTypeIn(workspace_id=ws, name="Gone"))
    kept = alice.booking_types.create(BookingTypeIn(workspace_id=ws, name="Kept"))
    group = alice.nodes.create(ws, NodeIn(label="Gone"))
    overlaps: list[RuleIn] = [
        OverlapRuleIn(kind="overlap", booking_type_ids=[gone.id]),
        OverlapRuleIn(kind="overlap", booking_type_ids=[gone.id, kept.id]),
    ]
    alice.booking_types.update(kept.id, BookingTypePatch(rules=overlaps))
    for name, ids in (("Only gone", [gone.id]), ("Both", [gone.id, kept.id])):
        alice.quotas.create(
            QuotaIn(workspace_id=ws, name=name, booking_type_ids=ids, unit="hours", per="resource", period="month")
        )
    for name, types, nodes in (("Gone types", [gone.id], []), ("Gone group", [], [group.id])):
        alice.blocked_periods.create(
            BlockedPeriodIn(
                workspace_id=ws, name=name, start=MARCH_1, end=MARCH_2, booking_type_ids=types, node_ids=nodes
            )
        )
    alice.booking_types.delete(gone.id)
    alice.nodes.delete(group.id)
    document = alice.templates.export(ws)
    assert document["booking_types"][-1] == {
        "ref": "kept",
        "name": "Kept",
        "rules": [{"kind": "overlap", "booking_types": [{"$ref": "kept"}]}],
    }
    assert [q["name"] for q in document["quotas"]] == ["Hours a month", "Both"]
    assert document["quotas"][-1]["booking_types"] == [{"$ref": "kept"}]
    assert [p["name"] for p in document["blocked_periods"]] == ["Closing"]

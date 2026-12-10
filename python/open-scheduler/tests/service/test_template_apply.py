"""Applying a template (M4 spec §13.3): one write that makes the workspace and everything in it through the services,
so every check applies; everything or nothing, the dry run included; errors at their place in the document."""

import copy
import uuid
from collections.abc import Callable, Iterator
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any

import pytest
from sqlalchemy import func, inspect, select, text

from open_scheduler.errors import Forbidden, ValidationFailed
from open_scheduler.hooks import User
from open_scheduler.permissions import PERMISSIONS
from open_scheduler.plugins import Permission, hookimpl
from open_scheduler.schemas import (
    Principal,
    RoleAssignmentIn,
    RoleIn,
    TemplateAppliedOut,
    TemplateApplyIn,
    WebhookIn,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Base, Database
from open_scheduler.storage.models import Event

from .conftest import ALICE
from .test_decide_flows import DecideHooks

ST_JOHNS_TODAY = date(2027, 1, 15)

FULL: dict[str, Any] = {
    "format": 1,
    "name": {"en": "Lab", "de": "Labor"},
    "parameters": [
        {"key": "seats", "label": {"en": "Seats", "de": "Plätze"}, "type": "number", "required": True},
        {"key": "site", "label": "Site", "type": "text"},
    ],
    "workspace": {
        "name": {"en": "Lab", "de": "Labor"},
        "time_zone": "America/St_Johns",
        "description": {"$param": "site"},
    },
    "calendars": [
        {"ref": "office", "name": "Office hours", "time_zone": "America/St_Johns"},
        {"ref": "late", "name": "Late shift", "parent": {"$ref": "office"}},
    ],
    "resource_types": [
        {
            "ref": "room",
            "name": {"en": "Room", "de": "Raum"},
            "capacity_unit": "seats",
            "calendar": {"$ref": "office"},
            "field_defs": [{"key": "floor", "label": {"en": "Floor", "de": "Etage"}, "type": "number"}],
        }
    ],
    "resources": [
        {
            "ref": "room_a",
            "type": {"$ref": "room"},
            "name": "Room A",
            "capacity": {"$param": "seats"},
            "fields": {"floor": 1},
        },
        {
            "ref": "room_b",
            "type": {"$ref": "room"},
            "name": "Room B",
            "calendar": {"$ref": "late"},
            "fields": {"floor": 2},
        },
    ],
    "tree": [
        {
            "ref": "site",
            "label": "Site",
            "children": [
                {"ref": "floor_1", "label": "Floor 1", "children": [{"ref": "node_a", "resource": {"$ref": "room_a"}}]},
                {"ref": "node_b", "resource": {"$ref": "room_b"}},
            ],
        },
        {"ref": "annex", "label": "Annex"},
    ],
    "booking_types": [
        {
            "ref": "meeting",
            "name": {"en": "Meeting", "de": "Besprechung"},
            "external_id": "lab-meeting",
            "rules": [
                {"kind": "duration", "min": "PT30M"},
                {"kind": "overlap", "booking_types": [{"$ref": "meeting"}]},
            ],
        },
        {"ref": "cleaning", "name": "Cleaning", "rules": [{"kind": "overlap", "booking_types": [{"$ref": "visit"}]}]},
        {"ref": "visit", "name": "Visit"},
    ],
    "quotas": [
        {
            "ref": "hours",
            "name": "Hours",
            "booking_types": [{"$ref": "meeting"}],
            "unit": "hours",
            "per": "resource",
            "period": "month",
            "allowances": [{"subject": {"$ref": "room_a"}, "amount": 20, "valid_from": "2027-01-01"}],
        }
    ],
    "blocked_periods": [
        {
            "ref": "closed",
            "name": "Closed",
            "start": {"$relative": {"days": 7}},
            "end": {"$relative": {"days": 8, "time": "12:00"}},
            "nodes": [{"$ref": "floor_1"}],
            "booking_types": [{"$ref": "visit"}],
        }
    ],
    "assignments": [{"preset": "member", "principal": {"kind": "everyone"}}],
}
REFS = [
    *("office", "late", "room", "room_a", "room_b", "site", "floor_1", "node_a", "node_b", "annex"),
    *("meeting", "cleaning", "visit", "hours", "closed"),
]


def template(**changes: Any) -> dict[str, Any]:
    document = copy.deepcopy(FULL)
    document.update(changes)
    return document


def apply(s: SchedulerSession, document: dict[str, Any] | str | None = None, **options: Any) -> TemplateAppliedOut:
    given: dict[str, Any] = {"parameters": {"seats": 8}, **options}
    return s.templates.apply(TemplateApplyIn(template=FULL if document is None else document, **given))


def issues(error: pytest.ExceptionInfo[ValidationFailed]) -> list[tuple[str, str, str | None]]:
    return [
        (".".join(str(p) for p in i.path), i.code, str(i.params["reason"]) if "reason" in i.params else None)
        for i in error.value.issues
    ]


@pytest.fixture
def clock_s(db: Database) -> Iterator[SchedulerSession]:
    """Alice, on 2027-01-15 at noon in St. John's."""
    noon = datetime(2027, 1, 15, 15, 30, tzinfo=UTC)
    with Scheduler(db, load_entry_points=False, clock=lambda: noon).session("acme", ALICE) as session:
        yield session


def test_a_template_applies_section_by_section(clock_s: SchedulerSession) -> None:
    s = clock_s
    applied = apply(s)
    refs = applied.refs
    assert list(refs) == REFS and not applied.dry_run and applied.warnings == []
    ws = applied.workspace
    assert (ws.name, ws.time_zone, ws.description) == ("Lab", "America/St_Johns", None)
    assert s.calendars.get(refs["late"]).parent_id == refs["office"]
    room = s.resource_types.get(refs["room"])
    assert (room.name, room.capacity_unit, room.calendar_id) == ("Room", "seats", refs["office"])
    a, b = s.resources.get(refs["room_a"]), s.resources.get(refs["room_b"])
    assert (a.capacity, a.fields, a.calendar_id) == (Decimal(8), {"floor": 1}, None)
    assert (b.capacity, b.fields, b.calendar_id) == (Decimal(1), {"floor": 2}, refs["late"])
    nodes = {n.id: n for n in s.nodes.list(ws.id)}
    assert [nodes[refs[r]].parent_id for r in ("site", "floor_1", "node_a", "node_b", "annex")] == [
        None,
        refs["site"],
        refs["floor_1"],
        refs["site"],
        None,
    ]
    assert nodes[refs["node_a"]].resource_id == refs["room_a"]
    assert [nodes[refs["floor_1"]].position, nodes[refs["node_b"]].position] == [0, 1]
    meeting = s.booking_types.get(refs["meeting"])
    assert meeting.workspace_id == ws.id and meeting.external_id == "lab-meeting"
    assert [r.model_dump(exclude_none=True)["kind"] for r in meeting.rules] == ["duration", "overlap"]
    assert meeting.rules[1].model_dump()["booking_type_ids"] == [refs["meeting"]]
    assert s.booking_types.get(refs["cleaning"]).rules[0].model_dump()["booking_type_ids"] == [refs["visit"]]
    quota = s.quotas.get(refs["hours"])
    assert quota.booking_type_ids == [refs["meeting"]]
    (allowance,) = s.quota_allowances.list(refs["hours"]).items
    assert (allowance.subject, allowance.amount) == (str(refs["room_a"]), Decimal(20))
    closed = s.blocked_periods.get(refs["closed"])
    assert (closed.node_ids, closed.booking_type_ids) == ([refs["floor_1"]], [refs["visit"]])
    assert (closed.start, closed.end) == (  # 7 and 8 days after 2027-01-15, in St. John's (UTC-3:30)
        datetime(2027, 1, 22, 3, 30, tzinfo=UTC),
        datetime(2027, 1, 23, 15, 30, tzinfo=UTC),
    )
    (assignment,) = s.role_assignments.list(workspace_id=ws.id).items
    assert (assignment.role.preset, assignment.principal.kind) == ("member", "everyone")


def test_the_events_are_logged_in_the_documents_order(clock_s: SchedulerSession, db: Database) -> None:
    with db.session("acme") as session:
        before = session.scalar(select(func.coalesce(func.max(Event.seq), 0))) or 0
    apply(clock_s)
    with db.session("acme") as session:
        logged = [e.type for e in session.scalars(select(Event).where(Event.seq > before).order_by(Event.seq))]
    assert logged[0] == "workspace.created"
    assert logged[1:5] == ["calendar.created", "calendar.created", "resource_type.created", "resource.created"]
    kinds = [kind.split(".")[0] for kind in logged]
    assert kinds.index("node") < kinds.index("booking_type") < kinds.index("quota") < kinds.index("blocked_period")
    assert (
        logged.count("booking_type.updated") == 2
    )  # the two types whose rules name types, given them once all are made
    assert logged[-1] == "role_assignment.created"
    assert "role.created" in logged  # the missing presets


def test_parameters_and_the_locale(clock_s: SchedulerSession) -> None:
    applied = apply(clock_s, locale="de-AT", parameters={"seats": 3, "site": "Erlangen"})
    assert (applied.workspace.name, applied.workspace.description) == ("Labor", "Erlangen")
    room = clock_s.resource_types.get(applied.refs["room"])
    assert (room.name, room.field_defs[0].label) == ("Raum", "Etage")
    assert clock_s.resources.get(applied.refs["room_a"]).capacity == Decimal(3)


def test_parameters_are_checked_as_fields(clock_s: SchedulerSession) -> None:
    with pytest.raises(ValidationFailed) as caught:
        apply(clock_s, parameters={"site": 5, "extra": 1})
    assert issues(caught) == [
        ("parameters.seats", "field.required", None),
        ("parameters.site", "field.invalid_type", None),
        ("parameters.extra", "field.unknown", None),
    ]


def counts(db: Database) -> dict[str, int]:
    """Rows per table of the database: the metadata also holds the tables of plugins imported in this process but not
    migrated here (another package's, when the app's command extension loaded it)."""
    with db.engine.connect() as connection:
        present = set(inspect(connection).get_table_names())
        return {
            table.name: connection.scalar(text(f'SELECT count(*) FROM "{table.name}"')) or 0
            for table in Base.metadata.sorted_tables
            if table.name in present
        }


def test_a_failure_at_the_last_item_leaves_nothing(db: Database) -> None:
    """Gina holds every permission tenant-wide but `booking.view_private`, so not every permission of `owner`."""
    hooks = DecideHooks()
    with Scheduler(db, load_entry_points=False).session("acme", User(id="setup")) as setup:
        setup.roles.presets()
        almost = [p for p in PERMISSIONS if p != "booking.view_private"]  # enough for `member`, not for `owner`
        role = setup.roles.create(RoleIn(name="Setup", permissions=almost))
        setup.role_assignments.create(RoleAssignmentIn(role_id=role.id, principal=Principal(kind="user", id="gina")))
        setup.webhooks.create(WebhookIn(url="https://hooks.example.com/open-scheduler"))
    heard: list[tuple[str, int]] = []
    remove = db.add_commit_listener(lambda tenant, seq: heard.append((tenant, seq)))
    before = counts(db)
    owner = [
        {"preset": "member", "principal": {"kind": "everyone"}},
        {"preset": "owner", "principal": {"kind": "user", "id": "x"}},
    ]
    try:
        with (
            Scheduler(db, hooks, load_entry_points=False).session("acme", User(id="gina")) as gina,
            pytest.raises(Forbidden),
        ):
            apply(gina, template(assignments=owner))
    finally:
        remove()
    assert counts(db) == before and heard == []


def test_a_dry_run_answers_and_leaves_nothing(clock_s: SchedulerSession, db: Database) -> None:
    clock_s.roles.presets()
    before = counts(db)
    dry = apply(clock_s, dry_run=True)
    assert dry.dry_run and list(dry.refs) == REFS and dry.workspace.name == "Lab"
    assert counts(db) == before
    real = apply(clock_s)
    assert list(real.refs) == list(dry.refs)


def test_errors_point_into_the_document(s: SchedulerSession) -> None:
    def refused(document: dict[str, Any]) -> list[tuple[str, str, str | None]]:
        with pytest.raises(ValidationFailed) as caught:
            apply(s, document)
        return issues(caught)

    meeting = {"ref": "meeting", "name": "M", "rules": [{"kind": "duration", "min": "half an hour"}]}
    bad_rule = template(booking_types=[meeting], blocked_periods=[])
    assert refused(bad_rule) == [("template.booking_types.0.rules.0.min", "value.invalid", "duration")]
    bad_field = copy.deepcopy(FULL["resource_types"])
    bad_field[0]["field_defs"][0]["key"] = "Floor"
    assert refused(template(resource_types=bad_field))[0][:2] == (
        "template.resource_types.0.field_defs.0.key",
        "value.invalid",
    )
    quota = {"name": "Hours", "unit": "hours", "per": "workspace", "period": "year"}
    assert refused(template(quotas=[quota])) == [("template.quotas.0.booking_types", "value.invalid", "missing")]
    tree = [{"label": "Site"}, {"label": "Annex", "children": [{"ref": "empty"}]}]
    blocked = template(tree=tree, blocked_periods=[])
    assert refused(blocked) == [("template.tree.1.children.0", "node.invalid_kind", "resource_id_or_label")]
    assert refused(template(format=2)) == [("template.format", "value.invalid", "unknown_format")]
    with pytest.raises(ValidationFailed) as caught:
        apply(s, "demo.nothing")
    assert issues(caught) == [("template", "reference.not_found", None)]


def test_a_workspace_scoped_external_id_taken_is_a_422_at_its_place(s: SchedulerSession) -> None:
    apply(s)
    with pytest.raises(ValidationFailed) as caught:
        apply(s)
    assert issues(caught) == [("template.booking_types.0.external_id", "external_id.taken", None)]


def test_applying_needs_tenant_admin_and_what_each_step_asks(db: Database) -> None:
    hooks = DecideHooks()
    with Scheduler(db, load_entry_points=False).session("acme", User(id="setup")) as setup:
        setup.roles.presets()
        admin = setup.roles.create(RoleIn(name="Tenant admin only", permissions=["tenant.admin"]))
        setup.role_assignments.create(RoleAssignmentIn(role_id=admin.id, principal=Principal(kind="user", id="tess")))
    before = counts(db)
    scheduler = Scheduler(db, hooks, load_entry_points=False)
    with scheduler.session("acme", User(id="nobody")) as nobody, pytest.raises(Forbidden):
        apply(nobody)
    with scheduler.session("acme", User(id="tess")) as tess, pytest.raises(Forbidden):
        apply(tess)  # the workspace is hers to make, its booking types aren't (spec §19)
    assert counts(db) == before


def test_a_templates_id_is_never_kept(s: SchedulerSession) -> None:
    given = uuid.UUID("5f0c0d7e-1111-4222-8333-944455556666")
    types = copy.deepcopy(FULL["resource_types"])
    types[0]["id"] = str(given)
    applied = apply(s, template(resource_types=types))
    assert applied.refs["room"] != given


def test_a_document_nested_deeper_than_python_recurses_is_too_deep(s: SchedulerSession) -> None:
    """A Python caller's document never went through a JSON parser: checking it must not recurse either."""
    deep: Any = "bottom"
    for _ in range(10_000):
        deep = [deep]
    with pytest.raises(ValidationFailed) as caught:
        apply(s, template(workspace={"name": "Deep", "metadata": {"deep": deep}}))
    assert [reason for _, _, reason in issues(caught)] == ["too_deep"]


class Notes:
    """A plugin installed after the tenant's presets were made: its permission is in the member preset."""

    OPEN_SCHEDULER_NAME = "notes"
    OPEN_SCHEDULER_REQUIRES = ">=0.1.0.dev0,<0.2"

    @hookimpl
    def permissions(self) -> list[Permission]:
        return [Permission("notes.add", presets=("member",))]


def test_applying_makes_the_missing_presets_and_leaves_the_others_as_they_are(db: Database) -> None:
    """Review I3: an assignment needs its preset, so applying makes the presets the tenant lacks (spec §13.1); the
    presets it has keep their permissions, which only an admin's `POST /v1/roles/presets` catches up (§5.2)."""
    with Scheduler(db, load_entry_points=False).session("acme", ALICE) as before:
        before.roles.presets()
        before.roles.delete(before.roles.list(preset="viewer").items[0].id)
    document = {
        "format": 1,
        "name": "Shared",
        "workspace": {"name": "Shared"},
        "assignments": [{"preset": "viewer", "principal": {"kind": "everyone"}}],
    }
    with Scheduler(db, load_entry_points=False, plugins=[Notes()]).session("acme", ALICE) as s:
        s.templates.apply(TemplateApplyIn(template=document))
        roles = {str(role.preset): role.permissions for role in s.roles.list().items if role.preset}
    assert sorted(roles) == ["admin", "approver", "member", "owner", "planner", "viewer"]
    assert "notes.add" not in roles["member"]  # not caught up
    assert "notes.add" not in roles["viewer"]  # made with the model's viewer preset, which doesn't have it


def _meeting_rules_after_a_left_out_one(document: dict[str, Any]) -> None:
    document["booking_types"][0]["rules"].insert(0, {"$param": "site"})
    document["booking_types"][0]["rules"][1]["min"] = "half an hour"


def _nodes_after_a_left_out_one(document: dict[str, Any]) -> None:
    document["blocked_periods"][0]["nodes"] = [{"$param": "site"}, "not-a-node"]


def _field_defs_after_a_left_out_one(document: dict[str, Any]) -> None:
    document["resource_types"][0]["field_defs"].insert(0, {"$param": "site"})
    document["resource_types"][0]["field_defs"][1]["key"] = "Not a key"


@pytest.mark.parametrize(
    ("change", "where"),
    [
        (_meeting_rules_after_a_left_out_one, "template.booking_types.0.rules.1.min"),
        (_nodes_after_a_left_out_one, "template.blocked_periods.0.nodes.1"),
        (_field_defs_after_a_left_out_one, "template.resource_types.0.field_defs.1.key"),
    ],
)
def test_an_error_after_an_element_a_parameter_left_out_is_at_its_own_place(
    clock_s: SchedulerSession, change: Callable[[dict[str, Any]], None], where: str
) -> None:
    """Review I6: an optional `$param` that isn't given leaves its list element out, and the elements after it move
    up; an error about one of them is still at its own index in the template."""
    document = template()
    change(document)
    with pytest.raises(ValidationFailed) as caught:
        apply(clock_s, document)  # without `site`
    assert [path for path, _, _ in issues(caught)] == [where]

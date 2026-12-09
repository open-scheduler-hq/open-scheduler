"""The round trip (M4 spec §13.4): applying a workspace's export in its own tenant gives a workspace whose export is the
same, and makes no calendar, resource type or resource: the export's carry their ids, so applying uses them.

An export without resources still lists the resource types and calendars the resources use, so another tenant gets
them; the workspace it makes has no resources, so its own export lists none: the same document, but for those two."""

import itertools
from typing import Any

from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st

from open_scheduler.hooks import User
from open_scheduler.schemas import TemplateApplyIn
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database

from ..plugins.kinds import KINDS
from ..service.test_template_apply import counts
from ..service.test_template_export import build_office

SHARED = ("os_calendar", "os_resource_type", "os_resource")
TENANTS = itertools.count()


def shared(db: Database) -> dict[str, int]:
    found = counts(db)
    return {name: found[name] for name in SHARED}


def again(s: SchedulerSession, document: dict[str, Any], *, resources: bool) -> dict[str, Any]:
    """The export of the workspace that applying `document` makes."""
    applied = s.templates.apply(TemplateApplyIn(template=document))
    return s.templates.export(applied.workspace.id, resources=resources)


def same(first: dict[str, Any], *, resources: bool) -> dict[str, Any]:
    """What exporting the workspace that `first` makes gives: `first`, without its types and calendars if it has no
    resources (nothing in the new workspace uses them)."""
    return first if resources else {**first, "calendars": [], "resource_types": []}


def test_an_export_applied_in_its_tenant_exports_the_same(db: Database) -> None:
    with Scheduler(db, load_entry_points=False, plugins=[KINDS]).session("acme", User(id="alice")) as s:
        office = build_office(s)
        before = shared(db)
        for resources in (False, True):
            first = s.templates.export(office.workspace.id, resources=resources)
            assert first["resource_types"]  # an export without resources lists them too
            assert again(s, first, resources=resources) == same(first, resources=resources)
        assert shared(db) == before


NAMES = st.sampled_from(["Room", "room", "Räume", "Desk 1", "日本", "A", "Wing"])
ZONES = st.sampled_from(["UTC", "Europe/Berlin", "America/St_Johns", "Asia/Kolkata"])
FIELD_DEFS: list[dict[str, Any]] = [
    {"key": "team", "label": "Team", "type": "text"},
    {"key": "size", "label": "Size", "type": "number", "required": True},
    {"key": "ok", "label": "OK", "type": "boolean", "private": True},
    {
        "key": "kind",
        "label": "Kind",
        "type": "select",
        "options": [{"value": "a", "label": "A"}, {"value": "b", "label": "B"}],
    },
]
VALUES: dict[str, st.SearchStrategy[object]] = {
    "text": st.sampled_from(["x", "Ünï", ""]),
    "number": st.integers(-5, 500),
    "boolean": st.booleans(),
    "select": st.sampled_from(["a", "b"]),
}
MARCH = ("2027-03-01T00:00:00Z", "2027-03-02T12:30:00Z")


@st.composite
def templates(draw: st.DrawFn) -> dict[str, Any]:
    """A template with calendars (some with parents), resource types with field definitions, resources with values,
    a tree (groups, resources, groups under resources), booking types with duration, notice and overlap rules, quotas
    and blocked periods on groups."""
    numbers = itertools.count()

    def ref() -> str:
        return f"r{next(numbers)}"

    calendars: list[dict[str, Any]] = []
    for _ in range(draw(st.integers(0, 3))):
        calendar: dict[str, Any] = {"ref": ref(), "name": draw(NAMES)}
        if calendars and draw(st.booleans()):
            calendar["parent"] = {"$ref": draw(st.sampled_from(calendars))["ref"]}
        else:
            calendar["time_zone"] = draw(ZONES)
        if draw(st.booleans()):
            calendar["weeks"] = [
                {"days": {"mon": [{"start": "08:00", "end": "12:30"}], "fri": [{"start": "09:00", "end": "24:00"}]}}
            ]
        calendars.append(calendar)
    types: list[dict[str, Any]] = []
    for _ in range(draw(st.integers(1, 3))):
        defs = draw(st.lists(st.sampled_from(FIELD_DEFS), max_size=3, unique_by=lambda d: str(d["key"])))
        kind: dict[str, Any] = {"ref": ref(), "name": draw(NAMES), "field_defs": defs}
        if calendars and draw(st.booleans()):
            kind["calendar"] = {"$ref": draw(st.sampled_from(calendars))["ref"]}
        if draw(st.booleans()):
            kind |= {"capacity_unit": "seats", "default_capacity": draw(st.integers(1, 20))}
        types.append(kind)
    resources: list[dict[str, Any]] = []
    for _ in range(draw(st.integers(1, 4))):
        kind = draw(st.sampled_from(types))
        defs = kind["field_defs"]
        values = {d["key"]: draw(VALUES[d["type"]]) for d in defs if d.get("required") or draw(st.booleans())}
        resource: dict[str, Any] = {"ref": ref(), "type": {"$ref": kind["ref"]}, "name": draw(NAMES), "fields": values}
        if draw(st.booleans()):
            resource["capacity"] = draw(st.integers(1, 10))
        resources.append(resource)
    nodes: list[dict[str, Any]] = []  # in document order; each with its parent's index
    parents: list[int | None] = []
    unplaced = [r["ref"] for r in resources]
    groups: list[str] = []
    for _ in range(draw(st.integers(0, 6))):
        parent = draw(st.sampled_from([None, *range(len(nodes))]))
        if unplaced and draw(st.booleans()):
            nodes.append({"resource": {"$ref": unplaced.pop(draw(st.integers(0, len(unplaced) - 1)))}})
        else:
            group = ref()
            groups.append(group)
            nodes.append({"ref": group, "label": draw(NAMES)})
        parents.append(parent)
    tree: list[dict[str, Any]] = []
    for node, parent in zip(nodes, parents, strict=True):
        (tree if parent is None else nodes[parent].setdefault("children", [])).append(node)
    booking_refs = [ref() for _ in range(draw(st.integers(1, 3)))]
    booking_types: list[dict[str, Any]] = []
    for booking_ref in booking_refs:
        rules: list[dict[str, Any]] = []
        if draw(st.booleans()):
            rules.append({"kind": "duration", "max": draw(st.sampled_from(["PT2H", "P1D", "PT30M"]))})
        if draw(st.booleans()):
            rules.append({"kind": "notice", "min": "PT1H", "on_violation": "warn"})
        if draw(st.booleans()):
            named = draw(st.lists(st.sampled_from(booking_refs), unique=True))
            rules.append({"kind": "overlap", "booking_types": [{"$ref": r} for r in named]})
        booking_types.append({"ref": booking_ref, "name": draw(NAMES), "rules": draw(st.permutations(rules))})
    quotas: list[dict[str, Any]] = []
    for _ in range(draw(st.integers(0, 2))):
        unit = draw(st.sampled_from(["hours", "bookings", "days"]))
        per = draw(st.sampled_from(["resource", "user", "workspace"]))
        period = draw(st.sampled_from(["year", "month", "none"]))
        quota: dict[str, Any] = {
            "ref": ref(),
            "name": draw(NAMES),
            "booking_types": [
                {"$ref": r} for r in draw(st.lists(st.sampled_from(booking_refs), min_size=1, unique=True))
            ],
            "unit": unit,
            "per": per,
            "period": period,
            **({"allowance": draw(st.integers(0, 40))} if draw(st.booleans()) else {}),
        }
        # The settings over time (M8 spec §4), in combinations the server takes.
        if period != "none" and draw(st.booleans()):
            quota["carry_over"] = {"max": draw(st.sampled_from([None, 5, 2.5])), "expires_after": "P3M"}
        if per == "resource" and period != "none" and draw(st.booleans()):
            quota["pro_rate"] = {"start_field": "joined", "by": draw(st.sampled_from(["full_months", "days"]))}
        if unit == "hours" and draw(st.booleans()):
            quota["weight"] = "share"
        if draw(st.booleans()):
            quota["balances"] = "own"
        quotas.append(quota)
    blocked_periods = [
        {
            "ref": ref(),
            "name": draw(NAMES),
            "start": MARCH[0],
            "end": MARCH[1],
            "booking_types": [{"$ref": r} for r in draw(st.lists(st.sampled_from(booking_refs), unique=True))],
            "nodes": [{"$ref": g} for g in draw(st.lists(st.sampled_from(groups), unique=True))] if groups else [],
        }
        for _ in range(draw(st.integers(0, 2)))
    ]
    workspace = {"name": draw(NAMES), "time_zone": draw(ZONES), **({"description": "D"} if draw(st.booleans()) else {})}
    return {
        "format": 1,
        "name": "Generated",
        "workspace": workspace,
        "calendars": calendars,
        "resource_types": types,
        "resources": resources,
        "tree": tree,
        "booking_types": booking_types,
        "quotas": quotas,
        "blocked_periods": blocked_periods,
    }


def test_generated_templates_apply_and_their_exports_round_trip(db: Database) -> None:
    scheduler = Scheduler(db, load_entry_points=False)

    @settings(
        max_examples=25 if db.engine.dialect.name == "sqlite" else 5,
        deadline=None,
        suppress_health_check=[HealthCheck.too_slow, HealthCheck.data_too_large],
    )
    @given(template=templates(), resources=st.booleans())
    def check(template: dict[str, Any], resources: bool) -> None:
        with scheduler.session(f"round-trip-{next(TENANTS)}", User(id="alice")) as s:
            before = counts(db)
            s.templates.apply(TemplateApplyIn(template=template, dry_run=True))
            assert counts(db) == before
            made = s.templates.apply(TemplateApplyIn(template=template))
            first = s.templates.export(made.workspace.id, resources=resources)
            kept = shared(db)
            assert again(s, first, resources=resources) == same(first, resources=resources)
            assert shared(db) == kept

    check()

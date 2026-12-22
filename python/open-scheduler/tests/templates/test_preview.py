"""A template's preview (M9 spec §3.5): structured facts about what applying it would make, read from the document
itself with the parameters given, in a locale, for any template: one written by AI, a file or a pack's."""

import copy
import json
import time
from pathlib import Path
from typing import Any

from open_scheduler.templates import template_preview

HERE = Path(__file__).parent
LAB: dict[str, Any] = json.loads((HERE / "lab.json").read_text())


def test_a_lab_previews_its_types_tree_rules_and_samples() -> None:
    got = template_preview(LAB, locale="en", parameters={})
    assert (got.workspace.name, got.workspace.time_zone) == ("Lab", "Europe/Berlin")
    assert got.workspace.views == {"default": "timeline", "range": "week"}
    [kind] = got.resource_types
    assert (kind.name, kind.resources) == ("Microscope", 3)
    assert ("qualified", "Qualified users", "principals", False) in {
        (f.key, f.name, f.type, f.required) for f in kind.fields
    }
    [booking] = got.booking_types
    assert (booking.name, booking.color, booking.granularity, booking.approval_stages) == (
        "Booking",
        "#2563eb",
        "minute",
        1,
    )
    assert {r.kind for r in booking.rules} == {"notice", "allowed_users"}
    notice = next(r for r in booking.rules if r.kind == "notice")
    assert (notice.settings, notice.on_violation) == ({"min": "P1D", "max": "P14D"}, "reject")
    assert [(a.role, a.principal) for a in got.assignments] == [("member", None)]
    assert got.samples == 2


def test_parameters_and_defaults_fill_param_and_texts_follow_the_locale() -> None:
    assert template_preview(LAB, locale="de", parameters={}).workspace.time_zone == "Europe/Berlin"
    got = template_preview(LAB, locale="de", parameters={"time_zone": "Asia/Tokyo"})
    assert (got.workspace.name, got.workspace.time_zone) == ("Labor", "Asia/Tokyo")
    assert got.resource_types[0].fields[0].name == "Eingewiesene Personen"
    absent = template_preview(LAB, locale="en", parameters={"time_zone": None})
    assert absent.workspace.time_zone is None  # a given null leaves the parameter out, as applying does


def test_a_ref_reads_as_the_referred_items_name_and_the_tree_stops_at_three_levels() -> None:
    [lab] = template_preview(LAB, locale="en", parameters={}).tree
    assert lab.label == "Lab" and [child.resource for child in lab.children] == [
        "Microscope 1",
        "Microscope 2",
        "Microscope 3",
    ]
    deep = copy.deepcopy(LAB)
    rooms = [{"label": f"Room {i}"} for i in range(4)]
    deep["tree"] = [
        {"label": "Site", "children": [{"label": "Building", "children": [{"label": "Floor", "children": rooms}]}]}
    ]
    [site] = template_preview(deep, locale="en", parameters={}).tree
    [building] = site.children
    [floor] = building.children
    assert (floor.label, floor.children, floor.more) == ("Floor", [], 4)


def test_quotas_blocked_periods_and_a_plugins_rule() -> None:
    doc = copy.deepcopy(LAB)
    doc["booking_types"][0]["rules"].append(
        {"kind": "plugin", "name": "acme.quiet", "params": {"max_volume": 3}, "on_violation": "warn"}
    )
    doc["quotas"] = [
        {
            "name": "Hours",
            "booking_types": [{"$ref": "booking"}],
            "unit": "hours",
            "per": "resource",
            "period": "year",
            "allowance": 20,
        }
    ]
    doc["blocked_periods"] = [{"name": "Maintenance", "start": "2027-01-04T08:00:00Z", "end": "2027-01-04T12:00:00Z"}]
    got = template_preview(doc, locale="en", parameters={})
    assert got.booking_types[0].quotas == ["Hours"]  # the quotas that count the type
    plugin = next(r for r in got.booking_types[0].rules if r.kind == "acme.quiet")
    assert (plugin.settings, plugin.on_violation) == ({"max_volume": 3}, "warn")
    [quota] = got.quotas
    assert (quota.name, quota.booking_types, quota.allowance, quota.unit, quota.per, quota.period) == (
        "Hours",
        ["Booking"],
        20,
        "hours",
        "resource",
        "year",
    )
    assert [(b.name, b.start) for b in got.blocked_periods] == [("Maintenance", "2027-01-04T08:00:00Z")]


def test_approval_is_required_with_its_stages_or_one_implicit_stage() -> None:
    """`approval: required` without stages is one implicit stage; `approval: none` has none, whatever
    stages it lists (they're used only while approval is required)."""
    doc = copy.deepcopy(LAB)
    kind = doc["booking_types"][0]
    kind["approval"], kind["approval_stages"] = "required", []
    assert template_preview(doc, locale="en", parameters={}).booking_types[0].approval_stages == 1
    kind.pop("approval_stages")
    assert template_preview(doc, locale="en", parameters={}).booking_types[0].approval_stages == 1
    kind["approval"] = "none"
    kind["approval_stages"] = [{"key": "head", "label": "Head", "approvers": {"permission": "booking.approve"}}]
    assert template_preview(doc, locale="en", parameters={}).booking_types[0].approval_stages == 0
    kind["approval"] = {"$param": "approve"}
    doc["parameters"] = [{"key": "approve", "label": "Approve", "type": "text", "default": "required"}]
    assert template_preview(doc, locale="en", parameters={}).booking_types[0].approval_stages == 1


def test_a_quotas_booking_types_from_an_absent_or_odd_parameter_are_no_names() -> None:
    """`booking_types` from a `$param` without a value, or a text, never fails the preview."""
    doc = copy.deepcopy(LAB)
    doc["parameters"] = [{"key": "k", "label": "K", "type": "text"}]
    doc["quotas"] = [{"name": "Hours", "booking_types": {"$param": "k"}, "unit": "hours", "allowance": 20}]
    assert template_preview(doc, locale="en", parameters={}).quotas[0].booking_types == []
    assert template_preview(doc, locale="en", parameters={"k": "abc"}).quotas[0].booking_types == []


def test_a_relative_blocked_period_is_the_time_it_would_be_made_at_in_the_workspaces_zone() -> None:
    """A `$relative` start or end reads as the instant applying the template now would make, in the
    workspace's zone, so a screen can word it as a date."""
    from datetime import datetime
    from zoneinfo import ZoneInfo

    doc = copy.deepcopy(LAB)
    doc["blocked_periods"] = [
        {
            "name": "Year end",
            "start": {"$relative": {"anchor": "year", "years": 1, "days": -8}},
            "end": {"$relative": {"anchor": "year", "years": 1, "days": 1}},
        }
    ]
    [period] = template_preview(doc, locale="en", parameters={}).blocked_periods
    year = datetime.now(ZoneInfo("Europe/Berlin")).year
    assert (period.start, period.end) == (f"{year}-12-24T00:00:00+01:00", f"{year + 1}-01-02T00:00:00+01:00")


def test_a_large_document_is_previewed_in_linear_time() -> None:
    """Each booking type names the quotas that count it, and each resource type counts its resources: looked up, not
    searched for each type (1000 types and quotas naming 50 each took 30 seconds)."""
    kinds, quotas, named = 1000, 1000, 50
    document = {
        "format": 1,
        "name": "T",
        "workspace": {"name": "W"},
        "resource_types": [{"ref": f"t{i}", "name": f"T{i}"} for i in range(kinds)],
        "resources": [{"ref": f"r{i}", "type": {"$ref": f"t{i % 7}"}, "name": f"R{i}"} for i in range(kinds)],
        "booking_types": [{"ref": f"b{i}", "name": f"B{i}"} for i in range(kinds)],
        "quotas": [
            {
                "name": f"Q{i}",
                "booking_types": [{"$ref": f"b{(i + j) % kinds}"} for j in range(named)],
                "unit": "days",
                "per": "resource",
                "period": "year",
                "allowance": 1,
            }
            for i in range(quotas)
        ],
    }
    began = time.perf_counter()
    preview = template_preview(document, locale="en", parameters={})
    assert time.perf_counter() - began < 3  # about 0.05 seconds
    assert preview.booking_types[0].quotas == [f"Q{i}" for i in range(quotas) if (0 - i) % kinds < named]
    assert preview.booking_types[0].quotas[:2] == ["Q0", "Q951"]
    assert [t.resources for t in preview.resource_types[:8]] == [143, 143, 143, 143, 143, 143, 142, 0]

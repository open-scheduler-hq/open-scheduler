"""Checking a template without a database (M4 spec §13.1, §13.4: "Pack templates are checked at startup for their
structure, refs and parameters"). Every issue is a path into the document, starting at `template`, and all of them
come back at once."""

import copy
import json
import tracemalloc
from typing import Any

from hypothesis import given, settings
from hypothesis import strategies as st

from open_scheduler.templates import (
    MAX_BYTES,
    check_document,
    is_substitution,
    localized,
    parameter_defs,
    refs_of,
)

# The spec's example (§13.1).
EXAMPLE: dict[str, Any] = {
    "format": 1,
    "name": {"en": "Meeting rooms", "de": "Besprechungsräume"},
    "description": {"en": "Rooms by building, booked in half hours."},
    "parameters": [
        {"key": "seats", "label": {"en": "Seats per room", "de": "Plätze pro Raum"}, "type": "number", "required": True}
    ],
    "workspace": {"name": {"en": "Rooms", "de": "Räume"}, "time_zone": "Europe/Berlin"},
    "calendars": [],
    "resource_types": [{"ref": "room", "name": {"en": "Room", "de": "Raum"}, "capacity_unit": "seats"}],
    "resources": [{"ref": "room_a", "type": {"$ref": "room"}, "name": "Room A", "capacity": {"$param": "seats"}}],
    "tree": [{"label": "Building A", "children": [{"resource": {"$ref": "room_a"}}]}],
    "booking_types": [{"ref": "meeting", "name": "Meeting", "color": "#2563eb", "granularity": "minute"}],
    "quotas": [],
    "blocked_periods": [],
    "assignments": [{"preset": "member", "principal": {"kind": "everyone"}}],
    "bookings": [
        {
            "type": {"$ref": "meeting"},
            "resources": [{"$ref": "room_a"}],
            "start": {"$relative": {"days": 1, "time": "10:00"}},
            "end": {"$relative": {"days": 1, "time": "11:00"}},
        }
    ],
}


def example(**changes: Any) -> dict[str, Any]:
    document = copy.deepcopy(EXAMPLE)
    document.update(changes)
    return document


def found(document: object) -> list[tuple[str, str]]:
    """Each issue as (dotted path, reason or code)."""
    return [
        (".".join(str(part) for part in issue.path), str(issue.params.get("reason", issue.code)))
        for issue in check_document(document)
    ]


def test_the_specs_example_passes() -> None:
    assert check_document(EXAMPLE) == []


def test_a_document_must_be_an_object_of_known_sections() -> None:
    assert found([]) == [("template", "dict_type")]
    assert found(example(calendars={})) == [("template.calendars", "list_type")]
    assert found(example(resources=["Room A"])) == [  # and its ref is gone
        ("template.resources.0", "dict_type"),
        ("template.tree.0.children.0.resource", "unknown_ref"),
        ("template.bookings.0.resources.0", "unknown_ref"),
    ]
    assert found(example(workspace="Rooms")) == [("template.workspace", "dict_type")]
    assert found(example(colour="red")) == [("template.colour", "extra_forbidden")]
    missing = copy.deepcopy(EXAMPLE)
    del missing["name"], missing["workspace"]
    assert found(missing) == [("template.name", "missing"), ("template.workspace", "missing")]


def test_format_must_be_one() -> None:
    for value in (2, "1", True, 1.0, None):
        assert found(example(format=value)) == [("template.format", "unknown_format")]
    missing = copy.deepcopy(EXAMPLE)
    del missing["format"]
    assert found(missing) == [("template.format", "missing")]


def test_the_limits() -> None:
    big = example(workspace={"name": "Rooms", "metadata": {"text": "x" * MAX_BYTES}})
    assert found(big) == [("template", "too_large")]
    assert check_document(big)[0].params["max_bytes"] == MAX_BYTES
    many = example(calendars=[{"name": f"C{n}"} for n in range(1_001)])
    assert found(many) == [("template.calendars", "too_long")]
    assert check_document(many)[0].params["max_length"] == 1_000
    bookings = example(bookings=[{"type": {"$ref": "meeting"}} for _ in range(501)])
    assert found(bookings) == [("template.bookings", "too_long")]
    parameters = example(parameters=[{"key": f"p{n}", "label": "P", "type": "text"} for n in range(51)])
    assert found(parameters) == [
        ("template.parameters", "too_long"),
        ("template.resources.0.capacity", "unknown_param"),
    ]
    nodes = example(tree=[{"label": "Site", "children": [{"label": f"Room {n}"} for n in range(1_000)]}])
    assert found(nodes) == [("template.tree", "too_long")]
    assert found(example(tree=[{"label": "Site", "children": [{"label": f"Room {n}"} for n in range(999)]}])) == []


def test_a_document_past_the_limit_is_refused_as_it_is_counted() -> None:
    """Far past 1 MiB, a document is refused while its values and texts are counted, before it's written out as JSON
    and without a path per value: checking it takes little memory however big it is."""
    many_values = example(workspace={"name": "Rooms", "metadata": {"x": [0] * 1_200_000}})
    long_texts = example(workspace={"name": "Rooms", "metadata": {"x": ["y" * 1_000] * 2_000}})
    for document in (many_values, long_texts):
        tracemalloc.start()
        try:
            assert found(document) == [("template", "too_large")]
            peak = tracemalloc.get_traced_memory()[1]
        finally:
            tracemalloc.stop()
        assert peak < 1_000_000, peak


def test_a_document_just_under_the_limit_passes() -> None:
    values = example(workspace={"name": "Rooms", "metadata": {"x": [0] * 500_000}})
    text = example(workspace={"name": "Rooms", "metadata": {"x": "ü" * (MAX_BYTES // 2 - 2_000)}})  # 2 bytes each
    for document in (values, text):
        assert len(json.dumps(document, separators=(",", ":"), ensure_ascii=False).encode()) < MAX_BYTES
        assert found(document) == []


def test_values_nested_too_deep_are_refused_without_recursion() -> None:
    deep: Any = "bottom"
    for _ in range(10_000):
        deep = [deep]
    assert found(example(workspace={"name": "Rooms", "metadata": {"deep": deep}})) == [
        ("template.workspace.metadata.deep" + ".0" * 62, "too_deep")  # the 65th level from the document
    ]
    nested: Any = {"name": "Leaf"}
    for _ in range(100):
        nested = {"label": "Group", "children": [nested]}
    assert [reason for _, reason in found(example(tree=[nested]))] == ["too_deep"]


def test_refs() -> None:
    bad = example(booking_types=[{"ref": "has space", "name": "Meeting"}])
    assert ("template.booking_types.0.ref", "ref_pattern") in found(bad)
    twice = example(quotas=[{"ref": "room", "name": "Hours"}])
    assert found(twice) == [("template.quotas.0.ref", "duplicate_ref")]
    unknown = example(resources=[{"ref": "room_a", "type": {"$ref": "rom"}, "name": "Room A"}])
    assert found(unknown) == [("template.resources.0.type", "unknown_ref")]


def test_a_ref_must_name_an_item_of_the_kind_its_place_takes() -> None:
    wrong = example(resources=[{"ref": "room_a", "type": {"$ref": "meeting"}, "name": "Room A"}])
    assert found(wrong) == [("template.resources.0.type", "ref_kind")]
    assert check_document(wrong)[0].params["expected"] == "resource_type"
    rule = {"kind": "overlap", "booking_types": [{"$ref": "meeting"}, {"$ref": "room"}]}
    types = example(booking_types=[{"ref": "meeting", "name": "Meeting"}, {"name": "Other", "rules": [rule]}])
    assert found(types) == [("template.booking_types.1.rules.0.booking_types.1", "ref_kind")]
    period = {"name": "Closed", "start": "2027-01-01T00:00:00Z", "end": "2027-01-02T00:00:00Z"}
    nodes = example(blocked_periods=[{**period, "nodes": [{"$ref": "room_a"}], "booking_types": [{"$ref": "room"}]}])
    assert found(nodes) == [  # in the item's order
        ("template.blocked_periods.0.nodes.0", "ref_kind"),
        ("template.blocked_periods.0.booking_types.0", "ref_kind"),
    ]
    allowance = {"subject": {"$ref": "meeting"}, "amount": 5, "valid_from": "2027-01-01"}
    quota = {"name": "Hours", "booking_types": [{"$ref": "meeting"}], "allowances": [allowance]}
    assert found(example(quotas=[quota])) == [("template.quotas.0.allowances.0.subject", "ref_kind")]
    allocation = example(
        bookings=[{"type": {"$ref": "meeting"}, "resources": [{"resource": {"$ref": "meeting"}, "amount": 1}]}]
    )
    assert found(allocation) == [("template.bookings.0.resources.0.resource", "ref_kind")]


def test_a_ref_elsewhere_names_any_kind() -> None:
    resource = {"ref": "room_a", "type": {"$ref": "room"}, "name": "A", "fields": {"x": {"$ref": "meeting"}}}
    assert found(example(resources=[resource])) == []


def test_a_calendars_parent_comes_before_it() -> None:
    calendars = [
        {"ref": "child", "name": "Child", "parent": {"$ref": "parent"}},
        {"ref": "parent", "name": "Parent", "time_zone": "Europe/Berlin"},
    ]
    assert found(example(calendars=calendars)) == [("template.calendars.0.parent", "ref_order")]
    assert found(example(calendars=calendars[::-1])) == []


def test_params_and_substitutions() -> None:
    unknown = example(resources=[{"ref": "room_a", "type": {"$ref": "room"}, "name": {"$param": "nme"}}])
    assert found(unknown) == [("template.resources.0.name", "unknown_param")]
    for bad in ({"$ref": "room", "$param": "seats"}, {"$reff": "room"}, {"$ref": "room", "note": "x"}):
        document = example(resources=[{"ref": "room_a", "type": bad, "name": "Room A"}])
        assert found(document) == [("template.resources.0.type", "unknown_substitution")], bad
    not_a_name = example(resources=[{"ref": "room_a", "type": {"$ref": 7}, "name": "Room A"}])
    assert found(not_a_name) == [("template.resources.0.type", "unknown_substitution")]


def test_relative_times_only_where_times_go() -> None:
    relative = {"$relative": {"days": 1}}
    assert found(example(workspace={"name": "Rooms", "description": relative})) == [
        ("template.workspace.description", "relative_not_allowed")
    ]
    allowance = {"subject": "", "amount": 5, "valid_from": relative}
    quota = {"name": "Hours", "booking_types": [{"$ref": "meeting"}], "allowances": [allowance]}
    assert found(example(quotas=[quota])) == [("template.quotas.0.allowances.0.valid_from", "relative_not_allowed")]
    period = {"name": "Closed", "start": relative, "end": {"$relative": {"days": 2, "time": "24:00"}}}
    assert found(example(blocked_periods=[period])) == []


def test_relative_times_take_days_and_a_time() -> None:
    for bad in (
        {"days": 1.5},
        {"days": True},
        {"days": 3_661},
        {"days": -3_661},
        {"time": "10:00"},
        {"days": 1, "time": "25:00"},
        {"days": 1, "time": "24:01"},
        {"days": 1, "time": "9:00"},
        {"days": 1, "at": "10:00"},
        "tomorrow",
    ):
        booking = {"type": {"$ref": "meeting"}, "start": {"$relative": bad}}
        assert found(example(bookings=[booking])) == [("template.bookings.0.start", "relative")], bad
    ok = {"type": {"$ref": "meeting"}, "start": {"$relative": {"days": -3_660, "time": "00:00"}}}
    assert found(example(bookings=[ok])) == []


def test_localized_text() -> None:
    assert found(example(name={"en": "Rooms", "english": "Rooms"})) == [("template.name", "localized_text")]
    assert found(example(name={})) == [("template.name", "localized_text")]
    assert found(example(name={"en": 5})) == [("template.name", "localized_text")]
    assert found(example(name={"de_AT": "Räume", "pt-BR": "Salas"})) == []
    option = {"value": "a", "label": {"en": "A", "xx-y-": "?"}}
    field = {"key": "kind", "label": "Kind", "type": "select", "options": [option]}
    types = example(resource_types=[{"ref": "room", "name": "Room", "field_defs": [field]}])
    assert found(types) == [("template.resource_types.0.field_defs.0.options.0.label", "localized_text")]


def test_a_capacity_unit_is_localized_text() -> None:
    """It lands in sentences ("3 of 10 units free"), so a German workspace needs it in German."""
    unit = {"en": "seats", "de": "Plätze"}
    assert found(example(resource_types=[{"ref": "room", "name": "Room", "capacity_unit": unit}])) == []
    wrong = example(resource_types=[{"ref": "room", "name": "Room", "capacity_unit": {"en": "seats", "xx-y-": "?"}}])
    assert found(wrong) == [("template.resource_types.0.capacity_unit", "localized_text")]


def test_a_capacity_unit_may_have_a_singular_in_each_language() -> None:
    def unit(value: object) -> list[tuple[str, str]]:
        return found(example(resource_types=[{"ref": "room", "name": "Room", "capacity_unit": value}]))

    assert unit({"en": {"one": "seat", "other": "seats"}, "de": "Plätze"}) == []
    assert unit({"en": {"other": "seats"}}) == []
    assert unit({"en": {"one": None, "other": "seats"}}) == []  # as the API takes it, and gives it
    wrong = [("template.resource_types.0.capacity_unit", "localized_text")]
    for bad in ({"en": {"one": "seat"}}, {"en": {"other": "seats", "few": "seats"}}, {"en": {"other": 1}}, {}):
        assert unit(bad) == wrong, bad
    assert unit({"one": "seat", "other": "seats"}) == wrong  # the languages are missing
    name = {"en": {"one": "Room", "other": "Rooms"}}  # only a unit is counted
    assert found(example(name=name)) == [("template.name", "localized_text")]


def test_values_metadata_and_settings_are_left_alone() -> None:
    kept = example(
        workspace={"name": "Rooms", "metadata": {"a": {"$ref": "nowhere"}, "name": {"weird": 1}, "$x": 1}},
        resources=[{"ref": "room_a", "type": {"$ref": "room"}, "name": "A", "fields": {"name": {"en": 1}}}],
    )
    assert found(kept) == []


def test_ids_and_workspace_ids() -> None:
    assert found(example(booking_types=[{"ref": "meeting", "id": "x", "name": "Meeting"}])) == [
        ("template.booking_types.0.id", "id_not_allowed")
    ]
    assert found(example(workspace={"name": "Rooms", "id": "x"})) == [("template.workspace.id", "id_not_allowed")]
    shared = example(resource_types=[{"ref": "room", "id": "5f0c0d7e-1111-4222-8333-944455556666", "name": "Room"}])
    assert found(shared) == []
    assert found(example(quotas=[{"name": "Hours", "workspace_id": "x"}])) == [
        ("template.quotas.0.workspace_id", "extra_forbidden")
    ]
    assert found(example(tree=[{"label": "A", "parent": "x", "position": 2}])) == [
        ("template.tree.0.parent", "extra_forbidden"),
        ("template.tree.0.position", "extra_forbidden"),
    ]


def test_parameters_are_field_definitions() -> None:
    bad = example(
        parameters=[
            {"key": "Seats", "label": "Seats", "type": "number"},
            {"key": "kind", "label": "Kind", "type": "select"},
            {"key": "kind", "label": "Kind", "type": "text"},
            {"key": "ticket", "label": "Ticket", "type": "acme.ticket"},
        ]
    )
    assert found(bad) == [
        ("template.parameters.0.key", "string_pattern_mismatch"),
        ("template.parameters.1.options", "options_required"),
        ("template.parameters.2.key", "duplicate_key"),
        ("template.parameters.3.type", "field.unknown_type"),
        ("template.resources.0.capacity", "unknown_param"),  # "seats" is gone
    ]


def test_a_parameter_is_neither_unique_nor_a_resource_reference() -> None:
    bad = example(
        parameters=[
            {"key": "seats", "label": "Seats", "type": "number"},
            {"key": "code", "label": "Code", "type": "text", "unique": True},
            {"key": "lead", "label": "Lead", "type": "resource"},
        ]
    )
    assert found(bad) == [
        ("template.parameters.1.unique", "unique_on_resource_types"),
        ("template.parameters.2.type", "type_not_allowed"),
    ]


def test_several_mistakes_come_back_together() -> None:
    document = example(format=2, colour="red", resources=[{"ref": "room_a", "type": {"$ref": "rom"}, "name": "A"}])
    assert found(document) == [
        ("template.format", "unknown_format"),
        ("template.colour", "extra_forbidden"),
        ("template.resources.0.type", "unknown_ref"),
    ]


def test_refs_of_gives_each_refs_kind_and_place() -> None:
    assert refs_of(EXAMPLE) == {
        "room": ("resource_type", ("template", "resource_types", 0)),
        "room_a": ("resource", ("template", "resources", 0)),
        "meeting": ("booking_type", ("template", "booking_types", 0)),
    }
    nested = example(
        tree=[{"ref": "site", "label": "Site", "children": [{"ref": "a", "resource": {"$ref": "room_a"}}]}]
    )
    assert refs_of(nested)["a"] == ("node", ("template", "tree", 0, "children", 0))


def test_localized_picks_the_locale_then_english_then_the_first() -> None:
    text = {"de": "Raum", "en": "Room"}
    assert localized(text, "de-AT") == "Raum"
    assert localized(text, "DE") == "Raum"
    assert localized(text, "fr") == "Room"
    assert localized({"fr": "Salle", "it": "Sala"}, "de") == "Salle"
    assert localized({"de-AT": "Zimmer", "de": "Raum"}, "de-at") == "Zimmer"
    assert localized({"de_AT": "Zimmer", "de": "Raum"}, "de-AT") == "Zimmer"
    assert localized("Room", "de") == "Room"
    assert localized({"$param": "x"}, "de") == {"$param": "x"}


def test_parameter_defs_in_a_locale() -> None:
    (seats,) = parameter_defs(EXAMPLE, "de")
    assert (seats.key, seats.label, seats.type, seats.required) == ("seats", "Plätze pro Raum", "number", True)


def test_is_substitution() -> None:
    assert is_substitution({"$ref": "a"}) and is_substitution({"$anything": 1})
    assert not is_substitution({"en": "a"}) and not is_substitution("$ref")


KEYS = [
    *("format", "name", "workspace", "tree", "children", "label", "resource", "ref", "$ref", "$param", "$relative"),
    *("days", "time", "bookings", "resources", "type", "start", "parameters", "key", "metadata", "fields", "en"),
    *("calendars", "parent", "id", "booking_types", "rules", "quotas", "allowances", "subject"),
]
SCALARS = st.none() | st.booleans() | st.integers() | st.floats(allow_nan=False) | st.text(max_size=5)
JSON = st.recursive(
    SCALARS,
    lambda inner: st.lists(inner, max_size=4) | st.dictionaries(st.sampled_from(KEYS), inner, max_size=5),
    max_leaves=40,
)


@settings(max_examples=300, deadline=None)
@given(st.dictionaries(st.sampled_from(sorted(EXAMPLE)), JSON, max_size=8) | JSON)
def test_checking_never_raises(document: object) -> None:
    for issue in check_document(document):
        assert issue.path[0] == "template"
        json.dumps(issue.params)

"""Field types from plugins in the engine (M4 spec §7): definitions name a core type or an active plugin's, with
settings checked against the type's model; values go to the type's check; a type no active plugin has leaves its
fields read-only."""

import pytest
from pydantic import ValidationError

from open_scheduler.engine.fields import (
    CORE_TYPES,
    MAX_SETTINGS_BYTES,
    CustomFieldType,
    FieldDef,
    FieldOption,
    FieldType,
    Issue,
    kept_values,
    model_issues,
    validate_field_defs,
    validate_values,
)

from ..plugins.kinds import CODE, WeekdayParams


def plain_check(value: object, settings: object) -> tuple[str, dict[str, object]] | None:  # pyright: ignore[reportUnusedParameter]
    return None if value == "ok" else ("field.invalid_type", {"expected": "ok"})


PLAIN = CustomFieldType("kinds.plain", plain_check)  # a type without settings
TYPES = {"kinds.code": CODE, "kinds.plain": PLAIN}
TICKET = FieldDef(key="ticket", label="Ticket", type="kinds.code")


def test_the_core_types_are_the_seven() -> None:
    assert frozenset({"text", "number", "boolean", "date", "select", "principals", "image"}) == CORE_TYPES
    choice = FieldDef(key="a", label="A", type=FieldType.SELECT, options=[FieldOption(value="x", label="X")])
    assert choice.type == "select"


@pytest.mark.parametrize("name", ["Text", "kinds.", ".code", "kinds.code.more", "kinds-x.code", "k" * 101, ""])
def test_a_type_name_has_a_form(name: str) -> None:
    with pytest.raises(ValidationError):
        FieldDef(key="a", label="A", type=name)


def test_a_plugin_type_is_known_only_when_active() -> None:
    assert validate_field_defs([TICKET], TYPES) == []
    assert validate_field_defs([TICKET], {}) == [
        Issue("field.unknown_type", ("field_defs", 0, "type"), {"type": "kinds.code"})
    ]
    assert validate_field_defs([TICKET]) == [
        Issue("field.unknown_type", ("field_defs", 0, "type"), {"type": "kinds.code"})
    ]


def test_an_unknown_name_without_a_plugin_is_an_unknown_type() -> None:
    colour = FieldDef(key="colour", label="Colour", type="colour")
    assert validate_field_defs([colour], TYPES) == [
        Issue("field.unknown_type", ("field_defs", 0, "type"), {"type": "colour"})
    ]


def test_an_unavailable_definition_sent_back_unchanged_passes() -> None:
    assert validate_field_defs([TICKET], {}, stored=[TICKET]) == []
    changed = TICKET.model_copy(update={"label": "Issue"})
    assert [i.code for i in validate_field_defs([changed], {}, stored=[TICKET])] == ["field.unknown_type"]


def test_settings_are_checked_against_the_types_model() -> None:
    good = TICKET.model_copy(update={"settings": {"pattern": "[A-Z]+"}})
    bad = TICKET.model_copy(update={"settings": {"pattern": "("}})
    extra = TICKET.model_copy(update={"settings": {"colour": "red"}})
    assert validate_field_defs([good], TYPES) == []
    [issue] = validate_field_defs([bad], TYPES)
    assert (issue.code, issue.path, issue.params["reason"]) == (
        "value.invalid",
        ("field_defs", 0, "settings", "pattern"),
        "value_error",
    )
    [issue] = validate_field_defs([extra], TYPES)
    assert (issue.path, issue.params["reason"]) == (("field_defs", 0, "settings", "colour"), "extra_forbidden")


def test_settings_the_model_refuses_pass_when_sent_back_unchanged() -> None:
    bad = TICKET.model_copy(update={"settings": {"pattern": "("}})
    assert validate_field_defs([bad], TYPES, stored=[bad]) == []


def test_settings_on_a_type_that_takes_none_are_refused() -> None:
    text = FieldDef(key="note", label="Note", type="text", settings={"a": 1})
    plain = FieldDef(key="plain", label="Plain", type="kinds.plain", settings={"a": 1})
    assert validate_field_defs([text, plain], TYPES) == [
        Issue("value.invalid", ("field_defs", 0, "settings"), {"reason": "settings_not_allowed"}),
        Issue("value.invalid", ("field_defs", 1, "settings"), {"reason": "settings_not_allowed"}),
    ]


def test_empty_settings_are_no_settings() -> None:
    text = FieldDef(key="note", label="Note", type="text", settings={})
    assert validate_field_defs([text], TYPES) == []


def test_settings_are_json_of_at_most_4_kib() -> None:
    assert MAX_SETTINGS_BYTES == 4096
    FieldDef(key="t", label="T", type="kinds.code", settings={"pattern": "x" * 4000})
    with pytest.raises(ValidationError, match="larger than 4096 bytes"):
        FieldDef(key="t", label="T", type="kinds.code", settings={"pattern": "x" * 4100})
    with pytest.raises(ValidationError, match="settings must be JSON"):
        FieldDef(key="t", label="T", type="kinds.code", settings={"pattern": float("nan")})


def test_options_stay_for_select_only() -> None:
    coded = TICKET.model_copy(update={"options": [{"value": "x", "label": "X"}]})
    assert validate_field_defs([coded], TYPES) == [
        Issue("value.invalid", ("field_defs", 0, "options"), {"reason": "options_only_for_select"})
    ]


def test_a_plugin_types_check_gives_its_code() -> None:
    assert validate_values([TICKET], {"ticket": "OPS-12"}, TYPES) == []
    assert validate_values([TICKET], {"ticket": "12"}, TYPES) == [
        Issue("kinds.code.invalid", ("fields", "ticket"), {"pattern": "[A-Z]{2,5}-[0-9]+"})
    ]


def test_the_check_gets_the_definitions_settings() -> None:
    letters = TICKET.model_copy(update={"settings": {"pattern": "[A-Z]+"}})
    assert validate_values([letters], {"ticket": "OPS"}, TYPES) == []
    assert validate_values([letters], {"ticket": "OPS-12"}, TYPES) == [
        Issue("kinds.code.invalid", ("fields", "ticket"), {"pattern": "[A-Z]+"})
    ]


def test_a_type_without_settings_gets_none_and_may_give_a_core_code() -> None:
    plain = FieldDef(key="plain", label="Plain", type="kinds.plain")
    assert validate_values([plain], {"plain": "ok"}, TYPES) == []
    assert validate_values([plain], {"plain": 1}, TYPES) == [
        Issue("field.invalid_type", ("fields", "plain"), {"expected": "ok"})
    ]


def test_no_value_is_never_checked_and_required_still_applies() -> None:
    required = TICKET.model_copy(update={"required": True})
    assert validate_values([TICKET], {"ticket": None}, TYPES) == []
    assert validate_values([required], {}, TYPES) == [Issue("field.required", ("fields", "ticket"))]


def test_unknown_keys_are_still_refused() -> None:
    assert validate_values([TICKET], {"other": 1}, TYPES) == [Issue("field.unknown", ("fields", "other"))]


def test_an_unavailable_field_is_never_required_nor_checked() -> None:
    required = TICKET.model_copy(update={"required": True})
    assert validate_values([required], {}, {}) == []
    assert validate_values([required], {"ticket": 12}, {}) == []  # kept_values decides
    assert validate_values([required], {"ticket": 12}) == []


def test_kept_values_keep_an_unavailable_fields_stored_value() -> None:
    stored = {"ticket": "OPS-1", "note": "x"}
    note = FieldDef(key="note", label="Note", type="text")
    assert kept_values([TICKET, note], {}, stored, {"note": "y"}) == ({"note": "y", "ticket": "OPS-1"}, [])
    assert kept_values([TICKET, note], {}, stored, {"ticket": "OPS-1"}) == ({"ticket": "OPS-1"}, [])
    values, issues = kept_values([TICKET], {}, stored, {"ticket": "OPS-2"})
    assert issues == [Issue("field.type_unavailable", ("fields", "ticket"), {"type": "kinds.code"})]
    assert values == {"ticket": "OPS-1"}
    assert kept_values([TICKET], TYPES, stored, {}) == ({}, [])  # active: the write decides


def test_kept_values_treat_none_as_no_value() -> None:
    assert kept_values([TICKET], {}, {}, {"ticket": None}) == ({}, [])
    assert kept_values([TICKET], {}, {"ticket": None}, {}) == ({"ticket": None}, [])
    _, issues = kept_values([TICKET], {}, {"ticket": "OPS-1"}, {"ticket": None})
    assert [i.code for i in issues] == ["field.type_unavailable"]
    _, issues = kept_values([TICKET], {}, {}, {"ticket": "OPS-1"})
    assert [i.code for i in issues] == ["field.type_unavailable"]


def test_settings_the_model_now_refuses_make_the_type_unavailable() -> None:
    """A plugin's upgrade may refuse settings it took before: its fields are read-only, not broken (ruling 3)."""
    bad = TICKET.model_copy(update={"settings": {"pattern": "("}, "required": True})
    assert validate_values([bad], {}, TYPES) == []
    assert validate_values([bad], {"ticket": "anything"}, TYPES) == []
    assert kept_values([bad], TYPES, {"ticket": "OPS-1"}, {}) == ({"ticket": "OPS-1"}, [])
    _, issues = kept_values([bad], TYPES, {"ticket": "OPS-1"}, {"ticket": "OPS-2"})
    assert [i.code for i in issues] == ["field.type_unavailable"]


def test_settings_on_a_type_that_now_takes_none_make_it_unavailable() -> None:
    plain = FieldDef(key="plain", label="Plain", type="kinds.plain", settings={"a": 1})
    assert validate_values([plain], {"plain": 1}, TYPES) == []
    assert kept_values([plain], TYPES, {"plain": "ok"}, {}) == ({"plain": "ok"}, [])


def test_model_issues_follow_the_request_body_codes() -> None:
    assert model_issues(WeekdayParams, {"days": ["mon"]}, ("rules", 0, "params")) == []
    assert model_issues(WeekdayParams, {}, ("rules", 0, "params")) == [
        Issue("value.invalid", ("rules", 0, "params", "days"), {"reason": "missing"})
    ]
    [issue] = model_issues(WeekdayParams, {"days": []}, ("rules", 0, "params"))
    assert (issue.path, issue.params) == (
        ("rules", 0, "params", "days"),
        {"reason": "too_short", "field_type": "List", "min_length": 1, "actual_length": 0},
    )
    [issue] = model_issues(WeekdayParams, "mon", ())
    assert (issue.code, issue.path, issue.params["reason"]) == ("value.invalid", (), "model_type")


def test_a_plugin_types_value_is_json_of_at_most_16_kib_before_its_check_sees_it() -> None:
    """Review I3: the core caps a plugin type's value as it caps every value a member writes (text 10,000 characters,
    metadata 16 KiB); a larger value, or one that isn't JSON, never reaches the plugin's check."""
    seen: list[object] = []

    def anything(value: object, settings: object) -> tuple[str, dict[str, object]] | None:  # pyright: ignore[reportUnusedParameter]
        seen.append(value)
        return None

    types = {"kinds.anything": CustomFieldType("kinds.anything", anything)}
    defs = [FieldDef(key="blob", label="Blob", type="kinds.anything")]
    fits = {"rows": ["x" * 100] * 150}  # about 15 KiB as JSON
    assert validate_values(defs, {"blob": fits}, types) == []
    too_large = {"rows": ["x" * 100] * 170}  # about 17 KiB
    assert validate_values(defs, {"blob": too_large}, types) == [
        Issue("value.invalid", ("fields", "blob"), {"max_bytes": 16 * 1024})
    ]
    assert validate_values(defs, {"blob": {1, 2}}, types) == [
        Issue("value.invalid", ("fields", "blob"), {"reason": "not_json"})
    ]
    assert seen == [fits]

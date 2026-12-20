"""Custom field definitions and values (spec §2.3)."""

from decimal import Decimal

import pytest
from pydantic import ValidationError

from open_scheduler.engine.fields import (
    FieldDef,
    FieldOption,
    FieldType,
    Issue,
    validate_field_defs,
    validate_values,
    visible_values,
)


def text(key: str, *, required: bool = False) -> FieldDef:
    return FieldDef(key=key, label=key.title(), type=FieldType.TEXT, required=required)


def select(key: str, *values: str) -> FieldDef:
    options = [FieldOption(value=v, label=v.upper()) for v in values]
    return FieldDef(key=key, label=key.title(), type=FieldType.SELECT, options=options)


DEFS = [
    text("role"),
    text("serial_number", required=True),
    FieldDef(key="seats", label="Seats", type=FieldType.NUMBER),
    FieldDef(key="has_projector", label="Projector", type=FieldType.BOOLEAN),
    FieldDef(key="since", label="Since", type=FieldType.DATE, description="First day of service"),
    select("department", "engineering", "design"),
]


def codes(issues: list[Issue]) -> list[tuple[str, tuple[str | int, ...]]]:
    return [(i.code, i.path) for i in issues]


# --- definitions --------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("key", ["Role", "1st", "with-dash", "", "a" * 65, "ünïcode"])
def test_field_key_must_be_a_lowercase_identifier(key: str) -> None:
    with pytest.raises(ValidationError):
        FieldDef(key=key, label="x", type=FieldType.TEXT)


def test_valid_definitions_have_no_issues() -> None:
    assert validate_field_defs(DEFS) == []


def test_duplicate_keys_are_reported() -> None:
    issues = validate_field_defs([text("role"), text("role")])
    assert codes(issues) == [("value.invalid", ("field_defs", 1, "key"))]
    assert issues[0].params == {"reason": "duplicate_key"}


def test_select_needs_unique_options() -> None:
    missing = FieldDef(key="d", label="D", type=FieldType.SELECT)
    assert codes(validate_field_defs([missing])) == [("value.invalid", ("field_defs", 0, "options"))]
    assert codes(validate_field_defs([select("d", "a", "a")])) == [("value.invalid", ("field_defs", 0, "options"))]


def test_a_select_may_have_no_options_yet() -> None:
    """An empty list is "no options yet" (M10 spec §4.1: People's Team starts empty); leaving them out is a mistake."""
    empty = FieldDef(key="team", label="Team", type=FieldType.SELECT, options=[])
    assert validate_field_defs([empty]) == []
    assert validate_values([empty], {"team": "a"}) != []
    assert validate_values([empty], {}) == []


def test_only_select_fields_have_options() -> None:
    defs = [FieldDef(key="r", label="R", type=FieldType.TEXT, options=[FieldOption(value="a", label="A")])]
    assert codes(validate_field_defs(defs)) == [("value.invalid", ("field_defs", 0, "options"))]


# --- values -------------------------------------------------------------------------------------------------------


def test_valid_values_have_no_issues() -> None:
    values: dict[str, object] = {
        "role": "Technician",
        "serial_number": "SN-1",
        "seats": 12,
        "has_projector": True,
        "since": "2026-12-14",
        "department": "design",
    }
    assert validate_values(DEFS, values) == []


def test_null_and_missing_mean_no_value() -> None:
    assert validate_values(DEFS, {"serial_number": "SN-1", "role": None}) == []


def test_missing_required_value() -> None:
    assert codes(validate_values(DEFS, {})) == [("field.required", ("fields", "serial_number"))]
    assert codes(validate_values(DEFS, {"serial_number": None})) == [("field.required", ("fields", "serial_number"))]


def test_a_required_boolean_must_be_answered_and_no_is_an_answer() -> None:
    defs = [FieldDef(key="insured", label="Insured", type=FieldType.BOOLEAN, required=True)]
    for values in ({}, {"insured": None}):
        assert codes(validate_values(defs, values)) == [("field.required", ("fields", "insured"))]
    for answer in (True, False):
        assert validate_values(defs, {"insured": answer}) == []


def test_unknown_key() -> None:
    issues = validate_values(DEFS, {"serial_number": "x", "colour": "red"})
    assert codes(issues) == [("field.unknown", ("fields", "colour"))]


@pytest.mark.parametrize(
    ("key", "value", "expected"),
    [
        ("role", 5, "text"),
        ("seats", "12", "number"),
        ("seats", True, "number"),
        ("has_projector", "yes", "boolean"),
        ("since", "14.12.2026", "date"),
        ("since", "20261214", "date"),
        ("since", "2026-02-30", "date"),
        ("department", 3, "select"),
    ],
)
def test_wrong_type(key: str, value: object, expected: str) -> None:
    issues = validate_values(DEFS, {"serial_number": "x", key: value})
    assert codes(issues) == [("field.invalid_type", ("fields", key))]
    assert issues[0].params == {"expected": expected}


def test_select_value_must_be_an_option() -> None:
    issues = validate_values(DEFS, {"serial_number": "x", "department": "sales"})
    assert codes(issues) == [("field.invalid_option", ("fields", "department"))]
    assert issues[0].params == {"options": ["engineering", "design"]}


def test_decimal_and_float_numbers_are_numbers() -> None:
    assert validate_values(DEFS, {"serial_number": "x", "seats": Decimal("1.5")}) == []
    assert validate_values(DEFS, {"serial_number": "x", "seats": 1.5}) == []


def test_text_longer_than_10000_characters() -> None:
    issues = validate_values(DEFS, {"serial_number": "x" * 10_001})
    assert codes(issues) == [("value.invalid", ("fields", "serial_number"))]
    assert issues[0].params == {"max_length": 10_000}


def test_visible_values_drop_keys_that_are_no_longer_defined() -> None:
    assert visible_values(DEFS, {"role": "x", "gone": 1}) == {"role": "x"}


def test_non_finite_numbers_are_not_numbers() -> None:
    for value in (float("nan"), float("inf"), Decimal("NaN")):
        issues = validate_values(DEFS, {"serial_number": "x", "seats": value})
        assert codes(issues) == [("field.invalid_type", ("fields", "seats"))]


def test_label_must_not_be_empty() -> None:
    with pytest.raises(ValidationError):
        FieldDef(key="role", label="", type=FieldType.TEXT)

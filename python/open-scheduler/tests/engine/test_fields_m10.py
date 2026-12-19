"""Field definitions gain `unique`, the `resource` type and reading plugin types (M10 spec §3.4)."""

import uuid
from typing import Any

import pytest

from open_scheduler.engine.fields import (
    CustomFieldType,
    FieldDef,
    FieldOption,
    FieldType,
    Issue,
    canonical_refs,
    is_resource_ref,
    unique_key,
    validate_field_defs,
    validate_values,
)

REF = str(uuid.uuid4())


def found(issues: list[Issue]) -> list[tuple[str, tuple[str | int, ...], Any]]:
    return [(i.code, tuple(i.path), i.params.get("reason")) for i in issues]


def test_a_resource_value_is_a_resource_id() -> None:
    mentor = FieldDef(key="mentor", label="Mentor", type=FieldType.RESOURCE)
    assert validate_values([mentor], {"mentor": REF}) == []
    assert validate_values([mentor], {"mentor": REF.upper()}) == []
    wrong = [("field.invalid_type", ("fields", "mentor"), None)]
    assert found(validate_values([mentor], {"mentor": "nobody"})) == wrong
    assert found(validate_values([mentor], {"mentor": 7})) == wrong
    assert validate_values([mentor], {"mentor": "nobody"})[0].params == {"expected": "resource"}
    assert is_resource_ref(REF) and is_resource_ref(REF.upper()) and not is_resource_ref(None)


def test_references_are_stored_in_one_spelling() -> None:
    mentor = FieldDef(key="mentor", label="Mentor", type=FieldType.RESOURCE)
    note = FieldDef(key="note", label="Note", type="text")
    values = {"mentor": REF.upper(), "note": REF.upper()}
    assert canonical_refs([mentor, note], values) == {"mentor": REF, "note": REF.upper()}


@pytest.mark.parametrize(
    ("definition", "reason"),
    [
        (FieldDef(key="n", label="N", type="number", unique=True), "unique_type"),
        (FieldDef(key="b", label="B", type="boolean", unique=True), "unique_type"),
        (FieldDef(key="i", label="I", type="image", unique=True), "unique_type"),
        (
            FieldDef(
                key="s",
                label="S",
                type="select",
                multiple=True,
                unique=True,
                options=[FieldOption(value="a", label="A")],
            ),
            "unique_type",
        ),
        (
            FieldDef(key="t", label="T", type="text", resource_type_ids=[uuid.uuid4()]),
            "resource_types_only_for_resource",
        ),
    ],
)
def test_unique_and_resource_types_only_where_they_mean_something(definition: FieldDef, reason: str) -> None:
    assert [r[2] for r in found(validate_field_defs([definition]))] == [reason]


def test_unique_on_text_dates_single_selects_and_references() -> None:
    allowed = [
        FieldDef(key="email", label="E-mail", type="text", unique=True),
        FieldDef(key="day", label="Day", type="date", unique=True),
        FieldDef(key="code", label="Code", type="select", unique=True, options=[FieldOption(value="A", label="A")]),
        FieldDef(key="twin", label="Twin", type="resource", unique=True, resource_type_ids=[uuid.uuid4()]),
    ]
    assert validate_field_defs(allowed) == []


def test_unique_text_ignores_case() -> None:
    email = FieldDef(key="email", label="E-mail", type="text", unique=True)
    assert unique_key(email, "Ann@Example.org") == unique_key(email, "ann@example.org")
    code = FieldDef(key="code", label="Code", type="select", unique=True, options=[FieldOption(value="A", label="A")])
    assert unique_key(code, "A") != unique_key(code, "a")


def test_a_reading_type_gets_the_read_and_is_skipped_without_one() -> None:
    seen: list[object] = []

    def check(value: object, settings: object, read: object) -> tuple[str, dict[str, object]] | None:
        seen.append(read)
        return None if value == "ok" else ("probe.bad", {})

    probe = CustomFieldType("probe.code", check, reads=True)
    code = FieldDef(key="code", label="Code", type="probe.code")
    types = {"probe.code": probe}
    session = object()
    assert found(validate_values([code], {"code": "no"}, types, read=session)) == [
        ("probe.bad", ("fields", "code"), None)
    ]
    assert seen == [session]
    assert validate_values([code], {"code": "no"}, types) == []  # no read: not checked
    assert len(seen) == 1


def test_a_type_that_doesnt_read_is_called_as_before() -> None:
    def check(value: object, settings: object) -> tuple[str, dict[str, object]] | None:
        return None if value == "ok" else ("probe.bad", {})

    plain = CustomFieldType("probe.plain", check)
    code = FieldDef(key="code", label="Code", type="probe.plain")
    assert found(validate_values([code], {"code": "no"}, {"probe.plain": plain}, read=object())) == [
        ("probe.bad", ("fields", "code"), None)
    ]

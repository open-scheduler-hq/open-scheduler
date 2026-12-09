"""`principals` fields and `select` fields with several values (M8 spec §2.1, §2.2)."""

from typing import Any

import pytest

from open_scheduler.engine.fields import (
    MAX_PRINCIPALS,
    FieldDef,
    FieldOption,
    FieldType,
    Issue,
    is_principal,
    principal_key,
    validate_field_defs,
    validate_values,
)
from open_scheduler.service.context import dump_field_defs


def people(key: str = "qualified", *, required: bool = False) -> FieldDef:
    return FieldDef(key=key, label=key.title(), type=FieldType.PRINCIPALS, required=required)


def skills(*, required: bool = False) -> FieldDef:
    options = [FieldOption(value=v, label=v.title()) for v in ("python", "go", "rust")]
    return FieldDef(
        key="skills", label="Skills", type=FieldType.SELECT, options=options, multiple=True, required=required
    )


def found(issues: list[Issue]) -> list[tuple[str, tuple[str | int, ...], dict[str, object]]]:
    return [(i.code, i.path, dict(i.params)) for i in issues]


ALICE = {"kind": "user", "id": "u1"}
IMAGING = {"kind": "group", "id": "g1"}


def test_principals_value_accepts_users_and_groups() -> None:
    assert validate_values([people()], {"qualified": [ALICE, IMAGING]}) == []


@pytest.mark.parametrize(
    ("value", "code", "params"),
    [
        ("u1", "field.invalid_type", {"expected": "principals"}),
        ([{"kind": "role", "id": "x"}], "field.invalid_type", {"expected": "principals"}),
        ([{"kind": "user", "id": ""}], "field.invalid_type", {"expected": "principals"}),
        ([{"kind": "user", "id": "x" * 256}], "field.invalid_type", {"expected": "principals"}),
        ([{"kind": "user", "id": 7}], "field.invalid_type", {"expected": "principals"}),
        ([{"kind": "user", "id": "u1", "name": "Alice"}], "field.invalid_type", {"expected": "principals"}),
        (["u1"], "field.invalid_type", {"expected": "principals"}),
        ([ALICE, dict(ALICE)], "value.invalid", {"reason": "duplicate"}),
        (
            [{"kind": "user", "id": f"u{i}"} for i in range(MAX_PRINCIPALS + 1)],
            "value.invalid",
            {"reason": "too_many", "max": MAX_PRINCIPALS},
        ),
    ],
)
def test_principals_value_refuses_bad_shapes(value: Any, code: str, params: dict[str, object]) -> None:
    assert found(validate_values([people()], {"qualified": value})) == [(code, ("fields", "qualified"), params)]


def test_a_hundred_principals_are_enough() -> None:
    value = [{"kind": "user", "id": f"u{i}"} for i in range(MAX_PRINCIPALS)]
    assert validate_values([people()], {"qualified": value}) == []


@pytest.mark.parametrize("definition", [people(required=True), skills(required=True)])
def test_required_list_field_refuses_an_empty_list(definition: FieldDef) -> None:
    assert found(validate_values([definition], {definition.key: []})) == [
        ("field.required", ("fields", definition.key), {})
    ]


@pytest.mark.parametrize("definition", [people(), skills()])
def test_optional_list_field_takes_an_empty_list_as_no_value(definition: FieldDef) -> None:
    assert validate_values([definition], {definition.key: []}) == []


def test_multiple_select_accepts_a_list_of_options() -> None:
    assert validate_values([skills()], {"skills": ["python", "go"]}) == []


def test_multiple_select_refuses_unknown_option() -> None:
    assert found(validate_values([skills()], {"skills": ["python", "x"]})) == [
        ("field.invalid_option", ("fields", "skills"), {"options": ["python", "go", "rust"], "values": ["x"]})
    ]


def test_multiple_select_refuses_duplicates() -> None:
    assert found(validate_values([skills()], {"skills": ["go", "go"]})) == [
        ("value.invalid", ("fields", "skills"), {"reason": "duplicate"})
    ]


@pytest.mark.parametrize("value", ["python", [1], {"python": True}])
def test_multiple_select_refuses_anything_but_a_list_of_strings(value: Any) -> None:
    assert found(validate_values([skills()], {"skills": value})) == [
        ("field.invalid_type", ("fields", "skills"), {"expected": "select_list"})
    ]


def test_single_select_still_takes_one_value() -> None:
    single = skills().model_copy(update={"multiple": False})
    assert validate_values([single], {"skills": "go"}) == []
    assert found(validate_values([single], {"skills": ["go"]})) == [
        ("field.invalid_type", ("fields", "skills"), {"expected": "select"})
    ]


@pytest.mark.parametrize("kind", [FieldType.TEXT, FieldType.NUMBER, FieldType.PRINCIPALS])
def test_multiple_only_on_select(kind: FieldType) -> None:
    definition = FieldDef(key="f", label="F", type=kind, multiple=True)
    assert found(validate_field_defs([definition])) == [
        ("value.invalid", ("field_defs", 0, "multiple"), {"reason": "multiple_only_for_select"})
    ]


def test_principals_takes_no_options_or_settings() -> None:
    with_options = people().model_copy(update={"options": [FieldOption(value="a", label="A")]})
    with_settings = people().model_copy(update={"settings": {"a": 1}})
    assert found(validate_field_defs([with_options])) == [
        ("value.invalid", ("field_defs", 0, "options"), {"reason": "options_only_for_select"})
    ]
    assert found(validate_field_defs([with_settings])) == [
        ("value.invalid", ("field_defs", 0, "settings"), {"reason": "settings_not_allowed"})
    ]


def test_principal_key_and_is_principal() -> None:
    assert principal_key(ALICE) == "user:u1"
    assert principal_key(IMAGING) == "group:g1"
    assert is_principal(ALICE)
    assert not is_principal({"kind": "everyone", "id": "x"})
    assert not is_principal({"kind": "user", "id": ""})
    assert not is_principal("user:u1")


def test_dump_field_defs_leaves_multiple_out_unless_true() -> None:
    single = FieldDef(key="f", label="F", type=FieldType.TEXT)
    assert "multiple" not in dump_field_defs([single])[0]
    assert dump_field_defs([skills()])[0]["multiple"] is True

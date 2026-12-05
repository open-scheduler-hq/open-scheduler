"""Every input model refuses what the databases can't store: NUL characters, numbers JSON doesn't allow (NaN,
Infinity) and timestamps whose offset takes them out of the years 1–9999 in UTC. The test walks every field of every
input model, so a field added later is covered as soon as it exists (spec §5.6: such input is a 422, never a 500).
"""

import math
import types
from datetime import datetime
from decimal import Decimal
from typing import Annotated, Any, Union, get_args, get_origin

import pytest
from pydantic import BaseModel, ValidationError

from open_scheduler import schemas
from open_scheduler.engine.fields import FieldDef

TEXT: list[Any] = ["Lab\u0000"]
TIME: list[Any] = ["0001-01-01T00:00:00+01:00", "9999-12-31T23:59:59-01:00"]
NUMBER: list[Any] = [math.nan, math.inf, -math.inf]
JSON: list[Any] = [
    {"note": "a\u0000b"},
    {"no\u0000te": 1},
    {"deep": [{"note": "\u0000"}]},
    {"x": math.nan},
    {"x": [math.inf]},
    {"x": {"y": -math.inf}},
]
FIELD_DEFS: list[Any] = [
    [{"key": "note", "label": "No\u0000te", "type": "text"}],
    [{"key": "size", "label": "Size", "type": "select", "options": [{"value": "s", "label": "S\u0000"}]}],
]
INPUTS: list[type[BaseModel]] = [
    model
    for name in schemas.__all__
    if name.endswith(("In", "Patch"))
    and isinstance(model := getattr(schemas, name), type)
    and issubclass(model, BaseModel)  # not unions such as RuleIn: their members are listed on their own
]


def members(annotation: Any) -> list[Any]:
    """The types an annotation allows, under `Annotated[...]` and without `None`: one, or each of a union's."""
    origin = get_origin(annotation)
    if origin is Annotated:
        return members(get_args(annotation)[0])
    if origin in (Union, types.UnionType):
        return [member for arg in get_args(annotation) if arg is not type(None) for member in members(arg)]
    return [annotation]


def hostile(annotation: Any) -> list[Any]:
    """What each type the annotation allows can't store (a union of `str` and `dict`: both kinds)."""
    kinds: dict[Any, list[Any]] = {str: TEXT, datetime: TIME, Decimal: NUMBER, dict: JSON}
    values: list[Any] = []
    for base in members(annotation):
        origin = get_origin(base) or base
        if origin is list:
            values += FIELD_DEFS if get_args(base) == (FieldDef,) else []
        else:
            values += kinds.get(origin, [])
    return values


CASES = [
    (model, name, value)
    for model in INPUTS
    for name, info in model.model_fields.items()
    for value in hostile(info.annotation)
]


def test_the_cases_reach_every_kind_of_input() -> None:
    reached = {(model.__name__, name) for model, name, _ in CASES}
    assert {
        ("WorkspaceIn", "name"),
        ("WorkspacePatch", "metadata"),
        ("ResourceTypeIn", "field_defs"),
        ("ResourceIn", "fields"),
        ("NodeIn", "label"),
        ("BookingTypePatch", "default_amount"),
        ("AllocationIn", "amount"),
        ("BookingIn", "start"),
        ("BookingPatch", "external_id"),
        ("WorkspaceIn", "time_zone"),
        ("CalendarIn", "name"),
        ("CalendarPatch", "time_zone"),
        ("HoursIn", "start"),
        ("HolidayRegionIn", "country"),
        ("CalendarExceptionIn", "day_value"),
        ("DurationRuleIn", "min"),
        ("BlockedPeriodIn", "start"),
        ("BlockedPeriodPatch", "name"),
        ("StatusChangeIn", "comment"),
        ("TemplateApplyIn", "template"),  # a pack's id or a whole document
        ("TemplateApplyIn", "parameters"),
    } <= reached


@pytest.mark.parametrize(
    ("model", "name", "value"), CASES, ids=[f"{m.__name__}.{n}-{i}" for i, (m, n, _) in enumerate(CASES)]
)
def test_every_input_refuses_what_the_databases_cant_store(model: type[BaseModel], name: str, value: Any) -> None:
    with pytest.raises(ValidationError) as error:
        model.model_validate({name: value})
    assert [e["type"] for e in error.value.errors() if e["loc"][:1] == (name,)], error.value.errors()


def error_types(model: type[BaseModel], data: dict[str, Any]) -> list[tuple[str, tuple[str | int, ...], Any]]:
    with pytest.raises(ValidationError) as error:
        model.model_validate(data)
    return [(e["type"], tuple(e["loc"]), (e.get("ctx") or {}).get("reason")) for e in error.value.errors()]


@pytest.mark.parametrize("name", ["Mars/Base", "europe/berlin", "Europe/Berlin ", "", "UTC\u0000"])
def test_time_zones_must_be_known_exactly(name: str) -> None:
    assert error_types(schemas.WorkspaceIn, {"name": "Lab", "time_zone": name}) == [
        ("time.unknown_zone", ("time_zone",), None)
    ]


def test_time_zones_default_to_utc() -> None:
    assert schemas.WorkspaceIn(name="Lab").time_zone == "UTC"
    assert schemas.WorkspaceIn(name="Lab", time_zone="America/Santiago").time_zone == "America/Santiago"
    assert error_types(schemas.WorkspacePatch, {"time_zone": None}) == [("value.invalid", ("time_zone",), None)]


class Rule(BaseModel):
    length: schemas.IsoDuration


@pytest.mark.parametrize("text", ["P1D", "PT30M", "P1Y2M3W4DT5H6M7S", "P10Y"])
def test_iso_durations(text: str) -> None:
    assert Rule(length=text).length == text


@pytest.mark.parametrize("text", ["", "P", "PT", "1D", "P1DT", "p1d", "P1.5D", "P11Y", "PT-1H", "P1D "])
def test_anything_else_is_not_a_duration(text: str) -> None:
    assert error_types(Rule, {"length": text}) == [("value.invalid", ("length",), "duration")]


def test_hours_run_from_start_to_a_later_end_at_most_24_00() -> None:
    assert schemas.HoursIn(start="00:00", end="24:00").end == "24:00"
    assert error_types(schemas.HoursIn, {"start": "17:00", "end": "09:00"}) == [
        ("value.invalid", ("end",), "not_after_start")
    ]
    assert error_types(schemas.HoursIn, {"start": "09:00", "end": "09:00"}) == [
        ("value.invalid", ("end",), "not_after_start")
    ]
    for bad in ("24:00", "9:00", "09:60", "25:00", "09:00:00"):
        assert error_types(schemas.HoursIn, {"start": bad, "end": "24:00"})[0][:2] == (
            "string_pattern_mismatch",
            ("start",),
        )


def test_week_patterns_take_from_as_the_start_date() -> None:
    pattern = schemas.WeekPatternIn.model_validate(
        {"from": "2027-01-01", "days": {"mon": [{"start": "09:00", "end": "13:00"}]}}
    )
    assert str(pattern.valid_from) == "2027-01-01"
    assert pattern.model_dump(mode="json", by_alias=True) == {
        "from": "2027-01-01",
        "days": {"mon": [{"start": "09:00", "end": "13:00"}]},
    }
    assert schemas.WeekPatternIn.model_validate({"days": {}}).valid_from is None
    assert error_types(schemas.WeekPatternIn, {"days": {"monday": []}})[0][1][:2] == ("days", "monday")
    assert error_types(schemas.WeekPatternIn, {"days": {"mon": [{"start": "09:00", "end": "10:00"}] * 11}})[0][:2] == (
        "too_long",
        ("days", "mon"),
    )


@pytest.mark.parametrize("value", [20270101, 1.5, "2027-01-01T00:00:00", "2027-1-1", "01.01.2027"])
def test_dates_are_iso_text(value: Any) -> None:
    data = {"start_date": value, "end_date": "2027-01-02"}
    assert [(kind, loc) for kind, loc, _ in error_types(schemas.CalendarExceptionIn, data)] == [
        ("value.invalid", ("start_date",))
    ]


def test_exceptions_end_on_or_after_their_start_and_count_between_0_and_1() -> None:
    one_day = schemas.CalendarExceptionIn.model_validate({"start_date": "2026-12-24", "end_date": "2026-12-24"})
    assert (one_day.hours, one_day.name, one_day.day_value) == ([], "", Decimal(1))
    assert error_types(schemas.CalendarExceptionIn, {"start_date": "2026-12-24", "end_date": "2026-12-23"}) == [
        ("value.invalid", ("end_date",), "before_start_date")
    ]
    for value in (-0.5, 1.5):
        data = {"start_date": "2026-12-24", "end_date": "2026-12-24", "day_value": value}
        assert [loc for _, loc, _ in error_types(schemas.CalendarExceptionIn, data)] == [("day_value",)]
    half = schemas.CalendarExceptionIn.model_validate(
        {"start_date": "2026-12-24", "end_date": "2026-12-24", "day_value": 0.5}
    )
    assert half.model_dump(mode="json")["day_value"] == 0.5


def test_holiday_regions_default_to_public_and_observed_holidays() -> None:
    region = schemas.HolidayRegionIn(country="DE", subdivision="BY")
    assert (region.categories, region.observed) == (["public"], True)
    assert error_types(schemas.HolidayRegionIn, {"country": "DE", "categories": []})[0][:2] == (
        "too_short",
        ("categories",),
    )


def test_calendars_list_limits() -> None:
    week = {"days": {}}
    assert error_types(schemas.CalendarIn, {"name": "x", "weeks": [week] * 51})[0][:2] == ("too_long", ("weeks",))
    regions = [{"country": "DE"}] * 11
    assert error_types(schemas.CalendarIn, {"name": "x", "holidays": regions})[0][:2] == ("too_long", ("holidays",))

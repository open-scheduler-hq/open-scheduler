"""Anchored dates in the template format (M8 spec §8.1, part G plan decision 2): `$relative` with `anchor`, `years`,
`months` and `days`, from the start of the day, week, month or year it's applied in."""

import calendar
from datetime import date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from hypothesis import given
from hypothesis import strategies as st

from open_scheduler.templates import relative_local, relative_time
from open_scheduler.templates.week_start import first_weekday

from .test_document import found

BERLIN = ZoneInfo("Europe/Berlin")
THURSDAY = date(2027, 3, 11)


@pytest.mark.parametrize(
    ("spec", "local"),
    [
        ({"days": 0}, datetime(2027, 3, 11)),
        ({"days": 3, "time": "10:30"}, datetime(2027, 3, 14, 10, 30)),
        ({"days": -1, "time": "24:00"}, datetime(2027, 3, 11)),
        ({"anchor": "day", "days": 1}, datetime(2027, 3, 12)),
    ],
)
def test_specs_without_an_anchor_mean_what_they_meant(spec: dict[str, Any], local: datetime) -> None:
    assert relative_local(spec, THURSDAY, "de") == local
    assert relative_time(spec, THURSDAY, BERLIN) == local.replace(tzinfo=BERLIN)


@pytest.mark.parametrize(("locale", "day"), [("de", 10), ("en", 9), ("ar-EG", 8), ("en-GB", 10)])
def test_a_week_anchor_starts_on_the_locales_first_day(locale: str, day: int) -> None:
    assert relative_local({"anchor": "week", "days": 2}, THURSDAY, locale) == datetime(2027, 3, day)


@pytest.mark.parametrize(
    ("today", "spec", "local"),
    [
        (date(2027, 1, 31), {"anchor": "month", "months": 1, "days": -1}, datetime(2027, 1, 31)),
        (date(2027, 1, 31), {"months": 1}, datetime(2027, 2, 28)),
        (date(2028, 2, 29), {"years": 1}, datetime(2029, 2, 28)),
        (date(2028, 2, 29), {"years": 4}, datetime(2032, 2, 29)),
        (date(2027, 3, 11), {"anchor": "year", "years": 1, "days": -8, "time": "00:00"}, datetime(2027, 12, 24)),
        (date(2027, 12, 31), {"anchor": "year", "years": 1, "days": 1}, datetime(2028, 1, 2)),
        (date(2027, 3, 11), {"anchor": "year"}, datetime(2027, 1, 1)),
        (date(2027, 3, 11), {"anchor": "month", "time": "09:00"}, datetime(2027, 3, 1, 9)),
    ],
)
def test_years_then_months_then_days_from_the_anchor(today: date, spec: dict[str, Any], local: datetime) -> None:
    assert relative_local(spec, today, "de") == local


def _document(spec: object) -> dict[str, Any]:
    return {
        "format": 1,
        "name": "Anchors",
        "workspace": {"name": "Anchors"},
        "blocked_periods": [{"name": "Year end", "start": {"$relative": spec}, "end": {"$relative": {"days": 400}}}],
    }


@pytest.mark.parametrize(
    "spec",
    [
        {"anchor": "fortnight"},
        {"years": 11},
        {"months": 121},
        {"days": 3661},
        {"days": 1.5},
        {"days": True},
        {"anchor": "year", "weeks": 1},
        {"time": "10:00"},
        {"anchor": 1},
        {"anchor": ["week"], "days": 1},  # unhashable: a 422, not a 500 (review)
        {"anchor": {"week": 1}},
    ],
)
def test_a_malformed_anchor_or_offset_is_refused(spec: dict[str, Any]) -> None:
    assert found(_document(spec)) == [("template.blocked_periods.0.start", "relative")]


@pytest.mark.parametrize(
    "spec", [{"anchor": "year"}, {"anchor": "week", "days": 3}, {"years": -10, "months": 120, "days": -3660}]
)
def test_anchors_and_offsets_in_bounds_are_accepted(spec: dict[str, Any]) -> None:
    assert found(_document(spec)) == []


def _expected(spec: dict[str, Any], today: date, locale: str) -> date:
    anchor = spec.get("anchor", "day")
    if anchor == "week":
        start = today - timedelta(days=(today.weekday() - first_weekday(locale)) % 7)
    elif anchor == "month":
        start = today.replace(day=1)
    elif anchor == "year":
        start = today.replace(month=1, day=1)
    else:
        start = today
    year = start.year + spec.get("years", 0)
    start = start.replace(year=year, day=min(start.day, calendar.monthrange(year, start.month)[1]))
    index = start.year * 12 + start.month - 1 + spec.get("months", 0)
    year, month = divmod(index, 12)
    start = date(year, month + 1, min(start.day, calendar.monthrange(year, month + 1)[1]))
    return start + timedelta(days=spec.get("days", 0))


@given(
    anchor=st.sampled_from(["day", "week", "month", "year"]),
    years=st.integers(-10, 10),
    months=st.integers(-120, 120),
    days=st.integers(-400, 400),
    today=st.dates(date(2000, 1, 1), date(2099, 12, 31)),
    locale=st.sampled_from(["en", "de", "ar-EG"]),
)
def test_the_local_date_is_the_anchor_plus_the_offsets(
    anchor: str, years: int, months: int, days: int, today: date, locale: str
) -> None:
    spec = {"anchor": anchor, "years": years, "months": months, "days": days, "time": "08:15"}
    made = relative_local(spec, today, locale)
    assert made.date() == _expected(spec, today, locale)
    assert (made.hour, made.minute) == (8, 15)

"""A repeat as the form's Repeat section shows it (part C plan, decision 6; js/core/src/form/repeat.ts `repeatOf`):
daily with an interval, weekly on days, monthly on one day; the canonical rule text the form writes too."""

from datetime import date

import pytest

from open_scheduler.engine.recurrence import parse_rule
from open_scheduler_ai.booking.draft import Unclear, form_rule

from .contexts import repeat

MONDAY = date(2027, 3, 1)


@pytest.mark.parametrize(
    ("given", "rule"),
    [
        (repeat(by_day=["TU"], until="2027-03-31"), "FREQ=WEEKLY;UNTIL=20270331;BYDAY=TU"),
        (repeat(freq="daily", interval=2, count=5), "FREQ=DAILY;COUNT=5;INTERVAL=2"),
        (repeat(freq="monthly", month_day=15), "FREQ=MONTHLY;COUNT=10;BYMONTHDAY=15"),
        (repeat(freq="monthly", by_day=["MO"], month_day=15, count=3), "FREQ=MONTHLY;COUNT=3;BYMONTHDAY=15"),
        (repeat(freq="daily", by_day=["MO"], month_day=3), "FREQ=DAILY;COUNT=10"),
        (repeat(), "FREQ=WEEKLY;COUNT=10;BYDAY=MO"),  # no days: the start's, as the form's startRepeat
        (repeat(by_day=["FR", "MO", "MO"], interval=2, count=4), "FREQ=WEEKLY;COUNT=4;INTERVAL=2;BYDAY=MO,FR"),
        (repeat(freq="monthly"), "FREQ=MONTHLY;COUNT=10;BYMONTHDAY=1"),
        (repeat(until="2027-03-01"), "FREQ=WEEKLY;UNTIL=20270301;BYDAY=MO"),
        (repeat(count=500), "FREQ=WEEKLY;COUNT=500;BYDAY=MO"),
    ],
)
def test_the_shapes_the_form_shows(given: dict[str, object], rule: str) -> None:
    assert form_rule(given, MONDAY) == rule == parse_rule(rule).text


@pytest.mark.parametrize(
    "given",
    [
        repeat(freq="monthly", interval=2),
        repeat(until="2027-03-31", count=4),
        repeat(count=501),
        repeat(interval=0),
        repeat(until="2027-02-28"),
        repeat(until="2027-3-31"),
        repeat(freq="monthly", month_day=0),
    ],
)
def test_what_the_form_cant_show_is_our_question(given: dict[str, object]) -> None:
    assert form_rule(given, MONDAY) == Unclear("repeat")

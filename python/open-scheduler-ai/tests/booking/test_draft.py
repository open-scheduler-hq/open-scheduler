"""The draft from the model's answer (part C plan, decisions 5–7, 10, 11): local dates and times in the workspace's
zone as the form places them, the person's own resource by default, amounts only where one can be chosen, and the
server's question for anything it can't turn into a draft."""

from dataclasses import replace
from datetime import UTC, date, datetime, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from hypothesis import assume, given, settings
from hypothesis import strategies as st

from open_scheduler.engine.localtime import reach
from open_scheduler.engine.rules import Granularity, on_grid
from open_scheduler_ai.booking.context import BookableResource, BookingContext
from open_scheduler_ai.booking.draft import Draft, ModelQuestion, Unclear, make_draft

from .contexts import ANY, DAY, HALF, OWN, REFUSED, ROOM, SCOPE, TIMED, answer, context, repeat


def z(text: str) -> datetime:
    return datetime.fromisoformat(text.replace("Z", "+00:00"))


def drafted(**changes: Any) -> Draft:
    got = make_draft(answer(**changes), changes.pop("_context", None) or context())
    assert isinstance(got, Draft), got
    return got


def unclear(given_answer: dict[str, Any], **kwargs: Any) -> str:
    got = make_draft(given_answer, context(**kwargs))
    assert isinstance(got, Unclear), got
    return got.reason


def test_a_day_type_takes_whole_local_days_and_the_end_is_the_last_day_included() -> None:
    got = drafted(booking_type=DAY, start="2026-12-23", end="2027-01-02")
    assert (got.start, got.end) == (z("2026-12-22T23:00Z"), z("2027-01-02T23:00Z"))
    timed = drafted(booking_type=DAY, start="2026-12-23T09:00", end="2026-12-23T17:00")
    assert (timed.start, timed.end) == (z("2026-12-22T23:00Z"), z("2026-12-23T23:00Z"))  # a time is dropped


def test_half_days() -> None:
    afternoon = drafted(booking_type=HALF, start="2026-12-18", start_half="pm")
    assert (afternoon.start, afternoon.end) == (z("2026-12-18T11:00Z"), z("2026-12-18T23:00Z"))
    today = drafted(booking_type=HALF, start="2026-12-10")
    assert (today.start, today.end) == (z("2026-12-09T23:00Z"), z("2026-12-10T23:00Z"))
    mornings = drafted(booking_type=HALF, start="2026-12-17", end="2026-12-18", end_half="am")
    assert (mornings.start, mornings.end) == (z("2026-12-16T23:00Z"), z("2026-12-18T11:00Z"))
    whole = drafted(booking_type=DAY, start="2026-12-18", start_half="pm")  # halves only on half-day types
    assert (whole.start, whole.end) == (z("2026-12-17T23:00Z"), z("2026-12-18T23:00Z"))


def test_timed_types_place_times_as_the_form_does() -> None:
    gap = drafted(booking_type=TIMED, start="2027-03-28T02:30", end="2027-03-28T04:00")
    assert gap.start == z("2027-03-28T01:30Z")  # forward by the gap, as the form's instantOf
    short = drafted(booking_type=TIMED, start="2027-03-28T02:30", end="2027-03-28T03:30")
    assert (short.start, short.end) == (z("2027-03-28T01:00Z"), z("2027-03-28T01:30Z"))  # past its end: the jump
    rounded = drafted(booking_type=TIMED, start="2027-01-12T09:10", end="2027-01-12T10:50")
    assert (rounded.start, rounded.end) == (z("2027-01-12T08:00Z"), z("2027-01-12T10:00Z"))
    day = drafted(booking_type=TIMED, start="2027-01-12")
    assert (day.start, day.end) == (z("2027-01-11T23:00Z"), z("2027-01-12T23:00Z"))
    hour = drafted(booking_type=TIMED, start="2027-01-12T10:00")
    assert (hour.start, hour.end) == (z("2027-01-12T09:00Z"), z("2027-01-12T10:00Z"))
    free = drafted(booking_type=ANY, start="2027-01-12T09:10", end="2027-01-12T09:17")
    assert (free.start, free.end) == (z("2027-01-12T08:10Z"), z("2027-01-12T08:17Z"))


def test_what_the_server_cant_read_is_its_question() -> None:
    assert unclear(answer(booking_type=HALF, start="23.12.2026")) == "time"
    assert unclear(answer(booking_type=HALF, start="2026-02-30")) == "time"
    assert unclear(answer(booking_type=HALF, start=None)) == "time"
    assert unclear(answer(booking_type="t-other", start="2026-12-23")) == "unknown_id"
    assert unclear(answer(booking_type=None, start="2026-12-23")) == "unknown_id"
    assert unclear(answer(booking_type=HALF, start="2026-12-23", resources=[{"id": "r-x", "amount": None}])) == (
        "unknown_id"
    )
    refused = answer(booking_type=TIMED, start="2027-01-12T09:00", resources=[{"id": REFUSED, "amount": None}])
    assert unclear(refused) == "refused"
    for bad in (
        repeat(freq="monthly", interval=2),
        repeat(until="2027-03-31", count=4),
        repeat(count=501),
        repeat(count=0),
        repeat(interval=1000),
        repeat(until="2027-01-01"),
        repeat(until="31.3.2027"),
        repeat(freq="monthly", month_day=32),
    ):
        assert unclear(answer(booking_type=TIMED, start="2027-01-12T09:00", repeat=bad)) == "repeat", bad


def test_years_a_calendar_cant_hold_are_unclear_not_a_failure() -> None:
    """Review of M9 part C: 9999-12-31 overflowed placing the day (a 500); year 1 too."""
    for start in ("9999-12-31", "0001-01-01", "9999-12-31T23:30", "1899-12-31"):
        assert unclear(answer(booking_type=DAY, start=start)) == "time", start
        assert unclear(answer(booking_type=TIMED, start=start)) == "time", start
    assert unclear(answer(booking_type=TIMED, start="2027-01-12T09:00", repeat=repeat(until="9999-12-31"))) == (
        "repeat"
    )


def test_seconds_of_zero_and_whole_numbers_written_as_decimals_are_read() -> None:
    """Review of M9 part C: models often write `T09:00:00` and `1.0`, which were unclear."""
    seconds = drafted(booking_type=TIMED, start="2027-01-12T09:00:00", end="2027-01-12T10:00:00")
    assert (seconds.start, seconds.end) == (z("2027-01-12T08:00Z"), z("2027-01-12T09:00Z"))
    decimals = drafted(booking_type=TIMED, start="2027-01-12T09:00", repeat=repeat(interval=1.0, count=4.0))
    assert decimals.rule == drafted(booking_type=TIMED, start="2027-01-12T09:00", repeat=repeat(count=4)).rule
    assert unclear(answer(booking_type=TIMED, start="2027-01-12T09:00:30")) == "time"
    assert unclear(answer(booking_type=TIMED, start="2027-01-12T09:00", repeat=repeat(interval=1.5))) == "repeat"


def test_defaults_for_what_the_answer_leaves_out() -> None:
    mine = drafted(booking_type=HALF, start="2026-12-23")
    assert mine.resources == [{"resource_id": OWN}]
    nobody = make_draft(answer(booking_type=HALF, start="2026-12-23"), context(own=False))
    assert isinstance(nobody, Draft) and nobody.resources == []
    assert drafted(booking_type=HALF, start="2026-12-23", tentative=True).tentative is False
    assert drafted(booking_type=DAY, start="2026-12-23", tentative=True).tentative is True
    scope = drafted(booking_type=TIMED, start="2027-01-12T09:00", resources=[{"id": SCOPE, "amount": 3}])
    assert scope.resources == [{"resource_id": SCOPE}]  # no amount to choose: the type's default
    hours = drafted(booking_type=DAY, start="2027-03-01", resources=[{"id": OWN, "amount": 6}])
    assert hours.resources == [{"resource_id": OWN, "amount": 6}]
    default = drafted(booking_type=DAY, start="2027-03-01", resources=[{"id": OWN, "amount": None}])
    assert default.resources == [{"resource_id": OWN}]  # never null: that would be the whole capacity
    twice = drafted(booking_type=TIMED, start="2027-01-12T09:00", resources=[{"id": ROOM, "amount": None}] * 2)
    assert twice.resources == [{"resource_id": ROOM}]
    noted = drafted(booking_type=HALF, start="2026-12-23", description="  Family  ")
    assert noted.description == "Family"
    assert drafted(booking_type=HALF, start="2026-12-23", description=" ").description is None


def test_the_models_question_passes_through_cut() -> None:
    choices = [{"label": f"Room {n}" + "x" * 200, "text": "Room" + "y" * 600} for n in range(9)]
    got = make_draft(answer(question="Which room?" + "z" * 600, choices=choices), context())
    assert isinstance(got, ModelQuestion)
    assert len(got.text) == 500 and len(got.choices) == 6
    assert all(len(c.label) == 100 and len(c.text) == 500 for c in got.choices)
    # a question wins over booking fields given alongside it
    assert isinstance(
        make_draft(answer(booking_type=HALF, start="2026-12-23", question="Which?"), context()), ModelQuestion
    )


def test_a_repeat_moves_the_start_to_its_first_occurrence() -> None:
    got = drafted(
        booking_type=TIMED,
        start="2027-03-01T09:00",
        end="2027-03-01T11:00",
        repeat=repeat(by_day=["TU"], until="2027-03-31"),
    )
    assert got.rule == "FREQ=WEEKLY;UNTIL=20270331;BYDAY=TU"
    assert (got.start, got.end) == (z("2027-03-02T08:00Z"), z("2027-03-02T10:00Z"))
    never = make_draft(
        answer(booking_type=TIMED, start="2027-01-12T09:00", repeat=repeat(freq="monthly", month_day=31, count=1)),
        context(),
    )
    assert isinstance(never, Draft) and never.start == z("2027-01-31T08:00Z")


ZONES = ["UTC", "Europe/Berlin", "America/New_York", "America/Santiago", "Australia/Lord_Howe", "Asia/Kolkata"]
DAYS = st.dates(min_value=date(2026, 1, 1), max_value=date(2028, 12, 31))


def _changes(zone: str) -> list[date]:
    """The days of 2026–2028 on which `zone`'s clocks change, and the days before them."""
    tz = ZoneInfo(zone)
    found: list[date] = []
    day = date(2026, 1, 1)
    while day <= date(2028, 12, 31):
        if (
            datetime.combine(day, time(), tz).utcoffset()
            != datetime.combine(day + timedelta(days=1), time(), tz).utcoffset()
        ):
            found += [day, day + timedelta(days=1)]
        day += timedelta(days=1)
    return found


CHANGES = {zone: _changes(zone) for zone in ZONES}


def days_in(zone: str) -> st.SearchStrategy[date]:
    """Any day, or often one of the zone's clock changes, where the edges are."""
    changes = CHANGES[zone]
    return st.one_of(DAYS, st.sampled_from(changes)) if changes else DAYS


TIMES = st.times().map(lambda t: t.replace(second=0, microsecond=0))


@settings(max_examples=300, deadline=None)
@given(
    zone_and_day=st.sampled_from(ZONES).flatmap(lambda zone: st.tuples(st.just(zone), days_in(zone))),
    kind=st.sampled_from([DAY, HALF]),
    length=st.integers(0, 40),
    halves=st.tuples(st.sampled_from([None, "am", "pm"]), st.sampled_from([None, "am", "pm"])),
    open_end=st.booleans(),
)
def test_whole_and_half_days_are_on_the_grid_and_end_after_they_start(
    zone_and_day: tuple[str, date], kind: str, length: int, halves: tuple[Any, Any], open_end: bool
) -> None:
    zone, first = zone_and_day
    start_half, end_half = halves if kind == HALF else (None, None)
    last = first + timedelta(days=length)
    if not open_end:
        assume(not (length == 0 and start_half == "pm" and end_half == "am"))
    else:
        assume(not (start_half == "pm" and end_half == "am"))
    given_answer = answer(
        booking_type=kind,
        start=first.isoformat(),
        end=None if open_end else last.isoformat(),
        start_half=start_half,
        end_half=end_half,
    )
    got = make_draft(given_answer, context(zone))
    assert isinstance(got, Draft)
    tz = ZoneInfo(zone)
    granularity = Granularity.DAY if kind == DAY else Granularity.HALF_DAY
    assert got.end > got.start
    assert on_grid(got.start, granularity, 30, tz) and on_grid(got.end, granularity, 30, tz)


@settings(max_examples=500, deadline=None)
@given(
    zone_and_day=st.sampled_from(ZONES).flatmap(lambda zone: st.tuples(st.just(zone), days_in(zone))),
    step=st.sampled_from([1, 15, 30]),
    start=TIMES,
    minutes=st.integers(1, 3000),
)
def test_times_are_on_the_types_step_and_end_after_they_start(
    zone_and_day: tuple[str, date], step: int, start: time, minutes: int
) -> None:
    zone, day = zone_and_day
    tz = ZoneInfo(zone)
    first = datetime.combine(day, start)
    last = first + timedelta(minutes=minutes)
    assume(reach(last, tz) > reach(first, tz))  # a wall-clock range with some real time in it
    given_answer = answer(
        booking_type=TIMED, start=first.isoformat(timespec="minutes"), end=last.isoformat(timespec="minutes")
    )
    got = make_draft(given_answer, context(zone, step=step))
    assert isinstance(got, Draft)
    assert got.end > got.start
    assert on_grid(got.start, Granularity.MINUTE, step, tz) and on_grid(got.end, Granularity.MINUTE, step, tz)
    assert got.start.tzinfo is not None and got.start.utcoffset() == UTC.utcoffset(None)


def _with_shared_person() -> BookingContext:
    """A person of capacity 1 whose amount shows only because "Project" defaults to 4 (review M9C I4)."""
    base = context()
    person = BookableResource("r-one", "Ben", "Person", 1.0, None, False, ())
    return replace(base, resources=(*base.resources, person))


def test_an_amount_stays_only_where_the_chosen_type_shows_one() -> None:
    """Review M9C I4: a capacity-1 resource shows an amount for "Project" (default 4) but not for "Vacation"."""
    shared = _with_shared_person()
    vacation = make_draft(
        answer(booking_type=HALF, start="2026-12-23", resources=[{"id": "r-one", "amount": 0.5}]), shared
    )
    assert isinstance(vacation, Draft) and vacation.resources == [{"resource_id": "r-one"}]
    project = make_draft(
        answer(booking_type=DAY, start="2027-03-01", resources=[{"id": "r-one", "amount": 0.5}]), shared
    )
    assert isinstance(project, Draft) and project.resources == [{"resource_id": "r-one", "amount": 0.5}]


def test_an_amount_is_rounded_as_the_api_takes_it_and_a_huge_one_is_unclear() -> None:
    """Review M9C I1: the API takes 4 decimals and 12 digits; the model's 2.666666 or 1e30 never reaches it raw."""
    hours = drafted(booking_type=DAY, start="2027-03-01", resources=[{"id": OWN, "amount": 2.6666666}])
    assert hours.resources == [{"resource_id": OWN, "amount": 2.6667}]
    huge = answer(booking_type=DAY, start="2027-03-01", resources=[{"id": OWN, "amount": 1e30}])
    assert unclear(huge) == "refused"

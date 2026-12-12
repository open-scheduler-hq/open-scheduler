"""How many resources of a scope are busy at once (M8 spec §2.4): `first_excess` finds the first moment of a
resource's added time at which more than `limit` resources are busy and that resource is busy only because of the
candidate."""

import time
from datetime import UTC, datetime, timedelta

from hypothesis import given
from hypothesis import strategies as st

from open_scheduler.engine.concurrency import first_excess
from open_scheduler.engine.intervals import Interval

DAY = datetime(2026, 12, 14, tzinfo=UTC)


def h(hour: int) -> datetime:
    return DAY + timedelta(hours=hour)


def span(a: int, b: int) -> list[Interval]:
    return [(h(a), h(b))]


def test_two_others_busy_and_the_candidate_on_a_third_is_over_two() -> None:
    others = {"ann": span(0, 24), "ben": span(0, 24)}
    assert first_excess(others, {"cem": span(9, 17)}, "cem", span(9, 17), 2) == h(9)
    assert first_excess(others, {"cem": span(9, 17)}, "cem", span(9, 17), 3) is None


def test_the_first_moment_inside_the_added_time() -> None:
    others = {"ann": span(0, 24), "ben": span(12, 14)}
    assert first_excess(others, {"cem": span(9, 17)}, "cem", span(9, 17), 2) == h(12)


def test_touching_intervals_dont_overlap() -> None:
    others = {"ann": span(0, 24), "ben": span(0, 9)}
    assert first_excess(others, {"cem": span(9, 17)}, "cem", span(9, 17), 2) is None


def test_a_resource_with_two_bookings_counts_once() -> None:
    others = {"ann": [(h(0), h(12)), (h(10), h(24))], "ben": span(0, 24)}
    assert first_excess(others, {"cem": span(9, 17)}, "cem", span(9, 17), 2) == h(9)
    assert first_excess({"ann": [(h(0), h(12)), (h(10), h(24))]}, {"cem": span(9, 17)}, "cem", span(9, 17), 1) == h(9)
    assert first_excess({"ann": [(h(0), h(12)), (h(10), h(24))]}, {"cem": span(9, 17)}, "cem", span(9, 17), 2) is None


def test_one_candidate_on_three_resources_counts_three() -> None:
    candidate = {"ann": span(9, 17), "ben": span(9, 17), "cem": span(9, 17)}
    assert first_excess({}, candidate, "ann", span(9, 17), 2) == h(9)


def test_an_excess_outside_the_added_time_is_not_this_changes() -> None:
    others = {"ann": span(0, 24), "ben": span(0, 24)}
    # Cem's booking grows from 9–17 to 9–18: only 17–18 is added, yet the excess is there too
    assert first_excess(others, {"cem": span(9, 18)}, "cem", span(17, 18), 2) == h(17)
    assert first_excess({"ann": span(0, 17), "ben": span(0, 17)}, {"cem": span(9, 18)}, "cem", span(17, 18), 2) is None


def test_a_resource_already_busy_through_another_booking_adds_nothing() -> None:
    others = {"ann": span(0, 24), "ben": span(0, 24), "cem": span(8, 12)}
    assert first_excess(others, {"cem": span(9, 17)}, "cem", span(9, 17), 2) == h(12)
    assert first_excess({**others, "cem": span(0, 24)}, {"cem": span(9, 17)}, "cem", span(9, 17), 2) is None


def test_max_zero_refuses_any_booking() -> None:
    assert first_excess({}, {"ann": span(9, 10)}, "ann", span(9, 10), 0) == h(9)


# --- against a brute force over every boundary ----------------------------------------------------------------------

RESOURCES = ("a", "b", "c", "d")
hours = st.integers(min_value=0, max_value=12)


@st.composite
def intervals(draw: st.DrawFn) -> list[Interval]:
    found: list[Interval] = []
    for _ in range(draw(st.integers(0, 3))):
        start = draw(hours)
        found.append((h(start), h(start + draw(st.integers(1, 4)))))
    return found


def brute(
    others: dict[str, list[Interval]],
    candidate: dict[str, list[Interval]],
    resource: str,
    added: list[Interval],
    limit: int,
) -> datetime | None:
    for minute in range(0, 17 * 60):
        t = DAY + timedelta(minutes=minute)
        if not any(a <= t < b for a, b in added):
            continue
        busy = {r for r in RESOURCES for a, b in [*others.get(r, []), *candidate.get(r, [])] if a <= t < b}
        mine = not any(a <= t < b for a, b in others.get(resource, []))
        if len(busy) > limit and mine and resource in busy:
            return t
    return None


@given(
    others=st.dictionaries(st.sampled_from(RESOURCES), intervals()),
    on=st.sets(st.sampled_from(RESOURCES), min_size=1),
    start=hours,
    length=st.integers(1, 4),
    added_from=st.integers(0, 3),
    limit=st.integers(0, 4),
)
def test_agrees_with_a_brute_force(
    others: dict[str, list[Interval]], on: set[str], start: int, length: int, added_from: int, limit: int
) -> None:
    whole = (h(start), h(start + length))
    candidate = {r: [whole] for r in on}
    resource = sorted(on)[0]
    added = [(min(h(start + added_from), whole[1] - timedelta(hours=1)), whole[1])]
    assert first_excess(others, candidate, resource, added, limit) == brute(others, candidate, resource, added, limit)


def test_a_year_against_10000_bookings_is_quick() -> None:
    """Deferred finding 302: at the read cap, a one-year candidate took about 4.4 s per resource, under the workspace's
    lock. 10,000 bookings of 8 hours, spread over a year on 500 resources, and a limit none reaches: every moment is
    looked at."""
    hours_in_year = 24 * 365
    starts = {f"r{n}": [(n * 37 + k * 977) % hours_in_year for k in range(20)] for n in range(500)}
    others = {name: [(h(start), h(start + 8)) for start in found] for name, found in starts.items()}
    year = [(h(0), h(hours_in_year))]
    started = time.perf_counter()
    assert first_excess(others, {"me": year}, "me", year, 1000) is None
    assert time.perf_counter() - started < 1.0

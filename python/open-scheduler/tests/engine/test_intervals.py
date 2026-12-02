"""Lists of half-open UTC intervals [start, end)."""

from datetime import UTC, datetime, timedelta

from hypothesis import given
from hypothesis import strategies as st

from open_scheduler.engine.intervals import Interval, clip, intersect, normalize, subtract

BASE = datetime(2027, 1, 4, tzinfo=UTC)


def iv(start: int, end: int) -> Interval:
    """Minutes after BASE."""
    return BASE + timedelta(minutes=start), BASE + timedelta(minutes=end)


def test_normalize_sorts_merges_touching_and_drops_empty() -> None:
    assert normalize([iv(30, 40), iv(0, 10), iv(10, 20), iv(50, 50), iv(35, 45)]) == [iv(0, 20), iv(30, 45)]


def test_subtract_splits_and_trims() -> None:
    assert subtract([iv(0, 100)], [iv(10, 20), iv(90, 120)]) == [iv(0, 10), iv(20, 90)]
    assert subtract([iv(0, 10)], [iv(0, 10)]) == []
    assert subtract([iv(0, 10), iv(20, 30)], []) == [iv(0, 10), iv(20, 30)]


def test_intersect_of_unsorted_input() -> None:
    assert intersect([iv(50, 60), iv(0, 20)], [iv(10, 55)]) == [iv(10, 20), iv(50, 55)]


def test_clip_to_a_window() -> None:
    assert clip([iv(0, 20), iv(30, 40), iv(50, 60)], iv(10, 35)[0], iv(10, 35)[1]) == [iv(10, 20), iv(30, 35)]


lists = st.lists(st.tuples(st.integers(0, 60), st.integers(0, 60)), max_size=6).map(
    lambda pairs: [iv(a, b) for a, b in pairs]
)


def minutes(items: list[Interval]) -> set[int]:
    return {
        m
        for start, end in items
        for m in range(int((start - BASE).total_seconds() // 60), int((end - BASE).total_seconds() // 60))
    }


@given(lists, lists)
def test_the_operations_equal_set_operations_on_minutes(a: list[Interval], b: list[Interval]) -> None:
    assert minutes(normalize(a)) == minutes(a)
    assert minutes(subtract(a, b)) == minutes(a) - minutes(b)
    assert minutes(intersect(a, b)) == minutes(a) & minutes(b)
    for result in (normalize(a), subtract(a, b), intersect(a, b)):
        assert result == normalize(result)  # sorted, merged, nothing empty

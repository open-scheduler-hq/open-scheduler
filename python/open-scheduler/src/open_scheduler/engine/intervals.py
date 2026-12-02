"""Lists of half-open intervals `[start, end)` of aware datetimes.

Every function returns a normalized list: sorted, with nothing empty, and with overlapping or touching intervals merged.
"""

from collections.abc import Iterable, Sequence
from datetime import datetime

__all__ = ["Interval", "clip", "intersect", "normalize", "subtract"]

Interval = tuple[datetime, datetime]


def normalize(items: Iterable[Interval]) -> list[Interval]:
    """Sorted, without empty intervals, with overlapping or touching ones merged."""
    result: list[Interval] = []
    for start, end in sorted(item for item in items if item[0] < item[1]):
        if result and start <= result[-1][1]:
            if end > result[-1][1]:
                result[-1] = (result[-1][0], end)
        else:
            result.append((start, end))
    return result


def subtract(items: Iterable[Interval], cuts: Iterable[Interval]) -> list[Interval]:
    """What's in `items` and not in `cuts`."""
    removed = normalize(cuts)
    result: list[Interval] = []
    first = 0
    for start, end in normalize(items):
        while first < len(removed) and removed[first][1] <= start:
            first += 1
        index = first
        while index < len(removed) and removed[index][0] < end:
            cut_start, cut_end = removed[index]
            if cut_start > start:
                result.append((start, cut_start))
            start = max(start, cut_end)
            index += 1
        if start < end:
            result.append((start, end))
    return result


def intersect(a: Iterable[Interval], b: Iterable[Interval]) -> list[Interval]:
    """What's in both."""
    left, right = normalize(a), normalize(b)
    result: list[Interval] = []
    i = j = 0
    while i < len(left) and j < len(right):
        start, end = max(left[i][0], right[j][0]), min(left[i][1], right[j][1])
        if start < end:
            result.append((start, end))
        if left[i][1] < right[j][1]:
            i += 1
        else:
            j += 1
    return normalize(result)


def clip(items: Sequence[Interval], start: datetime, end: datetime) -> list[Interval]:
    """The parts of `items` inside `[start, end)`."""
    return intersect(items, [(start, end)])

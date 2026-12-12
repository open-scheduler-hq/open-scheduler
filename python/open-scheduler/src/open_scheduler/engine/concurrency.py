"""Counting the resources of a scope that are busy at once (M8 spec §2.4), for the `concurrent` rule: pure, over
half-open UTC intervals."""

from bisect import bisect_right
from collections import defaultdict
from collections.abc import Iterable, Mapping, Sequence
from datetime import datetime

from .intervals import Interval

__all__ = ["first_excess"]


def _merged(intervals: Iterable[Interval]) -> list[Interval]:
    """The intervals' union, as disjoint intervals in order (touching ones joined)."""
    merged: list[Interval] = []
    for start, end in sorted(intervals):
        if merged and start <= merged[-1][1]:
            if end > merged[-1][1]:
                merged[-1] = (merged[-1][0], end)
        else:
            merged.append((start, end))
    return merged


def _covers(merged: Sequence[Interval], starts: Sequence[datetime], t: datetime) -> bool:
    """Whether `t` is inside one of `merged` (disjoint, in order; `starts`: their starts)."""
    index = bisect_right(starts, t) - 1
    return index >= 0 and t < merged[index][1]


def first_excess(
    others: Mapping[str, Sequence[Interval]],
    candidate: Mapping[str, Sequence[Interval]],
    resource: str,
    added: Sequence[Interval],
    limit: int,
) -> datetime | None:
    """The first moment inside `added` (the time the change adds to `resource`) at which more than `limit` resources
    are busy, by `others` (each resource's time under the other counted bookings) or by `candidate` (the booking's
    time on each of its resources in the scope), and `resource` is busy only because of the candidate: one already
    busy then through another booking adds nothing (M2 spec §4.3). None when there is no such moment.

    Busy counts are constant between interval boundaries, so the first such moment is one of them: a sweep over them in
    order, each resource's time merged first so it counts once, in O(n log n)."""
    changes: defaultdict[datetime, int] = defaultdict(int)
    for name in set(others) | set(candidate):
        for start, end in _merged([*others.get(name, ()), *candidate.get(name, ())]):
            changes[start] += 1
            changes[end] -= 1
    lists = [_merged(added), _merged(candidate.get(resource, ())), _merged(others.get(resource, ()))]
    spans, mine, theirs = ((merged, [start for start, _ in merged]) for merged in lists)
    moments = sorted({*changes, *(moment for merged in lists for interval in merged for moment in interval)})
    busy = 0
    for t in moments:
        busy += changes.get(t, 0)
        if busy > limit and _covers(*spans, t) and _covers(*mine, t) and not _covers(*theirs, t):
            return t
    return None

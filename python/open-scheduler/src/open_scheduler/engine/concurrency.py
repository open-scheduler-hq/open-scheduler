"""Counting the resources of a scope that are busy at once (M8 spec §2.4), for the `concurrent` rule: pure, over
half-open UTC intervals."""

from collections.abc import Mapping, Sequence
from datetime import datetime

from .intervals import Interval

__all__ = ["first_excess"]


def _busy(intervals: Sequence[Interval], t: datetime) -> bool:
    return any(start <= t < end for start, end in intervals)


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

    Busy counts are constant between interval boundaries, so the first such moment is `added`'s start or one of
    them."""
    names = set(others) | set(candidate)
    every = [*(i for r in names for i in others.get(r, ())), *(i for r in names for i in candidate.get(r, ()))]
    boundaries = sorted({moment for interval in every for moment in interval})
    for start, end in sorted(added):
        moments = [start, *(b for b in boundaries if start < b < end)]
        for t in moments:
            if not _busy(candidate.get(resource, ()), t) or _busy(others.get(resource, ()), t):
                continue
            busy = sum(1 for r in names if _busy(others.get(r, ()), t) or _busy(candidate.get(r, ()), t))
            if busy > limit:
                return t
    return None

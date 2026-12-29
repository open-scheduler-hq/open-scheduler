"""The days on which a quota counts a booking type (M2 spec §6.1): always, or from a day on, until a day, or both, when
the type joined or left the quota as of a day. Kept as spans of days, in order and apart, so the same days are always
the same spans."""

from collections.abc import Iterable, Sequence
from datetime import date, timedelta
from typing import Final

__all__ = ["ALWAYS", "Span", "Spans", "cut_from", "holds", "overlap", "union", "with_days_from", "within"]

Span = tuple[date | None, date | None]  # the first and the last day, both included; None: no bound on that side
Spans = tuple[Span, ...]

ALWAYS: Final[Spans] = ((None, None),)
_DAY = timedelta(days=1)


def with_days_from(spans: Spans, since: date | None) -> Spans:
    """`spans` and every day from `since` on (None: every day)."""
    if since is None or since == date.min:
        return ALWAYS
    kept = [span for span in spans if span[1] is not None and span[1] < since - _DAY]
    first = since
    for start, _ in spans[len(kept) :]:  # it touches or overlaps the new days, which start with it if it's earlier
        if start is None:
            return (*kept, (None, None))
        first = min(first, start)
    return (*kept, (first, None))


def cut_from(spans: Spans, since: date | None) -> Spans:
    """`spans` without the days from `since` on (None: without any)."""
    if since is None or since == date.min:
        return ()
    last = since - _DAY
    return tuple(
        (start, last if end is None else min(end, last)) for start, end in spans if start is None or start <= last
    )


def holds(spans: Sequence[Span], day: date) -> bool:
    return overlap(spans, (day, day))


def overlap(spans: Sequence[Span], days: Span) -> bool:
    """Whether one of `spans` has a day in common with `days`."""
    first, last = days
    return any(
        (start is None or last is None or start <= last) and (end is None or first is None or first <= end)
        for start, end in spans
    )


def union(spans: Iterable[Span]) -> Spans:
    """The days of any of `spans`, in order and apart."""
    found: list[Span] = []
    for first, last in sorted(spans, key=lambda span: span[0] or date.min):
        end = found[-1][1] if found else date.min
        if not found or (end is not None and first is not None and first > end and first - _DAY > end):
            found.append((first, last))
        elif end is not None and (last is None or last > end):
            found[-1] = (found[-1][0], last)
    return tuple(found)


def within(spans: Spans, other: Spans) -> bool:
    """Whether every day of `spans` is one of `other`; both in order and apart."""
    return union([*spans, *other]) == other

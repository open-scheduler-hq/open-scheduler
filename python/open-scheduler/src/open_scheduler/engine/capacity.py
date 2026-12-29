"""The capacity and conflict check (spec §3.2–3.3).

Pools: each resource has one shared pool and one pool per workspace. A booking counts in the shared pool if its type
blocks `everywhere` or `shared`, and in workspace pool W if it blocks `everywhere`, or blocks `workspace` and belongs to
W. The candidate is checked in: the shared pool (`shared`), its own workspace pool (`workspace`), or both
(`everywhere`).
"""

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal

from .types import Blocks, BookingSpec, OnConflict

__all__ = ["Overflow", "beyond_capacity", "check_capacity", "counts_in", "oversized_allocations", "pools"]

_SHARED = "shared"


@dataclass(frozen=True, slots=True)
class Overflow:
    """A maximal interval in which a resource is over capacity, merged across the checked pools."""

    resource_id: str
    start: datetime
    end: datetime
    peak_load: Decimal
    capacity: Decimal
    reject: bool
    involved_ids: frozenset[str]  # bookings covering an overflowing moment; the candidate is never listed


@dataclass(frozen=True, slots=True)
class _Segment:
    start: datetime
    end: datetime
    load: Decimal
    reject: bool
    involved: frozenset[str]


def _workspace_pool(workspace_id: str) -> str:
    return f"workspace:{workspace_id}"


def _counts_in(booking: BookingSpec, pool: str) -> bool:
    if pool == _SHARED:
        return booking.blocks in (Blocks.EVERYWHERE, Blocks.SHARED)
    if booking.blocks == Blocks.EVERYWHERE:
        return True
    return booking.blocks == Blocks.WORKSPACE and pool == _workspace_pool(booking.workspace_id)


def _checked_pools(candidate: BookingSpec) -> list[str]:
    return pools(candidate.blocks, candidate.workspace_id)


def pools(blocks: Blocks, workspace_id: str) -> list[str]:
    """The pools a booking that `blocks` so, in workspace `workspace_id`, is checked in (free time, M9 part D)."""
    own = _workspace_pool(workspace_id)
    if blocks == Blocks.SHARED:
        return [_SHARED]
    if blocks == Blocks.WORKSPACE:
        return [own]
    return [_SHARED, own]


def counts_in(booking: BookingSpec, pool: str) -> bool:
    """Whether `booking` counts in `pool` (one of `pools`)."""
    return _counts_in(booking, pool)


def _overlaps(booking: BookingSpec, start: datetime, end: datetime) -> bool:
    return booking.start < end and booking.end > start


def _pool_segments(
    candidate: BookingSpec,
    old: BookingSpec | None,
    others: Sequence[BookingSpec],
    resource_id: str,
    capacity: Decimal,
    pool: str,
) -> list[_Segment]:
    """Sweep one pool of one resource over the candidate's range; return the overflowing segments."""
    start, end = candidate.start, candidate.end
    new_amount = candidate.amount_on(resource_id, capacity)
    counted = [
        b for b in others if _counts_in(b, pool) and _overlaps(b, start, end) and b.amount_on(resource_id, capacity) > 0
    ]
    old_amount = Decimal(0)
    if old is not None and _counts_in(old, pool):
        old_amount = old.amount_on(resource_id, capacity)

    # Events at the clipped boundaries; the candidate covers the whole range, so it's added as a constant.
    boundaries: set[datetime] = {start, end}
    for b in counted:
        boundaries.add(max(b.start, start))
        boundaries.add(min(b.end, end))
    if old is not None and old_amount > 0:
        for moment in (old.start, old.end):
            if start < moment < end:
                boundaries.add(moment)
    points = sorted(boundaries)
    starting: dict[datetime, list[BookingSpec]] = {}
    ending: dict[datetime, list[BookingSpec]] = {}
    for b in counted:
        starting.setdefault(max(b.start, start), []).append(b)
        ending.setdefault(min(b.end, end), []).append(b)

    active: dict[str, BookingSpec] = {}
    load = new_amount
    strict_count = 0
    segments: list[_Segment] = []
    candidate_strict = candidate.on_conflict == OnConflict.REJECT
    for i, moment in enumerate(points[:-1]):
        for b in ending.get(moment, ()):
            del active[b.id]
            load -= b.amount_on(resource_id, capacity)
            strict_count -= b.on_conflict == OnConflict.REJECT
        for b in starting.get(moment, ()):
            active[b.id] = b
            load += b.amount_on(resource_id, capacity)
            strict_count += b.on_conflict == OnConflict.REJECT
        if load <= capacity:
            continue
        old_here = old_amount if old is not None and old.start <= moment < old.end else Decimal(0)
        rejecting = (candidate_strict or strict_count > 0) and new_amount > old_here
        segments.append(_Segment(moment, points[i + 1], load, rejecting, frozenset(active)))
    return segments


def _merge(resource_id: str, capacity: Decimal, segments: Iterable[_Segment]) -> list[Overflow]:
    merged: list[Overflow] = []
    for segment in sorted(segments, key=lambda s: (s.start, s.end)):
        last = merged[-1] if merged else None
        if last is not None and segment.start <= last.end:
            merged[-1] = Overflow(
                resource_id=resource_id,
                start=last.start,
                end=max(last.end, segment.end),
                peak_load=max(last.peak_load, segment.load),
                capacity=capacity,
                reject=last.reject or segment.reject,
                involved_ids=last.involved_ids | segment.involved,
            )
        else:
            merged.append(
                Overflow(
                    resource_id, segment.start, segment.end, segment.load, capacity, segment.reject, segment.involved
                )
            )
    return merged


def check_capacity(
    candidate: BookingSpec,
    existing: Sequence[BookingSpec],
    capacities: Mapping[str, Decimal],
) -> list[Overflow]:
    """Return every overflow the candidate would cause or join, per resource, in time order.

    `existing` may contain the candidate's stored version (same id): it is replaced by the candidate, and its old
    amounts decide whether an update adds load to an overflowing moment (only then can the update be rejected).
    Entries that aren't active are ignored.
    """
    existing = [b for b in existing if b.active]  # declined and cancelled bookings hold nothing (spec §5.1)
    old = next((b for b in existing if b.id == candidate.id), None)
    others = [b for b in existing if b.id != candidate.id]
    overflows: list[Overflow] = []
    seen: set[str] = set()
    for allocation in candidate.allocations:
        resource_id = allocation.resource_id
        if resource_id in seen:
            continue
        seen.add(resource_id)
        capacity = capacities[resource_id]
        segments = [
            segment
            for pool in _checked_pools(candidate)
            for segment in _pool_segments(candidate, old, others, resource_id, capacity, pool)
        ]
        overflows.extend(_merge(resource_id, capacity, segments))
    return overflows


def beyond_capacity(candidate: BookingSpec, overflow: Overflow) -> dict[str, Decimal]:
    """The `amount` the candidate asks for, for an overflow it makes whoever else is there: more than the resource has
    at all. Empty otherwise, and for a type that only warns, which another booking stops then."""
    amount = candidate.amount_on(overflow.resource_id, overflow.capacity)
    alone = candidate.on_conflict == OnConflict.REJECT and amount > overflow.capacity
    return {"amount": amount} if alone else {}


def oversized_allocations(candidate: BookingSpec, capacities: Mapping[str, Decimal]) -> list[str]:
    """Resource ids whose requested amount alone is larger than the resource's capacity."""
    return [
        a.resource_id for a in candidate.allocations if a.amount is not None and a.amount > capacities[a.resource_id]
    ]

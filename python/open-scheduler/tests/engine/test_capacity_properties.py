"""Property tests for the capacity check (spec §3, §8)."""

from dataclasses import replace
from datetime import datetime
from decimal import Decimal

from hypothesis import given, settings
from hypothesis import strategies as st

from open_scheduler.engine import (
    ACTIVE_STATUSES,
    Allocation,
    Blocks,
    BookingSpec,
    BookingStatus,
    OnConflict,
    Overflow,
    check_capacity,
)

from .helpers import t

RESOURCES = ("r1", "r2")
WORKSPACES = ("w1", "w2", "w3")
CAPACITIES = {"r1": Decimal(1), "r2": Decimal(100)}
AMOUNTS = (None, Decimal("0.5"), Decimal(1), Decimal(2), Decimal(50), Decimal(60))


@st.composite
def bookings(draw: st.DrawFn, id: str, kind: tuple[str, Blocks, OnConflict] | None = None) -> BookingSpec:
    start = draw(st.integers(0, 100))
    length = draw(st.integers(1, 60))
    resources = draw(st.lists(st.sampled_from(RESOURCES), min_size=1, max_size=2, unique=True))
    workspace, blocks, on_conflict = kind or (
        draw(st.sampled_from(WORKSPACES)),
        draw(st.sampled_from(list(Blocks))),
        draw(st.sampled_from(list(OnConflict))),
    )
    return BookingSpec(
        id=id,
        workspace_id=workspace,
        blocks=blocks,
        on_conflict=on_conflict,
        start=t(start),
        end=t(start + length),
        allocations=tuple(Allocation(r, draw(st.sampled_from(AMOUNTS))) for r in resources),
    )


def _amount(b: BookingSpec, resource_id: str) -> Decimal:
    for a in b.allocations:
        if a.resource_id == resource_id:
            return CAPACITIES[resource_id] if a.amount is None else a.amount
    return Decimal(0)


def _counts_in(b: BookingSpec, pool: str) -> bool:
    if pool == "shared":
        return b.blocks in (Blocks.EVERYWHERE, Blocks.SHARED)
    return b.blocks == Blocks.EVERYWHERE or (b.blocks == Blocks.WORKSPACE and pool == f"workspace:{b.workspace_id}")


def _covers(b: BookingSpec, moment: datetime) -> bool:
    return b.start <= moment < b.end


def brute_force(candidate: BookingSpec, existing: list[BookingSpec]) -> list[Overflow]:
    """Spec §3.3 evaluated minute by minute, then merged per resource."""
    old = next((b for b in existing if b.id == candidate.id), None)
    others = [b for b in existing if b.id != candidate.id]
    pools = {
        Blocks.SHARED: ["shared"],
        Blocks.WORKSPACE: [f"workspace:{candidate.workspace_id}"],
        Blocks.EVERYWHERE: ["shared", f"workspace:{candidate.workspace_id}"],
    }[candidate.blocks]
    result: list[Overflow] = []
    minutes = int((candidate.end - candidate.start).total_seconds() // 60)
    for allocation in candidate.allocations:
        rid = allocation.resource_id
        new = _amount(candidate, rid)
        runs: list[tuple[int, Decimal, bool, set[str]]] = []  # (minute, peak, reject, involved)
        for offset in range(minutes):
            moment = candidate.start + (t(1) - t(0)) * offset
            peak, reject, involved, overflowing = Decimal(0), False, set[str](), False
            for pool in pools:
                covering = [b for b in others if _counts_in(b, pool) and _covers(b, moment) and _amount(b, rid) > 0]
                load = new + sum((_amount(b, rid) for b in covering), Decimal(0))
                if load > CAPACITIES[rid]:
                    overflowing = True
                    peak = max(peak, load)
                    involved |= {b.id for b in covering}
                    old_amount = (
                        _amount(old, rid) if old and _counts_in(old, pool) and _covers(old, moment) else Decimal(0)
                    )
                    strict = candidate.on_conflict == OnConflict.REJECT or any(
                        b.on_conflict == OnConflict.REJECT for b in covering
                    )
                    reject = reject or (strict and new > old_amount)
            if overflowing:
                runs.append((offset, peak, reject, involved))
        current: list[tuple[int, Decimal, bool, set[str]]] = []
        for run in [*runs, None]:
            if run is not None and (not current or current[-1][0] + 1 == run[0]):
                current.append(run)
                continue
            if current:
                result.append(
                    Overflow(
                        resource_id=rid,
                        start=candidate.start + (t(1) - t(0)) * current[0][0],
                        end=candidate.start + (t(1) - t(0)) * (current[-1][0] + 1),
                        peak_load=max(r[1] for r in current),
                        capacity=CAPACITIES[rid],
                        reject=any(r[2] for r in current),
                        involved_ids=frozenset(set[str]().union(*(r[3] for r in current))),
                    )
                )
            current = [run] if run is not None else []
    return result


@settings(max_examples=400, deadline=None)
@given(data=st.data())
def test_sweep_matches_brute_force(data: st.DataObject) -> None:
    existing = [data.draw(bookings(f"e{i}")) for i in range(data.draw(st.integers(0, 6)))]
    if existing and data.draw(st.booleans()):
        stored = existing[0]
        kind = (stored.workspace_id, stored.blocks, stored.on_conflict)
        candidate = data.draw(bookings(stored.id, kind))  # an update of a stored booking
    else:
        candidate = data.draw(bookings("c"))
    expected = sorted(brute_force(candidate, existing), key=lambda o: (o.resource_id, o.start))
    actual = sorted(check_capacity(candidate, existing, CAPACITIES), key=lambda o: (o.resource_id, o.start))
    assert actual == expected


def _invariant_violations(state: dict[str, BookingSpec]) -> list[tuple[str, str, int]]:
    """Moments where a pool overflows while a covering `reject` booking counts in it.

    Checked for the shared pool, and for each workspace pool counting only that workspace's own bookings: an
    `everywhere` booking is not itself checked against other workspaces' `workspace` bookings (§3.3), so a full
    workspace pool may legitimately overflow after another workspace's vacation.
    """
    violations: list[tuple[str, str, int]] = []
    pools = ["shared", *(f"workspace:{w}" for w in WORKSPACES)]
    for rid in RESOURCES:
        for pool in pools:
            members = [
                b
                for b in state.values()
                if _counts_in(b, pool) and (pool == "shared" or pool == f"workspace:{b.workspace_id}")
            ]
            for minute in range(0, 200):
                moment = t(minute)
                covering = [b for b in members if _covers(b, moment) and _amount(b, rid) > 0]
                load = sum((_amount(b, rid) for b in covering), Decimal(0))
                if load > CAPACITIES[rid] and any(b.on_conflict == OnConflict.REJECT for b in covering):
                    violations.append((rid, pool, minute))
    return violations


@settings(max_examples=150, deadline=None)
@given(data=st.data())
def test_accepted_saves_never_leave_a_reject_booking_overbooked(data: st.DataObject) -> None:
    state: dict[str, BookingSpec] = {}
    for step in range(data.draw(st.integers(1, 12))):
        if state and data.draw(st.booleans()):
            stored = state[data.draw(st.sampled_from(sorted(state)))]
            candidate = data.draw(bookings(stored.id, (stored.workspace_id, stored.blocks, stored.on_conflict)))
        else:
            candidate = data.draw(bookings(f"b{step}"))
        overflows = check_capacity(candidate, list(state.values()), CAPACITIES)
        if not any(o.reject for o in overflows):
            state[candidate.id] = candidate
            assert _invariant_violations(state) == []


@settings(max_examples=300, deadline=None)
@given(data=st.data())
def test_shrinking_update_is_never_rejected(data: st.DataObject) -> None:
    existing = [data.draw(bookings(f"e{i}")) for i in range(data.draw(st.integers(1, 6)))]
    stored = existing[0]
    length = int((stored.end - stored.start).total_seconds() // 60)
    offset = data.draw(st.integers(0, length - 1))
    new_length = data.draw(st.integers(1, length - offset))
    allocations = tuple(
        Allocation(a.resource_id, a.amount if a.amount is None or data.draw(st.booleans()) else a.amount / 2)
        for a in stored.allocations
    )
    shrunk = replace(
        stored,
        start=stored.start + (t(1) - t(0)) * offset,
        end=stored.start + (t(1) - t(0)) * (offset + new_length),
        allocations=allocations,
    )
    assert not any(o.reject for o in check_capacity(shrunk, existing, CAPACITIES))


@settings(max_examples=300, deadline=None)
@given(data=st.data())
def test_declined_and_cancelled_bookings_never_count(data: st.DataObject) -> None:
    """Part B (spec §5.1, §12): only requested and confirmed bookings hold capacity."""
    existing = [
        replace(data.draw(bookings(f"e{i}")), status=data.draw(st.sampled_from(list(BookingStatus))))
        for i in range(data.draw(st.integers(1, 6)))
    ]
    candidate = data.draw(bookings("new"))
    active = [b for b in existing if b.status in ACTIVE_STATUSES]
    assert check_capacity(candidate, existing, CAPACITIES) == check_capacity(candidate, active, CAPACITIES)

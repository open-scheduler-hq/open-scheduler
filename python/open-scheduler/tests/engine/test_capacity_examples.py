"""Spec §3.4 examples and the edge cases from the plan."""

from decimal import Decimal

from open_scheduler.engine import Blocks, OnConflict, beyond_capacity, check_capacity, oversized_allocations

from .helpers import booking, caps, t

EVERYWHERE, SHARED, WORKSPACE = Blocks.EVERYWHERE, Blocks.SHARED, Blocks.WORKSPACE
REJECT, WARN = OnConflict.REJECT, OnConflict.WARN


def test_no_existing_bookings_no_overflow() -> None:
    assert check_capacity(booking("b", 0, 60, "scope"), [], caps(scope=1)) == []


# §3.4 Equipment: Microscope, capacity 1, "Booking" shared + reject: an overlapping second booking is rejected.
def test_equipment_overlap_is_rejected() -> None:
    existing = [booking("a", 0, 60, ("scope", 1))]
    [overflow] = check_capacity(booking("b", 30, 90, ("scope", 1)), existing, caps(scope=1))
    assert overflow.reject
    assert (overflow.start, overflow.end) == (t(30), t(60))
    assert overflow.peak_load == Decimal(2)
    assert overflow.capacity == Decimal(1)
    assert overflow.involved_ids == frozenset({"a"})


# §3.4 Quantity: laptop pool capacity 10, loans of 1: ten fit, the eleventh is rejected.
def test_quantity_ten_fit_eleventh_rejected() -> None:
    existing = [booking(f"l{i}", 0, 60, ("laptops", 1)) for i in range(9)]
    assert check_capacity(booking("l9", 0, 60, ("laptops", 1)), existing, caps(laptops=10)) == []
    existing.append(booking("l9", 0, 60, ("laptops", 1)))
    [overflow] = check_capacity(booking("l10", 0, 60, ("laptops", 1)), existing, caps(laptops=10))
    assert overflow.reject and overflow.peak_load == Decimal(11)


# §3.4 Maintenance: everywhere + reject blocks the microscope in every workspace.
def test_maintenance_blocks_bookings_from_other_workspaces() -> None:
    maintenance = booking("m", 0, 120, "scope", workspace="lab", blocks=EVERYWHERE)
    candidate = booking("b", 60, 90, ("scope", 1), workspace="teaching", on_conflict=WARN)
    [overflow] = check_capacity(candidate, [maintenance], caps(scope=1))
    assert overflow.reject  # the maintenance type rejects, even though the candidate's type only warns


# §3.4 Staffing: allocations 60 % + 60 % on a 100 % person are saved with a warning.
def test_staffing_overallocation_warns() -> None:
    existing = [booking("p1", 0, 600, ("alice", 60), workspace="projects", on_conflict=WARN)]
    candidate = booking("p2", 0, 600, ("alice", 60), workspace="projects", on_conflict=WARN)
    [overflow] = check_capacity(candidate, existing, caps(alice=100))
    assert not overflow.reject
    assert overflow.peak_load == Decimal(120)


# §3.4 Vacation: a vacation over an allocation is saved with a warning.
def test_vacation_over_allocation_warns() -> None:
    allocation = booking("p1", 0, 600, ("alice", 60), workspace="projects", on_conflict=WARN)
    vacation = booking("v", 0, 300, "alice", workspace="vacation", blocks=EVERYWHERE, on_conflict=WARN)
    [overflow] = check_capacity(vacation, [allocation], caps(alice=100))
    assert not overflow.reject
    assert overflow.peak_load == Decimal(160)
    assert overflow.involved_ids == frozenset({"p1"})


# §3.4 On-call: doesn't touch project capacity, but an existing vacation still produces a warning.
def test_on_call_ignores_allocations_but_warns_on_vacation() -> None:
    allocation = booking("p1", 0, 600, ("alice", 100), workspace="projects", on_conflict=WARN)
    on_call = booking("oc", 0, 600, "alice", workspace="oncall", blocks=WORKSPACE, on_conflict=WARN)
    assert check_capacity(on_call, [allocation], caps(alice=100)) == []

    vacation = booking("v", 100, 200, "alice", workspace="vacation", blocks=EVERYWHERE, on_conflict=WARN)
    [overflow] = check_capacity(on_call, [allocation, vacation], caps(alice=100))
    assert not overflow.reject
    assert (overflow.start, overflow.end) == (t(100), t(200))
    assert overflow.involved_ids == frozenset({"v"})


def test_touching_bookings_never_overflow() -> None:
    existing = [booking("a", 0, 60, "scope")]
    assert check_capacity(booking("b", 60, 120, "scope"), existing, caps(scope=1)) == []
    assert check_capacity(booking("c", -60, 0, "scope"), existing, caps(scope=1)) == []


def test_warn_amount_above_capacity_alone_overflows_and_is_reported_as_oversized() -> None:
    candidate = booking("p", 0, 60, ("alice", 120), on_conflict=WARN)
    [overflow] = check_capacity(candidate, [], caps(alice=100))
    assert not overflow.reject and overflow.involved_ids == frozenset()
    assert oversized_allocations(candidate, caps(alice=100)) == ["alice"]


def test_oversized_allocations_ignores_full_capacity_and_fitting_amounts() -> None:
    candidate = booking("p", 0, 60, ("alice", 100), "scope", ("laptops", 3))
    assert oversized_allocations(candidate, caps(alice=100, scope=1, laptops=2)) == ["laptops"]


def test_an_amount_beyond_the_capacity_is_told_from_a_conflict_with_others() -> None:
    def found(amount: int | None, on_conflict: OnConflict = REJECT) -> dict[str, Decimal]:
        candidate = booking("b", 0, 60, ("laptops", amount), on_conflict=on_conflict)
        [overflow] = check_capacity(candidate, [booking("a", 0, 60, ("laptops", 1))], caps(laptops=5))
        return beyond_capacity(candidate, overflow)

    assert found(6) == {"amount": Decimal(6)}
    assert found(5) == {} and found(None) == {}  # it has as many: another has one of them
    assert found(6, WARN) == {}  # only the other booking stops it


def test_multi_resource_booking_reports_only_the_overflowing_resource() -> None:
    existing = [booking("a", 0, 60, ("laptops", 9))]
    kit = booking("kit", 0, 60, ("scope", 1), ("laptops", 2))
    [overflow] = check_capacity(kit, existing, caps(scope=1, laptops=10))
    assert overflow.resource_id == "laptops"
    assert overflow.reject


def test_two_vacations_in_a_tenant_with_four_workspaces_give_one_overflow() -> None:
    first = booking("v1", 0, 600, "alice", workspace="vacation", blocks=EVERYWHERE, on_conflict=WARN)
    others = [
        booking("oc", 900, 960, "alice", workspace="oncall", blocks=WORKSPACE, on_conflict=WARN),
        booking("p", 1000, 1100, ("alice", 50), workspace="projects", on_conflict=WARN),
    ]
    second = booking("v2", 300, 900, "alice", workspace="vacation", blocks=EVERYWHERE, on_conflict=WARN)
    overflows = check_capacity(second, [first, *others], caps(alice=100))
    assert len(overflows) == 1
    assert (overflows[0].start, overflows[0].end) == (t(300), t(600))


def test_on_call_draft_elsewhere_does_not_affect_a_new_vacation() -> None:
    draft = booking("oc", 0, 600, "alice", workspace="oncall", blocks=WORKSPACE, on_conflict=REJECT)
    vacation = booking("v", 0, 300, "alice", workspace="vacation", blocks=EVERYWHERE, on_conflict=WARN)
    assert check_capacity(vacation, [draft], caps(alice=100)) == []


def test_new_on_call_warns_against_an_existing_vacation() -> None:
    vacation = booking("v", 0, 300, "alice", workspace="vacation", blocks=EVERYWHERE, on_conflict=WARN)
    on_call = booking("oc", 200, 400, "alice", workspace="oncall", blocks=WORKSPACE, on_conflict=WARN)
    [overflow] = check_capacity(on_call, [vacation], caps(alice=100))
    assert not overflow.reject and overflow.involved_ids == frozenset({"v"})


def test_existing_warn_overflow_plus_new_reject_booking_is_rejected() -> None:
    existing = [
        booking("p1", 0, 600, ("alice", 60), on_conflict=WARN),
        booking("p2", 0, 600, ("alice", 60), on_conflict=WARN),
    ]
    candidate = booking("x", 100, 200, ("alice", 10), on_conflict=REJECT)
    [overflow] = check_capacity(candidate, existing, caps(alice=100))
    assert overflow.reject


def test_shrinking_a_reject_booking_inside_an_existing_overflow_is_accepted() -> None:
    # Capacity was lowered from 2 to 1 after both bookings were saved.
    stored_a = booking("a", 0, 10, ("scope", 1))
    stored_b = booking("b", 0, 10, ("scope", 1))
    shrunk_b = booking("b", 0, 2, ("scope", 1))
    overflows = check_capacity(shrunk_b, [stored_a, stored_b], caps(scope=1))
    assert overflows, "the remaining overlap is still an overflow"
    assert not any(o.reject for o in overflows)


def test_growing_a_reject_booking_into_an_overflow_is_rejected() -> None:
    stored_a = booking("a", 0, 10, ("scope", 1))
    stored_b = booking("b", 10, 20, ("scope", 1))
    grown_b = booking("b", 5, 20, ("scope", 1))
    [overflow] = check_capacity(grown_b, [stored_a, stored_b], caps(scope=1))
    assert overflow.reject and (overflow.start, overflow.end) == (t(5), t(10))


def test_candidate_stored_version_is_not_counted_twice() -> None:
    stored = booking("a", 0, 60, ("scope", 1))
    moved = booking("a", 30, 90, ("scope", 1))
    assert check_capacity(moved, [stored], caps(scope=1)) == []


def test_overflow_interval_is_merged_and_carries_the_peak() -> None:
    existing = [
        booking("p1", 0, 100, ("alice", 60), on_conflict=WARN),
        booking("p2", 50, 150, ("alice", 60), on_conflict=WARN),
    ]
    candidate = booking("p3", 0, 150, ("alice", 50), on_conflict=WARN)
    [overflow] = check_capacity(candidate, existing, caps(alice=100))
    assert (overflow.start, overflow.end) == (t(0), t(150))
    assert overflow.peak_load == Decimal(170)
    assert overflow.involved_ids == frozenset({"p1", "p2"})


def test_full_capacity_amount_follows_the_capacity() -> None:
    existing = [booking("a", 0, 60, ("room", 4))]
    candidate = booking("b", 0, 60, "room")  # full capacity = 10
    [overflow] = check_capacity(candidate, existing, caps(room=10))
    assert overflow.peak_load == Decimal(14)


def test_bookings_on_other_resources_are_ignored() -> None:
    existing = [booking("a", 0, 60, "other")]
    assert check_capacity(booking("b", 0, 60, "scope"), existing, caps(scope=1, other=1)) == []


def test_shared_and_workspace_bookings_never_see_each_other() -> None:
    shared = booking("s", 0, 60, "desk", workspace="w1", blocks=SHARED)
    local = booking("l", 0, 60, "desk", workspace="w1", blocks=WORKSPACE)
    assert check_capacity(local, [shared], caps(desk=1)) == []
    assert check_capacity(shared, [local], caps(desk=1)) == []


def test_decimal_amounts_are_exact() -> None:
    existing = [booking(f"x{i}", 0, 60, ("pool", "33.3333")) for i in range(3)]
    assert check_capacity(booking("y", 0, 60, ("pool", "0.0001")), existing, caps(pool=100)) == []
    existing.append(booking("y", 0, 60, ("pool", "0.0001")))
    [overflow] = check_capacity(booking("z", 0, 60, ("pool", "0.0001")), existing, caps(pool=100))
    assert overflow.peak_load == Decimal("100.0001")

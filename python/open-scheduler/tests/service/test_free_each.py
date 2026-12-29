"""Whether each resource can be booked at one time (M10 spec §6.3, Find & book): `availability.free_each` answers per
resource what a booking's own checks would find there (its grid, duration, notice, working-time and overlap rules,
blocked periods, capacity, and the rules that refuse the user a resource), and how many units are left. It never says
whose booking is in the way, and it reads as often for many resources as for a few."""

import json
import uuid
from contextlib import suppress
from decimal import Decimal
from typing import Any

import pytest
from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st

from open_scheduler.errors import Conflict, ValidationFailed
from open_scheduler.hooks import User
from open_scheduler.schemas import (
    BlockedPeriodIn,
    BookingIn,
    BookingTypeOut,
    ResourceFreeOut,
    ResourceOut,
    WorkspaceOut,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database

from ..data_out.test_csv_bookings import queries
from .build import OFFICE, alloc, at, book, booking_type, calendar, place, resource, workspace
from .test_rule_tables import PassRules, grant
from .test_rule_tables import setup as pass_setup

CODES = (
    "booking.misaligned",
    "booking.too_short",
    "booking.too_long",
    "booking.too_soon",
    "booking.too_far_ahead",
    "booking.outside_working_time",
    "booking.blocked",
    "booking.overlap",
    "booking.conflict",
    "booking.over_capacity",
)


def _lab(
    s: SchedulerSession, *names: str, capacity: int = 1, **kind: Any
) -> tuple[WorkspaceOut, list[ResourceOut], BookingTypeOut]:
    ws = workspace(s)
    items = [resource(s, name, capacity=capacity) for name in names]
    for item in items:
        place(s, ws, item)
    return ws, items, booking_type(s, ws, "Use", **kind)


def _each(
    s: SchedulerSession,
    ws: WorkspaceOut,
    items: list[ResourceOut],
    kind: BookingTypeOut,
    start: float,
    end: float,
    amount: float | None = None,
    day: int = 0,
) -> dict[str, ResourceFreeOut]:
    found = s.availability.free_each(
        ws.id,
        [item.id for item in items],
        start=at(start, day),
        end=at(end, day),
        booking_type_id=kind.id,
        amount=None if amount is None else Decimal(str(amount)),
    )
    return {next(i.name for i in items if i.id == f.resource_id): f for f in found}


def _codes(found: ResourceFreeOut) -> list[str]:
    return [issue.code for issue in found.issues]


def test_each_resource_answers_for_itself(s: SchedulerSession) -> None:
    ws, (lathe, drill), kind = _lab(s, "Lathe", "Drill")
    book(s, kind, at(9), at(10), lathe)
    found = _each(s, ws, [lathe, drill], kind, 9.5, 11)
    assert (_codes(found["Lathe"]), found["Lathe"].left) == (["booking.conflict"], 0)
    assert (_codes(found["Drill"]), found["Drill"].left) == ([], 1)


def test_the_units_left_are_the_fewest_at_any_moment(s: SchedulerSession) -> None:
    ws, (tripods,), kind = _lab(s, "Tripods", capacity=5, default_amount=1)
    book(s, kind, at(9), at(11), alloc(tripods, 2))
    book(s, kind, at(10), at(12), alloc(tripods, 1))
    assert _each(s, ws, [tripods], kind, 8, 13)["Tripods"].left == 2
    assert _codes(_each(s, ws, [tripods], kind, 8, 13, amount=2)["Tripods"]) == []
    assert _codes(_each(s, ws, [tripods], kind, 8, 13, amount=3)["Tripods"]) == ["booking.conflict"]
    assert _each(s, ws, [tripods], kind, 12, 13)["Tripods"].left == 5


def test_an_amount_above_the_capacity_says_so(s: SchedulerSession) -> None:
    ws, (tripods,), kind = _lab(s, "Tripods", capacity=2, default_amount=1)
    found = _each(s, ws, [tripods], kind, 8, 9, amount=3)["Tripods"]
    assert _codes(found) == ["booking.conflict"]
    # What a UI says it by: not "already booked", as nobody has any.
    assert (found.issues[0].params["amount"], found.issues[0].params["capacity"]) == (3, 2)
    book(s, kind, at(10), at(11), alloc(tripods, 1))
    [taken] = _each(s, ws, [tripods], kind, 10, 11, amount=2)["Tripods"].issues
    assert taken.code == "booking.conflict" and "amount" not in taken.params


def test_bookings_of_other_workspaces_count(s: SchedulerSession) -> None:
    ws, (lathe,), kind = _lab(s, "Lathe")
    other = workspace(s, "Workshop")
    place(s, other, lathe)
    book(s, booking_type(s, other, "Repair"), at(9), at(10), lathe)
    assert _codes(_each(s, ws, [lathe], kind, 9, 10)["Lathe"]) == ["booking.conflict"]


def test_working_time_on_the_ends_lets_a_loan_span_a_weekend(s: SchedulerSession) -> None:
    office = calendar(s, time_zone="UTC", weeks=[OFFICE])
    ws = workspace(s)
    laptop = resource(s, "Laptop", calendar_id=office.id)
    place(s, ws, laptop)
    kind = booking_type(s, ws, "Loan", rules=[{"kind": "working_time", "scope": "endpoints"}])
    friday, monday = 4, 7  # 2026-12-18 and 21
    found = s.availability.free_each(
        ws.id, [laptop.id], start=at(16, friday), end=at(10, monday), booking_type_id=kind.id
    )
    assert found[0].issues == []
    saturday = s.availability.free_each(
        ws.id, [laptop.id], start=at(10, 5), end=at(10, monday), booking_type_id=kind.id
    )
    assert [issue.code for issue in saturday[0].issues] == ["booking.outside_working_time"]


def test_the_types_time_rules_say_why(s: SchedulerSession) -> None:
    rules = [{"kind": "notice", "min": "P20D"}, {"kind": "duration", "max": "PT2H"}]
    ws, (scope,), kind = _lab(s, "Scope", granularity="minute", minute_step=30, rules=rules)
    found = _each(s, ws, [scope], kind, 9.25, 12.25)["Scope"]  # the clock: December 1st
    assert _codes(found) == ["booking.misaligned", "booking.misaligned", "booking.too_soon", "booking.too_long"]
    soon = next(issue for issue in found.issues if issue.code == "booking.too_soon")
    assert soon.params["min"] == "P20D"
    assert found.left == 1  # nothing booked: the units are there, the rules say no


def test_a_blocked_period_says_so_with_its_name(s: SchedulerSession) -> None:
    ws, (lathe,), kind = _lab(s, "Lathe")
    s.blocked_periods.create(BlockedPeriodIn(workspace_id=ws.id, name="Inventory", start=at(8), end=at(18)))
    (issue,) = _each(s, ws, [lathe], kind, 9, 10)["Lathe"].issues
    assert (issue.code, issue.params["name"]) == ("booking.blocked", "Inventory")


def test_a_rule_that_refuses_the_user_a_resource_says_refused(db: Database) -> None:
    scheduler = Scheduler(db, plugins=[PassRules()], load_entry_points=False)
    with scheduler.session("acme", User(id="setup")) as s:
        ws, lathe, drill, kind = pass_setup(s)
        grant(s, "setup", lathe)
        found = {
            f.resource_id: f
            for f in s.availability.free_each(
                ws.id, [lathe.id, drill.id], start=at(9, 15), end=at(10, 15), booking_type_id=kind.id
            )
        }
    assert found[lathe.id].issues == []
    assert [issue.code for issue in found[drill.id].issues] == ["booking.refused"]


def test_it_never_says_whose_booking_is_in_the_way(scheduler: Scheduler, s: SchedulerSession) -> None:
    ws, (lathe,), kind = _lab(s, "Lathe", privacy="private", private_label="Busy")
    made = book(s, kind, at(9), at(10), lathe, booked_for="mia", description="Secret project")
    with scheduler.session("acme", User(id="max")) as other:
        found = other.availability.free_each(ws.id, [lathe.id], start=at(9), end=at(10), booking_type_id=kind.id)
    shown = json.dumps([f.model_dump(mode="json") for f in found])
    assert [issue.code for issue in found[0].issues] == ["booking.conflict"]
    for secret in (str(made.id), "mia", "Secret", "alice"):
        assert secret not in shown


def test_a_resource_outside_the_tree_or_another_tenants_is_refused(scheduler: Scheduler, s: SchedulerSession) -> None:
    ws, (lathe,), kind = _lab(s, "Lathe")
    loose = resource(s, "Loose")
    with pytest.raises(ValidationFailed) as refused:
        s.availability.free_each(ws.id, [lathe.id, loose.id], start=at(9), end=at(10), booking_type_id=kind.id)
    assert [issue.code for issue in refused.value.issues] == ["value.invalid"]
    with scheduler.session("beta", User(id="alice")) as beta:
        theirs = workspace(beta)
        with pytest.raises(ValidationFailed):
            beta.availability.free_each(theirs.id, [lathe.id], start=at(9), end=at(10), booking_type_id=kind.id)


@pytest.mark.parametrize(("count", "reason"), [(0, "count"), (101, "count")])
def test_one_to_a_hundred_resources(s: SchedulerSession, count: int, reason: str) -> None:
    ws, _, kind = _lab(s)
    with pytest.raises(ValidationFailed) as refused:
        s.availability.free_each(
            ws.id, [uuid.uuid4() for _ in range(count)], start=at(9), end=at(10), booking_type_id=kind.id
        )
    assert refused.value.issues[0].params["reason"] == reason


def test_it_reads_as_often_for_many_resources_as_for_a_few(db: Database, s: SchedulerSession) -> None:
    office = calendar(s, time_zone="UTC", weeks=[OFFICE])
    ws = workspace(s)
    items = [resource(s, f"Item {n}", calendar_id=office.id) for n in range(12)]
    for item in items:
        place(s, ws, item)
    kind = booking_type(s, ws, "Use", rules=[{"kind": "working_time", "scope": "endpoints"}])
    for item in items:
        book(s, kind, at(9), at(10), item)

    def asked(n: int) -> int:
        ids = [item.id for item in items[:n]]
        return queries(
            db, lambda: s.availability.free_each(ws.id, ids, start=at(9), end=at(11), booking_type_id=kind.id)
        )

    assert asked(12) == asked(3)


@settings(max_examples=40, deadline=None, suppress_health_check=[HealthCheck.function_scoped_fixture])
@given(
    capacity=st.integers(1, 3),
    existing=st.lists(st.tuples(st.integers(0, 8), st.integers(1, 4), st.integers(1, 3)), max_size=3),
    start=st.integers(0, 8),
    length=st.integers(1, 4),
    amount=st.integers(1, 3),
)
def test_it_agrees_with_a_dry_run(
    scheduler: Scheduler,
    capacity: int,
    existing: list[tuple[int, int, int]],
    start: int,
    length: int,
    amount: int,
) -> None:
    """No issues if and only if the dry run of the same booking finds none of the codes free time checks."""
    tenant = f"t{uuid.uuid4().hex[:8]}"
    with scheduler.session(tenant, User(id="alice")) as s:
        ws, (item,), kind = _lab(
            s,
            "Item",
            capacity=capacity,
            granularity="minute",
            minute_step=60,
            rules=[{"kind": "duration", "max": "PT3H"}],
        )
        for begin, hours, units in existing:
            with suppress(Conflict, ValidationFailed):  # full there already
                book(
                    s,
                    kind,
                    at(8 + begin),
                    at(8 + begin + hours),
                    alloc(item, min(units, capacity)),
                    override_rules=True,
                )
        (found,) = s.availability.free_each(
            ws.id,
            [item.id],
            start=at(8 + start),
            end=at(8 + start + length),
            booking_type_id=kind.id,
            amount=Decimal(amount),
        )
        body = BookingIn(
            booking_type_id=kind.id, start=at(8 + start), end=at(8 + start + length), resources=[alloc(item, amount)]
        )
        try:
            answer = s.bookings.create(body, dry_run=True)
            dry = [w.code for w in answer.warnings if w.code in CODES]
        except ValidationFailed as refused:
            dry = [issue.code for issue in refused.issues]
        except Conflict as refused:
            dry = [refused.code]
        assert (found.issues == []) == (dry == []), (_codes(found), dry)

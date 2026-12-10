"""Tentative bookings (M8 spec §7.1; part F plan decisions 1–4, 6, 7): allowed by the type, counted like any active
booking, changed without approval, copied through series."""

from datetime import timedelta
from decimal import Decimal

import pytest
from pydantic import ValidationError as PydanticError
from sqlalchemy import select

from open_scheduler.errors import Conflict, ValidationFailed
from open_scheduler.schemas import BookingIn, BookingPatch, QuotaIn, SeriesPatch
from open_scheduler.service import SchedulerSession
from open_scheduler.storage.models import Event

from .build import alloc, at, book, booking_type, issue_codes, place, resource, workspace
from .series_build import repeat, week


class Projects:
    def __init__(self, s: SchedulerSession) -> None:
        self.ws = workspace(s, "Projects", time_zone="Europe/Berlin")
        self.alice = resource(s, "Alice")
        self.bob = resource(s, "Bob")
        for row in (self.alice, self.bob):
            place(s, self.ws, row)
        self.apollo = booking_type(s, self.ws, "Apollo", tentative=True)
        self.zephyr = booking_type(s, self.ws, "Zephyr")
        self.vetted = booking_type(s, self.ws, "Vetted", tentative=True, approval="required")


@pytest.fixture
def p(s: SchedulerSession) -> Projects:
    return Projects(s)


def changed_of_last(s: SchedulerSession, kind: str) -> list[str]:
    with s.read() as session:
        event = session.scalars(select(Event).where(Event.type == kind).order_by(Event.seq.desc()).limit(1)).one()
    return sorted(event.changes or {})


def test_a_booking_is_firm_unless_it_says_otherwise(s: SchedulerSession, p: Projects) -> None:
    firm = book(s, p.apollo, at(9), at(12), p.alice)
    assert firm.tentative is False
    maybe = book(s, p.apollo, at(13), at(15), p.alice, tentative=True)
    assert maybe.tentative is True and maybe.status == "confirmed"
    assert s.bookings.get(maybe.id).tentative is True


def test_a_type_that_doesnt_allow_it_refuses_it(s: SchedulerSession, p: Projects) -> None:
    with pytest.raises(ValidationFailed) as refused:
        book(s, p.zephyr, at(9), at(12), p.alice, tentative=True)
    assert issue_codes(refused.value) == [("booking.tentative_off", ("tentative",))]
    body = BookingIn(booking_type_id=p.zephyr.id, start=at(9), end=at(12), resources=[alloc(p.alice)], tentative=True)
    with pytest.raises(ValidationFailed):
        s.bookings.create(body, dry_run=True)


def test_moving_a_tentative_booking_to_a_type_without_it(s: SchedulerSession, p: Projects) -> None:
    made = book(s, p.apollo, at(9), at(12), p.alice, tentative=True)
    with pytest.raises(ValidationFailed) as refused:
        s.bookings.update(made.id, BookingPatch(booking_type_id=p.zephyr.id))
    assert issue_codes(refused.value) == [("booking.tentative_off", ("tentative",))]
    moved = s.bookings.update(made.id, BookingPatch(booking_type_id=p.zephyr.id, tentative=False))
    assert (moved.booking_type_id, moved.tentative) == (p.zephyr.id, False)


def test_a_type_switched_off_keeps_its_tentative_bookings(s: SchedulerSession, p: Projects) -> None:
    from open_scheduler.schemas import BookingTypePatch

    made = book(s, p.apollo, at(9), at(12), p.alice, tentative=True)
    s.booking_types.update(p.apollo.id, BookingTypePatch(tentative=False))
    assert s.bookings.get(made.id).tentative is True
    edited = s.bookings.update(made.id, BookingPatch(description="Kick-off", end=at(13)))
    assert (edited.tentative, edited.description) == (True, "Kick-off")
    same = s.bookings.update(made.id, BookingPatch(tentative=True, booking_type_id=p.apollo.id))
    assert same.tentative is True and same.version == edited.version  # sent back unchanged: no change at all
    cleared = s.bookings.update(made.id, BookingPatch(tentative=False))
    assert cleared.tentative is False
    with pytest.raises(ValidationFailed):
        s.bookings.update(made.id, BookingPatch(tentative=True))


def test_flipping_it_needs_no_approval_and_keeps_the_stage(s: SchedulerSession, p: Projects) -> None:
    confirmed = book(s, p.vetted, at(9), at(12), p.alice, status="confirmed")
    flipped = s.bookings.update(confirmed.id, BookingPatch(tentative=True))
    assert (flipped.status, flipped.tentative, flipped.version) == ("confirmed", True, confirmed.version + 1)
    assert changed_of_last(s, "booking.updated") == ["tentative"]
    requested = book(s, p.vetted, at(13), at(15), p.bob)
    assert requested.status == "requested"
    still = s.bookings.update(requested.id, BookingPatch(tentative=True))
    assert (still.status, still.approval_stage) == ("requested", requested.approval_stage)
    moved = s.bookings.update(confirmed.id, BookingPatch(end=at(13)))  # the control: a real change asks again
    assert moved.status == "requested"


def test_a_patch_refuses_a_null_flag() -> None:
    with pytest.raises(PydanticError):
        BookingPatch.model_validate({"tentative": None})
    with pytest.raises(PydanticError):
        SeriesPatch.model_validate({"tentative": None})


def test_it_counts_for_capacity_and_quotas(s: SchedulerSession, p: Projects) -> None:
    from open_scheduler.engine import OnConflict

    strict = booking_type(s, p.ws, "Strict", tentative=True, on_conflict=OnConflict.REJECT)
    book(s, strict, at(9), at(12), p.alice, tentative=True)
    with pytest.raises(Conflict):
        book(s, strict, at(10), at(11), p.alice)
    s.quotas.create(
        QuotaIn(
            workspace_id=p.ws.id,
            name="One",
            booking_type_ids=[p.apollo.id],
            unit="bookings",
            per="resource",
            period="none",
            allowance=Decimal(1),
        )
    )
    book(s, p.apollo, at(9), at(12), p.bob, tentative=True)
    with pytest.raises(ValidationFailed) as quota:
        book(s, p.apollo, at(13), at(14), p.bob)
    assert issue_codes(quota.value) == [("quota.exceeded", ("resources", 0))]


def test_a_series_copies_it_and_a_template_edit_flips_it(s: SchedulerSession, p: Projects) -> None:
    made = repeat(s, p.apollo, week(1), week(1) + timedelta(hours=4), p.alice, rule="FREQ=WEEKLY;COUNT=3",
                  tentative=True)  # fmt: skip
    assert made.tentative is True and [b.tentative for b in made.bookings] == [True, True, True]
    firm = s.series.update(made.id, SeriesPatch(tentative=False))
    assert firm.tentative is False and [b.tentative for b in firm.bookings] == [False, False, False]
    assert [b.status for b in firm.bookings] == ["confirmed"] * 3
    again = s.series.update(made.id, SeriesPatch(tentative=False, description="Same"))
    assert again.tentative is False
    with pytest.raises(ValidationFailed) as refused:
        repeat(s, p.zephyr, week(5), week(5) + timedelta(hours=1), p.bob, tentative=True)
    assert issue_codes(refused.value) == [("booking.tentative_off", ("tentative",))]


def test_an_occurrence_of_its_own_type_without_it_stays_firm(s: SchedulerSession, p: Projects) -> None:
    made = repeat(s, p.apollo, week(1), week(1) + timedelta(hours=4), p.alice, rule="FREQ=WEEKLY;COUNT=2")
    own = made.bookings[1]
    s.bookings.update(own.id, BookingPatch(booking_type_id=p.zephyr.id))
    flipped = s.series.update(made.id, SeriesPatch(tentative=True))
    assert {b.id: b.tentative for b in flipped.bookings} == {made.bookings[0].id: True, own.id: False}


def test_a_reschedule_after_the_type_switched_off_is_refused(s: SchedulerSession, p: Projects) -> None:
    from open_scheduler.schemas import BookingTypePatch

    made = repeat(s, p.apollo, week(1), week(1) + timedelta(hours=4), p.alice, rule="FREQ=WEEKLY;COUNT=3",
                  tentative=True)  # fmt: skip
    s.booking_types.update(p.apollo.id, BookingTypePatch(tentative=False))
    with pytest.raises(ValidationFailed) as refused:
        s.series.update(made.id, SeriesPatch(start=week(1) + timedelta(hours=1), end=week(1) + timedelta(hours=5)))
    assert issue_codes(refused.value) == [("booking.tentative_off", ("tentative",))]
    moved = s.series.update(
        made.id, SeriesPatch(start=week(1) + timedelta(hours=1), end=week(1) + timedelta(hours=5), tentative=False)
    )
    assert moved.tentative is False


def test_a_rescheduled_series_keeps_the_flag(s: SchedulerSession, p: Projects) -> None:
    made = repeat(s, p.apollo, week(1), week(1) + timedelta(hours=4), p.alice, rule="FREQ=WEEKLY;COUNT=3",
                  tentative=True)  # fmt: skip
    moved = s.series.update(made.id, SeriesPatch(start=week(1) + timedelta(hours=1), end=week(1) + timedelta(hours=5)))
    assert moved.tentative is True and all(b.tentative for b in moved.bookings)


def test_an_event_logged_before_0018_still_replays(s: SchedulerSession, p: Projects) -> None:
    """Event data from before migration 0018 has no `tentative`: the live stream still reads it, as firm."""
    from sqlalchemy import update

    from open_scheduler.schemas import LiveBookingOp

    with s.read() as session:
        seq = max(session.scalars(select(Event.seq)), default=0)
    made = book(s, p.apollo, at(9), at(12), p.alice, tentative=True)
    with s.write() as session:
        [event] = session.scalars(select(Event).where(Event.seq > seq)).all()
        data = {k: v for k, v in event.data.items() if k != "tentative"}
        session.execute(update(Event).where(Event.id == event.id).values(data=data))
    batch = s.live.changes(s.live.open(p.ws.id), seq)
    ops = [op for _, change in batch.items if isinstance(change, list) for op in change]
    [shown] = [op for op in ops if isinstance(op, LiveBookingOp)]
    assert (shown.booking.id, shown.booking.tentative) == (made.id, False)


def test_busy_blocks_and_private_rows_say_nothing_of_it() -> None:
    """Part F plan decision 6: busy/free stays busy/free."""
    from open_scheduler.schemas import BusyBlock, PrivateBookingOut

    assert "tentative" not in BusyBlock.model_fields and "tentative" not in PrivateBookingOut.model_fields

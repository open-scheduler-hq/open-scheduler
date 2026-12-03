"""The quota check reads a subject's whole history (M2 spec §6.3: buckets can span periods), so it must stay fast
over years of bookings: ten years of weekly vacations, then one more booking."""

import time
from datetime import date, timedelta
from decimal import Decimal

from open_scheduler.service import SchedulerSession
from open_scheduler.storage import Database
from open_scheduler.storage.models import Booking, BookingResource, BookingStatusChange, QuotaUsage

from .quota_build import annual_leave, balance_of, days_off, make_office, midnight

WEEKS = 520


def test_a_check_over_ten_years_of_weekly_vacations_is_fast(db: Database, s: SchedulerSession) -> None:
    office = make_office(s)
    quota = annual_leave(s, office, allowance=Decimal(60))
    first = date(2017, 1, 2)  # a Monday
    with db.session("acme") as raw:
        for week in range(WEEKS):
            day = first + timedelta(weeks=week)
            booking = Booking(
                workspace_id=office.ws.id,
                booking_type_id=office.vacation.id,
                start_at=midnight(day),
                end_at=midnight(day + timedelta(days=1)),
                fields={},
                meta={},
                created_by="alice",
                status="confirmed",
                version=1,
                allocations=[BookingResource(resource_id=office.alice.id, amount=Decimal(1))],
            )
            raw.add(booking)
            raw.flush()
            raw.add(BookingStatusChange(booking_id=booking.id, status="confirmed", user_id="alice"))
            raw.add(
                QuotaUsage(
                    quota_id=quota.id, subject=str(office.alice.id), booking_id=booking.id, date=day, amount=Decimal(1)
                )
            )
        raw.commit()

    started = time.perf_counter()
    days_off(s, office, office.alice, date(2027, 1, 4))
    assert time.perf_counter() - started < 3.0
    assert balance_of(s, quota, office.alice, date(2026, 6, 1)).used == Decimal(50)  # Jan 5 to Dec 14
    assert balance_of(s, quota, office.alice, date(2027, 6, 1)).used == Decimal(1)

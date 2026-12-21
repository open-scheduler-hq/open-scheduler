"""Leave's reminder (M10 spec §5.4): a request waiting more than three working days at one approval stage reminds that
stage's approvers once, in the inbox and by email unless they turned it off; the second stage counts from the first's
approval."""

from collections.abc import Iterator
from datetime import UTC, date, datetime

import pytest
import time_machine

from open_scheduler.storage import Database
from open_scheduler_products.daily import working_days_between
from open_scheduler_products.leave.reminders import WAITING
from open_scheduler_products.plugin import plugin

from .helpers import NOW
from .people_helpers import PEOPLE, place_at
from .test_leave_product import JUNE, Office

WAITS = "A Vacation request from Anna is still waiting for you"


class Clock:
    """The scheduler's clock and the rows' timestamps (the wall clock, travelled), moved together."""

    def __init__(self, traveller: time_machine.Traveller) -> None:
        self.traveller = traveller
        self.now = NOW  # a Wednesday

    def __call__(self) -> datetime:
        return self.now

    def on(self, day: int) -> None:
        """March `day`, 2027, nine in the morning in Berlin."""
        self.now = datetime(2027, 3, day, 8, tzinfo=UTC)
        self.traveller.move_to(self.now)


@pytest.fixture
def clock() -> Iterator[Clock]:
    with time_machine.travel(NOW, tick=False) as traveller:
        yield Clock(traveller)


@pytest.fixture
def office(db: Database, clock: Clock) -> Iterator[Office]:
    with place_at(db, clock=clock) as place:
        yield Office(place)


def _waiting(office: Office, user: str) -> int:
    return office.titles(user).count(WAITS)


def test_working_days_skip_weekends() -> None:
    assert working_days_between(date(2027, 3, 12), date(2027, 3, 17)) == 3  # Friday → Wednesday
    assert working_days_between(date(2027, 3, 13), date(2027, 3, 14)) == 0  # a weekend
    assert working_days_between(date(2027, 3, 17), date(2027, 3, 17)) == 0


def test_the_reminder_is_emailed_unless_turned_off() -> None:
    (kind,) = [k for k in plugin.notice_kinds() if k.name == WAITING]
    assert kind.email_default is True and kind.events == ("booking.reminded",)


def test_a_request_waiting_four_working_days_reminds_its_approvers(office: Office, clock: Clock) -> None:
    office.request("Vacation", *JUNE)
    clock.on(16)  # Thursday, Friday, Monday, Tuesday
    assert _waiting(office, "u-ben") == 1
    assert _waiting(office, "u-anna") == 0  # the person asking isn't an approver


def test_a_request_waiting_three_working_days_does_not(office: Office, clock: Clock) -> None:
    office.request("Vacation", *JUNE)
    clock.on(15)
    assert _waiting(office, "u-ben") == 0


def test_a_reminded_request_is_not_reminded_again(office: Office, clock: Clock) -> None:
    office.request("Vacation", *JUNE)
    clock.on(16)
    office.place.run_jobs()
    clock.on(17)
    office.place.run_jobs()
    clock.on(24)
    assert _waiting(office, "u-ben") == 1


def test_decided_or_cancelled_requests_are_not_reminded(office: Office, clock: Clock) -> None:
    declined = office.request("Vacation", *JUNE)
    office.place.call("POST", f"/bookings/{declined['id']}/decline", {}, status=200, user="u-ben")
    cancelled = office.request("Vacation", "2027-07-04T22:00:00Z", "2027-07-06T22:00:00Z")
    office.place.call("POST", f"/bookings/{cancelled['id']}/cancel", {}, status=200, user="u-anna")
    clock.on(18)
    assert _waiting(office, "u-ben") == 0 and _waiting(office, "hr") == 0


def test_a_manager_without_an_account_falls_back_to_hr(office: Office, clock: Clock) -> None:
    max_ = office.place.person("Max")
    office.place.call("PATCH", f"{PEOPLE}/{office.anna['id']}", {"fields": {"manager": max_["id"]}}, status=200)
    office.place.run_jobs()
    office.request("Vacation", *JUNE)
    clock.on(16)
    assert _waiting(office, "hr") == 1


def test_hr_is_reminded_three_working_days_after_the_manager_approved(office: Office, clock: Clock) -> None:
    asked = office.request("Vacation", *JUNE)
    clock.on(15)  # Monday: three working days, no reminder yet
    office.place.run_jobs()
    office.approve(asked, "u-ben")
    clock.on(18)  # Tuesday, Wednesday, Thursday
    assert _waiting(office, "hr") == 0
    clock.on(19)
    assert _waiting(office, "hr") == 1
    assert _waiting(office, "u-ben") == 0


def test_the_reminder_in_german(office: Office, clock: Clock) -> None:
    office.request("Vacation", *JUNE)
    clock.on(16)
    office.place.run_jobs()
    found = office.place.call("GET", "/notices", status=200, user="u-ben", params={"locale": "de"})["items"]
    assert "Ein Antrag auf Vacation von Anna wartet noch auf Sie" in [n["title"] for n in found]

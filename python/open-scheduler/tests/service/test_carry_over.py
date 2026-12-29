"""Carry-over (M8 spec §4.2): what's left at a period's end becomes one grant in the next,
made by the hourly `quotas.carry_over` schedule and kept right while it's valid; the route runs one period on demand."""

import json
import threading
import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import delete, select

from open_scheduler.engine import Blocks
from open_scheduler.errors import InvalidState, ValidationFailed
from open_scheduler.hooks import AllowAll
from open_scheduler.schemas import (
    CarryOverIn,
    CarryOverRunIn,
    QuotaAllowanceIn,
    QuotaGrantIn,
    QuotaGrantOut,
    QuotaGrantPatch,
    QuotaIn,
    QuotaOut,
    QuotaPatch,
    ResourceOut,
    ResourcePatch,
    WebhookIn,
)
from open_scheduler.service import Scheduler, SchedulerSession, carry_over
from open_scheduler.storage import Database
from open_scheduler.storage.models import Event, Job, Quota, QuotaGrant, Resource

from .build import OFFICE, book, booking_type, calendar, place, problems, resource, workspace
from .conftest import ALICE
from .quota_build import Office, days_off, make_office
from .receivers import Receiver
from .series_build import Clock

BERLIN = ZoneInfo("Europe/Berlin")
YEAR_START = datetime(2027, 1, 4, 9, tzinfo=UTC)  # when the office and its quota are set up
NEW_YEAR = datetime(2028, 1, 1, 0, 30, tzinfo=BERLIN)  # half an hour into 2028, Berlin time
FIVE_FOR_THREE_MONTHS = {"max": 5, "expires_after": "P3M"}


@pytest.fixture
def clock() -> Clock:
    return Clock(YEAR_START)


@pytest.fixture
def scheduler(db: Database, clock: Clock) -> Scheduler:
    return Scheduler(db, load_entry_points=False, clock=clock)


@pytest.fixture
def s(scheduler: Scheduler) -> Iterator[SchedulerSession]:
    with scheduler.session("acme", ALICE) as session:
        yield session


@pytest.fixture
def receiver() -> Iterator[Receiver]:
    found = Receiver()
    yield found
    found.close()


def leave(s: SchedulerSession, ws_id: Any, type_id: Any, **kw: Any) -> QuotaOut:
    data: dict[str, Any] = {
        "workspace_id": ws_id,
        "name": "Annual leave",
        "booking_type_ids": [type_id],
        "unit": "days",
        "per": "resource",
        "period": "year",
        "allowance": 30,
        "carry_over": FIVE_FOR_THREE_MONTHS,
    }
    return s.quotas.create(QuotaIn.model_validate(data | kw))


@dataclass
class Team:
    office: Office
    quota: QuotaOut


@pytest.fixture
def team(s: SchedulerSession) -> Team:
    office = make_office(s)
    return Team(office, leave(s, office.ws.id, office.vacation.id))


def use_26_days(s: SchedulerSession, office: Office, row: ResourceOut) -> None:
    """Five weeks, Monday to Friday, then a Monday: 26 working days of 2027."""
    days_off(s, office, row, date(2027, 3, 1), date(2027, 4, 2))
    days_off(s, office, row, date(2027, 4, 5))


def grants_of(s: SchedulerSession, quota: QuotaOut, row: ResourceOut | str) -> list[QuotaGrantOut]:
    subject = row if isinstance(row, str) else str(row.id)
    return s.quota_grants.list(quota.id, subject=subject).items


def at(clock: Clock, when: datetime) -> None:
    clock.now = when.astimezone(UTC)


def created(s: SchedulerSession, model: type[Quota] | type[Resource], id: uuid.UUID, when: datetime) -> None:
    """Set a row's `created_at`, which the database's clock stamps, not the scheduler's."""
    with s.write() as raw:
        row = raw.scalar(select(model).where(model.id == id))
        assert row is not None
        row.created_at = when.astimezone(UTC)


# --- done-when 4 ------------------------------------------------------------------------------------------------------


def test_the_schedule_carries_bobs_four_days_into_2028(
    scheduler: Scheduler, s: SchedulerSession, team: Team, clock: Clock
) -> None:
    use_26_days(s, team.office, team.office.bob)
    at(clock, NEW_YEAR)
    scheduler.run_due_jobs()
    [grant] = grants_of(s, team.quota, team.office.bob)
    assert (grant.amount, grant.valid_from, grant.valid_until) == (4, date(2028, 1, 1), date(2028, 3, 31))
    assert (grant.carried_from, grant.note) == (date(2027, 1, 1), "Carried over from 2027")
    with s.read() as raw:
        made = raw.scalars(select(Event).where(Event.type == "quota_grant.created")).all()
    assert {event.actor for event in made} == {"open-scheduler"}


def test_a_december_booking_cancelled_in_january_raises_the_grant(
    scheduler: Scheduler, s: SchedulerSession, team: Team, clock: Clock
) -> None:
    use_26_days(s, team.office, team.office.bob)
    december = days_off(s, team.office, team.office.bob, date(2027, 12, 20))
    at(clock, NEW_YEAR)
    scheduler.run_due_jobs()
    assert [g.amount for g in grants_of(s, team.quota, team.office.bob)] == [3]
    at(clock, datetime(2028, 1, 5, 9, tzinfo=BERLIN))
    s.bookings.cancel(december.id)
    at(clock, datetime(2028, 1, 5, 10, 1, tzinfo=BERLIN))  # the next hourly slot
    scheduler.run_due_jobs()
    assert [g.amount for g in grants_of(s, team.quota, team.office.bob)] == [4]


def test_the_cap_and_nothing_to_carry(scheduler: Scheduler, s: SchedulerSession, team: Team, clock: Clock) -> None:
    s.quota_allowances.create(
        team.quota.id,
        QuotaAllowanceIn(subject=str(team.office.chris.id), amount=Decimal(0), valid_from=date(2027, 1, 1)),
    )
    at(clock, NEW_YEAR)
    scheduler.run_due_jobs()
    assert [g.amount for g in grants_of(s, team.quota, team.office.alice)] == [5]  # 30 left, capped at 5
    assert grants_of(s, team.quota, team.office.chris) == []  # nothing left: no grant


def test_two_runs_change_nothing(scheduler: Scheduler, s: SchedulerSession, team: Team, clock: Clock) -> None:
    at(clock, NEW_YEAR)
    scheduler.run_due_jobs()
    with s.read() as raw:
        before = len(raw.scalars(select(Event)).all())
    at(clock, NEW_YEAR + timedelta(hours=1))
    scheduler.run_due_jobs()
    with s.read() as raw:
        assert len(raw.scalars(select(Event)).all()) == before


def test_without_expiry_never_ends_and_isnt_carried_again(
    scheduler: Scheduler, s: SchedulerSession, team: Team, clock: Clock
) -> None:
    s.quotas.update(team.quota.id, QuotaPatch.model_validate({"carry_over": {"max": 5}}))
    at(clock, NEW_YEAR)
    scheduler.run_due_jobs()
    [grant] = grants_of(s, team.quota, team.office.alice)
    assert grant.valid_until is None
    at(clock, datetime(2029, 1, 1, 0, 30, tzinfo=BERLIN))
    scheduler.run_due_jobs()
    amounts = sorted((g.carried_from, g.amount) for g in grants_of(s, team.quota, team.office.alice))
    assert amounts == [(date(2027, 1, 1), 5), (date(2028, 1, 1), 5)]  # 2028's own 30, capped; the open grant stays


def test_a_grant_ending_with_the_next_period_is_carried_again(
    scheduler: Scheduler, s: SchedulerSession, team: Team, clock: Clock
) -> None:
    """A carry-over valid for a year ends with 2028, so what's left of it counts in 2028's."""
    s.quotas.update(team.quota.id, QuotaPatch.model_validate({"carry_over": {"max": 40, "expires_after": "P1Y"}}))
    at(clock, NEW_YEAR)
    scheduler.run_due_jobs()
    at(clock, datetime(2029, 1, 1, 0, 30, tzinfo=BERLIN))
    scheduler.run_due_jobs()
    found = {g.carried_from: g.amount for g in grants_of(s, team.quota, team.office.alice)}
    assert found == {date(2027, 1, 1): 30, date(2028, 1, 1): 40}  # 30 + 30 left, capped at 40


# --- kept right while valid (decision 10) -----------------------------------------------------------------------------


def test_an_expired_grant_is_left_alone_and_the_route_fixes_it(
    scheduler: Scheduler, s: SchedulerSession, team: Team, clock: Clock
) -> None:
    use_26_days(s, team.office, team.office.bob)
    december = days_off(s, team.office, team.office.bob, date(2027, 12, 20))
    at(clock, NEW_YEAR)
    scheduler.run_due_jobs()
    at(clock, datetime(2028, 4, 15, 9, tzinfo=BERLIN))  # past 31 March
    s.bookings.cancel(december.id)
    scheduler.run_due_jobs()
    assert [g.amount for g in grants_of(s, team.quota, team.office.bob)] == [3]
    found = s.quotas.carry_over(team.quota.id, CarryOverRunIn(period=date(2027, 6, 1)))
    assert (found.created, found.updated) == (0, 1)
    assert [g.amount for g in grants_of(s, team.quota, team.office.bob)] == [4]


def test_a_grant_that_drops_to_nothing_is_kept_at_zero(
    scheduler: Scheduler, s: SchedulerSession, team: Team, clock: Clock
) -> None:
    at(clock, NEW_YEAR)
    scheduler.run_due_jobs()
    deduction = QuotaGrantIn(
        subject=str(team.office.alice.id), amount=Decimal(-30), valid_from=date(2027, 6, 1), note="Paid out"
    )
    s.quota_grants.create(team.quota.id, deduction)
    at(clock, NEW_YEAR + timedelta(hours=1))
    scheduler.run_due_jobs()
    assert [g.amount for g in grants_of(s, team.quota, team.office.alice) if g.carried_from] == [0]


def test_a_changed_expiry_moves_valid_until(
    scheduler: Scheduler, s: SchedulerSession, team: Team, clock: Clock
) -> None:
    at(clock, NEW_YEAR)
    scheduler.run_due_jobs()
    s.quotas.update(team.quota.id, QuotaPatch.model_validate({"carry_over": {"max": 5, "expires_after": "P6M"}}))
    at(clock, NEW_YEAR + timedelta(hours=1))
    scheduler.run_due_jobs()
    assert [g.valid_until for g in grants_of(s, team.quota, team.office.alice)] == [date(2028, 6, 30)]


# --- refused edits (decision 13) --------------------------------------------------------------------------------------


def test_a_carried_grant_is_the_schedules_until_carry_over_is_off(
    scheduler: Scheduler, s: SchedulerSession, team: Team, clock: Clock
) -> None:
    at(clock, NEW_YEAR)
    scheduler.run_due_jobs()
    [grant] = grants_of(s, team.quota, team.office.alice)
    for attempt in (
        lambda: s.quota_grants.update(grant.id, QuotaGrantPatch(amount=Decimal(1))),
        lambda: s.quota_grants.delete(grant.id),
    ):
        with pytest.raises(InvalidState) as refused:
            attempt()
        assert refused.value.code == "grant.carried_over"
    s.quotas.update(team.quota.id, QuotaPatch(carry_over=None))
    assert s.quota_grants.update(grant.id, QuotaGrantPatch(amount=Decimal(1))).amount == 1
    s.quota_grants.delete(grant.id)


# --- which periods and subjects (decision 11) -------------------------------------------------------------------------


def test_a_quota_set_up_this_year_carries_nothing_from_last(
    scheduler: Scheduler, s: SchedulerSession, clock: Clock
) -> None:
    office = make_office(s)
    quota = leave(s, office.ws.id, office.vacation.id)
    created(s, Quota, quota.id, datetime(2028, 1, 2, 9, tzinfo=BERLIN))  # rows are stamped by the real clock
    at(clock, datetime(2028, 1, 2, 10, 1, tzinfo=BERLIN))
    scheduler.run_due_jobs()
    assert grants_of(s, quota, office.alice) == []
    forced = s.quotas.carry_over(quota.id, CarryOverRunIn(period=date(2027, 1, 1), force=True))
    assert forced.created == 3
    assert [g.amount for g in grants_of(s, quota, office.alice)] == [5]


def test_a_resource_created_after_the_period_gets_nothing(
    scheduler: Scheduler, s: SchedulerSession, team: Team, clock: Clock
) -> None:
    at(clock, datetime(2028, 1, 1, 0, 10, tzinfo=BERLIN))
    newcomer = resource(s, "Nina", calendar_id=team.office.germany.id)
    place(s, team.office.ws, newcomer)
    created(s, Resource, newcomer.id, datetime(2028, 1, 1, 0, 10, tzinfo=BERLIN))
    at(clock, NEW_YEAR)
    scheduler.run_due_jobs()
    assert grants_of(s, team.quota, newcomer) == []
    assert [g.amount for g in grants_of(s, team.quota, team.office.alice)] == [5]
    s.quotas.carry_over(team.quota.id, CarryOverRunIn(period=date(2027, 1, 1), force=True))
    assert [g.amount for g in grants_of(s, team.quota, newcomer)] == [5]


def test_people_who_booked_nothing_carry_over_too_in_a_quota_per_user(
    scheduler: Scheduler, s: SchedulerSession, clock: Clock
) -> None:
    """The people of the workspace: the users its resources are. Of any other user the library knows only once they
    have booked, or have a grant or an allowance."""
    office = make_office(s)
    for name in ("bob", "chris"):
        place(s, office.ws, resource(s, f"{name.title()}’s row", user_id=name, calendar_id=office.germany.id))
    resource(s, "Erin", user_id="erin")  # isn't in the workspace
    quota = leave(s, office.ws.id, office.vacation.id, per="user")
    start = datetime(2027, 3, 1, tzinfo=BERLIN)
    book(s, office.vacation, start, start + timedelta(days=1), office.alice, booked_for="bob")
    late = datetime(2028, 1, 1, 0, 10, tzinfo=BERLIN)
    at(clock, late)
    newcomer = resource(s, "Nina", user_id="nina")
    place(s, office.ws, newcomer)
    created(s, Resource, newcomer.id, late)
    at(clock, NEW_YEAR)
    scheduler.run_due_jobs()
    carried = {grant.subject: grant.amount for grant in s.quota_grants.list(quota.id).items}
    assert carried == {"bob": 5, "chris": 5}
    assert {balance.subject for balance in s.quotas.balances(quota.id).items} == {"bob", "chris"}
    s.quotas.carry_over(quota.id, CarryOverRunIn(period=date(2027, 1, 1), force=True))
    assert {grant.subject for grant in s.quota_grants.list(quota.id).items} == {"bob", "chris", "nina"}


@pytest.mark.parametrize("per", ["resource", "user"])
def test_who_left_before_the_new_period_gets_nothing_and_keeps_what_they_have(
    scheduler: Scheduler, s: SchedulerSession, clock: Clock, per: str
) -> None:
    """Their last day is the old period's last at the latest. Who leaves during the new one still gets theirs."""
    office = make_office(s)
    quota = leave(s, office.ws.id, office.vacation.id, per=per)
    ends = {"gone": date(2027, 12, 31), "leaving": date(2028, 1, 1), "staying": None, "left": None}
    rows = {name: resource(s, name, user_id=name, active_until=until) for name, until in ends.items()}
    for row in rows.values():
        place(s, office.ws, row)
    start = datetime(2027, 3, 1, tzinfo=BERLIN)
    booked = {
        name: book(s, office.vacation, start, start + timedelta(days=28), rows[name], booked_for=name)
        for name in ("gone", "left")
    }
    names = {name if per == "user" else str(row.id): name for name, row in rows.items()}

    def carried() -> dict[str, Decimal]:
        found = s.quota_grants.list(quota.id).items
        return {names[grant.subject]: grant.amount for grant in found if grant.subject in names}

    at(clock, NEW_YEAR)
    scheduler.run_due_jobs()
    assert carried() == {"leaving": 5, "staying": 5, "left": 2}
    s.quotas.update(quota.id, QuotaPatch(carry_over=CarryOverIn(max=Decimal(3))))
    s.resources.update(rows["left"].id, ResourcePatch(active_until=date(2027, 6, 30)))
    for booking in booked.values():
        s.bookings.cancel(booking.id)
    at(clock, NEW_YEAR + timedelta(hours=1))
    scheduler.run_due_jobs()
    assert carried() == {"leaving": 3, "staying": 3, "left": 2}
    s.quotas.carry_over(quota.id, CarryOverRunIn(period=date(2027, 1, 1), force=True))
    assert carried() == {"leaving": 3, "staying": 3, "left": 2}


def test_whom_a_run_never_saw_gets_what_was_left_of_each_period_still_carried_within_the_hour(
    db: Database, s: SchedulerSession, clock: Clock, receiver: Receiver
) -> None:
    """As after an update from a version that carried over for users with bookings only: Bob's grants are there,
    Chris's aren't. Webhooks hear of each new grant."""
    scheduler = Scheduler(db, load_entry_points=False, clock=clock, webhooks_allow_private_networks=True)
    office = make_office(s)
    for name in ("bob", "chris"):
        place(s, office.ws, resource(s, f"{name.title()}’s row", user_id=name))
    quota = leave(s, office.ws.id, office.vacation.id, per="user", carry_over={"max": 5, "expires_after": "P13M"})
    for year in (2027, 2028):
        at(clock, datetime(year + 1, 1, 1, 0, 30, tzinfo=BERLIN))
        scheduler.run_due_jobs()
    with s.write() as raw:
        raw.execute(delete(QuotaGrant).where(QuotaGrant.subject == "chris"))
    s.webhooks.create(WebhookIn(url=f"{receiver.url}/in", events=["quota_grant.created"]))

    def new() -> list[tuple[str, int]]:
        found = s.quota_grants.list(quota.id, subject="chris").items
        return sorted((str(grant.carried_from), int(grant.amount)) for grant in found)

    at(clock, datetime(2029, 1, 10, 9, 5, tzinfo=BERLIN))  # what 2027 left is valid until the end of January
    scheduler.run_due_jobs()
    assert new() == [("2027-01-01", 5), ("2028-01-01", 5)]
    sent = [json.loads(got.body)["data"] for got in receiver.received]
    assert [(grant["subject"], grant["carried_from"]) for grant in sent] == [
        ("chris", "2027-01-01"),
        ("chris", "2028-01-01"),
    ]


# --- a quota's periods are fixed while carried grants exist -----------------------------------------------------------


@pytest.mark.parametrize(
    ("change", "field"), [({"period": "month"}, "period"), ({"year_start_month": 4}, "year_start_month")]
)
def test_the_period_cant_change_while_carried_grants_exist(
    scheduler: Scheduler, s: SchedulerSession, team: Team, clock: Clock, change: dict[str, Any], field: str
) -> None:
    use_26_days(s, team.office, team.office.bob)
    at(clock, NEW_YEAR)
    scheduler.run_due_jobs()
    assert grants_of(s, team.quota, team.office.bob)
    with pytest.raises(ValidationFailed) as refused:
        s.quotas.update(team.quota.id, QuotaPatch.model_validate(change))
    assert problems(refused.value) == [("value.invalid", (field,), {"reason": "carried"})]
    s.quotas.update(team.quota.id, QuotaPatch.model_validate({field: getattr(team.quota, field)}))  # unchanged: fine


def test_the_period_may_change_once_the_carried_grants_are_gone(
    scheduler: Scheduler, s: SchedulerSession, team: Team, clock: Clock
) -> None:
    use_26_days(s, team.office, team.office.bob)
    at(clock, NEW_YEAR)
    scheduler.run_due_jobs()
    s.quotas.update(team.quota.id, QuotaPatch(carry_over=None))  # unlocks the carried grants
    for grant in s.quota_grants.list(team.quota.id).items:
        s.quota_grants.delete(grant.id)
    changed = s.quotas.update(team.quota.id, QuotaPatch(year_start_month=4))
    assert changed.year_start_month == 4


# --- the route's refusals ---------------------------------------------------------------------------------------------


def test_a_period_that_hasnt_ended_is_refused(s: SchedulerSession, team: Team, clock: Clock) -> None:
    at(clock, datetime(2027, 12, 31, 23, 30, tzinfo=BERLIN))
    with pytest.raises(ValidationFailed) as refused:
        s.quotas.carry_over(team.quota.id, CarryOverRunIn(period=date(2027, 6, 1)))
    assert problems(refused.value) == [("value.invalid", ("period",), {"reason": "period_not_ended"})]


def test_a_quota_without_carry_over_is_refused(s: SchedulerSession, team: Team, clock: Clock) -> None:
    s.quotas.update(team.quota.id, QuotaPatch(carry_over=None))
    at(clock, NEW_YEAR)
    with pytest.raises(InvalidState) as refused:
        s.quotas.carry_over(team.quota.id, CarryOverRunIn(period=date(2027, 6, 1)))
    assert refused.value.code == "quota.no_carry_over"


# --- zones ------------------------------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("zone", "before", "after"),
    [
        ("Pacific/Auckland", datetime(2027, 12, 31, 10, 30, tzinfo=UTC), datetime(2027, 12, 31, 11, 30, tzinfo=UTC)),
        ("America/Los_Angeles", datetime(2028, 1, 1, 7, 30, tzinfo=UTC), datetime(2028, 1, 1, 8, 30, tzinfo=UTC)),
    ],
)
def test_the_year_ends_at_the_workspaces_own_midnight(
    scheduler: Scheduler, s: SchedulerSession, clock: Clock, zone: str, before: datetime, after: datetime
) -> None:
    ws = workspace(s, "Far", time_zone=zone)
    office_hours = calendar(s, "Far office", time_zone=zone, weeks=[OFFICE])
    person = resource(s, "Pat", calendar_id=office_hours.id)
    place(s, ws, person)
    vacation = booking_type(s, ws, "Vacation", blocks=Blocks.EVERYWHERE)
    quota = leave(s, ws.id, vacation.id)
    for model, id in ((Quota, quota.id), (Resource, person.id)):
        created(s, model, id, datetime(2026, 6, 1, tzinfo=UTC))  # there in the year carried, whatever the clock
    at(clock, before)  # 23:30 on 31 December, there: still 2027, so 2026 is carried
    scheduler.run_due_jobs()
    assert [g.carried_from for g in grants_of(s, quota, person)] == [date(2026, 1, 1)]
    at(clock, after)  # 00:30 on 1 January, there
    scheduler.run_due_jobs()
    found = {g.carried_from: g.amount for g in grants_of(s, quota, person)}
    assert found[date(2027, 1, 1)] == 5


# --- the schedule and its jobs (decisions 3, 32) ----------------------------------------------------------------------


def test_a_tenant_without_carry_over_gets_no_job(scheduler: Scheduler, s: SchedulerSession, clock: Clock) -> None:
    make_office(s)
    at(clock, NEW_YEAR)
    scheduler.run_due_jobs()
    with scheduler.db.system_session() as raw:
        assert raw.scalars(select(Job)).all() == []


def test_each_quota_runs_in_a_job_of_its_own(
    scheduler: Scheduler, s: SchedulerSession, team: Team, clock: Clock
) -> None:
    other = leave(s, team.office.ws.id, team.office.training.id, name="Training days")
    at(clock, NEW_YEAR)
    scheduler.run_due_jobs()
    with scheduler.db.system_session() as raw:
        kinds = sorted(job.kind for job in raw.scalars(select(Job)))
    assert kinds == ["quotas.carry_over", "quotas.carry_over_quota", "quotas.carry_over_quota"]
    assert [g.amount for g in grants_of(s, other, team.office.alice)] == [5]


def test_subjects_are_worked_through_in_batches(
    scheduler: Scheduler, s: SchedulerSession, team: Team, clock: Clock, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(carry_over, "BATCH", 2)
    at(clock, NEW_YEAR)
    scheduler.run_due_jobs()
    rows = (team.office.alice, team.office.bob, team.office.chris)
    assert [len(grants_of(s, team.quota, row)) for row in rows] == [1, 1, 1]


def test_the_note_is_in_the_tenants_language(db: Database, clock: Clock) -> None:
    class German(AllowAll):
        def tenant_locale(self, tenant_id: str) -> str | None:
            return "de" if tenant_id == "acme" else None

    scheduler = Scheduler(db, German(), load_entry_points=False, clock=clock)
    with scheduler.session("acme", ALICE) as session:
        office = make_office(session)
        quota = leave(session, office.ws.id, office.vacation.id)
        at(clock, NEW_YEAR)
        scheduler.run_due_jobs()
        assert [g.note for g in grants_of(session, quota, office.alice)] == ["Übertrag aus 2027"]


def test_the_route_and_the_schedule_at_once_make_one_grant(
    db: Database, scheduler: Scheduler, s: SchedulerSession, team: Team, clock: Clock
) -> None:
    at(clock, NEW_YEAR)
    other = Scheduler(
        Database(db.engine.url.render_as_string(hide_password=False)), load_entry_points=False, clock=clock
    )
    barrier = threading.Barrier(2)
    errors: list[BaseException] = []

    def by_route() -> None:
        try:
            with other.session("acme", ALICE) as session:
                barrier.wait()
                session.quotas.carry_over(team.quota.id, CarryOverRunIn(period=date(2027, 6, 1)))
        except BaseException as error:
            errors.append(error)

    def by_schedule() -> None:
        try:
            barrier.wait()
            scheduler.run_due_jobs()
        except BaseException as error:
            errors.append(error)

    threads = [threading.Thread(target=by_route), threading.Thread(target=by_schedule)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    other.db.engine.dispose()
    assert errors == []
    assert [g.amount for g in grants_of(s, team.quota, team.office.alice)] == [5]


def test_the_route_counts_what_it_did(s: SchedulerSession, team: Team, clock: Clock) -> None:
    at(clock, NEW_YEAR)
    first = s.quotas.carry_over(team.quota.id, CarryOverRunIn(period=date(2027, 6, 1)))
    assert (first.created, first.updated, first.unchanged) == (3, 0, 0)
    again = s.quotas.carry_over(team.quota.id, CarryOverRunIn(period=date(2027, 6, 1)))
    assert (again.created, again.updated, again.unchanged) == (0, 0, 3)

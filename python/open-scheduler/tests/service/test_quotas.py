"""Quotas, grants and allowances as records (M2 spec §6.1, §6.3, §6.6), stored usage (§6.2) and balances (§6.5)."""

import uuid
from collections.abc import Iterator
from datetime import UTC, date, datetime
from decimal import Decimal

import pytest
from pydantic import ValidationError
from sqlalchemy import func, select

from open_scheduler.errors import Forbidden, NotFound, ValidationFailed
from open_scheduler.schemas import (
    BookingTypePatch,
    QuotaAllowanceIn,
    QuotaAllowanceOut,
    QuotaAllowancePatch,
    QuotaGrantIn,
    QuotaGrantOut,
    QuotaGrantPatch,
    QuotaIn,
    QuotaOut,
    QuotaPatch,
    QuotaRecomputeIn,
    ResourcePatch,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database
from open_scheduler.storage.models import Quota, QuotaAllowance, QuotaGrant, QuotaUsage

from .build import booking_type, problems, resource, workspace
from .conftest import ALICE
from .quota_build import Office, annual_leave, balance_of, days_off, make_office
from .test_authorization import Recorder, deny


@pytest.fixture
def office(s: SchedulerSession) -> Office:
    return make_office(s)


def count(db: Database, model: type[Quota | QuotaGrant | QuotaAllowance | QuotaUsage]) -> int:
    with db.session("acme") as raw:
        return raw.scalar(select(func.count()).select_from(model)) or 0


def grant(
    s: SchedulerSession, quota_id: uuid.UUID, subject: str, amount: int, start: str, end: str | None = None
) -> QuotaGrantOut:
    return s.quota_grants.create(
        quota_id,
        QuotaGrantIn.model_validate({"subject": subject, "amount": amount, "valid_from": start, "valid_until": end}),
    )


def allowance(s: SchedulerSession, quota_id: uuid.UUID, subject: str, amount: int, start: str) -> QuotaAllowanceOut:
    return s.quota_allowances.create(
        quota_id, QuotaAllowanceIn.model_validate({"subject": subject, "amount": amount, "valid_from": start})
    )


# --- quotas -----------------------------------------------------------------------------------------------------------


def test_create_read_list_and_patch_a_quota(s: SchedulerSession, office: Office) -> None:
    quota = annual_leave(s, office, external_id="leave", metadata={"source": "hr"})
    assert (quota.workspace_id, quota.name, quota.booking_type_ids) == (
        office.ws.id,
        "Annual leave",
        [office.vacation.id],
    )
    assert (quota.unit, quota.per, quota.period, quota.year_start_month) == ("days", "resource", "year", 1)
    assert (quota.allowance, quota.on_exceed, quota.metadata) == (Decimal(25), "reject", {"source": "hr"})
    assert s.quotas.get(quota.id) == quota
    assert s.quotas.list(office.ws.id).items == [quota]
    assert s.quotas.list(office.ws.id, external_id="leave").items == [quota]
    assert s.quotas.list(office.ws.id, external_id="other").items == []

    changed = s.quotas.update(
        quota.id,
        QuotaPatch.model_validate(
            {"name": "Leave", "period": "quarter", "year_start_month": 4, "allowance": None, "on_exceed": "warn"}
        ),
    )
    assert (changed.name, changed.period, changed.year_start_month, changed.allowance) == ("Leave", "quarter", 4, None)
    assert changed.on_exceed == "warn"
    assert s.quotas.get(quota.id) == changed


@pytest.mark.parametrize(
    "data",
    [
        {"booking_type_ids": []},
        {"booking_type_ids": [str(uuid.uuid4()) for _ in range(51)]},
        {"year_start_month": 13},
        {"year_start_month": 0},
        {"allowance": -1},
        {"allowance": "25"},
        {"unit": "weeks"},
        {"per": "team"},
        {"period": "decade"},
    ],
)
def test_quota_shapes_the_schema_refuses(data: dict[str, object]) -> None:
    base: dict[str, object] = {
        "workspace_id": str(uuid.uuid4()),
        "name": "Leave",
        "booking_type_ids": [str(uuid.uuid4())],
        "unit": "days",
        "per": "resource",
        "period": "year",
    }
    with pytest.raises(ValidationError):
        QuotaIn.model_validate(base | data)


def test_its_types_must_be_types_of_its_workspace(s: SchedulerSession, office: Office) -> None:
    elsewhere = booking_type(s, workspace(s, "Other"), "Elsewhere")
    unknown = uuid.uuid4()
    with pytest.raises(ValidationFailed) as refused:
        annual_leave(s, office, booking_type_ids=[office.vacation.id, elsewhere.id, unknown])
    assert problems(refused.value) == [
        ("reference.not_found", ("booking_type_ids", 1), {"id": str(elsewhere.id)}),
        ("reference.not_found", ("booking_type_ids", 2), {"id": str(unknown)}),
    ]
    quota = annual_leave(s, office)
    with pytest.raises(ValidationFailed) as refused:
        s.quotas.update(quota.id, QuotaPatch(booking_type_ids=[elsewhere.id]))
    assert problems(refused.value) == [("reference.not_found", ("booking_type_ids", 0), {"id": str(elsewhere.id)})]


def test_unit_and_per_cannot_change(s: SchedulerSession, office: Office) -> None:
    quota = annual_leave(s, office)
    for patch, field in ((QuotaPatch(unit="hours"), "unit"), (QuotaPatch(per="user"), "per")):
        with pytest.raises(ValidationFailed) as refused:
            s.quotas.update(quota.id, patch)
        assert problems(refused.value) == [("value.invalid", (field,), {"reason": "fixed"})]
    assert s.quotas.update(quota.id, QuotaPatch(unit="days", per="resource")) == s.quotas.get(quota.id)


def test_writes_need_workspace_admin_and_reads_workspace_view(db: Database) -> None:
    hooks = Recorder()
    with Scheduler(db, hooks, load_entry_points=False).session("acme", ALICE) as s:
        office = make_office(s)
        quota = annual_leave(s, office)
        subject = str(office.alice.id)
        given = grant(s, quota.id, subject, 3, "2027-01-01")
        own = allowance(s, quota.id, subject, 30, "2027-01-01")
        deny(hooks, "quota.write")
        for attempt in (
            lambda: annual_leave(s, office),
            lambda: s.quotas.update(quota.id, QuotaPatch(name="x")),
            lambda: s.quotas.recompute(quota.id, QuotaRecomputeIn()),
            lambda: grant(s, quota.id, subject, 1, "2027-01-01"),
            lambda: s.quota_grants.update(given.id, QuotaGrantPatch(note="x")),
            lambda: s.quota_grants.delete(given.id),
            lambda: allowance(s, quota.id, subject, 1, "2028-01-01"),
            lambda: s.quota_allowances.update(own.id, QuotaAllowancePatch.model_validate({"amount": 1})),
            lambda: s.quota_allowances.delete(own.id),
            lambda: s.quotas.delete(quota.id),
        ):
            with pytest.raises(Forbidden):
                attempt()
        assert {c.action for c in hooks.checks} == {"quota.write"}  # recompute included (M10 spec §3.1)
        deny(hooks, "workspace.view")
        for read in (
            lambda: s.quotas.get(quota.id),
            lambda: s.quotas.list(office.ws.id),
            lambda: s.quotas.balances(quota.id),
            lambda: s.quota_grants.get(given.id),
            lambda: s.quota_grants.list(quota.id),
            lambda: s.quota_allowances.get(own.id),
            lambda: s.quota_allowances.list(quota.id),
        ):
            with pytest.raises(Forbidden):
                read()
        assert {c.action for c in hooks.checks} == {"workspace.view"}


# --- grants and allowances --------------------------------------------------------------------------------------------


def test_grants_are_created_read_listed_patched_and_deleted(s: SchedulerSession, office: Office) -> None:
    quota = annual_leave(s, office)
    alice, bob = str(office.alice.id), str(office.bob.id)
    carried = grant(s, quota.id, alice, 3, "2027-01-01", "2027-03-31")
    joined = grant(s, quota.id, bob, -12, "2027-01-01")
    assert (carried.quota_id, carried.subject, carried.amount) == (quota.id, alice, Decimal(3))
    assert (carried.valid_from, carried.valid_until) == (date(2027, 1, 1), date(2027, 3, 31))
    assert s.quota_grants.get(carried.id) == carried
    assert s.quota_grants.list(quota.id).items == [carried, joined]
    assert s.quota_grants.list(quota.id, subject=bob).items == [joined]

    changed = s.quota_grants.update(
        carried.id, QuotaGrantPatch.model_validate({"amount": 4, "valid_until": None, "note": "from 2026"})
    )
    assert (changed.amount, changed.valid_until, changed.note) == (Decimal(4), None, "from 2026")
    s.quota_grants.delete(carried.id)
    with pytest.raises(NotFound):
        s.quota_grants.get(carried.id)


def test_a_grant_cannot_end_before_it_starts(s: SchedulerSession, office: Office) -> None:
    quota = annual_leave(s, office)
    with pytest.raises(ValidationFailed) as refused:
        grant(s, quota.id, str(office.alice.id), 3, "2027-04-01", "2027-03-31")
    assert problems(refused.value) == [("value.invalid", ("valid_until",), {"reason": "before_start"})]
    given = grant(s, quota.id, str(office.alice.id), 3, "2027-01-01", "2027-03-31")
    with pytest.raises(ValidationFailed) as refused:
        s.quota_grants.update(given.id, QuotaGrantPatch.model_validate({"valid_from": "2027-04-01"}))
    assert problems(refused.value) == [("value.invalid", ("valid_until",), {"reason": "before_start"})]


def test_allowances_are_created_read_listed_patched_and_deleted(s: SchedulerSession, office: Office) -> None:
    quota = annual_leave(s, office)
    chris = str(office.chris.id)
    part_time = allowance(s, quota.id, chris, 15, "2027-01-01")
    later = allowance(s, quota.id, chris, 18, "2028-01-01")
    assert (part_time.quota_id, part_time.subject, part_time.amount) == (quota.id, chris, Decimal(15))
    assert s.quota_allowances.get(part_time.id) == part_time
    assert s.quota_allowances.list(quota.id).items == [part_time, later]
    assert s.quota_allowances.list(quota.id, subject=str(office.bob.id)).items == []
    changed = s.quota_allowances.update(part_time.id, QuotaAllowancePatch.model_validate({"amount": 16}))
    assert changed.amount == Decimal(16)
    with pytest.raises(ValidationFailed) as refused:
        s.quota_allowances.update(later.id, QuotaAllowancePatch.model_validate({"valid_from": "2027-01-01"}))
    assert problems(refused.value) == [("value.invalid", ("valid_from",), {"reason": "duplicate"})]
    with pytest.raises(ValidationFailed) as refused:
        allowance(s, quota.id, chris, 20, "2027-01-01")
    assert problems(refused.value) == [("value.invalid", ("valid_from",), {"reason": "duplicate"})]
    s.quota_allowances.delete(later.id)
    assert s.quota_allowances.list(quota.id).items == [changed]


def test_subjects_are_checked_against_the_quotas_per(db: Database, s: SchedulerSession, office: Office) -> None:
    per_resource = annual_leave(s, office)
    per_user = annual_leave(s, office, name="Lab hours", per="user", unit="hours")
    per_workspace = annual_leave(s, office, name="Team days", per="workspace")
    with Scheduler(db, load_entry_points=False).session("other", ALICE) as other:
        foreign = resource(other, "Elsewhere")
    cases = [
        (per_resource.id, str(uuid.uuid4()), "reference.not_found", {}),
        (per_resource.id, "alice", "reference.not_found", {}),
        (per_resource.id, str(foreign.id), "reference.not_found", {}),
        (per_user.id, "", "value.invalid", {"reason": "subject"}),
        (per_workspace.id, "alice", "value.invalid", {"reason": "subject"}),
    ]
    for quota_id, subject, code, params in cases:
        for make in (grant, allowance):
            with pytest.raises(ValidationFailed) as refused:
                make(s, quota_id, subject, 1, "2027-01-01")
            assert problems(refused.value) == [(code, ("subject",), params)], (make.__name__, subject)
    upper = grant(s, per_resource.id, str(office.alice.id).upper(), 1, "2027-01-01")
    assert upper.subject == str(office.alice.id)
    assert grant(s, per_user.id, "alice", 1, "2027-01-01").subject == "alice"
    assert grant(s, per_workspace.id, "", 1, "2027-01-01").subject == ""


# --- cascades ---------------------------------------------------------------------------------------------------------


def test_deleting_a_quota_deletes_its_grants_allowances_and_usage(
    db: Database, s: SchedulerSession, office: Office
) -> None:
    quota = annual_leave(s, office)
    grant(s, quota.id, str(office.alice.id), 3, "2027-01-01")
    allowance(s, quota.id, str(office.alice.id), 30, "2027-01-01")
    days_off(s, office, office.alice, date(2027, 1, 4))
    assert [count(db, model) for model in (Quota, QuotaGrant, QuotaAllowance, QuotaUsage)] == [1, 1, 1, 1]
    s.quotas.delete(quota.id)
    assert [count(db, model) for model in (Quota, QuotaGrant, QuotaAllowance, QuotaUsage)] == [0, 0, 0, 0]
    with pytest.raises(NotFound):
        s.quotas.get(quota.id)


def test_deleting_a_workspace_deletes_its_quotas_with_theirs(db: Database, s: SchedulerSession, office: Office) -> None:
    quota = annual_leave(s, office)
    grant(s, quota.id, str(office.alice.id), 3, "2027-01-01")
    allowance(s, quota.id, str(office.alice.id), 30, "2027-01-01")
    days_off(s, office, office.alice, date(2027, 1, 4))
    s.workspaces.delete(office.ws.id)
    assert [count(db, model) for model in (Quota, QuotaGrant, QuotaAllowance, QuotaUsage)] == [0, 0, 0, 0]


def test_deleting_a_resource_deletes_its_grants_and_allowances(
    db: Database, s: SchedulerSession, office: Office
) -> None:
    quota = annual_leave(s, office)
    per_user = annual_leave(s, office, name="Per user", per="user")
    leaving = resource(s, "Dana")
    grant(s, quota.id, str(leaving.id), 3, "2027-01-01")
    allowance(s, quota.id, str(leaving.id), 30, "2027-01-01")
    grant(s, quota.id, str(office.alice.id), 3, "2027-01-01")
    grant(s, per_user.id, str(leaving.id), 1, "2027-01-01")  # a user id that happens to look the same: kept
    s.resources.delete(leaving.id)
    assert [g.subject for g in s.quota_grants.list(quota.id).items] == [str(office.alice.id)]
    assert s.quota_allowances.list(quota.id).items == []
    assert len(s.quota_grants.list(per_user.id).items) == 1


# --- stored usage -----------------------------------------------------------------------------------------------------


def test_a_new_quota_counts_the_bookings_that_already_exist(s: SchedulerSession, office: Office) -> None:
    days_off(s, office, office.alice, date(2027, 1, 4), date(2027, 1, 6))
    quota = annual_leave(s, office)
    assert balance_of(s, quota, office.alice, date(2027, 1, 1)).used == Decimal(3)


def test_changing_the_type_list_rewrites_usage(s: SchedulerSession, office: Office) -> None:
    quota = annual_leave(s, office)
    days_off(s, office, office.alice, date(2027, 1, 4), date(2027, 1, 5))
    days_off(s, office, office.alice, date(2027, 1, 7), type_=office.training)
    cancelled = days_off(s, office, office.alice, date(2027, 1, 8), type_=office.training)
    s.bookings.cancel(cancelled.id)
    used = lambda: balance_of(s, quota, office.alice, date(2027, 1, 1)).used  # noqa: E731
    assert used() == Decimal(2)
    s.quotas.update(quota.id, QuotaPatch(booking_type_ids=[office.training.id]))
    assert used() == Decimal(1)
    s.quotas.update(quota.id, QuotaPatch(booking_type_ids=[office.training.id, office.vacation.id]))
    assert used() == Decimal(3)


def test_a_changed_type_list_can_leave_the_past_as_it_was(s: SchedulerSession, office: Office) -> None:
    """`counts_from`: only usage from that day on is dropped and counted, also within one booking."""
    vacation = annual_leave(s, office)
    days_off(s, office, office.alice, date(2025, 12, 29), date(2026, 1, 2), type_=office.training)  # 3 and 2 days
    days_off(s, office, office.alice, date(2025, 6, 2), date(2025, 6, 3))
    days_off(s, office, office.alice, date(2026, 6, 1), date(2026, 6, 3))
    last_year, this_year, january = date(2025, 7, 1), date(2026, 7, 1), date(2026, 1, 1)

    def used(quota: QuotaOut) -> tuple[Decimal, Decimal]:
        found = [balance_of(s, quota, office.alice, day).used for day in (last_year, this_year)]
        return found[0], found[1]

    assert used(vacation) == (2, 3)
    both = QuotaPatch(booking_type_ids=[office.vacation.id, office.training.id])
    s.quotas.update(vacation.id, both, counts_from=january)
    assert used(vacation) == (2, 5)
    s.quotas.update(vacation.id, QuotaPatch(booking_type_ids=[office.training.id]), counts_from=january)
    assert used(vacation) == (2, 2)
    types = [office.training.id]
    assert used(annual_leave(s, office, name="All", booking_type_ids=types)) == (3, 2)
    assert used(annual_leave(s, office, name="New", booking_type_ids=types, counts_from=january)) == (0, 2)


def test_usage_keeps_the_calendars_of_its_day_until_recomputed(s: SchedulerSession, office: Office) -> None:
    quota = annual_leave(s, office)
    days_off(s, office, office.chris, date(2027, 1, 11), date(2027, 1, 22))  # two weeks, Monday to Friday
    used = lambda: balance_of(s, quota, office.chris, date(2027, 1, 1)).used  # noqa: E731
    assert used() == Decimal(6)  # part time: Monday to Wednesday
    s.resources.update(office.chris.id, ResourcePatch(calendar_id=office.germany.id))
    assert used() == Decimal(6)
    assert s.quotas.recompute(quota.id, QuotaRecomputeIn.model_validate({"from": "2027-02-01"})).bookings == 0
    assert used() == Decimal(6)
    chris = str(office.chris.id)
    done = s.quotas.recompute(quota.id, QuotaRecomputeIn.model_validate({"subject": chris, "from": "2027-01-18"}))
    assert (done.bookings, used()) == (1, Decimal(8))
    assert s.quotas.recompute(quota.id, QuotaRecomputeIn(subject=str(office.alice.id))).bookings == 0
    assert s.quotas.recompute(quota.id, QuotaRecomputeIn()).bookings == 1
    assert used() == Decimal(10)


# --- balances ---------------------------------------------------------------------------------------------------------


def test_one_subjects_balance(s: SchedulerSession, office: Office) -> None:
    quota = annual_leave(s, office)
    alice = str(office.alice.id)
    days_off(s, office, office.alice, date(2027, 1, 4))
    grant(s, quota.id, alice, 3, "2027-01-01", "2027-03-31")
    grant(s, quota.id, alice, -2, "2027-07-01")
    found = balance_of(s, quota, office.alice, date(2027, 2, 1))
    assert found.model_dump(mode="json") == {
        "subject": alice,
        "subject_name": None,
        "period_start": "2027-01-01",
        "period_end": "2027-12-31",
        "allowance": 25,
        "allowance_full": 25,
        "granted": 3,
        "deducted": 2,
        "used": 1,
        "requested": 0,
        "remaining": 25,  # 2 carried over + 23 of the year's 25 after the deduction
        "expiring": [{"amount": 2, "on": "2027-03-31"}],
        "carried_over": 0,  # the grant of 3 is a grant, not carried over
        "used_past": 0,
        "used_future": 1,  # the day off is ahead of the clock
    }


def test_the_requested_part_is_what_waits_for_a_decision(s: SchedulerSession, office: Office) -> None:
    quota = annual_leave(s, office)
    s.booking_types.update(office.vacation.id, BookingTypePatch(approval="required"))
    waiting = days_off(s, office, office.alice, date(2027, 1, 4), date(2027, 1, 5))
    days_off(s, office, office.alice, date(2027, 1, 7), status="confirmed")
    found = balance_of(s, quota, office.alice, date(2027, 1, 1))
    assert (found.used, found.requested, found.remaining) == (Decimal(3), Decimal(2), Decimal(22))
    s.bookings.approve(waiting.id)
    found = balance_of(s, quota, office.alice, date(2027, 1, 1))
    assert (found.used, found.requested) == (Decimal(3), Decimal(0))


def test_every_resource_of_the_tree_in_pages(s: SchedulerSession, office: Office) -> None:
    quota = annual_leave(s, office)
    resource(s, "Not in the tree")
    first = s.quotas.balances(quota.id, day=date(2027, 1, 1), limit=2)
    assert first.next_cursor is not None
    second = s.quotas.balances(quota.id, day=date(2027, 1, 1), limit=2, cursor=first.next_cursor)
    assert second.next_cursor is None
    subjects = [b.subject for b in first.items + second.items]
    assert subjects == sorted(str(row.id) for row in office.rows())
    with pytest.raises(ValidationFailed) as refused:
        s.quotas.balances(quota.id, cursor="not a cursor!")
    assert problems(refused.value) == [("value.invalid", ("cursor",), {"reason": "invalid_cursor"})]


def test_per_user_balances_cover_users_with_usage_grants_or_allowances(s: SchedulerSession, office: Office) -> None:
    quota = annual_leave(s, office, per="user")
    days_off(s, office, office.alice, date(2027, 1, 4))  # by alice
    grant(s, quota.id, "bob", 2, "2027-01-01")
    allowance(s, quota.id, "carol", 10, "2027-01-01")
    found = s.quotas.balances(quota.id, day=date(2027, 1, 1)).items
    assert [(b.subject, b.used, b.remaining) for b in found] == [
        ("alice", Decimal(1), Decimal(24)),
        ("bob", Decimal(0), Decimal(27)),
        ("carol", Decimal(0), Decimal(10)),
    ]
    assert [b.subject for b in s.quotas.balances(quota.id, subjects=["dave"], day=date(2027, 1, 1)).items] == ["dave"]


def test_a_workspace_quota_has_one_balance(s: SchedulerSession, office: Office) -> None:
    quota = annual_leave(s, office, per="workspace", allowance=Decimal(40))
    days_off(s, office, office.alice, date(2027, 1, 4))
    days_off(s, office, office.bob, date(2027, 1, 4))
    [found] = s.quotas.balances(quota.id, day=date(2027, 1, 1)).items
    assert (found.subject, found.used, found.remaining) == ("", Decimal(2), Decimal(38))


def test_the_day_defaults_to_today_in_the_workspace_zone(db: Database) -> None:
    late = datetime(2027, 12, 31, 23, 30, tzinfo=UTC)  # already 2028 in Berlin
    with Scheduler(db, load_entry_points=False, clock=lambda: late).session("acme", ALICE) as s:
        office = make_office(s)
        quota = annual_leave(s, office)
        found = balance_of(s, quota, office.alice)
        assert (found.period_start, found.period_end) == (date(2028, 1, 1), date(2028, 12, 31))


def test_balances_check_the_subjects_they_are_asked_for(s: SchedulerSession, office: Office) -> None:
    quota = annual_leave(s, office)
    with pytest.raises(ValidationFailed) as refused:
        s.quotas.balances(quota.id, subjects=[str(office.alice.id), "nobody"])
    assert problems(refused.value) == [("reference.not_found", ("subject", 1), {})]


@pytest.fixture
def other_tenant(db: Database) -> Iterator[SchedulerSession]:
    with Scheduler(db, load_entry_points=False).session("other", ALICE) as other:
        yield other


def test_quotas_of_another_tenant_are_not_found(
    s: SchedulerSession, office: Office, other_tenant: SchedulerSession
) -> None:
    quota = annual_leave(s, office)
    given = grant(s, quota.id, str(office.alice.id), 3, "2027-01-01")
    own = allowance(s, quota.id, str(office.alice.id), 30, "2027-01-01")
    for attempt in (
        lambda: other_tenant.quotas.get(quota.id),
        lambda: other_tenant.quotas.balances(quota.id),
        lambda: other_tenant.quota_grants.get(given.id),
        lambda: other_tenant.quota_grants.list(quota.id),
        lambda: other_tenant.quota_allowances.get(own.id),
        lambda: grant(other_tenant, quota.id, "", 1, "2027-01-01"),
        lambda: other_tenant.quotas.delete(quota.id),
    ):
        with pytest.raises(NotFound):
            attempt()

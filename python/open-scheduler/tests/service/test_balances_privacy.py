"""Balances visible to their owner only (M8 spec §4.5): a quota with `balances: "own"` shows a
subject's numbers to the subject, to workspace admins and to holders of `booking.view_private`, through the action
`quota.view_balance`, wherever they're read: balances, grants, allowances and the event log. A quota that counts a
private type keeps M3's `quota.view_private`, whatever `balances` says."""

from collections.abc import Iterator
from datetime import date, timedelta
from decimal import Decimal

import pytest
from sqlalchemy import select

from open_scheduler.errors import Forbidden
from open_scheduler.hooks import AuthCheck, User
from open_scheduler.schemas import (
    BalanceOut,
    BookingTypeOut,
    Page,
    QuotaAllowanceIn,
    QuotaGrantIn,
    QuotaIn,
    QuotaOut,
    QuotaPatch,
    QuotaPerName,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.service.webhook_rules import private_subject
from open_scheduler.storage import Database
from open_scheduler.storage.models import Event

from .build import at, book
from .privacy_build import Clinic, Users, decided, hookless, open_clinic
from .test_decide_flows import DecideHooks

DAY = date(2026, 12, 14)
REFUSED = r"^quota\.view_balance is not allowed"


@pytest.fixture
def setup(db: Database) -> Iterator[SchedulerSession]:
    with hookless(db) as session:
        yield session


@pytest.fixture
def as_(db: Database) -> Iterator[Users]:
    with decided(db) as users:
        yield users


@pytest.fixture
def clinic(setup: SchedulerSession) -> Clinic:
    return open_clinic(setup)


def own_quota(
    s: SchedulerSession, clinic: Clinic, kind: BookingTypeOut, *, per: QuotaPerName = "user", name: str = "Leave"
) -> QuotaOut:
    data = QuotaIn(
        workspace_id=clinic.ws.id,
        name=name,
        booking_type_ids=[kind.id],
        unit="days",
        per=per,
        period="year",
        allowance=Decimal(25),
        balances="own",
    )
    return s.quotas.create(data)


def subjects(page: Page[BalanceOut]) -> list[str]:
    return [balance.subject for balance in page.items]


def test_each_person_sees_their_own_and_admins_see_all(setup: SchedulerSession, clinic: Clinic, as_: Users) -> None:
    leave = own_quota(setup, clinic, clinic.leave)
    for row in (clinic.bob, clinic.chris):
        book(setup, clinic.leave, at(9), at(17), row)
    seen = {user: subjects(as_(user).quotas.balances(leave.id, day=DAY)) for user in ("alice", "bob", "dana", "frank")}
    assert seen == {"alice": ["bob", "chris"], "bob": ["bob"], "dana": [], "frank": ["bob", "chris"]}
    with pytest.raises(Forbidden, match=REFUSED):
        as_("bob").quotas.balances(leave.id, day=DAY, subjects=["chris"])


def test_per_resource_subjects_are_their_rows_users(setup: SchedulerSession, clinic: Clinic, as_: Users) -> None:
    leave = own_quota(setup, clinic, clinic.leave, per="resource")
    assert subjects(as_("chris").quotas.balances(leave.id, day=DAY)) == [str(clinic.chris.id)]
    assert len(subjects(as_("frank").quotas.balances(leave.id, day=DAY))) == 4


def test_everyone_still_means_everyone(setup: SchedulerSession, clinic: Clinic, as_: Users) -> None:
    leave = setup.quotas.create(
        QuotaIn(
            workspace_id=clinic.ws.id,
            name="Leave",
            booking_type_ids=[clinic.leave.id],
            unit="days",
            per="resource",
            period="year",
            allowance=Decimal(25),
        )
    )
    assert len(subjects(as_("dana").quotas.balances(leave.id, day=DAY))) == 4


def test_a_private_types_quota_keeps_view_private(setup: SchedulerSession, clinic: Clinic, as_: Users) -> None:
    """Frank administers the workspace without `booking.view_private`: `own` doesn't open a private type's numbers."""
    sick = own_quota(setup, clinic, clinic.sick, per="resource", name="Sick days")
    assert subjects(as_("frank").quotas.balances(sick.id, day=DAY)) == []
    assert len(subjects(as_("alice").quotas.balances(sick.id, day=DAY))) == 4


def test_it_stays_for_the_period_a_private_type_counted_in(
    setup: SchedulerSession, clinic: Clinic, as_: Users, db: Database
) -> None:
    """A change that counts from a day on leaves the days before it: the sick days would show in what looks like
    vacation then. It stays without any too, or showing it would tell that there are none."""
    leave = own_quota(setup, clinic, clinic.leave, per="resource")
    setup.quotas.update(leave.id, QuotaPatch(booking_type_ids=[clinic.leave.id, clinic.sick.id]))
    sick = book(setup, clinic.sick, at(9), at(17), clinic.bob)
    vacation = QuotaPatch(booking_type_ids=[clinic.leave.id])
    setup.quotas.update(leave.id, vacation, counts_from=DAY + timedelta(days=1))
    assert setup.quotas.balances(leave.id, day=DAY, subjects=[str(clinic.bob.id)]).items[0].used > 0
    assert setup.quotas.tells_private(leave.id, day=DAY)
    assert subjects(as_("frank").quotas.balances(leave.id, day=DAY)) == []
    assert len(subjects(as_("alice").quotas.balances(leave.id, day=DAY))) == 4
    grant = QuotaGrantIn(subject=str(clinic.bob.id), amount=Decimal(2), valid_from=DAY)
    setup.quota_grants.create(leave.id, grant)
    with db.session("acme") as s:
        facts = s.scalars(select(Event.facts).where(Event.type == "quota_grant.created")).one()
    assert facts is not None and facts["counts_private"] is True
    setup.bookings.delete(sick.id)
    assert setup.quotas.tells_private(leave.id, day=DAY)
    assert subjects(as_("frank").quotas.balances(leave.id, day=DAY)) == []


def test_it_is_looked_up_again_after_a_change_in_the_same_write(
    setup: SchedulerSession, clinic: Clinic, db: Database
) -> None:
    leave = own_quota(setup, clinic, clinic.leave, per="resource")
    grant = QuotaGrantIn(subject=str(clinic.bob.id), amount=Decimal(2), valid_from=DAY)
    book(setup, clinic.sick, at(9), at(17), clinic.bob)
    with setup.write():
        setup.quota_grants.create(leave.id, grant)
        setup.quotas.update(leave.id, QuotaPatch(booking_type_ids=[clinic.leave.id, clinic.sick.id]))
        vacation = QuotaPatch(booking_type_ids=[clinic.leave.id])
        setup.quotas.update(leave.id, vacation, counts_from=DAY + timedelta(days=1))
        setup.quota_grants.create(leave.id, grant)
    with db.session("acme") as s:
        events = s.scalars(select(Event).where(Event.type == "quota_grant.created").order_by(Event.seq))
        assert [(event.facts or {})["counts_private"] for event in events] == [False, True]


def test_grants_allowances_and_their_events_follow(setup: SchedulerSession, clinic: Clinic, as_: Users) -> None:
    leave = own_quota(setup, clinic, clinic.leave)
    grant = setup.quota_grants.create(leave.id, QuotaGrantIn(subject="bob", amount=Decimal(2), valid_from=DAY))
    allowance = setup.quota_allowances.create(
        leave.id, QuotaAllowanceIn(subject="bob", amount=Decimal(20), valid_from=DAY)
    )
    chris = as_("chris")
    assert chris.quota_grants.list(leave.id).items == []
    assert chris.quota_allowances.list(leave.id).items == []
    for attempt in (
        lambda: chris.quota_grants.get(grant.id),
        lambda: chris.quota_allowances.get(allowance.id),
        lambda: chris.quota_grants.list(leave.id, subject="bob"),
    ):
        with pytest.raises(Forbidden, match=REFUSED):
            attempt()
    assert as_("bob").quota_grants.list(leave.id).items == [grant]
    assert as_("frank").quota_grants.get(grant.id) == grant


def test_the_event_log_follows(setup: SchedulerSession, clinic: Clinic, db: Database) -> None:
    """Readers of the log (`tenant.admin`, given to everyone here) see a colleague's grant and allowance events only
    with `quota.view_balance`."""

    class LogReaders(DecideHooks):
        def authorize(self, check: AuthCheck) -> bool:
            return check.action == "tenant.admin" or super().authorize(check)

    leave = own_quota(setup, clinic, clinic.leave)
    setup.quota_grants.create(leave.id, QuotaGrantIn(subject="bob", amount=Decimal(2), valid_from=DAY))
    setup.quota_allowances.create(leave.id, QuotaAllowanceIn(subject="bob", amount=Decimal(20), valid_from=DAY))
    scheduler = Scheduler(db, LogReaders(), load_entry_points=False)
    kinds = {"quota_grant", "quota_allowance"}
    with scheduler.session("acme", User(id="chris")) as chris, scheduler.session("acme", User(id="bob")) as bob:
        assert [e.type for e in chris.events.list(after=0, limit=1000).items if e.subject_kind in kinds] == []
        assert sorted(e.type for e in bob.events.list(after=0, limit=1000).items if e.subject_kind in kinds) == [
            "quota_allowance.created",
            "quota_grant.created",
        ]


def test_a_hosts_rule_for_the_action_wins(setup: SchedulerSession, clinic: Clinic, db: Database) -> None:
    class Open(DecideHooks):
        def authorize(self, check: AuthCheck) -> bool:
            return check.action == "quota.view_balance" or super().authorize(check)

    leave = own_quota(setup, clinic, clinic.leave, per="resource")
    scheduler = Scheduler(db, Open(), load_entry_points=False)
    with scheduler.session("acme", User(id="dana")) as dana:  # a viewer, who may read every balance by this rule
        assert len(subjects(dana.quotas.balances(leave.id, day=DAY))) == 4


def test_webhooks_get_an_own_quotas_events_only_with_include_private() -> None:
    """Webhooks have no reader to ask, so an `own` quota's grant and allowance events count as private (decision 23)."""
    assert private_subject("quota_grant", {"counts_private": False, "balances_own": True})
    assert private_subject("quota_allowance", {"counts_private": False, "balances_own": True})
    assert not private_subject("quota_grant", {"counts_private": False, "balances_own": False})

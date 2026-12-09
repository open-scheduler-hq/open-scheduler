"""Balances visible to their owner only (M8 spec §4.5; plan decisions 22–23): a quota with `balances: "own"` shows a
subject's numbers to the subject, to workspace admins and to holders of `booking.view_private`, through the action
`quota.view_balance`, wherever they're read: balances, grants, allowances and the event log. A quota that counts a
private type keeps M3's `quota.view_private`, whatever `balances` says."""

from collections.abc import Iterator
from datetime import date
from decimal import Decimal

import pytest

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
    QuotaPerName,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.service.webhook_rules import private_subject
from open_scheduler.storage import Database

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
    with `quota.view_balance` (plan decision 23)."""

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

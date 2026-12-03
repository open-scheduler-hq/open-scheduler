"""Quotas that count a private type (M3 spec §4.5): each subject's numbers show only to the subject and to users allowed
`quota.view_private`, in balances, grants, allowances, findings and dry runs. Quotas that count only public types
show everything, as before."""

from collections.abc import Callable, Iterator
from datetime import date
from decimal import Decimal

import pytest

from open_scheduler.errors import Forbidden, ValidationFailed
from open_scheduler.schemas import (
    BalanceOut,
    BookingIn,
    BookingTypeOut,
    Page,
    QuotaAllowanceIn,
    QuotaAllowancePatch,
    QuotaGrantIn,
    QuotaGrantPatch,
    QuotaIn,
    QuotaOut,
    QuotaPatch,
    QuotaPerName,
    QuotaRecomputeIn,
)
from open_scheduler.service import SchedulerSession
from open_scheduler.storage import Database

from .build import alloc, at, book, booking_type
from .privacy_build import Clinic, Users, decided, hookless, open_clinic

DAY = date(2026, 12, 14)  # the day of `at()`
QUOTA_REFUSED = r"^quota\.view_private is not allowed"
PUBLISH_REFUSED = r"^workspace\.view_private is not allowed"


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


def quota(
    s: SchedulerSession, clinic: Clinic, name: str, kind: BookingTypeOut, *, per: QuotaPerName = "user"
) -> QuotaOut:
    data = QuotaIn(
        workspace_id=clinic.ws.id,
        name=name,
        booking_type_ids=[kind.id],
        unit="days",
        per=per,
        period="year",
        allowance=Decimal(1),
    )
    return s.quotas.create(data)


def subjects(page: Page[BalanceOut]) -> list[str]:
    return [balance.subject for balance in page.items]


def test_balances_show_a_subject_of_a_private_quota_only_to_itself_and_to_view_private(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    sick_days = quota(setup, clinic, "Sick days", clinic.sick)
    meetings = quota(setup, clinic, "Meetings", clinic.meeting)
    for row in (clinic.bob, clinic.chris):
        book(setup, clinic.sick, at(9), at(17), row)
        book(setup, clinic.meeting, at(18), at(19), row)
    users = ("alice", "bob", "chris", "dana")
    seen = {user: subjects(as_(user).quotas.balances(sick_days.id, day=DAY)) for user in users}
    assert seen == {"alice": ["bob", "chris"], "bob": ["bob"], "chris": ["chris"], "dana": []}
    page = as_("chris").quotas.balances(sick_days.id, day=DAY, limit=1)
    assert (subjects(page), page.next_cursor) == (["chris"], None)  # left out before the page is cut
    assert subjects(as_("dana").quotas.balances(meetings.id, day=DAY)) == ["bob", "chris"]
    with pytest.raises(Forbidden, match=QUOTA_REFUSED):
        as_("chris").quotas.balances(sick_days.id, day=DAY, subjects=["bob"])
    assert subjects(as_("chris").quotas.balances(sick_days.id, day=DAY, subjects=["chris"])) == ["chris"]


def test_a_per_resource_subject_is_the_user_its_row_is(setup: SchedulerSession, clinic: Clinic, as_: Users) -> None:
    rows = quota(setup, clinic, "Sick days per row", clinic.sick, per="resource")
    assert subjects(as_("chris").quotas.balances(rows.id, day=DAY)) == [str(clinic.chris.id)]
    assert len(subjects(as_("alice").quotas.balances(rows.id, day=DAY))) == 4


def test_grants_and_allowances_of_a_subject_show_and_change_only_for_those_who_may_see_it(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    sick_days = quota(setup, clinic, "Sick days", clinic.sick)
    grant = setup.quota_grants.create(sick_days.id, QuotaGrantIn(subject="bob", amount=Decimal(2), valid_from=DAY))
    bobs, chris_s = (
        setup.quota_allowances.create(sick_days.id, QuotaAllowanceIn(subject=user, amount=Decimal(3), valid_from=DAY))
        for user in ("bob", "chris")
    )
    chris = as_("chris")
    assert chris.quota_grants.list(sick_days.id).items == []
    assert chris.quota_allowances.list(sick_days.id).items == [chris_s]
    reads: list[Callable[[], object]] = [
        lambda: chris.quota_grants.get(grant.id),
        lambda: chris.quota_allowances.get(bobs.id),
    ]
    frank = as_("frank")  # administers the workspace, but may not see private data
    writes: list[Callable[[], object]] = [
        lambda: frank.quota_grants.create(sick_days.id, QuotaGrantIn(subject="bob", amount=Decimal(1), valid_from=DAY)),
        lambda: frank.quota_grants.update(grant.id, QuotaGrantPatch(note="Doctor's note")),
        lambda: frank.quota_grants.delete(grant.id),
        lambda: frank.quota_allowances.create(
            sick_days.id, QuotaAllowanceIn(subject="bob", amount=Decimal(4), valid_from=date(2027, 1, 1))
        ),
        lambda: frank.quota_allowances.update(bobs.id, QuotaAllowancePatch(amount=Decimal(4))),
        lambda: frank.quota_allowances.delete(bobs.id),
    ]
    for attempt in reads + writes:
        with pytest.raises(Forbidden, match=QUOTA_REFUSED):
            attempt()
    alice = as_("alice")
    assert (alice.quota_grants.get(grant.id), alice.quota_allowances.get(bobs.id)) == (grant, bobs)
    assert as_("bob").quota_grants.list(sick_days.id).items == [grant]
    meetings = quota(setup, clinic, "Meetings", clinic.meeting)
    made = frank.quota_grants.create(meetings.id, QuotaGrantIn(subject="bob", amount=Decimal(1), valid_from=DAY))
    assert frank.quota_grants.get(made.id) == made


def test_a_quota_finding_about_a_subject_the_user_may_not_see_keeps_only_the_quota_and_the_period(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    """Paula plans: she may book Bob's sick leave, and learn that his sick days are used up, but not the numbers."""
    sick_days = quota(setup, clinic, "Sick days", clinic.sick)
    book(setup, clinic.sick, at(0), at(24), clinic.bob)  # a whole day: the allowance

    def finding(user: str) -> dict[str, object]:
        with pytest.raises(ValidationFailed) as error:
            book(as_(user), clinic.sick, at(24), at(48), clinic.bob)
        [issue] = error.value.issues
        assert issue.code == "quota.exceeded"
        return dict(issue.params)

    year = {"period_start": "2026-01-01", "period_end": "2026-12-31"}
    assert finding("paula") == {"quota_id": str(sick_days.id), "name": "Sick days", **year}
    shown = finding("alice")
    assert {key: shown[key] for key in ("quota_id", "subject", "period_start")} == {
        "quota_id": str(sick_days.id),
        "subject": "bob",
        "period_start": "2026-01-01",
    }
    assert {"unit", "available", "used"} <= shown.keys()


def test_a_dry_run_leaves_out_the_usage_of_subjects_the_user_may_not_see(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    sick_days = quota(setup, clinic, "Sick days", clinic.sick)
    data = BookingIn(booking_type_id=clinic.sick.id, start=at(9), end=at(17), resources=[alloc(clinic.bob)])

    def usage(user: str) -> list[tuple[object, str]]:
        made = as_(user).bookings.create(data, dry_run=True)
        return [(u.quota_id, u.subject) for u in made.usage or []]

    assert usage("paula") == []
    assert usage("alice") == [(sick_days.id, "bob")]
    assert usage("bob") == [(sick_days.id, "bob")]


def test_recomputing_a_subject_the_user_may_not_see_is_403(setup: SchedulerSession, clinic: Clinic, as_: Users) -> None:
    """The answer counts the subject's bookings of the quota's types; naming the subject is 403, as in balances. Without
    a subject, the count covers every subject, as the timeline's blocks do."""
    sick_days = quota(setup, clinic, "Sick days", clinic.sick)
    book(setup, clinic.sick, at(9), at(17), clinic.bob)
    frank = as_("frank")
    with pytest.raises(Forbidden, match=QUOTA_REFUSED):
        frank.quotas.recompute(sick_days.id, QuotaRecomputeIn(subject="bob"))
    assert frank.quotas.recompute(sick_days.id, QuotaRecomputeIn()).bookings == 1
    assert as_("alice").quotas.recompute(sick_days.id, QuotaRecomputeIn(subject="bob")).bookings == 1


def test_only_who_may_see_private_data_makes_a_quota_count_no_private_type(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    """The review's finding: a quota that counts a private type hides its subjects' numbers (§4.5). Taking the last
    such type out of it, or deleting that type, would show them, as making the type public would: both ask
    `workspace.view_private` too (§4.8). Frank administers the workspace but may not see private data; Alice may."""

    def absences(name: str, *kinds: BookingTypeOut) -> QuotaOut:
        data = QuotaIn(
            workspace_id=clinic.ws.id,
            name=name,
            booking_type_ids=[kind.id for kind in kinds],
            unit="days",
            per="user",
            period="year",
            allowance=Decimal(10),
        )
        made = setup.quotas.create(data)
        setup.quota_grants.create(made.id, QuotaGrantIn(subject="bob", amount=Decimal(5), valid_from=DAY))
        return made

    both = absences("Absences", clinic.sick, clinic.leave)
    therapy = booking_type(setup, clinic.ws, "Therapy", privacy="private")
    rehab = absences("Rehab", therapy, clinic.leave)
    frank = as_("frank")
    refused = [
        lambda: frank.quotas.update(both.id, QuotaPatch(booking_type_ids=[clinic.leave.id])),
        lambda: frank.booking_types.delete(therapy.id),
    ]
    for attempt in refused:
        with pytest.raises(Forbidden, match=PUBLISH_REFUSED):
            attempt()
    assert (frank.quota_grants.list(both.id).items, frank.quota_grants.list(rehab.id).items) == ([], [])
    assert frank.quotas.update(both.id, QuotaPatch(booking_type_ids=[clinic.sick.id])).name == "Absences"
    unused = booking_type(setup, clinic.ws, "Unused", privacy="private")
    frank.booking_types.delete(unused.id)  # no quota counts it
    alice = as_("alice")
    assert alice.quotas.update(both.id, QuotaPatch(booking_type_ids=[clinic.leave.id])).booking_type_ids == [
        clinic.leave.id
    ]
    alice.booking_types.delete(therapy.id)
    assert [grant.subject for grant in frank.quota_grants.list(rehab.id).items] == ["bob"]

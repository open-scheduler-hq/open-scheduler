"""Who sees a group's balance, and who is told of a group (M8 spec §14.9): `balances: "own"` shows it to the group's
members, to workspace admins and to holders of `booking.view_private`; a quota that counts a private type only to
those holders, since in a small group the total less one's own tells a colleague's. A refusal names the group, but not
to someone who'd learn from it which group the person booked for is in."""

from collections.abc import Iterator
from datetime import date, datetime
from decimal import Decimal

import pytest

from open_scheduler.errors import Forbidden, RuleRejected
from open_scheduler.hooks import AuthCheck, User
from open_scheduler.permissions import decide
from open_scheduler.schemas import (
    BalanceOut,
    BookingIn,
    BookingTypeOut,
    Page,
    QuotaAllowanceIn,
    QuotaGrantIn,
    QuotaIn,
    QuotaOut,
    QuotaPatch,
    QuotaSubject,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.service.webhook_rules import private_subject
from open_scheduler.storage import Database

from .build import alloc, at, book, problems
from .group_build import DecidingGroupHost, signed_in
from .privacy_build import Clinic, Users, hookless, open_clinic

DAY = date(2026, 12, 14)
TOLD = {"quota_id", "name", "period_start", "period_end"}


@pytest.fixture
def host() -> DecidingGroupHost:
    """Bob, Chris and Paula, who plans and books for others, share a lab; Bob is on the staff too."""
    people = {"alice": (), "bob": ("staff", "lab-a"), "chris": ("lab-a",), "dana": (), "frank": (), "paula": ("lab-a",)}
    return DecidingGroupHost(people=people)


@pytest.fixture
def clinic(db: Database) -> Iterator[Clinic]:
    with hookless(db) as setup:
        yield open_clinic(setup)


@pytest.fixture
def as_(db: Database, host: DecidingGroupHost) -> Iterator[Users]:
    with signed_in(db, host) as users:
        yield users


def quota(s: SchedulerSession, clinic: Clinic, kind: BookingTypeOut, *groups: str, **kw: object) -> QuotaOut:
    data: dict[str, object] = {
        "workspace_id": clinic.ws.id,
        "name": "Hours",
        "booking_type_ids": [kind.id],
        "unit": "hours",
        "per": "group",
        "group_ids": groups or ("lab-a", "staff"),
        "period": "week",
        "allowance": 4,
    }
    return s.quotas.create(QuotaIn.model_validate(data | kw))


def subjects(page: Page[BalanceOut]) -> list[str]:
    return [balance.subject for balance in page.items]


EVERYONE = ("alice", "bob", "chris", "dana", "frank", "paula")


def test_everyone_sees_an_open_quotas_balances(clinic: Clinic, as_: Users) -> None:
    open_ = quota(as_("alice"), clinic, clinic.meeting)
    for user in EVERYONE:
        assert subjects(as_(user).quotas.balances(open_.id, day=DAY)) == ["lab-a", "staff"], user


def test_own_balances_are_the_members_and_the_admins(clinic: Clinic, as_: Users) -> None:
    own = quota(as_("alice"), clinic, clinic.meeting, balances="own")
    assert {user: subjects(as_(user).quotas.balances(own.id, day=DAY)) for user in EVERYONE} == {
        "alice": ["lab-a", "staff"],
        "bob": ["lab-a", "staff"],
        "chris": ["lab-a"],
        "dana": [],
        "frank": ["lab-a", "staff"],
        "paula": ["lab-a"],
    }
    with pytest.raises(Forbidden, match=r"^quota\.view_balance is not allowed"):
        as_("chris").quotas.balances(own.id, day=DAY, subjects=["staff"])


@pytest.mark.parametrize("balances", ["own", "everyone"])
def test_a_private_types_balances_arent_even_the_members(clinic: Clinic, as_: Users, balances: str) -> None:
    sick = quota(as_("alice"), clinic, clinic.sick, balances=balances)
    grant = as_("alice").quota_grants.create(sick.id, QuotaGrantIn(subject="lab-a", amount=Decimal(1), valid_from=DAY))
    as_("alice").quota_allowances.create(sick.id, QuotaAllowanceIn(subject="lab-a", amount=Decimal(1), valid_from=DAY))
    seen = {user: subjects(as_(user).quotas.balances(sick.id, day=DAY)) for user in EVERYONE}
    both = ["lab-a", "staff"]
    assert seen == {"alice": both, "bob": [], "chris": [], "dana": [], "frank": [], "paula": []}
    chris = as_("chris")
    for attempt in (
        lambda: chris.quotas.balances(sick.id, day=DAY, subjects=["lab-a"]),
        lambda: chris.quota_grants.get(grant.id),
        lambda: chris.quota_grants.list(sick.id, subject="lab-a"),
    ):
        with pytest.raises(Forbidden, match=r"^quota\.view_private is not allowed"):
            attempt()
    assert chris.quota_grants.list(sick.id).items == [] and chris.quota_allowances.list(sick.id).items == []


def refusal(
    s: SchedulerSession, clinic: Clinic, who: str, kind: BookingTypeOut, day: int = 1
) -> list[dict[str, object]]:
    rows = {"bob": clinic.bob, "chris": clinic.chris, "paula": clinic.paula}
    with pytest.raises(RuleRejected) as refused:
        book(s, kind, at(8, day), at(13, day), alloc(rows[who]), booked_for=who)
    found = problems(refused.value)
    assert {(code, path) for code, path, _ in found} == {("quota.exceeded", ())}
    return [params for _, _, params in found]


def test_a_member_is_told_which_group_is_full_but_not_its_numbers(clinic: Clinic, as_: Users) -> None:
    quota(as_("alice"), clinic, clinic.sick, "lab-a")
    [told] = refusal(as_("bob"), clinic, "bob", clinic.sick)
    assert told.keys() == TOLD | {"group_id", "group_name"}
    assert (told["name"], told["group_id"], told["group_name"]) == ("Hours", "lab-a", "Lab A")


def test_booking_for_someone_else_doesnt_tell_their_group(clinic: Clinic, as_: Users, db: Database) -> None:
    """Hal may book for others and is in no group. Bob is in both: one refusal, whichever and however many are full."""
    quota(as_("alice"), clinic, clinic.sick)

    class Booker(DecidingGroupHost):
        def authorize(self, check: AuthCheck) -> bool:
            if check.action in ("quota.view_private", "booking.view_private"):
                return False
            return check.action.startswith(("booking.", "workspace.book", "workspace.view")) or decide(check)

    scheduler = Scheduler(db, Booker(people={"bob": ("staff", "lab-a"), "chris": ("lab-a",)}), load_entry_points=False)
    with (
        scheduler.session("acme", User(id="hal")) as hal,
        scheduler.session("acme", User(id="m", groups=("lab-a",))) as m,
    ):
        for who in ("bob", "chris"):
            [untold] = refusal(hal, clinic, who, clinic.sick)
            assert untold.keys() == TOLD
            assert "lab-a" not in str(untold) and "Lab A" not in str(untold) and "staff" not in str(untold)
        # a member of lab-a hears of lab-a, and not that a second group of Bob's is full too
        for member in (m, as_("paula")):
            assert [told.get("group_name") for told in refusal(member, clinic, "bob", clinic.sick)] == ["Lab A"]
        rows = [alloc(clinic.bob)]
        data = BookingIn(booking_type_id=clinic.sick.id, start=at(8), end=at(9), resources=rows, booked_for="bob")
        assert hal.bookings.create(data, dry_run=True).usage == []


def test_a_group_is_told_of_where_no_private_type_counts(clinic: Clinic, as_: Users, db: Database) -> None:
    """Sick leave counted until this week's end. Of next week's numbers, Hal, who is in no group, is told with Bob's
    groups, and a member of one of them too; of this week's, Hal hears no group, and the member theirs alone."""
    made = quota(as_("alice"), clinic, clinic.meeting, booking_type_ids=[clinic.meeting.id, clinic.sick.id])
    with hookless(db) as setup:
        meetings = QuotaPatch(booking_type_ids=[clinic.meeting.id])
        setup.quotas.update(made.id, meetings, counts_from=date(2026, 12, 21))

    class Booker(DecidingGroupHost):
        def authorize(self, check: AuthCheck) -> bool:
            if check.action in ("quota.view_private", "booking.view_private"):
                return False
            return check.action.startswith(("booking.", "workspace.book", "workspace.view")) or decide(check)

    def told(s: SchedulerSession, start: datetime, end: datetime) -> list[tuple[object, object, object]]:
        with pytest.raises(RuleRejected) as refused:
            book(s, clinic.meeting, start, end, alloc(clinic.bob), booked_for="bob")
        found = [params for _, _, params in problems(refused.value)]
        return [(params["period_start"], params.get("group_name"), params.get("used")) for params in found]

    this, following = "2026-12-14", "2026-12-21"
    now, across = (at(8, 1), at(16, 1)), (at(22, 6), at(8, 8))
    with Scheduler(db, Booker(people={"bob": ("staff", "lab-a")}), load_entry_points=False).session(
        "acme", User(id="hal")
    ) as hal:
        assert told(hal, *now) == [(this, None, None)]
        assert told(hal, *across) == [(following, "Lab A", 32), (following, "Staff", 32)]
        dry = BookingIn(
            booking_type_id=clinic.meeting.id,
            start=at(23, 6),
            end=at(1, 7),
            resources=[alloc(clinic.bob)],
            booked_for="bob",
        )
        lines = hal.bookings.create(dry, dry_run=True).usage or []
        assert [(str(line.period_start), line.subject_name) for line in lines] == [
            (following, "Lab A"),
            (following, "Staff"),
        ]
    assert told(as_("paula"), *now) == [(this, "Lab A", None)]
    assert told(as_("paula"), *across) == [(following, "Lab A", 32), (following, "Staff", 32)]


def test_whoever_may_see_the_numbers_is_told_of_every_group(clinic: Clinic, as_: Users) -> None:
    quota(as_("alice"), clinic, clinic.sick)
    told = refusal(as_("alice"), clinic, "bob", clinic.sick)
    assert [(params["group_name"], params["available"]) for params in told] == [("Lab A", 4), ("Staff", 4)]


def test_an_open_quotas_refusal_names_the_group_to_everyone(clinic: Clinic, as_: Users) -> None:
    quota(as_("alice"), clinic, clinic.meeting, "staff", balances="own")
    [told] = refusal(as_("paula"), clinic, "bob", clinic.meeting)
    assert (told["group_name"], told["used"]) == ("Staff", 5)


def test_a_grants_event_follows_its_group(clinic: Clinic, as_: Users, db: Database) -> None:
    """Chris and Dana may read the log here: a grant's event of an `own` quota is for the group's members only, and of
    a private type's for neither."""

    class LogReaders(DecidingGroupHost):
        def authorize(self, check: AuthCheck) -> bool:
            return check.action == "tenant.admin" or decide(check)

    alice = as_("alice")
    for kind in (clinic.meeting, clinic.sick):
        made = quota(alice, clinic, kind, balances="own")
        alice.quota_grants.create(made.id, QuotaGrantIn(subject="lab-a", amount=Decimal(1), valid_from=DAY))
    scheduler = Scheduler(db, LogReaders(), load_entry_points=False)

    def granted(user: User) -> int:
        with scheduler.session("acme", user) as s:
            return sum(event.type == "quota_grant.created" for event in s.events.list(after=0, limit=1000).items)

    assert granted(User(id="chris", groups=("lab-a",))) == 1
    assert granted(User(id="dana")) == 0
    assert private_subject("quota_grant", {"counts_private": False, "balances_own": True})  # nor webhooks


def test_a_hosts_own_rule_hears_which_group_it_is(clinic: Clinic, as_: Users, db: Database) -> None:
    asked: list[QuotaSubject] = []

    class Own(DecidingGroupHost):
        def authorize(self, check: AuthCheck) -> bool:
            if isinstance(check.target, QuotaSubject):
                asked.append(check.target)
            return decide(check)

    own = quota(as_("alice"), clinic, clinic.meeting, balances="own")
    with Scheduler(db, Own(), load_entry_points=False).session("acme", User(id="dana")) as dana:
        assert dana.quotas.balances(own.id, day=DAY).items == []
    assert [(target.subject, target.user_id, target.group_id) for target in asked] == [
        ("lab-a", None, "lab-a"),
        ("staff", None, "staff"),
    ]

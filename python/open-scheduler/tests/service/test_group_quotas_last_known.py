"""A quota per group counts by the groups last known, however old they are (M8 spec §14.9): a limit only takes
something away, so yesterday's groups are nearer to the truth than none. What gives a right still reads only groups
that are fresh. Whom the host knows nothing of keeps, in an edit or a recount, the groups a booking counts in."""

from collections.abc import Callable, Collection, Iterator
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any

import pytest

from open_scheduler.engine.fields import FieldDef, FieldType
from open_scheduler.errors import RuleRejected, ServiceUnavailable
from open_scheduler.hooks import AllowAll, User
from open_scheduler.identity import KnownUsers
from open_scheduler.schemas import (
    AllowedUsersRuleIn,
    BookingPatch,
    BookingWrite,
    QuotaOut,
    QuotaPatch,
    QuotaRecomputeIn,
    SeriesPatch,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database

from .build import alloc, at, book, booking_type, place, problems, resource, resource_type
from .group_build import Bench, GroupHost, group_quota, make_bench, signed_in
from .series_build import series_in

DAY = date(2026, 12, 14)  # a Monday, the day of `at()`
ANN = User(id="ann", groups=("lab-a",))
ADMIN = User(id="admin")


def used(s: SchedulerSession, quota: QuotaOut, day: date = DAY) -> dict[str, float]:
    return {item.subject: float(item.used) for item in s.quotas.balances(quota.id, day=day).items}


# --- an engine that knows people from their tokens ------------------------------------------------------------------


class ServiceHost(AllowAll):
    """What `JwtHooks` with `users` answers of people, with everything allowed."""

    def __init__(self, users: KnownUsers) -> None:
        self.users = users

    def get_user(self, tenant_id: str, user_id: str) -> User | None:  # pyright: ignore[reportIncompatibleMethodOverride]
        return self.users.get(tenant_id, user_id)

    def last_known_groups(self, tenant_id: str, user_id: str) -> Collection[str] | None:
        return self.users.last_known_groups(tenant_id, user_id)


@dataclass
class Engine:
    now: datetime = datetime(2026, 12, 1, 12, tzinfo=UTC)

    def clock(self) -> datetime:
        return self.now


@pytest.fixture
def engine() -> Engine:
    return Engine()


@pytest.fixture
def users(db: Database, engine: Engine) -> KnownUsers:
    return KnownUsers(db, clock=engine.clock)


@pytest.fixture
def scheduler(db: Database, users: KnownUsers) -> Scheduler:
    return Scheduler(db, ServiceHost(users), load_entry_points=False)


def test_a_day_after_their_last_token_people_still_count_in_their_groups(
    scheduler: Scheduler, users: KnownUsers, engine: Engine
) -> None:
    users.record("acme", ANN, issued_at=None)
    with scheduler.session("acme", ADMIN) as s, scheduler.session("acme", ANN) as hers:
        bench = make_bench(s)
        quota = group_quota(s, bench, "lab-a", allowance=Decimal(4))
        mine = book(hers, bench.use, at(8), at(12), alloc(bench.scope, 1), booked_for="ann")
        engine.now += timedelta(hours=25)
        s.bookings.update(mine.id, BookingPatch(start=at(9), end=at(13)))
        assert used(s, quota) == {"lab-a": 4}
        s.quotas.recompute(quota.id, QuotaRecomputeIn())
        assert used(s, quota) == {"lab-a": 4}
        for someone in (hers, s):
            with pytest.raises(RuleRejected):
                book(someone, bench.use, at(14), at(18), alloc(bench.laser, 1), booked_for="ann")


def test_what_gives_a_right_reads_no_groups_that_are_a_day_old(
    scheduler: Scheduler, users: KnownUsers, engine: Engine
) -> None:
    """The same booking, by the same groups: the limit still counts Ann, and an instrument for her lab is closed."""
    users.record("acme", ANN, issued_at=None)
    with scheduler.session("acme", ADMIN) as s:
        bench = make_bench(s)
        qualified = FieldDef(key="qualified", label="Qualified", type=FieldType.PRINCIPALS)
        kind = resource_type(s, "Instrument", field_defs=[qualified])
        ours = resource(s, "Laser", type_=kind, fields={"qualified": [{"kind": "group", "id": "lab-a"}]})
        place(s, bench.ws, ours)
        rule = AllowedUsersRuleIn(kind="allowed_users", field="qualified", if_empty="anyone", on_violation="reject")
        members = booking_type(s, bench.ws, "Members", rules=[rule])
        quota = group_quota(s, bench, "lab-a", booking_type_ids=[members.id, bench.use.id])
        book(s, members, at(8), at(9), ours, booked_for="ann")
        engine.now += timedelta(hours=25)
        with pytest.raises(RuleRejected) as refused:
            book(s, members, at(10), at(11), ours, booked_for="ann")
        assert [code for code, _, _ in problems(refused.value)] == ["booking.not_allowed_user"]
        book(s, bench.use, at(10), at(11), alloc(bench.scope, 1), booked_for="ann")
        assert used(s, quota) == {"lab-a": 2}
        assert scheduler.get_user("acme", "ann") == User(id="ann")  # what every other question gets


def test_a_newer_token_says_where_someone_counts_now(scheduler: Scheduler, users: KnownUsers, engine: Engine) -> None:
    users.record("acme", ANN, issued_at=None)
    with scheduler.session("acme", ADMIN) as s:
        bench = make_bench(s)
        quota = group_quota(s, bench, "lab-a", "lab-b")
        mine = book(s, bench.use, at(8), at(9), alloc(bench.scope, 1), booked_for="ann")
        users.record("acme", User(id="ann", groups=("lab-b",)), issued_at=None)
        engine.now += timedelta(days=80)
        s.bookings.update(mine.id, BookingPatch(end=at(10)))
        assert used(s, quota) == {"lab-a": 0, "lab-b": 2}


# --- the hook --------------------------------------------------------------------------------------------------------


@dataclass
class RememberingHost(GroupHost):
    """`get_user` answers whom it knows without groups, as a host does whose groups are too old for rights."""

    last: dict[str, object] = field(default_factory=dict[str, object])

    def get_user(self, tenant_id: str, user_id: str) -> User | None:
        found = super().get_user(tenant_id, user_id)
        return None if found is None else User(id=user_id)

    def last_known_groups(self, tenant_id: str, user_id: str) -> Any:
        found = self.last.get(user_id, self.people.get(user_id))
        if isinstance(found, Exception):
            raise found
        return found


def test_the_counting_asks_the_hook_of_its_own(db: Database) -> None:
    host = RememberingHost()
    with signed_in(db, host) as as_:
        s = as_("alice")
        bench = make_bench(s)
        quota = group_quota(s, bench, "lab-a", "lab-b")
        for number, given in enumerate((("lab-a",), ["lab-a", "lab-b"], {"lab-b"}, ())):
            host.last["ann"] = given
            book(s, bench.use, at(number), at(number + 1), alloc(bench.scope, 1), booked_for="ann")
        assert used(s, quota) == {"lab-a": 2, "lab-b": 2}
        assert host.asked == []


@pytest.mark.parametrize("answer", [ConnectionError("down"), "lab-a", b"lab-a", {"lab-a": 1}, [1], 7])
def test_an_answer_that_isnt_a_list_of_groups_refuses_the_write(db: Database, answer: object) -> None:
    """A single string is the likeliest slip: taken letter by letter it would be in no group, and past the limit."""
    host = RememberingHost()
    with signed_in(db, host) as as_:
        s = as_("alice")
        bench = make_bench(s)
        group_quota(s, bench, "lab-a")
        host.last["ann"] = answer
        with pytest.raises(ServiceUnavailable) as failed:
            book(s, bench.use, at(1), at(2), alloc(bench.scope, 1), booked_for="ann")
        assert failed.value.code == "quota.groups_unavailable"


# --- someone the host knows nothing of -------------------------------------------------------------------------------


@pytest.fixture
def host() -> GroupHost:
    return GroupHost()


@pytest.fixture
def s(db: Database, host: GroupHost) -> Iterator[SchedulerSession]:
    """Alice, who may do everything."""
    with signed_in(db, host) as as_:
        yield as_("alice")


@pytest.fixture
def bench(s: SchedulerSession) -> Bench:
    return make_bench(s)


def use(s: SchedulerSession, bench: Bench, who: str | None, hours: float, *, day: int = 0, **kw: Any) -> BookingWrite:
    return book(s, kw.pop("kind", bench.use), at(0, day), at(hours, day), alloc(bench.scope, 1), booked_for=who, **kw)


def test_someone_gone_keeps_the_groups_a_booking_counts_in(s: SchedulerSession, bench: Bench, host: GroupHost) -> None:
    quota = group_quota(s, bench, "lab-a", "lab-b")
    booked = use(s, bench, "ann", 3)
    use(s, bench, "cem", 1)
    del host.people["ann"]
    s.bookings.update(booked.id, BookingPatch(end=at(2)))
    assert used(s, quota) == {"lab-a": 2, "lab-b": 1}
    s.quotas.recompute(quota.id, QuotaRecomputeIn())
    assert used(s, quota) == {"lab-a": 2, "lab-b": 1}
    s.quotas.recompute(quota.id, QuotaRecomputeIn(subject="lab-a"))
    assert used(s, quota) == {"lab-a": 2, "lab-b": 1}


def test_the_groups_kept_are_those_of_every_quota_per_group(s: SchedulerSession, bench: Bench, host: GroupHost) -> None:
    """A booking that counts in Lab A counts in it for a quota that comes later, or that counts the type it gets."""
    group_quota(s, bench, "lab-a", "lab-b")
    booked = use(s, bench, "ann", 3)
    del host.people["ann"]
    later = group_quota(s, bench, "lab-a", "lab-b", name="Later")
    of_other = group_quota(s, bench, "lab-a", booking_type_ids=[bench.other.id], name="Other")
    assert (used(s, later), used(s, of_other)) == ({"lab-a": 3, "lab-b": 0}, {"lab-a": 0})
    s.bookings.update(booked.id, BookingPatch(booking_type_id=bench.other.id))
    assert (used(s, later), used(s, of_other)) == ({"lab-a": 0, "lab-b": 0}, {"lab-a": 3})


def test_a_new_booking_of_someone_gone_is_in_no_group(s: SchedulerSession, bench: Bench, host: GroupHost) -> None:
    quota = group_quota(s, bench, "lab-a", "lab-b")
    booked = use(s, bench, "ann", 3)
    given = use(s, bench, "cem", 1)
    del host.people["ann"], host.people["cem"]
    use(s, bench, "ann", 2)
    assert used(s, quota) == {"lab-a": 3, "lab-b": 1}
    s.bookings.update(given.id, BookingPatch(booked_for="ann"))  # new to her
    assert used(s, quota) == {"lab-a": 3, "lab-b": 0}
    s.bookings.update(booked.id, BookingPatch(booked_for="cem"))
    assert used(s, quota) == {"lab-a": 0, "lab-b": 0}


def test_a_group_the_quota_gave_up_isnt_kept(s: SchedulerSession, bench: Bench, host: GroupHost) -> None:
    quota = group_quota(s, bench, "lab-a", "lab-b")
    use(s, bench, "ben", 3)
    del host.people["ben"]
    s.quotas.update(quota.id, QuotaPatch(group_ids=["lab-b"]))
    s.quotas.recompute(quota.id, QuotaRecomputeIn())
    assert used(s, quota) == {"lab-b": 3}


def on_both(bench: Bench) -> SeriesPatch:
    return SeriesPatch(resources=[alloc(bench.scope, 1), alloc(bench.laser, 1)])


def longer(bench: Bench) -> SeriesPatch:
    """New dates take the old ones' place."""
    return SeriesPatch(end=at(3))


def more(bench: Bench) -> SeriesPatch:
    return SeriesPatch(rule="FREQ=DAILY;COUNT=3")


@pytest.mark.parametrize(("change", "hours"), [(on_both, 2), (longer, 4), (more, 3)])
def test_a_series_of_someone_gone_keeps_its_groups(
    s: SchedulerSession, bench: Bench, host: GroupHost, change: Callable[[Bench], SeriesPatch], hours: int
) -> None:
    quota = group_quota(s, bench, "lab-a", "lab-b")
    rule = "FREQ=DAILY;COUNT=2"
    dates = s.series.create(series_in(bench.use, at(1), at(2), alloc(bench.scope, 1), rule=rule, booked_for="ann"))
    del host.people["ann"]
    made = s.series.update(dates.id, change(bench))
    assert used(s, quota) == {"lab-a": hours, "lab-b": 0}
    s.series.update(made.id, SeriesPatch(booked_for="cem"))
    s.series.update(made.id, SeriesPatch(booked_for="ann"))  # given to her anew: in none
    assert used(s, quota) == {"lab-a": 0, "lab-b": 0}


def test_a_series_moved_and_given_to_someone_gone_is_in_no_group(
    s: SchedulerSession, bench: Bench, host: GroupHost
) -> None:
    quota = group_quota(s, bench, "lab-a", "lab-b")
    rule = "FREQ=DAILY;COUNT=2"
    dates = s.series.create(series_in(bench.use, at(1), at(2), alloc(bench.scope, 1), rule=rule, booked_for="ann"))
    del host.people["cem"]
    s.series.update(dates.id, SeriesPatch(end=at(3), booked_for="cem"))
    assert used(s, quota) == {"lab-a": 0, "lab-b": 0}


def test_an_early_return_of_someone_gone_gives_their_group_its_hours_back(
    s: SchedulerSession, bench: Bench, host: GroupHost
) -> None:
    kind = booking_type(s, bench.ws, "Loan", handover="staff")
    quota = group_quota(s, bench, "lab-a", "lab-b", booking_type_ids=[kind.id])
    loan = use(s, bench, "ann", 4, day=-14, kind=kind)
    s.handover.check_out(loan.id, at=at(0, -14))
    del host.people["ann"]
    s.handover.return_(loan.id, at=at(1, -14), release=True)
    assert used(s, quota, DAY - timedelta(days=14)) == {"lab-a": 1, "lab-b": 0}

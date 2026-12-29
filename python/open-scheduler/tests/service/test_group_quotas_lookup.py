"""When a quota per group asks the host for people's groups (M8 spec §14.9): before the write opens, so a slow host
holds up nobody's booking and one that reads its own tables does it with no write of the library open."""

import uuid
from collections.abc import Callable, Collection, Iterator, Mapping
from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal
from typing import Any

import pytest

from open_scheduler.errors import (
    Forbidden,
    NotFound,
    RuleRejected,
    SeriesRejected,
    ServiceUnavailable,
    ValidationFailed,
)
from open_scheduler.hooks import AuthCheck, User
from open_scheduler.plugins import JobKind, Running, hookimpl, queue
from open_scheduler.schemas import (
    BookingIn,
    BookingPatch,
    BookingWrite,
    QuotaCopyIn,
    QuotaOut,
    QuotaPatch,
    QuotaRecomputeIn,
    ResourcePatch,
    SeriesPatch,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.service.context import operation_running
from open_scheduler.storage import Database

from .build import alloc, at, book, booking_type
from .group_build import Bench, GroupHost, group_quota, make_bench, signed_in
from .series_build import series_in

DAY = date(2026, 12, 14)  # a Monday, the day of `at()`


@dataclass
class WatchedHost(GroupHost):
    """Notes what runs while it's asked. `then`: done once, while it answers the first question."""

    log: list[str] = field(default_factory=list[str])
    then: Callable[[], object] | None = None

    def get_user(self, tenant_id: str, user_id: str) -> User | None:
        self.log.append(f"{user_id} inside" if operation_running() else user_id)
        found = super().get_user(tenant_id, user_id)
        if (then := self.then) is not None:
            self.then = None
            then()
        return found

    def get_groups(self, tenant_id: str, ids: Collection[str]) -> Mapping[str, str]:
        self.log.append(" ".join(["names of", *ids, *(["inside"] if operation_running() else [])]))
        return super().get_groups(tenant_id, ids)


@pytest.fixture
def host() -> WatchedHost:
    return WatchedHost()


@pytest.fixture
def s(db: Database, host: WatchedHost) -> Iterator[SchedulerSession]:
    """Alice, who may do everything."""
    with signed_in(db, host) as as_:
        yield as_("alice")


@pytest.fixture
def bench(s: SchedulerSession) -> Bench:
    return make_bench(s)


@pytest.fixture
def locks(host: WatchedHost, monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """The host's log, with each lock of the quotas in it too."""
    counting, quotas = Database.lock_quota_counting, Database.lock_quotas

    def lock_counting(self: Database, *args: Any, **kw: Any) -> None:
        host.log.append("lock")
        counting(self, *args, **kw)

    def lock_quotas(self: Database, *args: Any, **kw: Any) -> None:
        host.log.append("lock")
        quotas(self, *args, **kw)

    monkeypatch.setattr(Database, "lock_quota_counting", lock_counting)
    monkeypatch.setattr(Database, "lock_quotas", lock_quotas)
    return host.log


def use(s: SchedulerSession, bench: Bench, who: str | None, hours: float, *, day: int = 0, **kw: Any) -> BookingWrite:
    kind = kw.pop("kind", bench.use)
    return book(s, kind, at(0, day), at(hours, day), alloc(bench.scope, 1), booked_for=who, **kw)


def used(s: SchedulerSession, quota: QuotaOut, day: date = DAY) -> dict[str, float]:
    return {item.subject: float(item.used) for item in s.quotas.balances(quota.id, day=day).items}


def asked_first(log: list[str]) -> list[str]:
    """Whom the host was asked about, all of them, and all names of groups, before the first lock."""
    assert "lock" in log, log
    first = log.index("lock")
    assert set(log[first:]) == {"lock"}, log
    return whom(log[:first])


def whom(log: list[str]) -> list[str]:
    return [entry for entry in log if entry != "lock" and not entry.startswith("names of")]


Act = Callable[[SchedulerSession], object]


@dataclass
class Lab:
    """A quota per group with bookings of Ann and Cem, a loan of Ann's that's out, and a series of Ann's."""

    bench: Bench
    quota: QuotaOut
    prototype: QuotaOut
    acts: dict[str, tuple[Act, list[str]]]


@pytest.fixture
def lab(s: SchedulerSession, bench: Bench) -> Lab:
    loan = booking_type(s, bench.ws, "Loan", handover="staff")
    model = booking_type(s, bench.ws, "Model", kind="project", prototype=True)
    project = booking_type(s, bench.ws, "Project", kind="project")
    quota = group_quota(s, bench, "lab-a", booking_type_ids=[bench.use.id, loan.id], allowance=Decimal(100))
    prototype = group_quota(s, bench, "lab-a", booking_type_ids=[model.id], prototype=True, name="Model")
    mine = use(s, bench, "ann", 1)
    use(s, bench, "cem", 1, kind=bench.other)
    use(s, bench, "ann", 1, kind=project)
    out = use(s, bench, "ann", 4, day=-14, kind=loan)
    s.handover.check_out(out.id, at=at(0, -14))
    rule = "FREQ=DAILY;COUNT=2"
    dates = s.series.create(series_in(bench.use, at(2), at(3), alloc(bench.scope, 1), rule=rule, booked_for="ann"))
    # The scope is nobody's row, the laser Ben's: a booking moved there without a word of whom it's for stays Ann's,
    # and one made there is Ben's.
    s.resources.update(bench.laser.id, ResourcePatch(user_id="ben"))
    on_laser = BookingIn(
        booking_type_id=bench.use.id, start=at(5), end=at(6), resources=[alloc(bench.laser, 1)], override_rules=False
    )
    new: dict[str, Act] = {
        "create": lambda s: use(s, bench, "ann", 1, day=1),
        "create on someone's row": lambda s: s.bookings.create(on_laser),
        "create a series": lambda s: s.series.create(
            series_in(bench.use, at(6), at(7), alloc(bench.scope, 1), rule=rule, booked_for="ben")
        ),
        "update the times": lambda s: s.bookings.update(mine.id, BookingPatch(end=at(1.5))),
        "update whom it's for": lambda s: s.bookings.update(mine.id, BookingPatch(booked_for="ben")),
        "update the resources": lambda s: s.bookings.update(
            mine.id, BookingPatch(resources=[alloc(bench.scope, 1), alloc(bench.laser, 1)])
        ),
        "update a series' resources": lambda s: s.series.update(
            dates.id, SeriesPatch(resources=[alloc(bench.scope, 1), alloc(bench.laser, 1)])
        ),
        "update whom a series is for": lambda s: s.series.update(dates.id, SeriesPatch(booked_for="ben")),
        "move a series": lambda s: s.series.update(dates.id, SeriesPatch(end=at(4))),
        "return early": lambda s: s.handover.return_(out.id, at=at(1, -14), release=True),
        "create a quota": lambda s: group_quota(s, bench, "lab-b", name="Another"),
        "add a group": lambda s: s.quotas.update(quota.id, QuotaPatch(group_ids=["lab-a", "lab-b"])),
        "add a type": lambda s: s.quotas.update(
            quota.id, QuotaPatch(booking_type_ids=[bench.use.id, loan.id, bench.other.id])
        ),
        "copy a quota": lambda s: s.quotas.copy(prototype.id, QuotaCopyIn(booking_type_id=project.id)),
        "count again": lambda s: s.quotas.recompute(quota.id, QuotaRecomputeIn()),
    }
    ben = {"create on someone's row", "create a series", "update whom it's for", "update whom a series is for"}
    about = {name: ["ben"] if name in ben else ["cem"] if name == "add a type" else ["ann"] for name in new}
    return Lab(bench, quota, prototype, {name: (act, about[name]) for name, act in new.items()})


ACTS = [
    "create",
    "create on someone's row",
    "create a series",
    "update the times",
    "update whom it's for",
    "update the resources",
    "update a series' resources",
    "update whom a series is for",
    "move a series",
    "return early",
    "create a quota",
    "add a group",
    "add a type",
    "copy a quota",
    "count again",
]


# --- before the write -----------------------------------------------------------------------------------------------


@pytest.mark.parametrize("name", ACTS)
def test_the_host_is_asked_before_the_write_opens(
    s: SchedulerSession, lab: Lab, host: WatchedHost, locks: list[str], name: str
) -> None:
    act, about = lab.acts[name]
    locks.clear()
    act(s)
    assert asked_first(locks) == about  # each once, with nothing of the library's open


def test_every_act_is_tried(lab: Lab) -> None:
    assert list(lab.acts) == ACTS


@pytest.mark.parametrize("name", ACTS)
def test_inside_a_larger_write_the_host_is_asked_before_the_locks(
    s: SchedulerSession, lab: Lab, host: WatchedHost, locks: list[str], name: str
) -> None:
    """A plugin's write is open already: nothing is locked yet, at least."""
    act, about = lab.acts[name]
    locks.clear()
    with s.write():
        act(s)
    assert asked_first(locks) == [f"{who} inside" for who in about]


def test_a_larger_write_asks_about_each_person_once(s: SchedulerSession, bench: Bench, host: WatchedHost) -> None:
    quota = group_quota(s, bench, "lab-a")
    with s.write():
        use(s, bench, "ann", 1)
        use(s, bench, "ann", 1, day=1)
        use(s, bench, "ben", 1, day=2)
    assert host.asked == ["ann", "ben"]
    assert used(s, quota) == {"lab-a": 3}


def test_every_write_asks_again(s: SchedulerSession, bench: Bench, host: WatchedHost) -> None:
    quota = group_quota(s, bench, "lab-a")
    use(s, bench, "ann", 1)
    host.people["ann"] = ()
    use(s, bench, "ann", 1, day=1)
    assert used(s, quota) == {"lab-a": 1}


def test_the_groups_a_refusal_or_a_dry_run_names_are_looked_up_first_too(
    s: SchedulerSession, bench: Bench, locks: list[str]
) -> None:
    group_quota(s, bench, "lab-a", "lab-b", allowance=Decimal(2))
    full = use(s, bench, "ann", 2)
    longer = BookingPatch(end=at(3))
    refused: list[Act] = [
        lambda s: use(s, bench, "ann", 1),
        lambda s: use(s, bench, "alice", 1),  # her own: her groups come with the request
        lambda s: s.bookings.update(full.id, longer),
        lambda s: s.series.create(series_in(bench.use, at(5), at(6), alloc(bench.scope, 1), booked_for="ann")),
    ]
    for act in refused:
        locks.clear()
        with pytest.raises((RuleRejected, SeriesRejected)) as told:
            act(s)
        if isinstance(told.value, RuleRejected):
            assert told.value.issues[0].params["group_name"] == "Lab A"
        asked_first(locks)
        assert locks.count("names of lab-a lab-b") == 1
    locks.clear()
    shown = s.bookings.update(full.id, BookingPatch(description="Bring slides"), dry_run=True)
    assert [use.subject_name for use in shown.usage or []] == ["Lab A"]
    asked_first(locks)
    locks.clear()
    s.bookings.update(full.id, BookingPatch(description="Bring slides"))
    assert set(locks) == {"lock"}  # it shows and counts nothing


class Longer:
    """A plugin whose job makes a booking an hour longer."""

    OPEN_SCHEDULER_NAME = "longer"
    OPEN_SCHEDULER_REQUIRES = ">=0"

    @hookimpl
    def job_kinds(self) -> list[JobKind]:
        def run(running: Running) -> None:
            id = uuid.UUID(str(running.job.payload["booking_id"]))
            running.session.bookings.update(id, BookingPatch(end=at(2)))

        return [JobKind("longer.run", run)]


def test_a_plugins_job_asks_the_host_like_anyone(db: Database, host: WatchedHost) -> None:
    """A job has no hooks of its own: nobody decides what it may do. Whose groups are whose, the host still knows."""
    scheduler = Scheduler(db, host, plugins=[Longer()], load_entry_points=False)
    with scheduler.session("acme", host.user("alice")) as s:
        bench = make_bench(s)
        quota = group_quota(s, bench, "lab-a")
        booked = use(s, bench, "ann", 1)
        with s.write() as w:
            queue(w, "longer.run", {"booking_id": str(booked.id)})
        host.log.clear()
        scheduler.run_due_jobs()
        assert "ann" in host.log and "ann inside" not in host.log  # notices ask about people too
        assert used(s, quota) == {"lab-a": 2}


# --- people who come between ----------------------------------------------------------------------------------------


def test_only_who_came_since_is_asked_about_under_the_locks(
    db: Database, s: SchedulerSession, bench: Bench, host: WatchedHost, locks: list[str]
) -> None:
    use(s, bench, "ann", 1)
    colleague = Scheduler(db, GroupHost(), load_entry_points=False)

    def meanwhile() -> None:
        with colleague.session("acme", User(id="ben")) as other:
            use(other, bench, "cem", 2)

    locks.clear()
    host.then = meanwhile
    quota = group_quota(s, bench, "lab-a", "lab-b")
    assert whom(locks) == ["ann", "cem inside"]
    assert used(s, quota) == {"lab-a": 1, "lab-b": 2}


def test_a_booking_given_to_someone_else_meanwhile_counts_for_them(
    db: Database, s: SchedulerSession, bench: Bench, host: WatchedHost, locks: list[str]
) -> None:
    quota = group_quota(s, bench, "lab-a", "lab-b")
    mine = use(s, bench, "ann", 1)
    colleague = Scheduler(db, GroupHost(), load_entry_points=False)

    def meanwhile() -> None:
        with colleague.session("acme", User(id="ben")) as other:
            other.bookings.update(mine.id, BookingPatch(booked_for="cem"))

    locks.clear()
    host.then = meanwhile
    s.bookings.update(mine.id, BookingPatch(end=at(2)))
    assert whom(locks) == ["ann", "cem inside"]
    assert used(s, quota) == {"lab-a": 0, "lab-b": 2}


# --- a host that is down --------------------------------------------------------------------------------------------


def test_what_is_wrong_with_the_write_itself_is_said_first(s: SchedulerSession, lab: Lab, host: WatchedHost) -> None:
    bench, quota = lab.bench, lab.quota
    host.down = True
    gone = quota.id  # no booking's, no type's and no workspace's id
    with pytest.raises(NotFound):
        s.bookings.update(gone, BookingPatch(end=at(2)))
    with pytest.raises(NotFound):
        s.quotas.recompute(bench.use.id, QuotaRecomputeIn())
    with pytest.raises(ValidationFailed):
        group_quota(s, bench, "lab-b", booking_type_ids=[bench.use.id, gone])
    with pytest.raises(ValidationFailed):
        group_quota(s, bench, "lab-b", workspace_id=gone)
    with pytest.raises(ValidationFailed):
        s.quotas.update(quota.id, QuotaPatch(booking_type_ids=[bench.use.id, gone]))
    with pytest.raises(ServiceUnavailable):
        s.quotas.recompute(quota.id, QuotaRecomputeIn())


def test_someone_who_may_not_write_a_quota_makes_nobody_be_asked_about(db: Database) -> None:
    class Closed(GroupHost):
        def authorize(self, check: AuthCheck) -> bool:
            return check.action != "quota.write" or check.user.id != "dee"

    host = Closed()
    with signed_in(db, host) as as_:
        s, stranger = as_("alice"), as_("dee")
        bench = make_bench(s)
        quota = group_quota(s, bench, "lab-a")
        use(s, bench, "ann", 1)
        host.asked.clear()
        for attempt in (
            lambda: group_quota(stranger, bench, "lab-b"),
            lambda: stranger.quotas.update(quota.id, QuotaPatch(group_ids=["lab-b"])),
            lambda: stranger.quotas.recompute(quota.id, QuotaRecomputeIn()),
        ):
            with pytest.raises(Forbidden):
                attempt()
        assert host.asked == []

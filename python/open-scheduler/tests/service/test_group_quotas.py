"""Quotas per group (M8 spec §14.9): a booking counts in the balance of every group its person is in that the quota
covers, as those groups are when it's written, and is refused as soon as one of them is full. Whose groups can't be
looked up isn't let past the limit."""

from collections.abc import Iterator
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

import pytest
from sqlalchemy import select

from open_scheduler.errors import RuleRejected, SeriesRejected, ServiceUnavailable, Unsupported, ValidationFailed
from open_scheduler.hooks import AuthCheck, User
from open_scheduler.schemas import (
    BookingIn,
    BookingPatch,
    BookingWrite,
    CarryOverIn,
    CarryOverRunIn,
    QuotaAllowanceIn,
    QuotaGrantIn,
    QuotaOut,
    QuotaPatch,
    QuotaRecomputeIn,
    SeriesPatch,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database
from open_scheduler.storage.models import Event, QuotaAllowance, QuotaGrant, QuotaUsage

from .build import alloc, at, book, booking_type, problems
from .group_build import Bench, GroupHost, group_quota, make_bench, signed_in
from .series_build import series_in

DAY = date(2026, 12, 14)  # a Monday, the day of `at()`


@pytest.fixture
def host() -> GroupHost:
    return GroupHost()


@pytest.fixture
def s(db: Database, host: GroupHost) -> Iterator[SchedulerSession]:
    """Alice, in both labs, who may do everything."""
    with signed_in(db, host) as as_:
        yield as_("alice")


@pytest.fixture
def bench(s: SchedulerSession) -> Bench:
    return make_bench(s)


def use(s: SchedulerSession, bench: Bench, who: str | None, hours: float, *, day: int = 0, **kw: Any) -> BookingWrite:
    """An hour of the scope per hour of `hours` from midnight."""
    kind = kw.pop("kind", bench.use)
    return book(s, kind, at(0, day), at(hours, day), alloc(bench.scope, 1), booked_for=who, **kw)


def used(s: SchedulerSession, quota: QuotaOut, day: date = DAY) -> dict[str, float]:
    return {item.subject: float(item.used) for item in s.quotas.balances(quota.id, day=day).items}


# --- what counts, and what is refused -------------------------------------------------------------------------------


def test_a_booking_counts_whole_in_every_covered_group_of_its_person(s: SchedulerSession, bench: Bench) -> None:
    quota = group_quota(s, bench, "lab-a", "lab-b")
    use(s, bench, "ben", 3)  # in both
    use(s, bench, "cem", 2)  # in lab-b, and in staff, which the quota doesn't cover
    use(s, bench, "dee", 9)  # in none
    use(s, bench, "zoe", 9)  # unknown to the host: in none
    use(s, bench, None, 9)  # for nobody
    assert used(s, quota) == {"lab-a": 3, "lab-b": 5}
    [a, b] = s.quotas.balances(quota.id, day=DAY).items
    assert (a.subject_name, a.remaining, b.subject_name, b.remaining) == ("Lab A", 7, "Lab B", 5)


def test_one_full_group_refuses_and_the_refusal_names_it(s: SchedulerSession, bench: Bench) -> None:
    quota = group_quota(s, bench, "lab-a", "lab-b")
    use(s, bench, "ann", 9)
    use(s, bench, "cem", 2)
    with pytest.raises(RuleRejected) as refused:
        use(s, bench, "ben", 2, day=1)  # lab-b has eight hours left, lab-a one
    assert problems(refused.value) == [
        (
            "quota.exceeded",
            (),
            {
                "quota_id": str(quota.id),
                "name": "Instrument hours",
                "subject": "lab-a",
                "unit": "hours",
                "period_start": "2026-12-14",
                "period_end": "2026-12-20",
                "available": 10,
                "used": 11,
                "group_id": "lab-a",
                "group_name": "Lab A",
            },
        )
    ]
    assert used(s, quota) == {"lab-a": 9, "lab-b": 2}  # nothing of it is kept
    use(s, bench, "cem", 8, day=1)
    with pytest.raises(RuleRejected) as both:
        use(s, bench, "ben", 2, day=2)
    assert [params["group_name"] for _, _, params in problems(both.value)] == ["Lab A", "Lab B"]


def test_a_quota_per_group_and_one_per_person_each_refuse_for_themselves(s: SchedulerSession, bench: Bench) -> None:
    group_quota(s, bench, "lab-a", name="Hours of the lab")
    group_quota(s, bench, per="user", name="Hours of a person", allowance=Decimal(6))
    use(s, bench, "ann", 4)

    def refusals(who: str, hours: float) -> list[str]:
        with pytest.raises(RuleRejected) as refused:
            use(s, bench, who, hours, day=1)
        return sorted(str(params["name"]) for _, _, params in problems(refused.value))

    assert refusals("ann", 3) == ["Hours of a person"]  # seven of her six, seven of the lab's ten
    use(s, bench, "ben", 5)
    assert refusals("ann", 2) == ["Hours of the lab"]  # six of her six, eleven of ten
    assert refusals("ann", 3) == ["Hours of a person", "Hours of the lab"]  # both are full, both are said


def test_a_quota_that_warns_saves_the_booking_and_names_the_group(s: SchedulerSession, bench: Bench) -> None:
    group_quota(s, bench, "lab-a", on_exceed="warn")
    [warning] = use(s, bench, "ann", 12).warnings
    assert (warning.code, warning.params["group_name"]) == ("quota.exceeded", "Lab A")


def test_a_dry_run_says_what_each_group_has_left(s: SchedulerSession, bench: Bench) -> None:
    quota = group_quota(s, bench, "lab-a", "lab-b")
    use(s, bench, "ann", 4)
    use(s, bench, "cem", 1)
    resources = [alloc(bench.scope, 1)]
    data = BookingIn(booking_type_id=bench.use.id, start=at(0), end=at(2), resources=resources, booked_for="ben")
    tried = s.bookings.create(data, dry_run=True)
    assert tried.usage is not None
    assert [(line.subject_name, line.amount, line.remaining) for line in tried.usage] == [
        ("Lab A", 2, 4),
        ("Lab B", 2, 7),
    ]
    assert used(s, quota) == {"lab-a": 4, "lab-b": 1}


def test_a_group_the_host_cant_name_goes_by_its_id(s: SchedulerSession, bench: Bench, host: GroupHost) -> None:
    host.people["ann"] = ("night-shift",)
    quota = group_quota(s, bench, "night-shift", allowance=Decimal(1))
    assert [b.subject_name for b in s.quotas.balances(quota.id, day=DAY).items] == ["night-shift"]
    with pytest.raises(RuleRejected) as refused:
        use(s, bench, "ann", 2)
    assert problems(refused.value)[0][2]["group_name"] == "night-shift"


# --- a request, an approval, a series -------------------------------------------------------------------------------


def test_a_request_counts_from_the_start_and_declining_or_cancelling_frees_every_group(
    s: SchedulerSession, bench: Bench
) -> None:
    kind = booking_type(s, bench.ws, "Asked for", approval="required")
    quota = group_quota(s, bench, "lab-a", "lab-b", booking_type_ids=[kind.id])
    asked = use(s, bench, "ben", 4, kind=kind)
    assert (asked.status, used(s, quota)) == ("requested", {"lab-a": 4, "lab-b": 4})
    declined = use(s, bench, "ben", 5, kind=kind)
    s.bookings.decline(declined.id)
    assert used(s, quota) == {"lab-a": 4, "lab-b": 4}
    s.bookings.approve(asked.id)
    assert used(s, quota) == {"lab-a": 4, "lab-b": 4}
    s.bookings.cancel(asked.id)
    assert used(s, quota) == {"lab-a": 0, "lab-b": 0}
    s.bookings.delete(use(s, bench, "ben", 1, kind=kind).id)
    assert used(s, quota) == {"lab-a": 0, "lab-b": 0}


def test_each_date_of_a_series_counts_for_the_next(s: SchedulerSession, bench: Bench, host: GroupHost) -> None:
    quota = group_quota(s, bench, "lab-a", "lab-b")
    use(s, bench, "ann", 5)
    data = series_in(
        bench.use, at(0), at(2), alloc(bench.scope, 1), rule="FREQ=DAILY;COUNT=5", booked_for="ben", on_conflict="skip"
    )
    host.asked.clear()
    made = s.series.create(data)
    assert (len(made.bookings), len(made.skipped)) == (2, 3)  # five hours were taken: two and two fit
    assert [skipped.problem.errors[0].params["group_name"] for skipped in made.skipped if skipped.problem.errors] == [
        "Lab A"
    ] * 3
    assert used(s, quota) == {"lab-a": 9, "lab-b": 4}
    assert host.asked == ["ben"]  # once, for all five dates
    with pytest.raises(SeriesRejected):
        s.series.create(data.model_copy(update={"on_conflict": "fail"}))


def test_a_series_moved_to_someone_else_moves_groups(s: SchedulerSession, bench: Bench) -> None:
    quota = group_quota(s, bench, "lab-a", "lab-b")
    rule = "FREQ=DAILY;COUNT=2"
    made = s.series.create(series_in(bench.use, at(0), at(2), alloc(bench.scope, 1), rule=rule, booked_for="ann"))
    assert used(s, quota) == {"lab-a": 4, "lab-b": 0}
    s.series.update(made.id, SeriesPatch(booked_for="cem"))
    assert used(s, quota) == {"lab-a": 0, "lab-b": 4}


# --- people and groups change ---------------------------------------------------------------------------------------


def test_a_booking_keeps_the_groups_of_the_day_it_was_written(
    s: SchedulerSession, bench: Bench, host: GroupHost
) -> None:
    quota = group_quota(s, bench, "lab-a", "lab-b")
    booked = use(s, bench, "ann", 3)
    host.people["ann"] = ("lab-b",)
    assert used(s, quota) == {"lab-a": 3, "lab-b": 0}  # leaving frees nothing by itself
    s.bookings.update(booked.id, BookingPatch(description="Bring slides"))
    assert used(s, quota) == {"lab-a": 3, "lab-b": 0}  # what it uses didn't change
    s.bookings.update(booked.id, BookingPatch(end=at(4)))
    assert used(s, quota) == {"lab-a": 0, "lab-b": 4}  # written again, with the groups of now


def test_a_booking_given_to_someone_else_moves_groups(s: SchedulerSession, bench: Bench) -> None:
    quota = group_quota(s, bench, "lab-a", "lab-b")
    booked = use(s, bench, "ann", 3)
    s.bookings.update(booked.id, BookingPatch(booked_for="cem"))
    assert used(s, quota) == {"lab-a": 0, "lab-b": 3}
    s.bookings.update(booked.id, BookingPatch(booked_for=None))
    assert used(s, quota) == {"lab-a": 0, "lab-b": 0}


def test_shortening_a_booking_after_moving_into_a_full_group_is_refused(
    s: SchedulerSession, bench: Bench, host: GroupHost
) -> None:
    """An awkward side of the rule, on purpose: what the booking uses is counted with today's groups."""
    group_quota(s, bench, "lab-a", "lab-b")
    booked = use(s, bench, "ann", 3)
    use(s, bench, "cem", 10)
    host.people["ann"] = ("lab-b",)
    with pytest.raises(RuleRejected):
        s.bookings.update(booked.id, BookingPatch(end=at(1)))


def test_returning_early_gives_the_hours_back_to_every_group(
    s: SchedulerSession, bench: Bench, host: GroupHost
) -> None:
    kind = booking_type(s, bench.ws, "Loan", handover="staff")
    quota = group_quota(s, bench, "lab-a", "lab-b", booking_type_ids=[kind.id])
    first, second = (use(s, bench, "ben", 4, day=-14, kind=kind) for _ in range(2))
    for loan in (first, second):
        s.handover.check_out(loan.id, at=at(0, -14))
    week = DAY - timedelta(days=14)
    assert used(s, quota, week) == {"lab-a": 8, "lab-b": 8}
    s.handover.return_(first.id, at=at(1, -14), release=True)
    assert used(s, quota, week) == {"lab-a": 5, "lab-b": 5}
    # A return that frees nothing asks nobody; one that does is to be tried again, and nothing is written.
    host.down = True
    with pytest.raises(ServiceUnavailable):
        s.handover.return_(second.id, at=at(1, -14), release=True)
    assert s.bookings.get(second.id).returned_at is None
    assert used(s, quota, week) == {"lab-a": 5, "lab-b": 5}
    s.handover.return_(second.id, at=at(1, -14))
    assert used(s, quota, week) == {"lab-a": 5, "lab-b": 5}


def test_counting_again_takes_todays_members(s: SchedulerSession, bench: Bench, host: GroupHost) -> None:
    quota = group_quota(s, bench, "lab-a", "lab-b")
    use(s, bench, "ann", 3)
    use(s, bench, "ann", 2, day=7)
    host.people["ann"] = ("lab-b",)
    s.quotas.recompute(quota.id, QuotaRecomputeIn.model_validate({"from": "2026-12-21"}))
    later = date(2026, 12, 21)
    assert (used(s, quota), used(s, quota, later)) == ({"lab-a": 3, "lab-b": 0}, {"lab-a": 0, "lab-b": 2})
    s.quotas.recompute(quota.id, QuotaRecomputeIn(subject="lab-b"))
    assert used(s, quota) == {"lab-a": 3, "lab-b": 3}  # only that group's
    s.quotas.recompute(quota.id, QuotaRecomputeIn())
    assert used(s, quota) == {"lab-a": 0, "lab-b": 3}


def test_a_new_quota_counts_the_bookings_there_are(s: SchedulerSession, bench: Bench, host: GroupHost) -> None:
    for day in range(3):
        use(s, bench, "ann", 2, day=day)
    use(s, bench, "cem", 1)
    host.asked.clear()
    quota = group_quota(s, bench, "lab-a", "lab-b")
    assert used(s, quota) == {"lab-a": 6, "lab-b": 1}
    assert sorted(host.asked) == ["ann", "cem"]  # each once


def test_a_group_and_a_type_added_at_once_count_the_type_from_its_day_on(s: SchedulerSession, bench: Bench) -> None:
    """`counts_from` holds for the type in every group's balance, the new group's too; the types the quota had count
    in it from the beginning."""
    quota = group_quota(s, bench, "lab-a")
    use(s, bench, "ben", 1, day=-7)
    use(s, bench, "ben", 2, day=-7, kind=bench.other)
    use(s, bench, "ben", 4, kind=bench.other)
    both = QuotaPatch(booking_type_ids=[bench.use.id, bench.other.id], group_ids=["lab-a", "lab-b"])
    s.quotas.update(quota.id, both, counts_from=DAY)
    assert used(s, quota) == {"lab-a": 4, "lab-b": 4}
    assert used(s, quota, DAY - timedelta(days=7)) == {"lab-a": 1, "lab-b": 1}


def test_a_group_added_later_counts_each_type_on_its_days(s: SchedulerSession, bench: Bench) -> None:
    """A type that joined or left as of a day does so for every group, also for one that comes after it."""
    before = DAY - timedelta(days=7)
    quota = group_quota(s, bench, "lab-a", booking_type_ids=[bench.use.id])
    use(s, bench, "ben", 1, day=-7)
    use(s, bench, "ben", 2, day=-7, kind=bench.other)
    use(s, bench, "ben", 3)
    use(s, bench, "ben", 4, kind=bench.other)
    s.quotas.update(quota.id, QuotaPatch(booking_type_ids=[bench.other.id]), counts_from=DAY)
    s.quotas.update(quota.id, QuotaPatch(group_ids=["lab-a", "lab-b"]))
    assert (used(s, quota, before), used(s, quota)) == ({"lab-a": 1, "lab-b": 1}, {"lab-a": 4, "lab-b": 4})
    back = QuotaPatch(booking_type_ids=[bench.use.id, bench.other.id], group_ids=["lab-b", "staff", "lab-a"])
    use(s, bench, "cem", 5, day=-7)
    use(s, bench, "cem", 1)
    s.quotas.update(quota.id, back, counts_from=DAY + timedelta(days=1))
    assert used(s, quota, before) == {"lab-a": 1, "lab-b": 6, "staff": 5}
    assert used(s, quota) == {"lab-a": 4, "lab-b": 4, "staff": 0}


def test_nobody_is_asked_about_a_booking_beside_the_days_its_type_counts(
    s: SchedulerSession, bench: Bench, host: GroupHost
) -> None:
    """The host being down doesn't refuse a booking that no quota counts."""
    quota = group_quota(s, bench, "lab-a", booking_type_ids=[bench.use.id, bench.other.id])
    s.quotas.update(quota.id, QuotaPatch(booking_type_ids=[bench.use.id]), counts_from=DAY)
    host.down = True
    use(s, bench, "ben", 2, day=3, kind=bench.other)
    with pytest.raises(ServiceUnavailable):
        use(s, bench, "ben", 2, day=-3, kind=bench.other)
    host.down = False
    use(s, bench, "ben", 2, day=-3, kind=bench.other)
    assert used(s, quota, DAY - timedelta(days=3)) == {"lab-a": 2}


def test_a_group_added_is_counted_and_one_taken_out_drops_its_usage_and_keeps_its_grants(
    s: SchedulerSession, bench: Bench
) -> None:
    quota = group_quota(s, bench, "lab-a")
    use(s, bench, "ben", 3)
    grant = s.quota_grants.create(quota.id, QuotaGrantIn(subject="lab-a", amount=Decimal(5), valid_from=DAY))
    changed = s.quotas.update(quota.id, QuotaPatch(group_ids=["lab-b", "staff", "lab-b"]))
    assert changed.group_ids == ["lab-b", "staff"]  # each once
    assert used(s, quota) == {"lab-b": 3, "staff": 0}
    assert s.quota_grants.list(quota.id).items == [grant]
    s.quotas.update(quota.id, QuotaPatch(group_ids=["lab-a", "lab-b"]))
    [back, _] = s.quotas.balances(quota.id, day=DAY).items
    assert (back.subject, back.used, back.granted, back.remaining) == ("lab-a", 3, 5, 12)


def test_a_type_and_a_group_added_together_are_both_counted(s: SchedulerSession, bench: Bench) -> None:
    quota = group_quota(s, bench, "lab-a")
    use(s, bench, "ben", 3)
    use(s, bench, "ben", 2, kind=bench.other)
    both = QuotaPatch(booking_type_ids=[bench.use.id, bench.other.id], group_ids=["lab-a", "lab-b"])
    s.quotas.update(quota.id, both)
    assert used(s, quota) == {"lab-a": 5, "lab-b": 5}


def test_a_deleted_group_leaves_every_quota(s: SchedulerSession, bench: Bench, db: Database, host: GroupHost) -> None:
    quota = group_quota(s, bench, "lab-a", "lab-b")
    once = group_quota(s, bench, "lab-a", name="Once")
    s.quotas.update(once.id, QuotaPatch(group_ids=["staff"]))
    alone = group_quota(s, bench, "lab-a", name="Alone")
    use(s, bench, "ben", 3)
    for id in (quota.id, alone.id):
        s.quota_grants.create(id, QuotaGrantIn(subject="lab-a", amount=Decimal(5), valid_from=DAY))
        s.quota_allowances.create(id, QuotaAllowanceIn(subject="lab-a", amount=Decimal(5), valid_from=DAY))
    assert Scheduler(db, host, load_entry_points=False).purge_group("acme", "lab-a") == 0  # no resource named it
    kept = {q.name: q.group_ids for q in s.quotas.list(bench.ws.id).items}
    assert kept == {"Instrument hours": ["lab-b"], "Once": ["staff"], "Alone": []}
    with db.session("acme") as raw:
        for model in (QuotaUsage, QuotaGrant, QuotaAllowance):
            assert raw.scalars(select(model.quota_id).where(model.subject == "lab-a")).all() == []
        last = raw.scalars(select(Event).order_by(Event.seq.desc()).limit(2)).all()
        assert {(event.type, event.subject_id) for event in last} == {
            ("quota.updated", quota.id),
            ("quota.updated", alone.id),
        }


def test_a_quota_left_without_groups_limits_nobody_and_stays_readable(
    s: SchedulerSession, bench: Bench, db: Database, host: GroupHost
) -> None:
    quota = group_quota(s, bench, "lab-a", allowance=Decimal(1))
    scheduler = Scheduler(db, host, load_entry_points=False)
    scheduler.purge_group("acme", "lab-a")
    assert s.quotas.get(quota.id).group_ids == []
    assert s.quotas.balances(quota.id, day=DAY).items == []
    host.down = True
    use(s, bench, "ann", 9)  # and it asks nobody
    host.down = False
    assert s.quotas.update(quota.id, QuotaPatch(name="Renamed")).name == "Renamed"  # what names no groups still works
    with pytest.raises(ValidationFailed):
        s.quotas.update(quota.id, QuotaPatch(group_ids=[]))
    s.quotas.update(quota.id, QuotaPatch(group_ids=["lab-b"]))
    with pytest.raises(RuleRejected):
        use(s, bench, "cem", 2)


# --- allowances, grants and carry-over ------------------------------------------------------------------------------


def test_a_group_has_its_own_allowance_grants_and_deductions(s: SchedulerSession, bench: Bench) -> None:
    quota = group_quota(s, bench, "lab-a", "lab-b")
    s.quota_allowances.create(quota.id, QuotaAllowanceIn(subject="lab-b", amount=Decimal(4), valid_from=DAY))
    s.quota_grants.create(quota.id, QuotaGrantIn(subject="lab-b", amount=Decimal(2), valid_from=DAY))
    s.quota_grants.create(quota.id, QuotaGrantIn(subject="lab-a", amount=Decimal(-3), valid_from=DAY))
    left = {b.subject: b.remaining for b in s.quotas.balances(quota.id, day=DAY).items}
    assert left == {"lab-a": 7, "lab-b": 6}
    use(s, bench, "ben", 6)
    with pytest.raises(RuleRejected) as refused:
        use(s, bench, "ben", 1, day=1)
    assert [params["group_id"] for _, _, params in problems(refused.value)] == ["lab-b"]


def test_a_groups_rest_is_carried_over_but_not_of_one_taken_out(s: SchedulerSession, bench: Bench) -> None:
    quota = group_quota(s, bench, "lab-a", "lab-b", carry_over=CarryOverIn(max=Decimal(5)))
    use(s, bench, "ben", 8, day=-21)  # Monday, November 23: a week that's over
    run = CarryOverRunIn(period=date(2026, 11, 23), force=True)
    assert s.quotas.carry_over(quota.id, run).created == 2
    carried = {g.subject: g.amount for g in s.quota_grants.list(quota.id).items}
    assert carried == {"lab-a": 2, "lab-b": 2}
    s.quotas.update(quota.id, QuotaPatch(group_ids=["lab-a"]))
    assert s.quotas.carry_over(quota.id, run).updated == 0  # lab-b's usage is gone: it isn't "all left over"
    assert {g.subject: g.amount for g in s.quota_grants.list(quota.id).items} == carried


# --- the lookup -----------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("answer", ["down", "another", "nonsense"])
def test_groups_that_cant_be_looked_up_refuse_the_write_to_be_tried_again(
    s: SchedulerSession, bench: Bench, host: GroupHost, answer: str
) -> None:
    quota = group_quota(s, bench, "lab-a")
    booked = use(s, bench, "ann", 1)
    host.down = answer == "down"
    host.answer = {"down": None, "another": User(id="ben"), "nonsense": {"groups": ["lab-a"]}}[answer]
    attempts = [
        lambda: use(s, bench, "ann", 1, day=1),
        lambda: s.bookings.update(booked.id, BookingPatch(end=at(2))),
        lambda: s.quotas.recompute(quota.id, QuotaRecomputeIn()),
        lambda: s.quotas.update(quota.id, QuotaPatch(group_ids=["lab-a", "lab-b"])),
        lambda: group_quota(s, bench, "lab-b"),
        lambda: s.series.create(series_in(bench.use, at(0, 2), at(1, 2), alloc(bench.scope, 1), booked_for="ann")),
    ]
    for attempt in attempts:
        with pytest.raises(ServiceUnavailable) as failed:
            attempt()
        assert (failed.value.status, failed.value.code) == (503, "quota.groups_unavailable")
        assert "ann" not in failed.value.detail and not failed.value.params
    host.down, host.answer = False, None
    assert used(s, quota) == {"lab-a": 1}  # nothing of them is kept


def test_a_failing_lookup_stops_only_what_needs_it(s: SchedulerSession, bench: Bench, host: GroupHost) -> None:
    quota = group_quota(s, bench, "lab-a")
    group_quota(s, bench, per="user", name="Per person")
    booked = use(s, bench, "ann", 1)
    host.down = True
    host.asked.clear()
    use(s, bench, "ann", 1, kind=bench.other)  # another type
    use(s, bench, "alice", 1)  # the caller: her groups come with the request
    use(s, bench, None, 1)  # for nobody
    s.bookings.update(booked.id, BookingPatch(description="Bring slides"))  # nothing it counts by
    s.bookings.update(booked.id, BookingPatch(booking_type_id=bench.other.id))  # to a type it doesn't count
    s.bookings.cancel(booked.id)
    s.quotas.update(quota.id, QuotaPatch(allowance=Decimal(20)))
    assert s.quotas.balances(quota.id, day=DAY).items[0].used == 1  # Alice's hour
    assert host.asked == []


class NoLookup:
    """A host that can't look anyone up."""

    def get_tenant_id(self, request: Any) -> str:
        return "acme"

    def get_current_user(self, request: Any) -> User | None:
        return None

    def authorize(self, check: AuthCheck) -> bool:
        return True


def test_a_host_without_get_user_cant_have_quotas_per_group(s: SchedulerSession, bench: Bench, db: Database) -> None:
    quota = group_quota(s, bench, "lab-a")
    for hooks in (NoLookup(), None):  # without hooks nobody's groups are known either
        scheduler = Scheduler(db, hooks, load_entry_points=False)
        with scheduler.session("acme", User(id="alice", groups=("lab-a",))) as other:
            attempts = [
                lambda other=other: group_quota(other, bench, "lab-b"),
                lambda other=other: other.quotas.update(quota.id, QuotaPatch(group_ids=["lab-b"])),
                lambda other=other: use(other, bench, "ann", 1),  # not past the limit without a word
            ]
            for attempt in attempts:
                with pytest.raises(Unsupported) as refused:
                    attempt()
                assert (refused.value.status, refused.value.code) == (501, "quota.groups_unsupported")
            use(other, bench, "alice", 1)
            use(other, bench, "ann", 1, kind=bench.other)
    assert used(s, quota) == {"lab-a": 2}


# --- what a quota's settings take -----------------------------------------------------------------------------------


def test_a_quota_per_group_names_groups_and_no_other_does(s: SchedulerSession, bench: Bench) -> None:
    def reasons(attempt: Any) -> list[tuple[tuple[str | int, ...], object]]:
        with pytest.raises(ValidationFailed) as refused:
            attempt()
        return [(path, params.get("reason")) for _, path, params in problems(refused.value)]

    assert reasons(lambda: group_quota(s, bench)) == [(("group_ids",), "groups_required")]
    only = [(("group_ids",), "groups_only_per_group")]
    assert reasons(lambda: group_quota(s, bench, "lab-a", per="user")) == only
    quota, person = group_quota(s, bench, "lab-a"), group_quota(s, bench, per="user")
    assert reasons(lambda: s.quotas.update(quota.id, QuotaPatch(group_ids=[]))) == [(("group_ids",), "groups_required")]
    assert reasons(lambda: s.quotas.update(person.id, QuotaPatch(group_ids=["lab-a"]))) == only
    assert reasons(lambda: s.quotas.update(quota.id, QuotaPatch(per="user"))) == [(("per",), "fixed")]
    grant = QuotaGrantIn(subject="lab-b", amount=Decimal(1), valid_from=DAY)
    assert reasons(lambda: s.quota_grants.create(quota.id, grant)) == [(("subject",), "group_not_covered")]
    assert reasons(lambda: s.quotas.balances(quota.id, subjects=["lab-b"])) == [(("subject", 0), "group_not_covered")]
    assert s.quotas.update(person.id, QuotaPatch(group_ids=[])).group_ids == []


def test_a_template_of_the_workspace_leaves_quotas_per_group_out(s: SchedulerSession, bench: Bench) -> None:
    """Their groups are this organization's: elsewhere they'd be nobody's, or someone else's."""
    group_quota(s, bench, "lab-a", name="Hours of a lab")
    group_quota(s, bench, per="user", name="Hours of a person")
    document = s.templates.export(bench.ws.id)
    assert [quota["name"] for quota in document["quotas"]] == ["Hours of a person"]
    assert "lab-a" not in str(document) and "group_ids" not in str(document)

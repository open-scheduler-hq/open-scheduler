"""A series' occurrences are checked against a ledger of the quota usage, read once for the write (`QuotaLedger`), with
the results of checking each one against the database (M2 spec §6.4, §7.3). Over random quotas (units, subjects,
periods, allowances, grants and deductions), stored usage, blocked periods, series, and changes of their resources,
user and times:

- each check the ledger answers equals what `quota_checks` reads from the database at that moment, and the quota
  check answers on it what the check over every date answers; so do the calendars and blocked periods the
  occurrences share (`SeriesReads`);
- the same writes checked occurrence by occurrence (each reading the database, and the check over every date) save the
  same occurrences, with the same warnings and problems, and leave the same usage rows.

Each example works in two tenants of its own on the test's database."""

import itertools
import json
import re
import uuid
from collections.abc import Callable, Collection
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st
from sqlalchemy import select

from open_scheduler.engine import Blocks, OnConflict
from open_scheduler.engine.calendars import Calendar
from open_scheduler.engine.quotas import QuotaCheck, QuotaViolation, check_quota
from open_scheduler.engine.rules import BlockedPeriodSpec
from open_scheduler.errors import SchedulerError, SeriesRejected
from open_scheduler.hooks import User
from open_scheduler.plugins import builtin_quotas
from open_scheduler.schemas import BlockedPeriodIn, QuotaGrantIn, QuotaIn, SeriesPatch, SeriesWrite
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.service.blocked_periods import covering_periods
from open_scheduler.service.booking_steps import SeriesReads
from open_scheduler.service.calendars import resolved_calendars
from open_scheduler.service.quota_usage import QuotaLedger, Usage, quota_checks
from open_scheduler.storage import Database
from open_scheduler.storage.models import Quota, QuotaUsage

from ..engine.test_quota_check_reach import reference_check
from .build import OFFICE, alloc, book, booking_type, calendar, place, resource, workspace
from .series_build import repeat

BERLIN = ZoneInfo("Europe/Berlin")
MONDAY = date(2027, 1, 4)
TENANTS = itertools.count()
NAMES = ("Ann", "Ben", "Cid")
# As imported: the test replaces them with shadows, once for each example.
LEDGER_CHECKS, SHARED_BLOCKED, SHARED_CALENDARS = QuotaLedger.checks, SeriesReads.blocked, SeriesReads.calendars
UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")


def at(days: int, hours: int = 0) -> datetime:
    """Berlin wall-clock time `days` after Monday 2027-01-04, plus `hours`, as UTC."""
    local = datetime.combine(MONDAY + timedelta(days=days), datetime.min.time(), tzinfo=BERLIN)
    return (local + timedelta(hours=hours)).astimezone(UTC)


# --- the scenarios --------------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class QuotaPlan:
    unit: str
    per: str
    period: str
    allowance: Decimal | None
    on_exceed: str
    year_start_month: int


@dataclass(frozen=True)
class GrantPlan:
    quota: int
    subject: int  # a row's index, or the user (per user), or the workspace's one
    amount: int  # negative: a deduction
    first: int  # days after MONDAY
    length: int | None  # days; None: no end


@dataclass(frozen=True)
class Scenario:
    calendars: bool
    quotas: list[QuotaPlan]
    grants: list[GrantPlan]
    history: list[tuple[int, int, int]]  # row, first day, days
    start: int  # days after MONDAY
    hours: int  # each occurrence's length
    rule: str
    rows: list[int]
    changes: list[tuple[str, Any]] = field(default_factory=list[tuple[str, Any]])
    blocked: list[tuple[int, int, int | None, str]] = field(default_factory=list[tuple[int, int, int | None, str]])


@st.composite
def quota_plans(draw: st.DrawFn) -> QuotaPlan:
    unit = draw(st.sampled_from(["days", "hours", "working_hours", "bookings"]))
    scale = 8 if "hours" in unit else 1  # so some fit and some don't
    return QuotaPlan(
        unit=unit,
        per=draw(st.sampled_from(["resource", "user", "workspace"])),
        period=draw(st.sampled_from(["year", "quarter", "month", "week", "day", "none"])),
        allowance=draw(st.none() | st.integers(0, 24).map(lambda n: Decimal(n * scale))),
        on_exceed=draw(st.sampled_from(["reject", "warn", "warn"])),
        year_start_month=draw(st.sampled_from([1, 4])),
    )


grant_plans = st.builds(
    GrantPlan,
    quota=st.integers(0, 1),
    subject=st.integers(0, 2),
    amount=st.integers(-3, 6),
    first=st.integers(-30, 420),
    length=st.none() | st.integers(0, 200),
)
rows = st.lists(st.integers(0, 2), min_size=1, max_size=2, unique=True)
changes = st.lists(
    st.one_of(
        st.tuples(st.just("resources"), rows),
        st.tuples(st.just("booked_for"), st.sampled_from(["alice", "bob"])),
        st.tuples(st.just("move"), st.integers(-2, 9)),
    ),
    max_size=2,
)


@st.composite
def scenarios(draw: st.DrawFn) -> Scenario:
    freq = draw(st.sampled_from(["DAILY", "WEEKLY"]))
    rule = f"FREQ={freq};INTERVAL={draw(st.integers(1, 3))};COUNT={draw(st.integers(2, 9))}"
    return Scenario(
        calendars=draw(st.booleans()),
        quotas=draw(st.lists(quota_plans(), min_size=1, max_size=2)),
        grants=draw(st.lists(grant_plans, max_size=3)),
        history=draw(st.lists(st.tuples(st.integers(0, 2), st.integers(-10, 400), st.integers(1, 9)), max_size=4)),
        start=draw(st.sampled_from([0, 3, 85, 175, 355, 360])),  # near the ends of months, quarters and years too
        hours=draw(st.sampled_from([4, 8, 24, 48, 72])),
        rule=rule,
        rows=draw(rows),
        changes=draw(changes),
        blocked=draw(  # first day, days, a row's node or the whole tree, on violation
            st.lists(
                st.tuples(
                    st.integers(-5, 380), st.integers(1, 30), st.none() | st.integers(0, 2), st.sampled_from(["warn"])
                ),
                max_size=2,
            )
        ),
    )


# --- one run --------------------------------------------------------------------------------------------------------


@dataclass
class Shadow:
    """`old`: check occurrence by occurrence, as before the ledger; else check with it, comparing each check."""

    old: bool = False
    compared: int = 0


def run(s: SchedulerSession, plan: Scenario) -> list[Any]:
    """Build the scenario in the session's tenant and make its writes; what they answered, and the usage rows."""
    ws = workspace(s, "Team", time_zone="Europe/Berlin")
    office = calendar(s, "Office", weeks=[OFFICE]) if plan.calendars else None
    labels: dict[str, str] = {}
    made = []
    nodes = []
    for name in NAMES:
        row = resource(s, name, capacity=100, calendar_id=office.id if office else None)
        nodes.append(place(s, ws, row))
        labels[str(row.id)] = name
        made.append(row)
    for index, (first, days, node, violation) in enumerate(plan.blocked):
        period = BlockedPeriodIn(
            workspace_id=ws.id,
            name=f"Closed {index}",
            start=at(first),
            end=at(first + days),
            node_ids=[] if node is None else [nodes[node].id],
            on_violation=violation,  # pyright: ignore[reportArgumentType]
        )
        labels[str(s.blocked_periods.create(period).id)] = f"blocked {index}"
    vacation = booking_type(s, ws, "Vacation", blocks=Blocks.EVERYWHERE, on_conflict=OnConflict.WARN)
    quotas = []
    for index, quota in enumerate(plan.quotas):
        data = {
            "workspace_id": ws.id,
            "name": f"Quota {index}",
            "booking_type_ids": [vacation.id],
            "unit": quota.unit,
            "per": quota.per,
            "period": quota.period,
            "allowance": quota.allowance,
            "on_exceed": quota.on_exceed,
            "year_start_month": quota.year_start_month,
        }
        if quota.period in ("day", "week", "none"):
            data.pop("year_start_month")
        quotas.append(s.quotas.create(QuotaIn.model_validate(data)))
        labels[str(quotas[-1].id)] = f"quota {index}"
    answers: list[Any] = []
    for grant in plan.grants:
        if grant.quota >= len(quotas):
            continue
        quota = quotas[grant.quota]
        subject = {"resource": str(made[grant.subject].id), "user": ("alice", "bob", "cid")[grant.subject]}.get(
            quota.per, ""
        )
        until = None if grant.length is None else MONDAY + timedelta(days=grant.first + grant.length)
        data = QuotaGrantIn(
            subject=subject,
            amount=Decimal(grant.amount or 1),
            valid_from=MONDAY + timedelta(days=grant.first),
            valid_until=until,
        )
        answers.append(kind_of(attempt(s.quota_grants.create, quota.id, data)))
    for row, first, days in plan.history:
        answers.append(kind_of(attempt(book, s, vacation, at(first), at(first + days), alloc(made[row], 1))))
    allocations = [alloc(made[row], 1) for row in plan.rows]
    first_write = attempt(
        repeat,
        s,
        vacation,
        at(plan.start),
        at(plan.start, plan.hours),
        *allocations,
        rule=plan.rule,
        on_conflict="skip",
    )
    answers.append(shown(first_write))
    series = first_write if isinstance(first_write, SeriesWrite) else None
    for kind, value in plan.changes:
        if series is None:
            break
        if kind == "resources":
            patch = SeriesPatch(resources=[alloc(made[row], 1) for row in value], on_conflict="skip")
        elif kind == "booked_for":
            patch = SeriesPatch(booked_for=value, on_conflict="skip")
        else:
            start = series.start + timedelta(days=value, hours=1)
            patch = SeriesPatch(start=start, end=start + (series.end - series.start), on_conflict="skip")
        changed = attempt(s.series.update, series.id, patch)
        answers.append(shown(changed))
        series = changed if isinstance(changed, SeriesWrite) else series
    with s._ctx.read() as raw:  # pyright: ignore[reportPrivateUsage]
        stored = raw.execute(
            select(QuotaUsage.quota_id, QuotaUsage.subject, QuotaUsage.date, QuotaUsage.amount).join(
                Quota, Quota.id == QuotaUsage.quota_id
            )
        ).all()
    answers.append(sorted((labels[str(q)], labels.get(who, who), day, amount) for q, who, day, amount in stored))
    return normalized(answers, labels)


def attempt(write: Callable[..., Any], *args: Any, **kw: Any) -> Any:
    try:
        return write(*args, **kw)
    except SchedulerError as error:
        return error


def kind_of(answer: Any) -> str:
    return type(answer).__name__


def shown(answer: Any) -> Any:
    if isinstance(answer, SeriesRejected):
        return {
            "refused": answer.code,
            "skipped": [[o.start, o.problem.model_dump(mode="json")] for o in answer.occurrences],
        }
    if isinstance(answer, SchedulerError):
        return {"refused": answer.code, "detail": answer.detail, "params": answer.params}
    assert isinstance(answer, SeriesWrite)
    return {
        "saved": [[b.start, b.end, [[w.code, w.params] for w in b.warnings]] for b in answer.bookings],
        "skipped": [[o.start, o.problem.model_dump(mode="json")] for o in answer.skipped],
    }


def normalized(answers: list[Any], labels: dict[str, str]) -> list[Any]:
    """The answers as JSON, each id a label: a known one's name, else the order it first came in."""
    text = json.dumps(answers, default=str, sort_keys=True)
    seen: dict[str, str] = {}
    return json.loads(UUID.sub(lambda m: labels.get(m[0]) or seen.setdefault(m[0], f"id{len(seen)}"), text))


# --- the property ---------------------------------------------------------------------------------------------------


@settings(
    max_examples=50, deadline=None, suppress_health_check=[HealthCheck.function_scoped_fixture, HealthCheck.too_slow]
)
@given(plan=scenarios())
def test_the_ledger_checks_what_each_occurrence_would_read(
    db: Database, monkeypatch: pytest.MonkeyPatch, plan: Scenario
) -> None:
    shadow = Shadow()

    def checks(self: QuotaLedger, booking_id: uuid.UUID, usage: Usage, *, stored: bool) -> list[QuotaCheck]:
        direct = quota_checks(self._s, self.quotas, booking_id, usage)  # pyright: ignore[reportPrivateUsage]
        if shadow.old:
            return direct
        found = LEDGER_CHECKS(self, booking_id, usage, stored=stored)
        assert found == direct
        shadow.compared += 1
        return found

    def check(found: QuotaCheck) -> list[QuotaViolation]:
        if shadow.old:
            return reference_check(found)
        answer = check_quota(found)
        assert answer == reference_check(found)
        return answer

    def blocked(self: SeriesReads, start: datetime, end: datetime) -> list[BlockedPeriodSpec]:
        direct = covering_periods(self._s, self._workspace_id, start, end)  # pyright: ignore[reportPrivateUsage]
        if shadow.old:
            return direct
        found = SHARED_BLOCKED(self, start, end)
        assert found == direct
        return found

    def calendars(self: SeriesReads, ids: Collection[uuid.UUID]) -> dict[uuid.UUID, Calendar]:
        direct = resolved_calendars(self._s, ids)  # pyright: ignore[reportPrivateUsage]
        if shadow.old:
            return direct
        found = SHARED_CALENDARS(self, ids)
        assert found == direct
        return found

    monkeypatch.setattr(QuotaLedger, "checks", checks)
    monkeypatch.setattr(SeriesReads, "blocked", blocked)
    monkeypatch.setattr(SeriesReads, "calendars", calendars)
    monkeypatch.setattr(builtin_quotas, "check_quota", check)
    scheduler = Scheduler(db, load_entry_points=False)
    with scheduler.session(f"ledger-{next(TENANTS)}", User(id="alice")) as s:
        batched = run(s, plan)
    shadow.old = True
    with scheduler.session(f"ledger-{next(TENANTS)}", User(id="alice")) as s:
        one_by_one = run(s, plan)
    assert batched == one_by_one
    assert shadow.compared > 0  # the series was checked with the ledger

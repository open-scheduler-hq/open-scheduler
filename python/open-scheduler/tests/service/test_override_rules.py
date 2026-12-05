"""Booking around rules (M3 spec §3.7): with `override_rules`, the service asks `booking.override` with the draft,
and rejecting findings that are overridable become warnings marked `overridden`. The type's rules and blocked periods
are overridable; the grid, quotas and the capacity check aren't.

The lab books in Berlin; its microscope works 08:00-18:00 on weekdays. Now is Friday, December 11, 2026, 13:00 there;
December 14 is a Monday.
"""

from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime
from decimal import Decimal
from zoneinfo import ZoneInfo

import pytest

from open_scheduler.engine import Blocks, OnConflict
from open_scheduler.errors import Conflict, Forbidden, NotFound, SeriesRejected, ValidationFailed
from open_scheduler.plugins import BookingCheck, Finding, hookimpl
from open_scheduler.schemas import (
    BlockedPeriodIn,
    BookingDraft,
    BookingIn,
    BookingPatch,
    BookingTypeOut,
    BookingWrite,
    DurationRuleIn,
    NoticeRuleIn,
    OverlapRuleIn,
    QuotaIn,
    ResourceOut,
    ResourceTypeIn,
    SeriesPatch,
    WorkingTimeRuleIn,
    WorkspaceOut,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database

from .build import alloc, book, booking_type, calendar, issue_codes, place, resource, week, workspace
from .conftest import ALICE
from .series_build import repeat
from .test_authorization import Recorder, deny

BERLIN = ZoneInfo("Europe/Berlin")
NOW = datetime(2026, 12, 11, 12, tzinfo=UTC)
WEEKDAYS = ("mon", "tue", "wed", "thu", "fri")
THREE_WEEKS = "FREQ=WEEKLY;COUNT=3"


def local(day: int, hour: int, minute: int = 0, *, month: int = 12) -> datetime:
    """December 2026 (or January 2027 with `month=1`), `day`, at `hour:minute` in Berlin."""
    return datetime(2026 if month == 12 else 2027, month, day, hour, minute, tzinfo=BERLIN)


def marks(saved: BookingWrite) -> list[tuple[str, bool]]:
    return sorted((w.code, w.overridden) for w in saved.warnings)


@pytest.fixture
def s(db: Database) -> Iterator[SchedulerSession]:
    with Scheduler(db, load_entry_points=False, clock=lambda: NOW).session("acme", ALICE) as session:
        yield session


@dataclass
class Lab:
    ws: WorkspaceOut
    scope: ResourceOut  # works 08:00-18:00 on weekdays
    robot: ResourceOut  # works all the time
    alice: ResourceOut
    strict: BookingTypeOut  # a 30-minute grid; 1 to 8 hours; 24 hours' notice, at most 30 days ahead; working time
    leave: BookingTypeOut  # a person's leaves don't overlap; the capacity check only warns


@pytest.fixture
def lab(s: SchedulerSession) -> Lab:
    ws = workspace(s, "Lab", time_zone="Europe/Berlin")
    hours = calendar(s, "Lab hours", weeks=[week(**dict.fromkeys(WEEKDAYS, "08:00-18:00"))])
    devices = s.resource_types.create(ResourceTypeIn(name="Device", calendar_id=hours.id))
    scope, robot, alice = resource(s, "Microscope", type_=devices), resource(s, "Robot"), resource(s, "Alice")
    for item in (scope, robot, alice):
        place(s, ws, item)
    strict = booking_type(
        s,
        ws,
        "Instrument time",
        granularity="minute",
        minute_step=30,
        rules=[
            DurationRuleIn(kind="duration", min="PT1H", max="PT8H"),
            NoticeRuleIn(kind="notice", min="PT24H", max="P30D"),
            WorkingTimeRuleIn(kind="working_time"),
        ],
    )
    leave = booking_type(
        s, ws, "Leave", blocks=Blocks.EVERYWHERE, on_conflict=OnConflict.WARN, rules=[OverlapRuleIn(kind="overlap")]
    )
    return Lab(ws, scope, robot, alice, strict, leave)


# --- what can be overridden -------------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("code", "start", "end"),
    [
        ("booking.too_short", local(14, 9), local(14, 9, 30)),
        ("booking.too_long", local(14, 8), local(14, 16, 30)),
        ("booking.too_soon", local(11, 14), local(11, 15)),
        ("booking.too_far_ahead", local(18, 9, month=1), local(18, 10, month=1)),
        ("booking.outside_working_time", local(14, 18), local(14, 19)),
    ],
)
def test_each_rule_of_the_type_can_be_overridden(
    s: SchedulerSession, lab: Lab, code: str, start: datetime, end: datetime
) -> None:
    with pytest.raises(ValidationFailed) as refused:
        book(s, lab.strict, start, end, lab.scope)
    [issue] = refused.value.issues
    assert issue.code == code
    saved = book(s, lab.strict, start, end, lab.scope, override_rules=True)
    assert marks(saved) == [(code, True)]
    assert saved.warnings[0].params == dict(issue.params)
    assert (s.bookings.get(saved.id).start, s.bookings.get(saved.id).end) == (start, end)


def test_an_overlap_and_a_blocked_period_can_be_overridden(s: SchedulerSession, lab: Lab) -> None:
    book(s, lab.leave, local(14, 0), local(15, 0), lab.alice)
    with pytest.raises(ValidationFailed) as refused:
        book(s, lab.leave, local(14, 12), local(15, 0), lab.alice)
    assert issue_codes(refused.value) == [("booking.overlap", ("resources", 0))]
    second = book(s, lab.leave, local(14, 12), local(15, 0), lab.alice, override_rules=True)
    assert [code for code, overridden in marks(second) if overridden] == ["booking.overlap"]
    assert len(second.warnings) == 2  # the capacity check's own warning stays as it was
    s.blocked_periods.create(
        BlockedPeriodIn(workspace_id=lab.ws.id, name="Service", start=local(15, 0), end=local(16, 0))
    )
    with pytest.raises(ValidationFailed):
        book(s, lab.strict, local(15, 9), local(15, 10), lab.scope)
    assert marks(book(s, lab.strict, local(15, 9), local(15, 10), lab.scope, override_rules=True)) == [
        ("booking.blocked", True)
    ]


def test_warnings_that_didnt_reject_arent_marked(s: SchedulerSession, lab: Lab) -> None:
    short = booking_type(s, lab.ws, "Short", rules=[DurationRuleIn(kind="duration", max="PT1H", on_violation="warn")])
    for override in (False, True):
        warned = book(s, short, local(14, 9), local(14, 11), lab.robot, override_rules=override)
        assert marks(warned) == [("booking.too_long", False)]
        s.bookings.delete(warned.id)
    saved = book(s, lab.strict, local(14, 11), local(14, 12), lab.scope, override_rules=True)  # nothing to override
    assert saved.warnings == []


# --- what can't -------------------------------------------------------------------------------------------------------


def test_the_grid_the_capacity_and_quotas_still_refuse(s: SchedulerSession, lab: Lab) -> None:
    with pytest.raises(ValidationFailed) as misaligned:
        book(s, lab.strict, local(14, 9, 10), local(14, 10, 10), lab.scope, override_rules=True)
    assert issue_codes(misaligned.value) == [("booking.misaligned", ("start",)), ("booking.misaligned", ("end",))]
    book(s, lab.strict, local(14, 9), local(14, 10), lab.scope)
    with pytest.raises(Conflict):
        book(s, lab.strict, local(14, 9), local(14, 10), lab.scope, override_rules=True)
    s.quotas.create(
        QuotaIn(
            workspace_id=lab.ws.id,
            name="One booking",
            booking_type_ids=[lab.strict.id],
            unit="bookings",
            per="resource",
            period="none",
            allowance=Decimal(1),
        )
    )
    book(s, lab.strict, local(14, 9), local(14, 10), lab.robot)
    with pytest.raises(ValidationFailed) as quota:
        book(s, lab.strict, local(14, 11), local(14, 12), lab.robot, override_rules=True)
    assert issue_codes(quota.value) == [("quota.exceeded", ("resources", 0))]


# --- asking -----------------------------------------------------------------------------------------------------------


def test_override_is_asked_with_the_draft_and_refusing_it_saves_nothing(
    db: Database, s: SchedulerSession, lab: Lab
) -> None:
    hooks = Recorder()
    with Scheduler(db, hooks, load_entry_points=False, clock=lambda: NOW).session("acme", ALICE) as hooked:
        saved = book(hooked, lab.strict, local(14, 8), local(14, 16, 30), lab.scope, override_rules=True)
        asked = [c for c in hooks.checks if c.action.startswith("booking.")]
        assert [c.action for c in asked] == ["booking.create", "booking.override", "booking.view"]
        draft = asked[1].target
        assert isinstance(draft, BookingDraft) and (draft.start, draft.end) == (saved.start, saved.end)
        assert asked[1].booking is not None and asked[1].booking.own
        deny(hooks, "booking.override")
        for attempt in (
            lambda: book(hooked, lab.strict, local(15, 8), local(15, 16, 30), lab.scope, override_rules=True),
            lambda: book(
                hooked, lab.strict, local(15, 9), local(15, 10), lab.scope, override_rules=True
            ),  # no rule broken
            lambda: hooked.bookings.update(saved.id, BookingPatch(end=local(14, 17), override_rules=True)),
            lambda: hooked.bookings.update(saved.id, BookingPatch(override_rules=True)),
        ):
            with pytest.raises(Forbidden):
                attempt()
        hooked.bookings.update(saved.id, BookingPatch(description="Long run"))  # without it, nothing is asked
    found = s.bookings.list(lab.ws.id, start=local(14, 0), end=local(16, 0)).items
    assert [(b.id, b.end, b.description) for b in found] == [(saved.id, local(14, 16, 30), "Long run")]


def test_an_update_overrides_like_a_create(s: SchedulerSession, lab: Lab) -> None:
    saved = book(s, lab.strict, local(14, 9), local(14, 10), lab.scope)
    with pytest.raises(ValidationFailed):
        s.bookings.update(saved.id, BookingPatch(end=local(14, 17, 30)))
    moved = s.bookings.update(saved.id, BookingPatch(end=local(14, 17, 30), override_rules=True))
    assert marks(moved) == [("booking.too_long", True)]
    assert BookingPatch(override_rules=True).changes() == {}  # it's how to save, not a property


def test_a_dry_run_overrides_like_the_write(s: SchedulerSession, lab: Lab) -> None:
    data = BookingIn(
        booking_type_id=lab.strict.id,
        start=local(14, 8),
        end=local(14, 16, 30),
        resources=[alloc(lab.scope)],
        override_rules=True,
    )
    tried = s.bookings.create(data, dry_run=True)
    assert marks(tried) == [("booking.too_long", True)]
    with pytest.raises(NotFound):
        s.bookings.get(tried.id)


# --- plugins and series -----------------------------------------------------------------------------------------------


def test_a_plugin_decides_which_of_its_findings_can_be_overridden(db: Database, lab: Lab) -> None:
    findings: list[Finding] = []

    class House:
        OPEN_SCHEDULER_NAME = "house"
        OPEN_SCHEDULER_REQUIRES = ">=0"

        @hookimpl
        def validate_booking(self, check: BookingCheck) -> list[Finding]:
            return list(findings)

    with Scheduler(db, plugins=[House()], load_entry_points=False, clock=lambda: NOW).session("acme", ALICE) as s:
        findings[:] = [Finding("house.soft", True, {"why": "late"}, kind="rule", overridable=True)]
        with pytest.raises(ValidationFailed):
            book(s, lab.strict, local(14, 9), local(14, 10), lab.scope)
        soft = book(s, lab.strict, local(14, 9), local(14, 10), lab.scope, override_rules=True)
        assert [(w.code, w.params, w.overridden) for w in soft.warnings] == [("house.soft", {"why": "late"}, True)]
        with pytest.raises(ValidationFailed) as soft_refusal:
            book(s, lab.strict, local(14, 10), local(14, 11), lab.scope)
        assert overridable(soft_refusal.value) == [("house.soft", True)]
        findings[:] = [Finding("house.hard", True, kind="rule")]
        with pytest.raises(ValidationFailed) as hard:
            book(s, lab.strict, local(14, 10), local(14, 11), lab.scope, override_rules=True)
        assert overridable(hard.value) == [("house.hard", False)]
        findings[:] = [Finding("house.clash", True, overridable=True)]  # a conflict
        with pytest.raises(Conflict):
            book(s, lab.strict, local(14, 11), local(14, 12), lab.scope)
        clash = book(s, lab.strict, local(14, 11), local(14, 12), lab.scope, override_rules=True)
        assert marks(clash) == [("house.clash", True)]


def test_a_series_overrides_for_each_occurrence(s: SchedulerSession, lab: Lab) -> None:
    with pytest.raises(SeriesRejected):
        repeat(s, lab.strict, local(14, 8), local(14, 16, 30), lab.scope, rule=THREE_WEEKS)
    series = repeat(s, lab.strict, local(14, 8), local(14, 16, 30), lab.scope, rule=THREE_WEEKS, override_rules=True)
    too_long = [[("booking.too_long", True)]] * 3
    assert [marks(b) for b in series.bookings] == too_long
    late = repeat(s, lab.strict, local(14, 17), local(14, 18, 30), lab.robot, rule=THREE_WEEKS)  # works all the time
    moved = SeriesPatch(resources=[alloc(lab.scope)])  # a template change checks what it adds (M2 spec §4.3)
    with pytest.raises(SeriesRejected):
        s.series.update(late.id, moved)
    retemplated = s.series.update(late.id, moved.model_copy(update={"override_rules": True}))
    assert [marks(b) for b in retemplated.bookings] == [[("booking.outside_working_time", True)]] * 3
    assert SeriesPatch(override_rules=True, on_conflict="skip").changes() == {}
    with pytest.raises(SeriesRejected):
        s.series.update(series.id, SeriesPatch(rule="FREQ=WEEKLY;COUNT=2"))
    rescheduled = s.series.update(series.id, SeriesPatch(rule="FREQ=WEEKLY;COUNT=2", override_rules=True))
    assert [marks(b) for b in rescheduled.bookings] == too_long[:2]


# --- what a refusal says (M5 spec §3.4) -------------------------------------------------------------------------------


def overridable(error: ValidationFailed) -> list[tuple[str, bool]]:
    return [(issue.code, issue.overridable) for issue in error.issues]


def test_each_refusal_says_whether_an_override_would_lift_it(s: SchedulerSession, lab: Lab) -> None:
    with pytest.raises(ValidationFailed) as rule:
        book(s, lab.strict, local(14, 8), local(14, 16, 30), lab.scope)
    assert overridable(rule.value) == [("booking.too_long", True)]
    s.blocked_periods.create(
        BlockedPeriodIn(workspace_id=lab.ws.id, name="Service", start=local(15, 0), end=local(16, 0))
    )
    with pytest.raises(ValidationFailed) as blocked:
        book(s, lab.strict, local(15, 9), local(15, 10), lab.scope)
    assert overridable(blocked.value) == [("booking.blocked", True)]
    with pytest.raises(ValidationFailed) as misaligned:
        book(s, lab.strict, local(14, 9, 10), local(14, 10, 10), lab.scope)
    assert overridable(misaligned.value) == [("booking.misaligned", False), ("booking.misaligned", False)]
    s.quotas.create(
        QuotaIn(
            workspace_id=lab.ws.id,
            name="One booking",
            booking_type_ids=[lab.strict.id],
            unit="bookings",
            per="resource",
            period="none",
            allowance=Decimal(1),
        )
    )
    book(s, lab.strict, local(14, 9), local(14, 10), lab.robot)
    with pytest.raises(ValidationFailed) as quota:
        book(s, lab.strict, local(14, 11), local(14, 12), lab.robot)
    assert overridable(quota.value) == [("quota.exceeded", False)]


def test_a_dry_run_and_a_series_say_it_too(s: SchedulerSession, lab: Lab) -> None:
    with pytest.raises(ValidationFailed) as dry:
        s.bookings.create(
            BookingIn(
                booking_type_id=lab.strict.id,
                start=local(14, 8),
                end=local(14, 16, 30),
                resources=[alloc(lab.scope)],
            ),
            dry_run=True,
        )
    assert overridable(dry.value) == [("booking.too_long", True)]
    with pytest.raises(SeriesRejected) as series:
        repeat(s, lab.strict, local(14, 8), local(14, 16, 30), lab.scope, rule=THREE_WEEKS)
    errors = [occurrence.problem.errors for occurrence in series.value.occurrences]
    assert [[(e.code, e.overridable) for e in found or []] for found in errors] == [[("booking.too_long", True)]] * 3

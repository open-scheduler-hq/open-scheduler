"""The built-in plugins on the `validate_booking(check)` hook: capacity, booking-type rules, blocked periods (§8.2)."""

from datetime import timedelta
from decimal import Decimal

from open_scheduler.engine import BookingSpec
from open_scheduler.engine.rules import (
    BlockedPeriodSpec,
    DurationRule,
    Granularity,
    OnViolation,
    Scope,
    TypeRules,
    WorkingTimeRule,
)
from open_scheduler.hooks import User
from open_scheduler.plugins import BookingCheck, Finding, Plugins

from ..engine.rule_helpers import OFFICE_CALENDAR, d, local, spec

MONDAY = (2027, 1, 4)
PLUGINS = Plugins(load_entry_points=False)


def booking_check(candidate: BookingSpec, **values: object) -> BookingCheck:
    defaults: dict[str, object] = {
        "stored": None,
        "existing": [],
        "capacities": {"r1": Decimal(1), "r2": Decimal(1)},
        "time_zone": "Europe/Berlin",
        "now": local(2027, 1, 1),
        "user": User(id="alice"),
    }
    return BookingCheck(candidate=candidate, **(defaults | values))  # type: ignore[arg-type]


def test_booking_type_rules_are_rule_findings_with_paths() -> None:
    rules = TypeRules(Granularity.MINUTE, 30, (DurationRule(None, d("PT1H"), OnViolation.WARN),))
    candidate = spec("b", local(*MONDAY, 9, 10), local(*MONDAY, 11), "r1")
    findings = PLUGINS.validate_booking(booking_check(candidate, booking_type=rules))
    assert [(f.code, f.kind, f.path, f.reject) for f in findings] == [
        ("booking.misaligned", "rule", ("start",), True),
        ("booking.too_long", "rule", ("end",), False),
    ]


def test_working_time_reads_the_calendars_and_the_zone() -> None:
    rules = TypeRules(rules=(WorkingTimeRule(Scope.ENTIRE, OnViolation.REJECT),))
    candidate = spec("b", local(*MONDAY, 16), local(*MONDAY, 18), "r1", "r2")
    check = booking_check(candidate, booking_type=rules, calendars={"r1": OFFICE_CALENDAR, "r2": None})
    [finding] = PLUGINS.validate_booking(check)
    assert (finding.code, finding.kind, finding.path) == ("booking.outside_working_time", "rule", ("resources", 0))


def test_blocked_periods_are_rule_findings() -> None:
    period = BlockedPeriodSpec(
        "p1", "Renovation", local(*MONDAY), local(2027, 1, 8), frozenset(), frozenset({"r2"}), OnViolation.REJECT
    )
    candidate = spec("b", local(*MONDAY, 9), local(*MONDAY, 10), "r1", "r2")
    [finding] = PLUGINS.validate_booking(booking_check(candidate, blocked_periods=[period]))
    assert finding == Finding(
        "booking.blocked",
        reject=True,
        params={
            "blocked_period_id": "p1",
            "name": "Renovation",
            "start": local(*MONDAY),
            "end": local(2027, 1, 8),
            "resource_id": "r2",
        },
        kind="rule",
        path=("resources", 1),
    )


def test_capacity_findings_come_first_then_rules_then_blocked_periods() -> None:
    start = local(*MONDAY, 9, 10)
    other = spec("a", start, start + timedelta(hours=1), "r1")
    candidate = spec("b", start, start + timedelta(hours=1), "r1")
    period = BlockedPeriodSpec("p1", "Closed", start, start + timedelta(days=1), frozenset(), None, OnViolation.WARN)
    check = booking_check(
        candidate,
        existing=[other],
        booking_type=TypeRules(Granularity.MINUTE, 30),
        blocked_periods=[period],
    )
    assert [(f.code, f.kind) for f in PLUGINS.validate_booking(check)] == [
        ("booking.conflict", "conflict"),
        ("booking.misaligned", "rule"),
        ("booking.misaligned", "rule"),
        ("booking.blocked", "rule"),
    ]


def test_a_check_without_rules_finds_nothing() -> None:
    candidate = spec("b", local(*MONDAY, 9, 10), local(*MONDAY, 9, 11), "r1")
    assert PLUGINS.validate_booking(booking_check(candidate)) == []

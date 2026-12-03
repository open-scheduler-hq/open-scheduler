"""The built-in plugins on the `validate_booking(check)` hook: capacity, booking-type rules, blocked periods and
quotas (§8.2)."""

from dataclasses import replace
from datetime import date, timedelta
from decimal import Decimal

from open_scheduler.engine import BookingSpec
from open_scheduler.engine.quotas import Bucket, QuotaCheck, QuotaPer, SubjectUsage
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

from ..engine.quota_helpers import quota
from ..engine.rule_helpers import OFFICE_CALENDAR, d, local, spec

MONDAY = (2027, 1, 4)
PLUGINS = Plugins(load_entry_points=False)
ONE_DAY = Bucket(Decimal(1), date(2027, 1, 1), date(2027, 12, 31), "allowance")


def over_quota(
    subject: str, per: QuotaPer = QuotaPer.RESOURCE, on_exceed: OnViolation = OnViolation.REJECT
) -> QuotaCheck:
    """A quota of one day a year, which the candidate's two days break for `subject`."""
    spec_ = replace(quota(per=per, on_exceed=on_exceed, allowance=Decimal(1)), id=f"q-{subject}")
    usage = SubjectUsage(subject, {}, {}, {date(*MONDAY): Decimal(2)}, (ONE_DAY,))
    return QuotaCheck(spec_, (usage,))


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
    assert [(f.code, f.kind, f.path, f.reject, f.overridable) for f in findings] == [
        ("booking.misaligned", "rule", ("start",), True, False),  # the grid can't be overridden (M3 spec §3.7)
        ("booking.too_long", "rule", ("end",), False, True),
    ]


def test_working_time_reads_the_calendars_and_the_zone() -> None:
    rules = TypeRules(rules=(WorkingTimeRule(Scope.ENTIRE, OnViolation.REJECT),))
    candidate = spec("b", local(*MONDAY, 16), local(*MONDAY, 18), "r1", "r2")
    check = booking_check(candidate, booking_type=rules, calendars={"r1": OFFICE_CALENDAR, "r2": None})
    [finding] = PLUGINS.validate_booking(check)
    assert (finding.code, finding.kind, finding.path) == ("booking.outside_working_time", "rule", ("resources", 0))
    assert finding.overridable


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
        overridable=True,  # M3 spec §3.7
    )


def test_quotas_are_rule_findings_pointing_at_the_resource_they_count() -> None:
    candidate = spec("b", local(*MONDAY, 9), local(*MONDAY, 10), "r1", "r2")
    checks = [over_quota("r2"), over_quota("alice", QuotaPer.USER, OnViolation.WARN), over_quota("r9")]
    findings = PLUGINS.validate_booking(booking_check(candidate, quotas=checks))
    common = {"name": "Annual leave", "unit": "days", "available": Decimal(1), "used": Decimal(2)}
    period = {"period_start": date(2027, 1, 1), "period_end": date(2027, 12, 31)}
    assert findings == [
        Finding(
            "quota.exceeded",
            reject=True,
            params={"quota_id": "q-r2", "subject": "r2", **common, **period, "resource_id": "r2"},
            kind="rule",
            path=("resources", 1),
        ),
        Finding(
            "quota.exceeded",
            reject=False,
            params={"quota_id": "q-alice", "subject": "alice", **common, **period},
            kind="rule",
            path=(),
        ),
        # A resource the booking no longer has (an update moved it away) has no place in the request.
        Finding(
            "quota.exceeded",
            reject=True,
            params={"quota_id": "q-r9", "subject": "r9", **common, **period, "resource_id": "r9"},
            kind="rule",
            path=(),
        ),
    ]


def test_quotas_with_room_find_nothing() -> None:
    candidate = spec("b", local(*MONDAY, 9), local(*MONDAY, 10), "r1")
    roomy = QuotaCheck(quota(), (SubjectUsage("r1", {}, {}, {date(*MONDAY): Decimal(1)}, (ONE_DAY,)),))
    assert PLUGINS.validate_booking(booking_check(candidate, quotas=[roomy])) == []


def test_capacity_findings_come_first_then_rules_then_blocked_periods_then_quotas() -> None:
    start = local(*MONDAY, 9, 10)
    other = spec("a", start, start + timedelta(hours=1), "r1")
    candidate = spec("b", start, start + timedelta(hours=1), "r1")
    period = BlockedPeriodSpec("p1", "Closed", start, start + timedelta(days=1), frozenset(), None, OnViolation.WARN)
    check = booking_check(
        candidate,
        existing=[other],
        booking_type=TypeRules(Granularity.MINUTE, 30),
        blocked_periods=[period],
        quotas=[over_quota("r1")],
    )
    assert [(f.code, f.kind, f.overridable) for f in PLUGINS.validate_booking(check)] == [
        ("booking.conflict", "conflict", False),
        ("booking.misaligned", "rule", False),
        ("booking.misaligned", "rule", False),
        ("booking.blocked", "rule", True),
        ("quota.exceeded", "rule", False),
    ]


def test_a_check_without_rules_finds_nothing() -> None:
    candidate = spec("b", local(*MONDAY, 9, 10), local(*MONDAY, 9, 11), "r1")
    assert PLUGINS.validate_booking(booking_check(candidate)) == []

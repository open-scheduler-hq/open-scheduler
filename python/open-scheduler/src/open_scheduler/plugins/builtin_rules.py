"""The built-in booking-type rules: granularity, duration, notice, working time and overlap (spec §4.1–4.3)."""

from .. import __version__
from ..engine.localtime import zone
from ..engine.rules import check_type_rules
from .spec import BookingCheck, Finding, hookimpl

OPEN_SCHEDULER_REQUIRES = f"=={__version__}"


@hookimpl(tryfirst=True)
def validate_booking(check: BookingCheck) -> list[Finding]:
    violations = check_type_rules(
        check.candidate,
        check.stored,
        check.booking_type,
        tz=zone(check.time_zone),
        now=check.now,
        calendars=check.calendars,
        existing=check.existing,
    )
    return [Finding(v.code, v.reject, v.params, kind="rule", path=v.path) for v in violations]

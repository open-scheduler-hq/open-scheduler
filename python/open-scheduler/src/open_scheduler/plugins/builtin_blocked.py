"""The built-in blocked periods (spec §4.4)."""

from .. import __version__
from ..engine.rules import check_blocked
from .spec import BookingCheck, Finding, hookimpl

OPEN_SCHEDULER_REQUIRES = f"=={__version__}"


@hookimpl(tryfirst=True)
def validate_booking(check: BookingCheck) -> list[Finding]:
    violations = check_blocked(check.candidate, check.stored, check.blocked_periods)
    return [Finding(v.code, v.reject, v.params, kind="rule", path=v.path) for v in violations]

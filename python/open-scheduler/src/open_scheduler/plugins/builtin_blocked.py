"""The built-in blocked periods (spec §4.4), which a request with `override_rules` can book through (M3 spec §3.7)."""

from .. import __version__
from ..engine.rules import check_blocked
from .spec import BookingCheck, Finding, hookimpl

OPEN_SCHEDULER_REQUIRES = f"=={__version__}"


@hookimpl(tryfirst=True)
def validate_booking(check: BookingCheck) -> list[Finding]:
    violations = check_blocked(check.candidate, check.stored, check.blocked_periods)
    return [Finding(v.code, v.reject, v.params, kind="rule", path=v.path, overridable=True) for v in violations]

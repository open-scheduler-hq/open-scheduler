"""The built-in booking-type rules: granularity, duration, notice, working time and overlap (spec §4.1–4.3), and the
active plugins' rule kinds (M4 spec §8), all in the type's list order."""

from collections.abc import Mapping

from pydantic import ValidationError

from .. import __version__
from ..engine.localtime import zone
from ..engine.rules import OnViolation, PluginRule, Violation, check_type_rules, unavailable_rule
from .declarations import RuleKind
from .spec import BookingCheck, Finding, RuleCheck, hookimpl

# The type's rules can be overridden (M3 spec §3.7); its grid (`booking.misaligned`) can't. Plugin kinds' findings and
# `rule.unavailable` say so themselves.
OVERRIDABLE = frozenset(
    {
        "booking.too_short",
        "booking.too_long",
        "booking.too_soon",
        "booking.too_far_ahead",
        "booking.outside_working_time",
        "booking.overlap",
    }
)


class TypeRulesCheck:
    """The rules check, registered as `open_scheduler.rules`: one per plugin manager, which sets `kinds` (the active
    plugins' rule kinds, by name) once it has collected them."""

    OPEN_SCHEDULER_REQUIRES = f"=={__version__}"

    def __init__(self) -> None:
        self.kinds: Mapping[str, RuleKind] = {}

    @hookimpl(tryfirst=True)
    def validate_booking(self, check: BookingCheck) -> list[Finding]:
        def plugin_rule(index: int, rule: PluginRule) -> list[Violation]:
            return self._plugin_rule(check, index, rule)

        violations = check_type_rules(
            check.candidate,
            check.stored,
            check.booking_type,
            tz=zone(check.time_zone),
            now=check.now,
            calendars=check.calendars,
            existing=check.existing,
            plugin_rule=plugin_rule,
        )
        return [
            Finding(
                v.code,
                v.reject,
                v.params,
                kind="rule",
                path=v.path,
                overridable=v.code in OVERRIDABLE if v.overridable is None else v.overridable,
            )
            for v in violations
        ]

    def _plugin_rule(self, check: BookingCheck, index: int, rule: PluginRule) -> list[Violation]:
        """The kind's violations, overridable; `rule.unavailable` if no active plugin has the kind, or its model now
        refuses the stored params."""
        kind = self.kinds.get(rule.name)
        if kind is None:
            return unavailable_rule(rule, check.candidate, check.stored)
        try:
            params = kind.params.model_validate(rule.params)
        except ValidationError:
            return unavailable_rule(rule, check.candidate, check.stored)
        reject = rule.on_violation is OnViolation.REJECT
        return [
            Violation(v.code, reject, dict(v.params), tuple(v.path), overridable=True)
            for v in kind.check(RuleCheck(check, params, reject, index))
        ]

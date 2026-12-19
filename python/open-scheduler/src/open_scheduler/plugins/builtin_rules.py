"""The built-in booking-type rules: granularity, duration, notice, working time and overlap (spec §4.1–4.3), and the
active plugins' rule kinds (M4 spec §8), all in the type's list order."""

import logging
from collections.abc import Mapping

from pydantic import ValidationError

from .. import __version__
from ..engine.localtime import zone
from ..engine.rules import (
    AllowedUsersRule,
    ContextRule,
    OnViolation,
    PluginRule,
    Violation,
    check_type_rules,
    unavailable_rule,
)
from .context_rules import allowed_users_violations, concurrent_violations
from .declarations import RuleKind
from .read import ReadLimitExceeded
from .spec import BookingCheck, Finding, RuleCheck, hookimpl

_log = logging.getLogger("open_scheduler.plugins")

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
        "booking.concurrent_limit",
        "booking.not_allowed_user",
    }
)


def read_limit(kind: str, index: int, reject: bool, error: ReadLimitExceeded) -> Violation:
    """A rule whose read of the workspace went past the cap (M8 spec §2.3): `rule.read_limit`, overridable, logged with
    its kind so an admin can see which rule to make a warning."""
    _log.warning("the rule %d of kind %s read more than %d rows; it's rule.read_limit", index, kind, error.limit)
    params = {"rule": index, "limit": error.limit}
    return Violation("rule.read_limit", reject, params, ("booking_type_id",), overridable=True)


class TypeRulesCheck:
    """The rules check, registered as `open_scheduler.rules`: one per plugin manager, which sets `kinds` (the active
    plugins' rule kinds, by name) once it has collected them."""

    OPEN_SCHEDULER_REQUIRES = f"=={__version__}"

    def __init__(self) -> None:
        self.kinds: Mapping[str, RuleKind] = {}

    @hookimpl(tryfirst=True)
    def validate_booking(self, check: BookingCheck) -> list[Finding]:
        def plugin_rule(index: int, rule: PluginRule, covered: frozenset[str]) -> list[Violation]:
            return self._plugin_rule(check, index, rule, covered)

        def context_rule(index: int, rule: ContextRule, covered: frozenset[str]) -> list[Violation]:  # pyright: ignore[reportUnusedParameter]
            try:
                if isinstance(rule, AllowedUsersRule):
                    return allowed_users_violations(check, index, rule)
                return concurrent_violations(check, index, rule)
            except ReadLimitExceeded as error:
                kind = "allowed_users" if isinstance(rule, AllowedUsersRule) else "concurrent"
                return [read_limit(kind, index, rule.on_violation is OnViolation.REJECT, error)]

        violations = check_type_rules(
            check.candidate,
            check.stored,
            check.booking_type,
            tz=zone(check.time_zone),
            now=check.now,
            calendars=check.calendars,
            existing=check.existing,
            plugin_rule=plugin_rule,
            context_rule=context_rule,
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

    def _plugin_rule(
        self, check: BookingCheck, index: int, rule: PluginRule, covered: frozenset[str]
    ) -> list[Violation]:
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
        try:
            found = kind.check(RuleCheck(check, params, reject, index, covered))
        except ReadLimitExceeded as error:
            return [read_limit(rule.name, index, reject, error)]
        return [Violation(v.code, reject, dict(v.params), tuple(v.path), overridable=True) for v in found]

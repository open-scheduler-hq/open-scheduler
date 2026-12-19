"""Plugin rules in the engine (M4 spec §8): they run with the type's other rules, in list order, through the callback
the rules check gives; without one, a plugin rule is `rule.unavailable`, rejecting or warning as its `on_violation`
says, and overridable."""

from collections.abc import Sequence
from datetime import timedelta

from open_scheduler.engine.rules import DurationRule, NoticeRule, OnViolation, PluginRule, Violation

from .rule_helpers import check, codes, d, local, rules, spec

NOW = local(2027, 3, 1, 9)  # a Monday
HOUR = timedelta(hours=1)


def test_plugin_rules_run_in_list_order_with_the_built_in_kinds() -> None:
    calls: list[tuple[int, PluginRule]] = []

    def plugin_rule(index: int, rule: PluginRule, covered: frozenset[str]) -> Sequence[Violation]:
        calls.append((index, rule))
        return [Violation("x.a.bad", True, {"index": index}, ("start",), overridable=True)]

    listed = rules(DurationRule(d("PT2H"), None), PluginRule("x.a", {}), NoticeRule(d("P1D"), None))
    found = check(spec("b1", NOW, NOW + HOUR, "r2"), type_rules=listed, now=NOW, plugin_rule=plugin_rule)
    assert codes(found) == ["booking.too_short", "x.a.bad", "booking.too_soon"]
    assert calls == [(1, PluginRule("x.a", {}))]
    assert [v.overridable for v in found] == [None, True, None]  # None: the code decides, as before


def test_a_plugin_rule_runs_on_every_check_and_skips_what_it_decides() -> None:
    """The engine doesn't guess what a plugin rule looks at: it runs even on an update that moves nothing."""
    calls: list[int] = []

    def plugin_rule(index: int, rule: PluginRule, covered: frozenset[str]) -> Sequence[Violation]:  # pyright: ignore[reportUnusedParameter]
        calls.append(index)
        return []

    booking = spec("b1", NOW + 48 * HOUR, NOW + 49 * HOUR, "r2")
    assert check(booking, booking, rules(PluginRule("x.a", {})), now=NOW, plugin_rule=plugin_rule) == []
    assert calls == [0]


def test_without_a_callback_a_plugin_rule_is_unavailable() -> None:
    listed = rules(PluginRule("x.a", {}), PluginRule("x.b", {"k": 1}, OnViolation.WARN))
    assert check(spec("b1", NOW + 48 * HOUR, NOW + 49 * HOUR, "r2"), type_rules=listed, now=NOW) == [
        Violation("rule.unavailable", True, {"name": "x.a"}, (), overridable=True),
        Violation("rule.unavailable", False, {"name": "x.b"}, (), overridable=True),
    ]


def test_an_unavailable_rule_lets_through_a_change_no_rule_can_see() -> None:
    """A new description or other field values leave the booking as every rule sees it: nothing new to find (M2 spec
    §4.3). A change a rule can see is `rule.unavailable` again."""
    listed = rules(PluginRule("x.a", {}), PluginRule("x.b", {}, OnViolation.WARN))
    booking = spec("b1", NOW + 48 * HOUR, NOW + 49 * HOUR, "r2")
    assert check(booking, booking, listed, now=NOW) == []
    moved = spec("b1", NOW + 50 * HOUR, NOW + 51 * HOUR, "r2")
    assert codes(check(moved, booking, listed, now=NOW)) == ["rule.unavailable", "rule.unavailable"]

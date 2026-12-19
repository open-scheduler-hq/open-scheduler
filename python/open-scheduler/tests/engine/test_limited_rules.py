"""Rules limited to resources (M10 spec §3.7): a rule with `resource_ids` replaces the type's rule of its kind for
those resources; a booking of several resources meets each one's rules."""

from open_scheduler.engine.rules import (
    ConcurrentRule,
    DurationRule,
    NoticeRule,
    PluginRule,
    Violation,
    WorkingTimeRule,
    applicable,
    rule_kind,
)

from .rule_helpers import check, codes, d, local, rules, spec

TYPE_WIDE = DurationRule(min=None, max=d("PT2H"))
R2_ONLY = DurationRule(min=None, max=d("PT8H"), resource_ids=frozenset({"r2"}))
FOUR_HOURS = (local(2027, 1, 4, 9), local(2027, 1, 4, 13))


def test_a_limited_rule_replaces_the_type_rule_for_its_resources() -> None:
    assert codes(check(spec("b", *FOUR_HOURS, "r1"), type_rules=rules(TYPE_WIDE, R2_ONLY))) == ["booking.too_long"]
    assert codes(check(spec("b", *FOUR_HOURS, "r2"), type_rules=rules(TYPE_WIDE, R2_ONLY))) == []


def test_a_booking_of_both_meets_both() -> None:
    found = check(spec("b", *FOUR_HOURS, "r2", "r1"), type_rules=rules(TYPE_WIDE, R2_ONLY))
    assert codes(found) == ["booking.too_long"]


def test_a_swap_without_moving_the_times_meets_the_new_resources_rule() -> None:
    stored = spec("b", *FOUR_HOURS, "r2")
    both = rules(TYPE_WIDE, R2_ONLY)
    assert codes(check(spec("b", *FOUR_HOURS, "r1"), stored, both)) == ["booking.too_long"]
    assert codes(check(spec("b", *FOUR_HOURS, "r2", "r1"), stored, both)) == ["booking.too_long"]
    assert codes(check(spec("b", *FOUR_HOURS, "r2"), stored, both)) == []  # nothing moved


def test_without_limits_a_swap_is_checked_as_before() -> None:
    stored = spec("b", *FOUR_HOURS, "r2")
    assert codes(check(spec("b", *FOUR_HOURS, "r1"), stored, rules(TYPE_WIDE))) == []  # the times didn't move


def test_another_kind_is_not_replaced() -> None:
    notice = NoticeRule(min=d("P1D"), max=None, resource_ids=frozenset({"r2"}))
    found = check(spec("b", *FOUR_HOURS, "r2"), type_rules=rules(TYPE_WIDE, notice), now=local(2027, 1, 4, 8))
    assert sorted(codes(found)) == ["booking.too_long", "booking.too_soon"]


def test_findings_stay_at_the_booking_positions() -> None:
    limited = WorkingTimeRule(resource_ids=frozenset({"r1"}))
    night = (local(2027, 1, 4, 22), local(2027, 1, 4, 23))
    found = check(spec("b", *night, "r2", "r1"), type_rules=rules(limited))  # r1 works office hours, r2 always
    assert [(v.code, v.path) for v in found] == [("booking.outside_working_time", ("resources", 1))]


def test_a_plugin_rule_sees_the_whole_booking_and_reports_only_its_resources() -> None:
    seen: list[frozenset[str]] = []

    def plugin_rule(index: int, rule: PluginRule, covered: frozenset[str]) -> list[Violation]:  # pyright: ignore[reportUnusedParameter]
        seen.append(covered)
        return [
            Violation("probe.no", True, {}, ("resources", 0)),
            Violation("probe.no", True, {}, ("resources", 1)),
            Violation("probe.whole", True, {}, ("start",)),
        ]

    limited = PluginRule("probe.rule", {}, resource_ids=frozenset({"r1"}))
    found = check(spec("b", *FOUR_HOURS, "r2", "r1"), type_rules=rules(limited), plugin_rule=plugin_rule)
    assert seen == [frozenset({"r1"})]
    assert [v.path for v in found] == [("resources", 1), ("start",)]


def test_a_rule_covering_none_of_the_booking_is_skipped() -> None:
    seen: list[int] = []

    def plugin_rule(index: int, rule: PluginRule, covered: frozenset[str]) -> list[Violation]:  # pyright: ignore[reportUnusedParameter]
        seen.append(index)
        return []

    limited = PluginRule("probe.rule", {}, resource_ids=frozenset({"r9"}))
    check(spec("b", *FOUR_HOURS, "r1"), type_rules=rules(limited), plugin_rule=plugin_rule)
    assert seen == []


def test_applicable_and_kinds() -> None:
    assert rule_kind(R2_ONLY) == rule_kind(TYPE_WIDE) == "duration"
    assert rule_kind(PluginRule("a.b", {})) == "plugin:a.b"
    assert rule_kind(PluginRule("a.b", {})) != rule_kind(PluginRule("a.c", {}))
    assert applicable([TYPE_WIDE, R2_ONLY], ["r1", "r2"]) == [frozenset({"r1"}), frozenset({"r2"})]
    assert applicable([ConcurrentRule(max=1)], []) == [frozenset()]

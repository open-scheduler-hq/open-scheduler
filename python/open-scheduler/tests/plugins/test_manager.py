"""The plugin system: pluggy hooks, entry-point discovery and core-version checks (spec §4.8)."""

import logging
from collections.abc import Callable, Mapping, Sequence
from dataclasses import replace
from datetime import date
from decimal import Decimal
from types import SimpleNamespace

import pytest
from pluggy import PluginValidationError

import open_scheduler.plugins.builtin as builtin
import open_scheduler.plugins.manager as manager
from open_scheduler.data_out.ics_plugin import IcsPlugin
from open_scheduler.engine import BookingSpec, OnConflict
from open_scheduler.engine.quotas import Bucket, QuotaCheck, SubjectUsage
from open_scheduler.plugins import BookingCheck, Finding, IncompatiblePluginError, Plugins, hookimpl

from ..engine.helpers import booking, caps, t
from ..engine.quota_helpers import quota


class CustomRule:
    OPEN_SCHEDULER_NAME = "customrule"
    OPEN_SCHEDULER_REQUIRES = ">=0.1.0.dev0,<0.2"

    @hookimpl
    def validate_booking(self, check: BookingCheck) -> list[Finding]:
        return [Finding("booking.custom", reject=False, params={"id": check.candidate.id})]


class FutureRule(CustomRule):
    OPEN_SCHEDULER_NAME = "futurerule"
    OPEN_SCHEDULER_REQUIRES = ">=9"


class NoVersionRule:
    OPEN_SCHEDULER_NAME = "noversion"

    @hookimpl
    def validate_booking(self, check: BookingCheck) -> list[Finding]:
        return []


class M1Rule:
    """A plugin written for M1's three arguments; the hook now takes one object."""

    OPEN_SCHEDULER_NAME = "m1rule"
    OPEN_SCHEDULER_REQUIRES = ">=0"

    @hookimpl
    def validate_booking(
        self, candidate: BookingSpec, existing: Sequence[BookingSpec], capacities: Mapping[str, Decimal]
    ) -> list[Finding]:
        return []


class TypoRule:
    OPEN_SCHEDULER_NAME = "typorule"
    OPEN_SCHEDULER_REQUIRES = ">=0"

    @hookimpl
    def validate_bookings(self, check: BookingCheck) -> list[Finding]:
        return []


def booking_check(
    candidate: BookingSpec, existing: Sequence[BookingSpec], capacities: Mapping[str, Decimal]
) -> BookingCheck:
    return BookingCheck(candidate=candidate, stored=None, existing=existing, capacities=capacities, now=t(0))


OVERLAP = booking_check(booking("b", 30, 90, ("scope", 1)), [booking("a", 0, 60, ("scope", 1))], caps(scope=1))


def test_builtin_capacity_check_is_registered() -> None:
    [finding] = Plugins(load_entry_points=False).validate_booking(OVERLAP)
    assert finding == Finding(
        "booking.conflict",
        reject=True,
        params={
            "resource_id": "scope",
            "start": t(30),
            "end": t(60),
            "load": Decimal(2),
            "capacity": Decimal(1),
            "involved_ids": ["a"],
        },
    )


def test_warn_overflow_becomes_an_over_capacity_warning() -> None:
    candidate = booking("b", 30, 90, ("scope", 1), on_conflict=OnConflict.WARN)
    existing = [booking("a", 0, 60, ("scope", 1), on_conflict=OnConflict.WARN)]
    [finding] = Plugins(load_entry_points=False).validate_booking(booking_check(candidate, existing, caps(scope=1)))
    assert (finding.code, finding.reject) == ("booking.over_capacity", False)


def test_no_findings_without_overflow() -> None:
    assert (
        Plugins(load_entry_points=False).validate_booking(
            booking_check(booking("b", 0, 10, "scope"), [], caps(scope=1))
        )
        == []
    )


def test_extra_plugin_findings_are_merged_after_the_builtin_ones() -> None:
    findings = Plugins([CustomRule()], load_entry_points=False).validate_booking(OVERLAP)
    assert [f.code for f in findings] == ["booking.conflict", "booking.custom"]


def test_extra_plugins_run_after_the_quota_check() -> None:
    over = QuotaCheck(
        quota(allowance=Decimal(1)),
        (SubjectUsage("scope", {}, {}, {date(2027, 1, 4): Decimal(2)}, (Bucket(Decimal(1), None, None, "grant"),)),),
    )
    check = replace(OVERLAP, quotas=[over])
    findings = Plugins([CustomRule()], load_entry_points=False).validate_booking(check)
    assert [f.code for f in findings] == ["booking.conflict", "quota.exceeded", "booking.custom"]


def test_incompatible_plugin_raises_with_its_name() -> None:
    with pytest.raises(IncompatiblePluginError, match="futurerule"):
        Plugins([FutureRule()], load_entry_points=False)


def test_plugin_without_version_range_raises() -> None:
    with pytest.raises(IncompatiblePluginError, match=r"noversion.*OPEN_SCHEDULER_REQUIRES"):
        Plugins([NoVersionRule()], load_entry_points=False)


def test_plugin_with_an_invalid_version_range_raises() -> None:
    plugin = CustomRule()
    plugin.OPEN_SCHEDULER_REQUIRES = "not a version"  # type: ignore[misc]
    with pytest.raises(IncompatiblePluginError, match="not a version"):
        Plugins([plugin], load_entry_points=False)


def test_hook_name_typo_is_refused() -> None:
    with pytest.raises(PluginValidationError):
        Plugins([TypoRule()], load_entry_points=False)


def test_a_plugin_for_the_m1_signature_is_refused_at_startup() -> None:
    with pytest.raises(PluginValidationError, match="candidate"):
        Plugins([M1Rule()], load_entry_points=False)


class FakeEntryPoint:
    def __init__(self, name: str, plugin: object) -> None:
        self.name = name
        self._plugin = plugin
        self.loaded = False

    def load(self) -> object:
        self.loaded = True
        return self._plugin


def serving(*found: FakeEntryPoint) -> Callable[..., list[FakeEntryPoint]]:
    def fake_entry_points(*, group: str) -> list[FakeEntryPoint]:
        return list(found)

    return fake_entry_points


def test_entry_point_plugins_are_discovered(monkeypatch: pytest.MonkeyPatch) -> None:
    entry_point = FakeEntryPoint("customrule", CustomRule())
    groups: list[str] = []

    def fake_entry_points(*, group: str) -> list[FakeEntryPoint]:
        groups.append(group)
        return [entry_point]

    monkeypatch.setattr(manager, "entry_points", fake_entry_points)
    plugins = Plugins()
    assert groups == ["open_scheduler.plugins"]
    assert plugins.names == ["customrule"]
    assert [f.code for f in plugins.validate_booking(OVERLAP)] == ["booking.conflict", "booking.custom"]


def test_incompatible_entry_point_plugin_fails_startup(monkeypatch: pytest.MonkeyPatch) -> None:
    module = SimpleNamespace(OPEN_SCHEDULER_NAME="oldplugin", OPEN_SCHEDULER_REQUIRES="<0.1", __name__="oldplugin")
    monkeypatch.setattr(manager, "entry_points", serving(FakeEntryPoint("oldplugin", module)))
    with pytest.raises(IncompatiblePluginError, match="oldplugin"):
        Plugins()


def test_discovery_can_be_turned_off(monkeypatch: pytest.MonkeyPatch) -> None:
    entry_point = FakeEntryPoint("futurerule", FutureRule())
    monkeypatch.setattr(manager, "entry_points", serving(entry_point))
    plugins = Plugins(load_entry_points=False)
    assert not entry_point.loaded
    assert plugins.names == []  # the core's rule checks aren't plugins a host lists


def test_a_disabled_name_no_plugin_has_is_warned_about(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """A typo in `disabled` (`icss`) would otherwise leave the plugin it meant on without a word."""
    caplog.set_level(logging.WARNING, logger="open_scheduler.plugins.manager")
    monkeypatch.setattr(builtin, "BUILTIN_PLUGINS", (IcsPlugin,))
    monkeypatch.setattr(manager, "entry_points", serving(FakeEntryPoint("futurerule", FutureRule())))
    Plugins(disabled=["icss", "ics", "futurerule"])
    assert [r.getMessage() for r in caplog.records] == [
        "--disable / disabled_plugins names 'icss', but no plugin has that name: nothing is switched off by it"
    ]
    caplog.clear()
    Plugins(load_entry_points=False, disabled=["futurerule", "ics"])  # installed, though not loaded: not a typo
    Plugins(load_entry_points=False, extra=[CustomRule()], disabled=["customrule"])  # given in code
    assert caplog.records == []

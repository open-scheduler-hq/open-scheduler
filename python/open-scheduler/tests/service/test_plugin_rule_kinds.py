"""Plugin rule kinds through the services (M4 spec §8): a type's rules take an active plugin's kind next to the core's;
its findings are rule findings, overridable, for dry runs and for each occurrence of a series. Without the plugin, its
rules are `rule.unavailable`, and the type still reads and keeps them.

`at(hour, day)` counts days from Monday, December 14, 2026; the workspace books in UTC."""

from typing import Any, Literal

import pytest
from pydantic import BaseModel, ConfigDict, Field, computed_field

from open_scheduler.errors import NotFound, SeriesRejected, ValidationFailed
from open_scheduler.plugins import RuleCheck, RuleKind, RuleViolation, hookimpl
from open_scheduler.schemas import (
    BookingIn,
    BookingPatch,
    BookingTypeOut,
    BookingTypePatch,
    DurationRuleIn,
    PluginRuleIn,
    ResourceOut,
    RuleIn,
)
from open_scheduler.service import SchedulerSession
from open_scheduler.storage import Database

from ..plugins.kinds import KINDS
from .build import alloc, at, book, booking_type, place, problems, resource, workspace
from .series_build import repeat
from .test_plugin_field_types import session

TUESDAY, FRIDAY, SATURDAY, SUNDAY = 1, 4, 5, 6
WEEKEND = {"days": ["sat", "sun"]}
OUTSIDE = ("kinds.weekdays.outside", ("start",), WEEKEND)
UNAVAILABLE = {"name": "kinds.weekdays"}


def weekends(on_violation: Literal["reject", "warn"] = "reject", **params: Any) -> PluginRuleIn:
    return PluginRuleIn(kind="plugin", name="kinds.weekdays", on_violation=on_violation, params=params or WEEKEND)


def on_call(s: SchedulerSession, *rules: RuleIn) -> tuple[ResourceOut, BookingTypeOut]:
    """A pager in a workspace, and an on-call type with these rules (by default, weekends only)."""
    ws = workspace(s)
    pager = resource(s, "Pager")
    place(s, ws, pager)
    return pager, booking_type(s, ws, "On call", rules=list(rules) or [weekends()])


def marks(warnings: Any) -> list[tuple[str, dict[str, Any], bool]]:
    return [(w.code, w.params, w.overridden) for w in warnings]


def test_a_plugin_rule_rejects_a_tuesday_and_lets_a_saturday_through(db: Database) -> None:
    with session(db, KINDS) as s:
        pager, kind = on_call(s)
        assert book(s, kind, at(9, SATURDAY), at(17, SATURDAY), pager).warnings == []
        with pytest.raises(ValidationFailed) as error:
            book(s, kind, at(9, TUESDAY), at(17, TUESDAY), pager)
        assert problems(error.value) == [OUTSIDE]
        with pytest.raises(ValidationFailed):  # Sunday night into Monday
            book(s, kind, at(20, SUNDAY), at(32, SUNDAY), pager)


def test_override_rules_saves_it_with_the_warning_marked_overridden(db: Database) -> None:
    with session(db, KINDS) as s:
        pager, kind = on_call(s)
        saved = book(s, kind, at(9, TUESDAY), at(17, TUESDAY), pager, override_rules=True)
        assert marks(saved.warnings) == [("kinds.weekdays.outside", WEEKEND, True)]


def test_a_warn_rule_only_warns(db: Database) -> None:
    with session(db, KINDS) as s:
        pager, kind = on_call(s, weekends("warn"))
        saved = book(s, kind, at(9, TUESDAY), at(17, TUESDAY), pager)
        assert marks(saved.warnings) == [("kinds.weekdays.outside", WEEKEND, False)]


def test_series_check_the_rule_per_occurrence(db: Database) -> None:
    with session(db, KINDS) as s:
        pager, kind = on_call(s)
        weekly = repeat(s, kind, at(9, SATURDAY), at(17, SATURDAY), pager, rule="FREQ=WEEKLY;COUNT=3")
        assert len(weekly.bookings) == 3
        with pytest.raises(SeriesRejected) as error:
            repeat(s, kind, at(18, SATURDAY), at(20, SATURDAY), pager, rule="FREQ=DAILY;COUNT=3")
        [monday] = error.value.occurrences
        assert monday.start == at(18, SATURDAY + 2)
        assert [(i.code, i.path, i.params) for i in monday.problem.errors or []] == [
            ("kinds.weekdays.outside", ["start"], WEEKEND)
        ]
        with pytest.raises(SeriesRejected) as error:
            repeat(s, kind, at(9, FRIDAY), at(17, FRIDAY), pager, rule="FREQ=WEEKLY;COUNT=3")
        assert [o.start for o in error.value.occurrences] == [at(9, FRIDAY + 7 * week) for week in range(3)]


def test_a_dry_run_reports_the_rule_and_saves_nothing(db: Database) -> None:
    with session(db, KINDS) as s:
        pager, kind = on_call(s, weekends(), weekends("warn", days=["sat"]))
        tuesday = BookingIn(
            booking_type_id=kind.id, start=at(9, TUESDAY), end=at(17, TUESDAY), resources=[alloc(pager)]
        )
        with pytest.raises(ValidationFailed) as error:
            s.bookings.create(tuesday, dry_run=True)
        assert problems(error.value) == [OUTSIDE]
        sunday = tuesday.model_copy(update={"start": at(9, SUNDAY), "end": at(17, SUNDAY)})
        checked = s.bookings.create(sunday, dry_run=True)
        assert marks(checked.warnings) == [("kinds.weekdays.outside", {"days": ["sat"]}, False)]
        with pytest.raises(NotFound):
            s.bookings.get(checked.id)


def test_an_unknown_kind_and_bad_params_are_refused(db: Database) -> None:
    with session(db, KINDS) as s:
        ws = workspace(s)

        def refused(*rules: RuleIn) -> list[tuple[str, tuple[str | int, ...], dict[str, object]]]:
            with pytest.raises(ValidationFailed) as error:
                booking_type(s, ws, "T", rules=list(rules))
            return problems(error.value)

        unknown = PluginRuleIn(kind="plugin", name="nope.weekdays")
        assert refused(unknown) == [("rule.unknown_kind", ("rules", 0, "name"), {"name": "nope.weekdays"})]
        [(code, path, params)] = refused(weekends(days=[]))
        assert (code, path, params["reason"]) == ("value.invalid", ("rules", 0, "params", "days"), "too_short")
        [(code, path, params)] = refused(DurationRuleIn(kind="duration", min="PT1H"), weekends(days=["fri"], x=1))
        assert (code, path, params["reason"]) == ("value.invalid", ("rules", 1, "params", "x"), "extra_forbidden")
        _, kind = on_call(s, DurationRuleIn(kind="duration", min="PT1H"))
        with pytest.raises(ValidationFailed) as error:
            s.booking_types.update(kind.id, BookingTypePatch(rules=[unknown]))
        assert problems(error.value) == [("rule.unknown_kind", ("rules", 0, "name"), {"name": "nope.weekdays"})]
    with session(db) as s, pytest.raises(ValidationFailed) as error:
        booking_type(s, workspace(s, "Other"), rules=[weekends()])
    assert problems(error.value) == [("rule.unknown_kind", ("rules", 0, "name"), UNAVAILABLE)]


def test_params_are_stored_as_the_kinds_model_gives_them(db: Database) -> None:
    with session(db, KINDS) as s:
        _, kind = on_call(s, weekends(days=["sun", "sat", "sun"]))
        assert kind.rules == [weekends()]
        assert s.booking_types.get(kind.id).rules == [weekends()]


def test_without_the_plugin_its_rule_is_unavailable(db: Database) -> None:
    with session(db, KINDS) as s:
        pager, kind = on_call(s, weekends(), weekends("warn", days=["sat"]))
        made = book(s, kind, at(9, SATURDAY), at(17, SATURDAY), pager)
    with session(db) as s:
        stored = s.booking_types.get(kind.id)
        assert stored.rules == kind.rules  # as stored, never checked
        with pytest.raises(ValidationFailed) as error:
            book(s, kind, at(9, SATURDAY + 7), at(17, SATURDAY + 7), pager)
        assert problems(error.value) == [("rule.unavailable", (), UNAVAILABLE)]
        saved = book(s, kind, at(9, SATURDAY + 7), at(17, SATURDAY + 7), pager, override_rules=True)
        assert marks(saved.warnings) == [
            ("rule.unavailable", UNAVAILABLE, True),
            ("rule.unavailable", UNAVAILABLE, False),
        ]
        # an edit no rule can see passes; one that moves the booking is checked
        assert s.bookings.update(made.id, BookingPatch(description="Handover")).warnings == []
        with pytest.raises(ValidationFailed):
            s.bookings.update(made.id, BookingPatch(end=at(18, SATURDAY)))
        # the stored rules sent back pass; an edited one is an unknown kind
        assert s.booking_types.update(kind.id, BookingTypePatch(rules=stored.rules)).rules == kind.rules
        with pytest.raises(ValidationFailed) as error:
            s.booking_types.update(kind.id, BookingTypePatch(rules=[stored.rules[0], weekends("warn", days=["sun"])]))
        assert problems(error.value) == [("rule.unknown_kind", ("rules", 1, "name"), UNAVAILABLE)]


def test_moving_only_the_description_doesnt_trigger_the_rule(db: Database) -> None:
    """The kind gets `stored` and, like the core's kinds, checks only what the change moves (M2 spec §4.3)."""
    with session(db, KINDS) as s:
        pager, kind = on_call(s, DurationRuleIn(kind="duration", min="PT1H"))
        made = book(s, kind, at(9, TUESDAY), at(17, TUESDAY), pager)
        s.booking_types.update(kind.id, BookingTypePatch(rules=[weekends()]))
        assert s.bookings.update(made.id, BookingPatch(description="Handover")).warnings == []
        with pytest.raises(ValidationFailed) as error:
            s.bookings.update(made.id, BookingPatch(start=at(10, TUESDAY)))
        assert problems(error.value) == [OUTSIDE]


class MinDays(BaseModel):
    """Params by an alias, as a model for a JSON API often names them."""

    model_config = ConfigDict(extra="forbid")

    min_days: int = Field(alias="minDays", ge=1)


class WithHours(BaseModel):
    """A computed field joins the model's dump, which `extra="forbid"` then refuses."""

    model_config = ConfigDict(extra="forbid")

    days: int = Field(ge=1)

    @computed_field
    @property
    def hours(self) -> int:
        return self.days * 24


seen: list[object] = []


def note(rule: RuleCheck) -> list[RuleViolation]:
    seen.append(rule.params)
    return []


class ShapesPlugin:
    OPEN_SCHEDULER_NAME = "shapes"
    OPEN_SCHEDULER_REQUIRES = ">=0.1.0.dev0,<0.2"

    @hookimpl
    def rule_kinds(self) -> list[RuleKind]:
        return [RuleKind("shapes.aliased", MinDays, note), RuleKind("shapes.computed", WithHours, note)]


def test_a_kind_whose_model_doesnt_take_its_own_dump_still_runs(db: Database) -> None:
    """Review I2: params are stored as the kind's model gives them only if the model takes that form back, else as
    sent; either way the kind's check runs, rather than `rule.unavailable` on every booking."""
    rules = [
        PluginRuleIn(kind="plugin", name="shapes.aliased", params={"minDays": 2}),
        PluginRuleIn(kind="plugin", name="shapes.computed", params={"days": 2}),
    ]
    with session(db, ShapesPlugin()) as s:
        pager, kind = on_call(s, *rules)
        assert [rule.params for rule in kind.rules if isinstance(rule, PluginRuleIn)] == [{"minDays": 2}, {"days": 2}]
        seen.clear()
        assert book(s, kind, at(9, TUESDAY), at(17, TUESDAY), pager).warnings == []
        assert seen == [MinDays.model_validate({"minDays": 2}), WithHours(days=2)]


class NoParams(BaseModel):
    model_config = ConfigDict(extra="forbid")


def name_a_booking(rule: RuleCheck) -> list[RuleViolation]:  # pyright: ignore[reportUnusedParameter]
    return [RuleViolation("names.found", {"booking_ids": ["not-a-uuid"]}, ("start",))]


class NamesPlugin:
    OPEN_SCHEDULER_NAME = "names"
    OPEN_SCHEDULER_REQUIRES = ">=0.1.0.dev0,<0.2"

    @hookimpl
    def rule_kinds(self) -> list[RuleKind]:
        return [RuleKind("names.found", NoParams, name_a_booking)]


def test_booking_ids_that_arent_ids_name_no_booking(db: Database) -> None:
    """The core lists a finding's `booking_ids` as the user may see them (M3 spec §4.4); an entry that isn't an id
    names no booking, rather than a 500."""
    with session(db, NamesPlugin()) as s:
        pager, kind = on_call(s, PluginRuleIn(kind="plugin", name="names.found", params={}))
        with pytest.raises(ValidationFailed) as error:
            book(s, kind, at(9, TUESDAY), at(17, TUESDAY), pager)
        assert problems(error.value) == [
            ("names.found", ("start",), {"booking_ids": [], "private": 0, "other_workspaces": 0})
        ]

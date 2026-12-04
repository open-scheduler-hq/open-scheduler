# M4 Part B: Field Types and Rule Kinds Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Execution method chosen by the owner:** native (implemented in one session). Then a sub-agent on the Fable model
> reviews and tests the whole batch thoroughly, **before anything is committed**. The findings are fixed, and only then
> is the batch committed to `main` and pushed.

**Goal:** Part B of M4: plugins add field types and rule kinds that live inside the existing `field_defs` and `rules`
lists, and bring English and German text that `GET /v1/plugins` hands to UIs; the library's own server-side text moves
into message files (spec §7, §8, §9.1, §9.2).

**Architecture:**

- **Declarations and the registry:** `CustomFieldType(name, check, settings=None)` (defined in the engine, so the engine
  stays plain Python), `RuleKind(name, params, check)`, `RuleCheck` and `RuleViolation` (in the plugin layer, next to
  `BookingCheck`). The hooks `field_types()`, `rule_kinds()` and `messages()` are called once at startup and checked like
  part A's contributions; `Plugins` keeps `field_types`, `rule_kinds` and `messages`.
- **Field types:** `FieldDef.type` becomes a string (a core type or an active plugin's) and gains `settings`, checked
  against the type's model. `validate_field_defs()` and `validate_values()` take the registered types; `kept_values()`
  keeps the stored values of fields whose type is unavailable. The services pass the scheduler's types.
- **Rule kinds:** `PluginRuleIn` (`kind: "plugin"`) joins the `RuleIn` union; the engine's `Rule` union gains
  `PluginRule`, which `check_type_rules()` hands, in list order, to a callback. The built-in rules check becomes an
  object that holds the active kinds and builds that callback from the `BookingCheck`: an active kind's `check` gets a
  `RuleCheck`; a missing kind gives `rule.unavailable`. All their findings are `kind="rule"` and overridable.
- **Messages:** a plugin's `messages()` is `{locale: {key: text}}`; `GET /v1/plugins?locale=` picks each plugin's texts
  key by key: the locale, then its language, then English. The library's own server text (status names, the feeds'
  "Busy") lives in `open_scheduler/i18n/en.json` and `de.json`, read through `open_scheduler.i18n`.
- **The demo:** `demo.ticket` on Allocation and `demo.weekdays` on On-call, with English and German messages.

**Tech Stack:** as part A. Nothing new.

**Spec:** [`docs/specs/2026-12-03-m4-plugins-data-out.md`](../specs/2026-12-03-m4-plugins-data-out.md), and the
sections of it that apply to part B:

- §1.3 and §1.4 (done-when 5–6), §2.4 (`field_types`, `rule_kinds`, `messages`, `?locale=`), §2.5 (the part B hooks),
  §7, §8, §9.1, §9.2
- §14 (the `field.*` and `rule.*` codes), §15 (row B), §16 (field types and rule kinds through the whole booking path),
  §17 (guide section 13 for part B; the roadmap), §19

M1's to M3's specs, part A's plan and its ledgered rulings stay binding wherever this plan is silent.

## Global Constraints

- Everything in part A's Global Constraints still holds:
  - tenant-isolation checks and privacy-sweep probes for every new route (part B adds none; `GET /v1/plugins` gains a
    query parameter only)
  - SQLite and PostgreSQL
  - `just gen-client` after API changes
  - nothing committed before the Fable review
  - commits as `tony158`, with sign-off and no co-author trailer
- **Contribution names:** `<plugin>.<thing>`, `thing` matching `^[a-z][a-z0-9_]*$`, as part A checks them
  (`_check_name`).
- **Codes:** a field type's codes are in its plugin's namespace or core `field.*` codes; a rule kind's in its plugin's
  namespace or core `booking.*` codes (spec §7, §8). The core doesn't police them at run time (ruling below).
- **Server messages:** `{name}` placeholders only (spec §9.1).
- **Sizes:** a field definition's `settings` and a plugin rule's `params` are JSON objects of at most 4 KiB.

## Rulings made while planning

Each goes into the ledger as `Plan: Ruling: …` at setup.

1. **An unavailable type or kind that is sent back unchanged passes.** A field definition identical to a stored one
   (same key, type, settings and the rest) passes even when its type is unavailable, and so does a plugin rule identical
   to a stored one. Otherwise an admin couldn't edit any other field or rule of a type whose plugin is gone without
   deleting it (spec §7: "its fields keep their definitions"). Anything else that names an unknown type or kind is 422
   `field.unknown_type` / `rule.unknown_kind`, as the spec says. Cost if wrong: a few lines, and the owner can tighten
   it.
2. **`rule.unavailable` follows the rule's `on_violation`:** a reject rule rejects, a warn rule warns; both are
   overridable. Spec §8 says it "rejects"; its reason is that "a removed plugin never switches a rule off without anyone
   noticing", and a warning is noticed. Rejecting would make a removed plugin's warn-only rule block every booking of its
   type, which the rule itself never did. Cost if wrong: a warn rule whose plugin is gone lets bookings through with a
   warning instead of blocking them.
3. **Stored settings or params that the plugin's current model refuses** (the plugin changed its model) count as an
   unavailable type or kind, not as a 500: the field is kept read-only, the rule gives `rule.unavailable`. Cost if
   wrong: a plugin upgrade that breaks its stored settings makes its fields read-only until an admin fixes them.
4. **Every key a plugin translates must have an English text**, checked at startup, so the English fallback (spec
   §9.2) always has something to give. Cost if wrong: a plugin that ships only German text is refused.
5. **A plugin's check that raises propagates** (500, logged), as `validate_booking` does since M1. A broken plugin is
   loud, not silently skipped. Cost if wrong: a plugin bug blocks writes of the types that use it until it's fixed or
   switched off.
6. **Codes aren't policed at run time.** The spec's namespace rule for codes is documented and tested in the demo
   plugin, not enforced on every check. Cost if wrong: a sloppy plugin's codes reach clients, which then find no
   message for them.
7. **Plugin rules run on every check of their type**, like the built-in kinds' callers, and get `stored` in the
   `BookingCheck` to skip what the change doesn't move. The guide says so, and the demo's rule does it. Cost if wrong: a
   plugin that ignores `stored` re-checks unchanged bookings on every edit.
8. **The library's message files start with the status names and the feeds' "Busy"** (the keys part D will use);
   part D adds the CSV headers with the CSV code. Cost if wrong: none; keys arrive with their users.

## Review Focus

1. **A plugin removed after use:** a type with its field and its rule still reads (types, bookings, series,
   resources); a write keeps the field's stored value when it leaves it out or sends it unchanged; a different value is
   422 `field.type_unavailable`; the field's `required` isn't enforced; the rule gives `rule.unavailable` (reject or
   warn per `on_violation`), which `override_rules` overrides; and an admin can PATCH the type's other fields and rules
   while sending the stored ones back.
2. **Settings and params at the edges:** non-JSON values, more than 4 KiB, settings on a core type or on a plugin type
   without a model, a model with defaults and settings left out, a model that changed since the settings were stored.
3. **The whole booking path:** create, update, series (fields once, rules per occurrence), dry runs, `override_rules`
   (overrides plugin findings and `rule.unavailable`, never field errors), type changes.
4. **Locales:** `?locale=de`, `de-AT`, `DE`, an unknown locale, a key missing in German, a plugin with no messages;
   malformed `messages()` (a key outside the namespace, a non-string text, a locale that isn't one) stops startup.
5. **Private fields of a plugin type:** the M3 rules (`field.private`, redaction) apply to them as to core types, and
   an unavailable private field keeps its value for a user who can't see it.

---

## File Structure

| File | Change |
|---|---|
| `python/open-scheduler/src/open_scheduler/engine/fields.py` | `FieldDef.type: str`, `settings`; `CustomFieldType`; `validate_field_defs(defs, types, stored)`; `validate_values(defs, values, types)`; `kept_values()`; `model_issues()` |
| `python/open-scheduler/src/open_scheduler/engine/rules.py` | `PluginRule` in `Rule`; `Violation.overridable`; `check_type_rules(..., plugin_rule=)` |
| `python/open-scheduler/src/open_scheduler/plugins/spec.py` | hookspecs `field_types`, `rule_kinds`, `messages`; `RuleCheck`, `RuleViolation` |
| `python/open-scheduler/src/open_scheduler/plugins/declarations.py` | `RuleKind`; re-export `CustomFieldType` |
| `python/open-scheduler/src/open_scheduler/plugins/manager.py` | collect and check field types, rule kinds and messages; register the rules check object |
| `python/open-scheduler/src/open_scheduler/plugins/builtin_rules.py` | `TypeRulesCheck` with the plugin-rule callback |
| `python/open-scheduler/src/open_scheduler/plugins/__init__.py` | export the new names |
| `python/open-scheduler/src/open_scheduler/i18n/__init__.py`, `en.json`, `de.json` | new: server messages |
| `python/open-scheduler/src/open_scheduler/schemas.py` | `PluginRuleIn` in `RuleIn`; `PluginOut.field_types`, `rule_kinds`, `messages` |
| `python/open-scheduler/src/open_scheduler/service/__init__.py` | `plugins(locale)` |
| `python/open-scheduler/src/open_scheduler/api/routes/plugins.py` | `?locale=` |
| `python/open-scheduler/src/open_scheduler/service/booking_types.py`, `resource_types.py` | pass the types; check plugin rules; store params parsed |
| `python/open-scheduler/src/open_scheduler/service/bookings.py`, `series.py`, `resources.py`, `booking_steps.py` | `kept_values()`, types into `validate_values()` |
| `python/open-scheduler/tests/plugins/kinds.py` | new: the test plugin `kinds` (`kinds.code`, `kinds.weekdays`, messages) |
| `python/open-scheduler/tests/...` | tests named in each task |
| `examples/fastapi/src/demo_host/plugin.py`, `seed.py`, `tests/test_plugin.py`, `README.md` | the demo's part B |
| `docs/getting-started.md`, `docs/roadmap.md`, `openapi.json`, `js/core/src/api/schema.ts` | docs and the generated client |

---

### Task 1: Declarations, hooks and the registry

**Files:**
- Modify: `engine/fields.py` (only `CustomFieldType` in this task), `plugins/spec.py`, `plugins/declarations.py`,
  `plugins/manager.py`, `plugins/__init__.py`
- Create: `python/open-scheduler/tests/plugins/kinds.py`
- Test: `python/open-scheduler/tests/plugins/test_contributions_b.py`

**Interfaces:**
- Produces:
  - `open_scheduler.engine.fields.CustomFieldType(name: str, check: Callable[[object, Any], tuple[str, Mapping[str, object]] | None], settings: type[BaseModel] | None = None)` (frozen dataclass)
  - `open_scheduler.plugins.spec.RuleViolation(code: str, params: Mapping[str, object] = {}, path: tuple[str | int, ...] = ())`
  - `open_scheduler.plugins.spec.RuleCheck(booking: BookingCheck, params: Any, rejects: bool, index: int)`
  - `open_scheduler.plugins.declarations.RuleKind(name: str, params: type[BaseModel], check: Callable[[RuleCheck], Sequence[RuleViolation]])`
  - `Plugins.field_types: dict[str, CustomFieldType]`, `Plugins.rule_kinds: dict[str, RuleKind]`,
    `Plugins.messages: dict[str, dict[str, dict[str, str]]]` (plugin → locale, lowercased → key → text),
    `Plugins.field_type_declarations`, `Plugins.rule_kind_declarations` (tuples of `(plugin, declaration)`)
  - all of `CustomFieldType`, `RuleKind`, `RuleCheck`, `RuleViolation` exported from `open_scheduler.plugins`

- [ ] **Step 1: The test plugin `kinds`**

```python
"""The library's test plugin `kinds` (M4 spec, part B): the field type `kinds.code` (an upper-case code, its pattern a
setting) and the rule kind `kinds.weekdays` (only on these weekdays), with English and German messages. Tests pass it in
`plugins=` where they need it; a scheduler without it sees its types and rules as unavailable."""

import re
from datetime import timedelta
from typing import Literal
from zoneinfo import ZoneInfo

from pydantic import BaseModel, ConfigDict, Field, field_validator

from open_scheduler.plugins import CustomFieldType, RuleCheck, RuleKind, RuleViolation, hookimpl

__all__ = ["CODE", "DAYS", "KINDS", "WEEKDAYS", "KindsPlugin"]

DAYS: tuple[str, ...] = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")


class CodeSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")

    pattern: str = Field(default=r"[A-Z]{2,5}-[0-9]+", max_length=100)

    @field_validator("pattern")
    @classmethod
    def _compiles(cls, value: str) -> str:
        re.compile(value)  # re.error is a ValueError: a validation error
        return value


def check_code(value: object, settings: CodeSettings) -> tuple[str, dict[str, object]] | None:
    if not isinstance(value, str) or len(value) > 100 or re.fullmatch(settings.pattern, value) is None:
        return "kinds.code.invalid", {"pattern": settings.pattern}
    return None


class WeekdayParams(BaseModel):
    model_config = ConfigDict(extra="forbid")

    days: list[Literal["mon", "tue", "wed", "thu", "fri", "sat", "sun"]] = Field(min_length=1, max_length=7)


def check_weekdays(rule: RuleCheck) -> list[RuleViolation]:
    """Every local day the booking touches is one of `days`. Like the core's rules, only what the change moves."""
    check = rule.booking
    candidate, stored = check.candidate, check.stored
    if stored is not None and stored.booking_type_id == candidate.booking_type_id:
        if (stored.start, stored.end) == (candidate.start, candidate.end):
            return []
    zone = ZoneInfo(check.time_zone)
    day, last = candidate.start.astimezone(zone).date(), (candidate.end - timedelta(microseconds=1)).astimezone(zone).date()
    allowed = {DAYS.index(name) for name in rule.params.days}
    for _ in range(7):  # a week touches every weekday
        if day.weekday() not in allowed:
            return [RuleViolation("kinds.weekdays.outside", {"days": list(rule.params.days)}, ("start",))]
        if day >= last:
            break
        day += timedelta(days=1)
    return []


CODE = CustomFieldType("kinds.code", check_code, CodeSettings)
WEEKDAYS = RuleKind("kinds.weekdays", WeekdayParams, check_weekdays)
MESSAGES = {
    "en": {"kinds.code.invalid": "A code like {pattern}", "kinds.weekdays.outside": "Only on {days}"},
    "de": {"kinds.code.invalid": "Ein Code wie {pattern}"},
}


class KindsPlugin:
    OPEN_SCHEDULER_NAME = "kinds"
    OPEN_SCHEDULER_REQUIRES = ">=0.1.0.dev0,<0.2"

    @hookimpl
    def field_types(self) -> list[CustomFieldType]:
        return [CODE]

    @hookimpl
    def rule_kinds(self) -> list[RuleKind]:
        return [WEEKDAYS]

    @hookimpl
    def messages(self) -> dict[str, dict[str, str]]:
        return MESSAGES


KINDS = KindsPlugin()
```

- [ ] **Step 2: Write the failing registry tests** in `tests/plugins/test_contributions_b.py`:
  - `test_field_types_rule_kinds_and_messages_are_kept` — `Plugins([KINDS], load_entry_points=False)` has
    `field_types == {"kinds.code": CODE}`, `rule_kinds == {"kinds.weekdays": WEEKDAYS}`, and
    `messages["kinds"]["de"] == {"kinds.code.invalid": "Ein Code wie {pattern}"}`.
  - `test_a_field_type_outside_the_namespace_stops_startup` (`"other.code"`), `test_two_field_types_with_one_name`,
    `test_a_field_type_without_a_callable_check`, `test_settings_that_arent_a_model` (`settings=dict`),
    `test_a_rule_kind_whose_params_arent_a_model`, `test_two_rule_kinds_with_one_name`: each `pytest.raises(PluginError,
    match="plugin 'x'.*…")`, built with a small throwaway plugin class per test (`OPEN_SCHEDULER_NAME = "x"`).
  - `test_messages_are_checked` (parametrized): not a dict; a locale that isn't one (`"EN_us"`, `""`); a key outside
    the namespace (`"y.text"`); a text that isn't a string; a German key with no English text. Each stops startup with
    the plugin's name in the message.
  - `test_locales_are_kept_lowercase` — `{"en": …, "de-AT": …}` is kept under `"de-at"`.
  - `test_the_public_api_has_the_part_b_names` — `from open_scheduler.plugins import CustomFieldType, RuleCheck,
    RuleKind, RuleViolation`.

Run: `cd python && uv run pytest -p no:cacheprovider open-scheduler/tests/plugins/test_contributions_b.py`
Expected: FAIL (ImportError: `CustomFieldType`)

- [ ] **Step 3: Implement**
  - `engine/fields.py`: `CustomFieldType` (frozen dataclass, docstring from the spec §7), in `__all__`.
  - `plugins/spec.py`: `RuleViolation` and `RuleCheck` (frozen dataclasses) after `BookingCheck`; hookspecs
    `field_types() -> list[CustomFieldType]`, `rule_kinds() -> list[RuleKind]`,
    `messages() -> dict[str, dict[str, str]]`, documented as "called once at startup".
  - `plugins/declarations.py`: `RuleKind`; `from ..engine.fields import CustomFieldType` re-exported.
  - `plugins/manager.py` in `_collect`, after the actions:
    - `self.field_type_declarations = tuple(self._declared("field_types", CustomFieldType, "field type"))`,
      `_check_unique(…, "field type")`, `_check_callable(plugin, t, "check")`, `_check_model(plugin, t, "settings",
      optional=True)`; `self.field_types = {t.name: t for _, t in …}`.
    - the same for rule kinds (`params` required).
    - `self.messages = {plugin: _checked_messages(plugin, value) for plugin, value in self._results("messages")}`.
    - `_check_unique`'s parameter type widens to any declaration with a `name`.
    - `_check_model(plugin, declaration, attribute, *, optional=False)`: the attribute is a subclass of
      `pydantic.BaseModel` (or None when optional), else `PluginError(f"plugin {plugin!r}: the {what} {name!r} needs a
      Pydantic model as {attribute}, not {value!r}")`.
    - `_checked_messages(plugin, value) -> dict[str, dict[str, str]]`: a dict of locales (`^[a-z]{2,3}(-[a-z0-9]{1,8})*$`
      after lowercasing) to dicts of keys (`^<plugin>(\.[a-z0-9_]+)+$`) to strings of at most 2000 characters; every
      key of every locale also in `en`.
  - `plugins/__init__.py`: export the four names.

- [ ] **Step 4: Run the tests** — same command. Expected: PASS. Then `uv run pytest -p no:cacheprovider
  open-scheduler/tests/plugins` — Expected: PASS.

---

### Task 2: Messages in `GET /v1/plugins`, and the server's message files

**Files:**
- Create: `python/open-scheduler/src/open_scheduler/i18n/__init__.py`, `en.json`, `de.json`
- Modify: `schemas.py` (`PluginOut`), `service/__init__.py` (`plugins`), `api/routes/plugins.py`
- Test: `python/open-scheduler/tests/test_i18n.py`, `python/open-scheduler/tests/api/test_plugins_api.py` (or the part A
  module that tests `GET /v1/plugins`: add there)

**Interfaces:**
- Produces: `open_scheduler.i18n.pick(by_locale: Mapping[str, Mapping[str, str]], locale: str) -> dict[str, str]`;
  `open_scheduler.i18n.messages(locale: str) -> dict[str, str]`; `open_scheduler.i18n.text(key: str, locale: str,
  **params: object) -> str`; `PluginOut.field_types: list[str]`, `rule_kinds: list[str]`, `messages: dict[str, str]`;
  `SchedulerSession.plugins(locale: str = "en")`.

- [ ] **Step 1: Write the failing tests**
  - `tests/test_i18n.py`:
    - `test_the_message_files_have_the_same_keys` — the two JSON files' key sets are equal and non-empty, every value a
      non-empty string.
    - `test_server_messages_use_plain_placeholders_only` — no value matches `r"\{\s*\w+\s*,"` (ICU's plural/select).
    - `test_pick_falls_back_key_by_key` — `pick({"en": {"a": "A", "b": "B"}, "de": {"a": "Ä"}, "de-at": {"b": "Bö"}},
      "de-AT") == {"a": "Ä", "b": "Bö"}`; `"DE"` gives `{"a": "Ä", "b": "B"}`; `"fr"` gives English; `{}` gives `{}`.
    - `test_text_fills_placeholders` — `text("status.confirmed", "de") == "Bestätigt"`; a key with `{name}` filled;
      an unknown key raises `KeyError`.
  - In the `GET /v1/plugins` API tests (client with `plugins=[KINDS]`):
    - `test_plugins_lists_field_types_rule_kinds_and_messages` — the `kinds` entry has `field_types == ["kinds.code"]`,
      `rule_kinds == ["kinds.weekdays"]`, English messages by default.
    - `test_plugins_messages_follow_the_locale` — `?locale=de` gives the German code text and the English weekdays text
      (fallback key by key); `?locale=de-AT` the same; `?locale=xx` English; `?locale=` with 40 characters is 422.

Run: `cd python && uv run pytest -p no:cacheprovider open-scheduler/tests/test_i18n.py open-scheduler/tests/api -k plugins`
Expected: FAIL (ModuleNotFoundError: `open_scheduler.i18n`)

- [ ] **Step 2: Implement**
  - `en.json`: `{"status.requested": "Requested", "status.confirmed": "Confirmed", "status.declined": "Declined",
    "status.cancelled": "Cancelled", "feed.busy": "Busy"}`; `de.json`: `Angefragt`, `Bestätigt`, `Abgelehnt`,
    `Storniert`, `Belegt`.
  - `i18n/__init__.py`: `LOCALES = ("en", "de")`; `pick()` (the locale lowercased, then its language, then `en`, each
    overriding the one before, key by key); `messages(locale)` = `pick` over the two files, read once with
    `importlib.resources` and cached; `text(key, locale, **params)` = `messages(locale)[key].format_map(params)`.
  - `PluginOut`: the three fields, documented ("`messages`: the plugin's texts in the asked locale, falling back key by
    key to English, so a UI translates its codes without loading its code").
  - `SchedulerSession.plugins(locale="en")`: field types and rule kinds by plugin from the declarations, `messages=
    pick(registry.messages.get(name, {}), locale)`.
  - The route: `locale: Annotated[str, Query(min_length=2, max_length=35, pattern=r"^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$")] = "en"`.

- [ ] **Step 3: Run the tests** — same command. Expected: PASS. Then `just gen-client` and
  `cd python && uv run pytest -p no:cacheprovider open-scheduler/tests/test_openapi_drift.py` — Expected: PASS.

---

### Task 3: Field types in the engine

**Files:**
- Modify: `python/open-scheduler/src/open_scheduler/engine/fields.py`
- Test: `python/open-scheduler/tests/engine/test_field_types.py`

**Interfaces:**
- Consumes: `CustomFieldType` (Task 1).
- Produces:
  - `FieldDef.type: str` (pattern `^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)?$`, at most 100 characters; the description
    lists the core types), `FieldDef.settings: dict[str, Any] | None` (JSON, at most 4 KiB)
  - `CORE_TYPES: frozenset[str]`
  - `validate_field_defs(defs, types: Mapping[str, CustomFieldType] | None = None, stored: Sequence[FieldDef] = ()) -> list[Issue]`
  - `validate_values(defs, values, types: Mapping[str, CustomFieldType] | None = None) -> list[Issue]`
  - `kept_values(defs, types, stored: Mapping[str, object], sent: Mapping[str, object]) -> tuple[dict[str, object], list[Issue]]`
  - `model_issues(model: type[BaseModel], data: object, path: tuple[str | int, ...]) -> list[Issue]`

- [ ] **Step 1: Write the failing tests** (`tests/engine/test_field_types.py`, using `CODE` from the test plugin):

```python
TYPES = {"kinds.code": CODE}
TICKET = FieldDef(key="ticket", label="Ticket", type="kinds.code")


def test_a_plugin_type_is_known_only_when_active() -> None:
    assert validate_field_defs([TICKET], TYPES) == []
    assert validate_field_defs([TICKET], {}) == [
        Issue("field.unknown_type", ("field_defs", 0, "type"), {"type": "kinds.code"})
    ]


def test_an_unavailable_definition_sent_back_unchanged_passes() -> None:
    assert validate_field_defs([TICKET], {}, stored=[TICKET]) == []
    changed = TICKET.model_copy(update={"label": "Issue"})
    assert [i.code for i in validate_field_defs([changed], {}, stored=[TICKET])] == ["field.unknown_type"]


def test_settings_are_checked_against_the_types_model() -> None:
    good = TICKET.model_copy(update={"settings": {"pattern": "[A-Z]+"}})
    bad = TICKET.model_copy(update={"settings": {"pattern": "("}})
    extra = TICKET.model_copy(update={"settings": {"colour": "red"}})
    assert validate_field_defs([good], TYPES) == []
    [issue] = validate_field_defs([bad], TYPES)
    assert (issue.code, issue.path) == ("value.invalid", ("field_defs", 0, "settings", "pattern"))
    [issue] = validate_field_defs([extra], TYPES)
    assert (issue.path, issue.params["reason"]) == (("field_defs", 0, "settings", "colour"), "extra_forbidden")


def test_settings_on_a_type_that_takes_none_are_refused() -> None:
    text = FieldDef(key="note", label="Note", type="text", settings={"a": 1})
    assert validate_field_defs([text], TYPES) == [
        Issue("value.invalid", ("field_defs", 0, "settings"), {"reason": "settings_not_allowed"})
    ]


def test_settings_are_json_of_at_most_4_kib() -> None:
    with pytest.raises(ValidationError, match="larger than 4096 bytes"):
        FieldDef(key="t", label="T", type="kinds.code", settings={"pattern": "x" * 4100})


def test_a_plugin_types_check_gives_its_code() -> None:
    assert validate_values([TICKET], {"ticket": "OPS-12"}, TYPES) == []
    assert validate_values([TICKET], {"ticket": "12"}, TYPES) == [
        Issue("kinds.code.invalid", ("fields", "ticket"), {"pattern": "[A-Z]{2,5}-[0-9]+"})
    ]


def test_an_unavailable_field_is_never_required_nor_checked() -> None:
    required = TICKET.model_copy(update={"required": True})
    assert validate_values([required], {}, {}) == []
    assert validate_values([required], {"ticket": 12}, {}) == []  # kept_values decides


def test_kept_values_keep_an_unavailable_fields_stored_value() -> None:
    stored = {"ticket": "OPS-1", "note": "x"}
    note = FieldDef(key="note", label="Note", type="text")
    assert kept_values([TICKET, note], {}, stored, {"note": "y"}) == ({"note": "y", "ticket": "OPS-1"}, [])
    assert kept_values([TICKET, note], {}, stored, {"ticket": "OPS-1"}) == ({"ticket": "OPS-1"}, [])
    values, issues = kept_values([TICKET], {}, stored, {"ticket": "OPS-2"})
    assert issues == [Issue("field.type_unavailable", ("fields", "ticket"), {"type": "kinds.code"})]
    assert kept_values([TICKET], TYPES, stored, {}) == ({}, [])  # active: the write decides
```

  Plus: `test_settings_the_model_now_refuses_make_the_type_unavailable` (stored settings `{"pattern": "("}` given
  directly to `validate_values` and `kept_values`: treated as unavailable), and
  `test_model_issues_follow_the_request_body_codes` (a missing required param: code `value.invalid`, `reason`
  `missing`, path under the prefix).

Run: `cd python && uv run pytest -p no:cacheprovider open-scheduler/tests/engine/test_field_types.py`
Expected: FAIL (`FieldDef.type` refuses `"kinds.code"`)

- [ ] **Step 2: Implement** in `engine/fields.py`:
  - `CORE_TYPES = frozenset(t.value for t in FieldType)`; `FieldDef.type: str` with the pattern; `settings`, an
    `Annotated[dict[str, Any], AfterValidator(_json_object_size)]` (the same check as `schemas._metadata_size`, with
    `MAX_SETTINGS_BYTES = 4 * 1024` and the message "settings are larger than {max_bytes} bytes").
  - `_custom(definition, types) -> tuple[CustomFieldType, BaseModel | None] | None`: the active type and its parsed
    settings; None for a core type; raises nothing — an unknown type, or stored settings its model refuses, give the
    sentinel `_UNAVAILABLE` (ruling 3).
  - `validate_field_defs`: the existing checks with `"select"` compared as a string; then per definition: a core type
    with `settings` → `settings_not_allowed`; a plugin type: unknown → `field.unknown_type` unless an equal definition
    is in `stored` (ruling 1); known without a model and with settings → `settings_not_allowed`; known with a model →
    `model_issues(model, settings or {}, ("field_defs", i, "settings"))`.
  - `validate_values`: unavailable fields are skipped (never required); a plugin type's non-None value goes to its
    `check(value, parsed_settings)`, whose `(code, params)` becomes `Issue(code, ("fields", key), dict(params))`.
  - `kept_values` as the tests say.
  - `model_issues`: `model.model_validate(data)`; each pydantic error becomes `Issue("value.invalid", (*path,
    *error["loc"]), {"reason": error["type"], **plain(ctx)})`, as `api/problems._pydantic_item` codes request bodies.

- [ ] **Step 3: Run the tests** — same command, then `uv run pytest -p no:cacheprovider open-scheduler/tests/engine
  open-scheduler/tests/service/test_booking_types.py open-scheduler/tests/service/test_resource_types.py`.
  Expected: PASS (core types behave as before).

---

### Task 4: Field types through the services and the API

**Files:**
- Modify: `service/booking_types.py`, `service/resource_types.py`, `service/bookings.py`, `service/series.py`,
  `service/resources.py`, `service/booking_steps.py`
- Test: `python/open-scheduler/tests/service/test_plugin_field_types.py`, `tests/api/test_plugin_field_types_api.py`

**Interfaces:**
- Consumes: Task 3's functions; `ctx.plugins.field_types`.

- [ ] **Step 1: Write the failing service tests** with two schedulers on one database: `with_kinds =
  Scheduler(db, Decided(), plugins=[KINDS], load_entry_points=False)` and `without = Scheduler(db, Decided(),
  load_entry_points=False)`:
  - `test_a_type_with_a_plugin_field_saves_good_values_and_refuses_bad_ones` — booking type with `ticket`
    (`kinds.code`); a booking with `OPS-12` saves; `12` raises `ValidationFailed` with
    `kinds.code.invalid` at `("fields", "ticket")`; the same through a resource type and a resource.
  - `test_an_unknown_field_type_is_refused` — `without` can't create the type: `field.unknown_type` at
    `field_defs.0.type`.
  - `test_series_and_dry_runs_check_plugin_fields` — a series with a bad ticket is refused once (not per occurrence);
    a dry run reports the same issue and saves nothing.
  - `test_without_the_plugin_its_fields_read_and_keep_their_values` — made with `with_kinds`, read with `without`:
    the type lists the field, the booking shows its value; an update without `fields`, with `fields` that leave
    `ticket` out, and with it unchanged all keep `OPS-12`; a different value is `field.type_unavailable`; a required
    `ticket` isn't enforced on a new booking; other fields stay writable; a resource behaves the same.
  - `test_an_admin_edits_a_type_whose_plugin_is_gone` — `without` PATCHes the type's `field_defs` sending the stored
    `ticket` back plus a new `note` field: saved; changing `ticket`'s label is `field.unknown_type`.
  - `test_a_private_plugin_field_follows_the_private_rules` — a private `kinds.code` field: redacted for a viewer
    without `booking.view_private`, `field.private` when they send it, kept when they don't.

Run: `cd python && uv run pytest -p no:cacheprovider open-scheduler/tests/service/test_plugin_field_types.py`
Expected: FAIL (`field.unknown_type` isn't raised; `kinds.code.invalid` isn't checked)

- [ ] **Step 2: Implement**
  - `booking_types.py` and `resource_types.py`: `validate_field_defs(data.field_defs, self._ctx.plugins.field_types)` on
    create; on update `validate_field_defs(patch.field_defs, types, stored=<the type's current defs>)`.
  - `booking_steps.business_issues`: `validate_values(plan.defs, plan.fields, ctx_types)`; `Plan` gains
    `types: Mapping[str, CustomFieldType]` (default `{}`), set by its builders from `self._ctx.plugins.field_types`.
  - `bookings.py` create: `fields, kept = kept_values(defs, types, {}, data.fields)`; update, where `written` is
    known: `kept_values(defs, types, booking.fields, written)`; their issues join the write's issues so all are reported
    at once. `series.py` the same at create and at both updates that take `fields`. `resources.py` the same around its
    two `validate_values` calls.
  - Nothing else changes for core types: every new parameter defaults to "no plugin types".

- [ ] **Step 3: Run the tests** — same command. Expected: PASS.

- [ ] **Step 4: The API test** (`tests/api/test_plugin_field_types_api.py`, client with `plugins=[KINDS]`): POST a type
  with `{"key": "ticket", "label": "Ticket", "type": "kinds.code", "settings": {"pattern": "[A-Z]+-[0-9]+"}}`; POST a
  booking with `12` → 422, `errors[0] == {"code": "kinds.code.invalid", "path": ["fields", "ticket"], "params":
  {"pattern": "[A-Z]+-[0-9]+"}}`; settings of 5000 bytes → 422 `value.invalid` at `["field_defs", 0, "settings"]`.
  Run: `uv run pytest -p no:cacheprovider open-scheduler/tests/api/test_plugin_field_types_api.py` — Expected: PASS.

- [ ] **Step 5: The client and the whole suite** — `just gen-client` (`FieldDef.type` becomes `string`, `settings`
  appears); `just lint`; `cd python && uv run pytest -p no:cacheprovider open-scheduler/tests`.
  Expected: lint exit 0; all pass.

---

### Task 5: Rule kinds

**Files:**
- Modify: `schemas.py` (`PluginRuleIn`, `RuleIn`), `service/booking_types.py` (checks, storing, `type_rules`),
  `engine/rules.py`, `plugins/builtin_rules.py`, `plugins/manager.py`
- Test: `python/open-scheduler/tests/engine/test_plugin_rules.py`,
  `python/open-scheduler/tests/service/test_plugin_rule_kinds.py`, `tests/api/test_plugin_rule_kinds_api.py`

**Interfaces:**
- Consumes: `RuleKind`, `RuleCheck`, `RuleViolation` (Task 1); `model_issues` (Task 3).
- Produces:
  - `schemas.PluginRuleIn(kind: Literal["plugin"], name: str, on_violation: OnViolation = "reject", params: dict[str, Any] = {})`
    (`name` `^[a-z][a-z0-9]{1,31}\.[a-z][a-z0-9_]*$`, `params` JSON of at most 4 KiB)
  - `engine.rules.PluginRule(name: str, params: Mapping[str, object], on_violation: OnViolation = REJECT)`;
    `Rule` includes it
  - `engine.rules.Violation.overridable: bool | None = None` (None: decided by the code, as before)
  - `check_type_rules(..., plugin_rule: Callable[[int, PluginRule], Sequence[Violation]] | None = None)`
  - `plugins.builtin_rules.TypeRulesCheck` with `kinds: Mapping[str, RuleKind]`

- [ ] **Step 1: Write the failing engine test** (`tests/engine/test_plugin_rules.py`):
  - `test_plugin_rules_run_in_list_order_with_the_built_in_kinds` — rules `[DurationRule(min=PT2H), PluginRule("x.a",
    {}), NoticeRule(min=P1D)]` on a 1-hour booking starting now: the callback receives `(1, PluginRule("x.a", {}))`, and
    the codes come out as `["booking.too_short", "x.a.bad", "booking.too_soon"]`.
  - `test_without_a_callback_a_plugin_rule_is_unavailable` — `rule.unavailable`, `reject` per `on_violation`,
    `overridable=True`, `params == {"name": "x.a"}`.

- [ ] **Step 2: Write the failing service tests** (`tests/service/test_plugin_rule_kinds.py`, schedulers as in Task 4,
  On-call-like type with `{"kind": "plugin", "name": "kinds.weekdays", "params": {"days": ["sat", "sun"]}}`):
  - `test_a_plugin_rule_rejects_a_tuesday_and_lets_a_saturday_through` — `Conflict`/`ValidationFailed` as the core's
    rules reject today, with the finding `kinds.weekdays.outside`, `kind="rule"`, `params {"days": ["sat", "sun"]}`.
  - `test_override_rules_saves_it_with_the_warning_marked_overridden`.
  - `test_a_warn_rule_only_warns`.
  - `test_series_check_the_rule_per_occurrence` — a weekly series from a Saturday saves; one from a Friday is refused
    with the occurrence named, as M2's series do.
  - `test_a_dry_run_reports_the_rule_and_saves_nothing`.
  - `test_an_unknown_kind_and_bad_params_are_refused` — `rule.unknown_kind` at `rules.0.name`; `{"days": []}` →
    `value.invalid` at `rules.0.params.days`; `{"days": ["fri"], "x": 1}` → `rules.0.params.x`.
  - `test_params_are_stored_as_the_kinds_model_gives_them` — what the type returns.
  - `test_without_the_plugin_its_rule_is_unavailable` — `without`: a booking of the type gets `rule.unavailable`
    (rejects; overridable; a warn rule warns); the type still reads with the rule's params as stored; PATCHing the type's
    rules with the stored rule sent back passes, an edited one is `rule.unknown_kind`.
  - `test_moving_only_the_description_doesnt_trigger_the_demo_style_rule` — the rule's `stored` check works.

Run: `cd python && uv run pytest -p no:cacheprovider open-scheduler/tests/engine/test_plugin_rules.py open-scheduler/tests/service/test_plugin_rule_kinds.py`
Expected: FAIL (`PluginRule` doesn't exist; `kind: "plugin"` is refused)

- [ ] **Step 3: Implement**
  - `schemas.py`: `PluginRuleIn`, documented as spec §8 says; `RuleIn` gains it (discriminator `kind` stays).
  - `booking_types.py`: on create and update, for each `PluginRuleIn` at index i: unknown → `rule.unknown_kind` at
    `("rules", i, "name")` unless its JSON equals a stored rule (ruling 1); known → `model_issues(kind.params,
    rule.params, ("rules", i, "params"))`. `_dump_rules` stores a known kind's params as
    `kind.params.model_validate(rule.params).model_dump(mode="json")`. `_rule()` maps `"plugin"` to
    `PluginRule(item["name"], item.get("params") or {}, on_violation)`.
  - `engine/rules.py`: `PluginRule`; `Violation.overridable`; in `check_type_rules`, `for index, rule in
    enumerate(rules.rules)` and `case PluginRule(): found.extend(plugin_rule(index, rule) if plugin_rule else
    [_unavailable(rule, reject)])` where `_unavailable` is `Violation("rule.unavailable", reject, {"name": rule.name},
    (), overridable=True)`.
  - `builtin_rules.py`: `TypeRulesCheck` (class attribute `OPEN_SCHEDULER_REQUIRES`; `kinds = {}`;
    `@hookimpl(tryfirst=True) def validate_booking(self, check)`), whose callback parses the stored params with the
    kind's model (refused → `rule.unavailable`, ruling 3), calls `kind.check(RuleCheck(check, params, reject, index))`
    and turns each `RuleViolation` into `Violation(code, reject, dict(params), path, overridable=True)`. Findings take
    `overridable = v.overridable if v.overridable is not None else v.code in OVERRIDABLE`.
  - `manager.py`: `self._rules = builtin_rules.TypeRulesCheck()` registered as `open_scheduler.rules`; after
    `_collect()`, `self._rules.kinds = self.rule_kinds`.

- [ ] **Step 4: Run the tests** — same command. Expected: PASS.

- [ ] **Step 5: The API test** (`tests/api/test_plugin_rule_kinds_api.py`): a Tuesday booking is 409/422 as the core's
  rule findings are today, with the plugin's code in `conflicts`/`errors`; with `override_rules: true` it's 201 and the
  warning has `overridden: true`; `{"kind": "plugin", "name": "nope.x"}` is 422 `rule.unknown_kind` at
  `["rules", 0, "name"]`. Then `just gen-client`, `just lint`, and the whole Python suite.
  Expected: all pass.

---

### Task 6: The demo, the guide and the roadmap

**Files:**
- Modify: `examples/fastapi/src/demo_host/plugin.py`, `seed.py`, `examples/fastapi/tests/test_plugin.py`,
  `examples/fastapi/README.md`, `docs/getting-started.md`, `python/open-scheduler/tests/test_docs.py`, `docs/roadmap.md`

- [ ] **Step 1: Write the failing demo tests** (`examples/fastapi/tests/test_plugin.py`):
  - `test_done_when_5_the_allocation_ticket` — through the HTTP API as the seed's planner: an Allocation with
    `{"ticket": "OPS-12"}` is 201; `{"ticket": "12"}` is 422 with `demo.ticket.invalid` at `["fields", "ticket"]`.
  - `test_done_when_6_on_call_only_on_weekends` — Bob's On-call shift moved to a Tuesday is refused with
    `demo.weekdays.outside`; Alice saves it with `override_rules` and the warning is `overridden`.
  - `test_the_plugin_lists_its_types_kinds_and_texts` — `GET /v1/plugins?locale=de` has the German weekdays text.

Run: `cd examples/fastapi && uv run pytest -p no:cacheprovider tests/test_plugin.py`
Expected: FAIL

- [ ] **Step 2: Implement**
  - `plugin.py`: `TicketSettings` (pattern, default `[A-Z][A-Z0-9]*-[0-9]+`, compiled to check it; values of at most 100
    characters), `TICKET = CustomFieldType("demo.ticket", check_ticket, TicketSettings)`; `WeekdayParams`, `WEEKDAYS =
    RuleKind("demo.weekdays", WeekdayParams, check_weekdays)` (as the test plugin's, checking only what the change
    moves); `MESSAGES` in English and German: `demo.ticket.invalid` ("A ticket looks like ABC-123" / "Ein Ticket sieht
    so aus: ABC-123"), `demo.weekdays.outside` ("On-call shifts only on {days}" / "Bereitschaft nur am {days}"); the
    hooks on `DemoPlugin`; the module docstring lists part B's additions.
  - `seed.py`: Allocation's `field_defs` has `ticket` (`demo.ticket`); the Apollo, Zephyr and redesign allocations get
    tickets (`APO-7`, `ZEP-3`, `WEB-42`) for part C's bar text; On-call's `rules` has the weekdays rule (Saturday,
    Sunday). Every seeded On-call shift lies on a weekend; if one doesn't, move it, never override in the seed.
  - `README.md`: what the demo plugin adds in part B.
  - `docs/getting-started.md` §13: "Field types", "Rule kinds" and "Messages" subsections, each with the demo's code,
    what happens when the plugin is gone, the `stored` advice (ruling 7) and the 4 KiB limit; `test_docs.py` asserts
    the new sentences, as for part A.
  - `docs/roadmap.md`: part B done.

- [ ] **Step 3: Run everything**
  - `cd examples/fastapi && uv run pytest -p no:cacheprovider` — Expected: PASS.
  - `just lint`; `just gen-client` (no diff); `just test`.
  - `OS_TEST_POSTGRES_VERSION=15 just test-pg open-scheduler/tests -m postgres -p no:cacheprovider`, then 19.
  - `just e2e` — the seed changed; every On-call drag in the e2e suite must still pass. Expected: all pass.

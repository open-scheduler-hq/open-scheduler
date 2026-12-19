"""Field types, rule kinds and messages from plugins, as the registry checks and keeps them (M4 spec §2.1, §7, §8,
§9.2)."""

import pytest
from pydantic import BaseModel

import open_scheduler.plugins as plugin_api
from open_scheduler.plugins import (
    CustomFieldType,
    PluginError,
    Plugins,
    RuleCheck,
    RuleKind,
    RuleViolation,
    hookimpl,
)

from .kinds import CODE, KINDS, WEEKDAYS


class Contributes:
    """A plugin named `kit` whose part B hooks return what it was given."""

    OPEN_SCHEDULER_NAME = "kit"
    OPEN_SCHEDULER_REQUIRES = ">=0.1.0.dev0,<0.2"

    def __init__(self, field_types: object = (), rule_kinds: object = (), messages: object = None) -> None:
        self._field_types = field_types
        self._rule_kinds = rule_kinds
        self._messages = {} if messages is None else messages

    @hookimpl
    def field_types(self) -> object:
        return self._field_types

    @hookimpl
    def rule_kinds(self) -> object:
        return self._rule_kinds

    @hookimpl
    def messages(self) -> object:
        return self._messages


class Settings(BaseModel):
    pattern: str = "x"


def passes(value: object, settings: object) -> None:  # pyright: ignore[reportUnusedParameter]
    return None


def finds_nothing(check: RuleCheck) -> list[RuleViolation]:  # pyright: ignore[reportUnusedParameter]
    return []


def registry(*plugins: object) -> Plugins:
    return Plugins(plugins, load_entry_points=False)


def test_field_types_rule_kinds_and_messages_are_kept() -> None:
    plugins = registry(KINDS)
    assert plugins.field_types == {"kinds.code": CODE}
    assert plugins.rule_kinds == {"kinds.weekdays": WEEKDAYS}
    assert plugins.field_type_declarations == (("kinds", CODE),)
    assert plugins.rule_kind_declarations == (("kinds", WEEKDAYS),)
    assert plugins.messages["kinds"]["de"] == {"kinds.code.invalid": "Ein Code wie {pattern}"}


def test_without_plugins_there_are_none() -> None:
    plugins = registry()
    assert (plugins.field_types, plugins.rule_kinds, plugins.messages) == ({}, {}, {})


@pytest.mark.parametrize(
    ("contributes", "match"),
    [
        (
            Contributes(field_types=[CustomFieldType("other.code", passes)]),
            r"plugin 'kit': the field type 'other\.code' must be named kit\.<name>",
        ),
        (
            Contributes(field_types=[CustomFieldType("kit.code", passes), CustomFieldType("kit.code", passes)]),
            r"plugin 'kit': the field type name 'kit\.code' comes twice",
        ),
        (
            Contributes(field_types=[CustomFieldType("kit.code", "nope")]),  # pyright: ignore[reportArgumentType]
            r"plugin 'kit': check of 'kit\.code' must be a function",
        ),
        (
            Contributes(field_types=[CustomFieldType("kit.code", passes, dict)]),  # pyright: ignore[reportArgumentType]
            r"plugin 'kit': the field type 'kit\.code' needs a Pydantic model as settings",
        ),
        (
            Contributes(field_types=["kit.code"]),
            r"plugin 'kit': field_types\(\) must return a list of CustomFieldType",
        ),
        (
            Contributes(rule_kinds=[RuleKind("kit.days", Settings, "nope")]),  # pyright: ignore[reportArgumentType]
            r"plugin 'kit': check of 'kit\.days' must be a function",
        ),
        (
            Contributes(rule_kinds=[RuleKind("kit.days", Settings, finds_nothing, "nope")]),  # pyright: ignore[reportArgumentType]
            r"plugin 'kit': refused_resources of 'kit\.days' must be a function",
        ),
        (
            Contributes(rule_kinds=[RuleKind("kit.days", None, finds_nothing)]),  # pyright: ignore[reportArgumentType]
            r"plugin 'kit': the rule kind 'kit\.days' needs a Pydantic model as params",
        ),
        (
            Contributes(rule_kinds=[RuleKind("kit.days", Settings, finds_nothing)] * 2),
            r"plugin 'kit': the rule kind name 'kit\.days' comes twice",
        ),
        (
            Contributes(rule_kinds=[RuleKind("kit.Days", Settings, finds_nothing)]),
            r"plugin 'kit': the rule kind 'kit\.Days' must be named kit\.<name>",
        ),
    ],
    ids=[
        "type-namespace",
        "type-twice",
        "type-check",
        "type-settings",
        "type-not-a-declaration",
        "kind-check",
        "kind-refused",
        "kind-params",
        "kind-twice",
        "kind-form",
    ],
)
def test_broken_field_types_and_rule_kinds_stop_startup(contributes: Contributes, match: str) -> None:
    with pytest.raises(PluginError, match=match):
        registry(contributes)


@pytest.mark.parametrize(
    ("messages", "match"),
    [
        (["en"], r"plugin 'kit': messages\(\) must return a dict of locales"),
        ({"EN_us": {"kit.a": "A"}}, r"plugin 'kit': the locale 'EN_us' isn't one"),
        ({"": {"kit.a": "A"}}, r"plugin 'kit': the locale '' isn't one"),
        (
            {"de": {"kit.a": "A"}, "DE": {"kit.a": "A"}, "en": {"kit.a": "A"}},
            r"plugin 'kit': the locale 'DE' comes twice",
        ),
        ({"en": ["kit.a"]}, r"plugin 'kit': the messages in 'en' must be a dict"),
        ({"en": {"y.a": "A"}}, r"plugin 'kit': the message key 'y\.a' must start with kit\."),
        ({"en": {"kit": "A"}}, r"plugin 'kit': the message key 'kit' must start with kit\."),
        ({"en": {"kit.a": 1}}, r"plugin 'kit': the message 'kit\.a' in 'en' must be a string"),
        ({"en": {"kit.a": "A" * 2001}}, r"plugin 'kit': the message 'kit\.a' in 'en' must be a string of at most 2000"),
        (
            {"en": {"kit.a": "A"}, "de": {"kit.b": "B"}},
            r"plugin 'kit': the message 'kit\.b' in 'de' has no English text",
        ),
    ],
    ids=[
        "not-a-dict",
        "locale-form",
        "locale-empty",
        "locale-twice",
        "texts",
        "key-namespace",
        "key-bare",
        "text-type",
        "text-long",
        "no-english",
    ],
)
def test_broken_messages_stop_startup(messages: object, match: str) -> None:
    with pytest.raises(PluginError, match=match):
        registry(Contributes(messages=messages))


def test_locales_are_kept_lowercase() -> None:
    plugins = registry(Contributes(messages={"en": {"kit.a": "A"}, "de-AT": {"kit.a": "Ä"}}))
    assert plugins.messages["kit"] == {"en": {"kit.a": "A"}, "de-at": {"kit.a": "Ä"}}


def test_the_public_api_has_the_part_b_names() -> None:
    assert {"CustomFieldType", "RuleCheck", "RuleKind", "RuleViolation"} <= set(plugin_api.__all__)

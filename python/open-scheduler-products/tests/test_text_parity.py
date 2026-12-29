"""Every text of the plugin is in English and German, with the same placeholders (M10 spec §1.4 item 12, §9): its
messages (`texts.py`: refusals, permissions, products, wizards, notices), each English–German table its modules keep
(the names it makes: categories, teams, leave types, fields), and People's field labels. The German is formal."""

import importlib
import pkgutil
import re
from collections.abc import Iterator
from typing import Any

import pytest

import open_scheduler_products
from open_scheduler_products.directory import builtin_defs
from open_scheduler_products.texts import MESSAGES

INFORMAL = re.compile(r"\b(du|dich|dir|dein\w*|euch|euer\w*)\b", re.IGNORECASE)
_NAME = re.compile(r"\s*([\w.]+)\s*(?:,\s*(\w+)\s*)?")


class Unreadable(ValueError):
    pass


def arguments(text: str) -> set[tuple[str, str]]:
    """The ICU message's arguments, nested ones too, each with its kind (`plural`, `select`, …; "" for a plain one).
    Raises `Unreadable` for braces that don't pair up."""
    found: set[tuple[str, str]] = set()

    def message(at: int) -> int:  # to the `}` that closes this message, or the end
        while at < len(text) and text[at] != "}":
            at = argument(at + 1) if text[at] == "{" else at + 1
        return at

    def argument(at: int) -> int:  # after the `{`: to after its `}`
        named = _NAME.match(text, at)
        if named is None or not named.group(1):
            raise Unreadable(text)
        name, kind = named.group(1), named.group(2) or ""
        found.add((name, kind))
        at = named.end()
        if kind in ("plural", "select", "selectordinal") and text.startswith(",", at):
            at += 1
            while True:
                while at < len(text) and text[at].isspace():
                    at += 1
                if at >= len(text):
                    raise Unreadable(text)
                if text[at] == "}":
                    return at + 1
                opened = text.find("{", at)
                if opened < 0:
                    raise Unreadable(text)
                at = message(opened + 1)
                if at >= len(text):
                    raise Unreadable(text)
                at += 1
        if not text.startswith("}", at):
            raise Unreadable(text)
        return at + 1

    end = message(0)
    if end != len(text):
        raise Unreadable(text)
    return found


def test_arguments_reads_plain_and_nested_icu() -> None:
    assert arguments("{a} and {b}") == {("a", ""), ("b", "")}
    nested = "{n, plural, one {One in {place}} other {# in {place}}} by {who}"
    assert arguments(nested) == {("n", "plural"), ("place", ""), ("who", "")}
    assert arguments("{kind, select, notice {ahead} other {long}}") == {("kind", "select")}
    for broken in ("{a", "a}", "{n, plural, one {x}", "{}"):
        with pytest.raises(Unreadable):
            arguments(broken)


def test_the_messages_are_in_english_and_german_with_the_same_placeholders() -> None:
    assert set(MESSAGES) == {"en", "de"}
    english, german = MESSAGES["en"], MESSAGES["de"]
    assert sorted(english.keys() - german.keys()) == [], "only in English"
    assert sorted(german.keys() - english.keys()) == [], "only in German"
    for key, text in english.items():
        said = german[key]
        assert text.strip() and said.strip(), key
        assert arguments(text) == arguments(said), key


def test_the_german_messages_are_formal() -> None:
    informal = {key: text for key, text in MESSAGES["de"].items() if INFORMAL.search(text)}
    assert informal == {}


def _tables(value: Any, path: str) -> Iterator[tuple[str, Any, Any]]:
    """Each `{"en": …, "de": …}` in `value`, nested ones too."""
    if isinstance(value, dict):
        if set(value) == {"en", "de"}:  # pyright: ignore[reportUnknownArgumentType]
            yield path, value["en"], value["de"]
            return
        for key, item in value.items():  # pyright: ignore[reportUnknownVariableType]
            yield from _tables(item, f"{path}.{key}")
    elif isinstance(value, list | tuple):
        for index, item in enumerate(value):  # pyright: ignore[reportUnknownArgumentType, reportUnknownVariableType]
            yield from _tables(item, f"{path}[{index}]")


def tables() -> list[tuple[str, Any, Any]]:
    """Every English–German table at the top of the plugin's modules, `texts.MESSAGES` aside."""
    found: list[tuple[str, Any, Any]] = []
    for info in pkgutil.walk_packages(open_scheduler_products.__path__, "open_scheduler_products."):
        module = importlib.import_module(info.name)
        for name, value in vars(module).items():
            if value is MESSAGES or not isinstance(value, dict | list | tuple):
                continue
            found += _tables(value, f"{info.name}.{name}")
    return found


def _words(value: Any) -> list[str]:
    if isinstance(value, str):
        return [value]
    assert isinstance(value, list | tuple), value
    return [word for item in value for word in _words(item)]  # pyright: ignore[reportUnknownVariableType]


def test_the_modules_tables_are_found() -> None:
    paths = {path for path, _, _ in tables()}
    assert {
        "open_scheduler_products.leave.presets._NAMES",
        "open_scheduler_products.planning.product.TEAMS",
        "open_scheduler_products.equipment.categories.PER_GROUP",
        "open_scheduler_products.equipment.categories.PER_PERSON",
        "open_scheduler_products.equipment.product.SITE",
    } <= paths


@pytest.mark.parametrize(("path", "english", "german"), tables(), ids=lambda value: str(value)[:60])
def test_each_table_has_both_languages_alike(path: str, english: Any, german: Any) -> None:
    assert type(english) is type(german), path
    en, de = _words(english), _words(german)
    assert len(en) == len(de), path
    for one, other in zip(en, de, strict=True):
        assert one.strip() and other.strip(), path
        assert arguments(one) == arguments(other), path
        assert not INFORMAL.search(other), path


def test_peoples_field_labels_are_in_both_languages() -> None:
    english, german = builtin_defs("en", None), builtin_defs("de", None)
    assert [d.key for d in english] == [d.key for d in german]
    for one, other in zip(english, german, strict=True):
        assert one.label.strip() and other.label.strip(), one.key

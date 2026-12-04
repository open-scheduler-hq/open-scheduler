"""The server's own texts (M4 spec §9.1), and the fallback that picks a locale's texts key by key (§9.2)."""

import json
import re
from importlib import resources

import pytest

import open_scheduler.i18n as i18n
from open_scheduler.i18n import LOCALES, messages, pick, text


def read(locale: str) -> dict[str, str]:
    return json.loads(resources.files("open_scheduler.i18n").joinpath(f"{locale}.json").read_text(encoding="utf-8"))


def test_the_message_files_have_the_same_keys() -> None:
    english, german = read("en"), read("de")
    assert english
    assert set(english) == set(german)
    for texts in (english, german):
        assert all(isinstance(value, str) and value.strip() for value in texts.values())


def test_server_messages_use_plain_placeholders_only() -> None:
    """The server fills its texts itself, with `str.format_map`: `{name}` placeholders, no ICU plural or select."""
    for locale in LOCALES:
        for key, value in read(locale).items():
            assert re.search(r"\{\s*\w+\s*,", value) is None, (locale, key)


def test_pick_falls_back_key_by_key() -> None:
    by_locale = {"en": {"a": "A", "b": "B"}, "de": {"a": "Ä"}, "de-at": {"b": "Bö"}}
    assert pick(by_locale, "de-AT") == {"a": "Ä", "b": "Bö"}
    assert pick(by_locale, "DE") == {"a": "Ä", "b": "B"}
    assert pick(by_locale, "fr") == {"a": "A", "b": "B"}
    assert pick({}, "de") == {}


def test_pick_walks_every_subtag() -> None:
    by_locale = {"en": {"a": "A", "b": "B", "c": "C"}, "zh": {"a": "甲"}, "zh-hant": {"b": "乙"}}
    assert pick(by_locale, "zh-Hant-TW") == {"a": "甲", "b": "乙", "c": "C"}


def test_messages_are_the_files_picked() -> None:
    assert messages("de")["status.confirmed"] == "Bestätigt"
    assert messages("de-CH")["feed.busy"] == "Belegt"
    assert messages("fr") == read("en")


def test_text_fills_placeholders(monkeypatch: pytest.MonkeyPatch) -> None:
    assert text("status.confirmed", "de") == "Bestätigt"
    assert text("feed.busy", "en") == "Busy"
    monkeypatch.setattr(i18n, "_files", lambda: {"en": {"x.hello": "Hello {name}"}, "de": {"x.hello": "Hallo {name}"}})
    assert text("x.hello", "de-AT", name="Vera") == "Hallo Vera"
    with pytest.raises(KeyError):
        text("x.unknown", "en")

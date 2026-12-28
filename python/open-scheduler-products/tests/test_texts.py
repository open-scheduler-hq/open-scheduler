"""Every text of the packs is in English and German (M8 spec §13), the German formal ("Sie")."""

import json
import re
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest

from open_scheduler.templates import TEXT_KEYS
from open_scheduler_products.plugin import HERE, NAMES, ProductsPlugin

INFORMAL = re.compile(r"\b(du|dich|dir|dein\w*|euch|euer\w*)\b", re.IGNORECASE)


def texts(value: Any, path: str = "") -> Iterator[tuple[str, Any]]:
    """Each value at a text key, outside `fields`, `params`, `settings` and `metadata`."""
    if isinstance(value, dict):
        for key, item in value.items():
            if key in TEXT_KEYS:
                if not (isinstance(item, dict) and {"$param", "$ref"} & set(item)):
                    yield f"{path}.{key}", item
            elif key not in ("fields", "params", "settings", "metadata"):
                yield from texts(item, f"{path}.{key}")
    elif isinstance(value, list):
        for index, item in enumerate(value):
            yield from texts(item, f"{path}.{index}")


def documents() -> list[tuple[str, Any]]:
    return [(name, json.loads((HERE / f"{name}.json").read_text(encoding="utf-8"))) for name in NAMES]


@pytest.mark.parametrize(("name", "document"), documents())
def test_every_text_is_english_and_german(name: str, document: Any) -> None:
    found = list(texts(document))
    assert found
    for path, text in found:
        if path.endswith(".name") and path.startswith(".resources.") and isinstance(text, str):
            assert text.strip(), path  # people's and things' own names
            continue
        assert isinstance(text, dict) and set(text) == {"en", "de"}, path
        for said in text.values():
            # A capacity unit may have a singular beside its label.
            words = list(said.values()) if path.endswith(".capacity_unit") and isinstance(said, dict) else [said]
            assert words and all(isinstance(v, str) and v.strip() for v in words), path


@pytest.mark.parametrize(("name", "document"), documents())
def test_the_german_is_formal(name: str, document: Any) -> None:
    for path, text in texts(document):
        if isinstance(text, dict):
            assert not INFORMAL.search(str(text["de"])), (path, text["de"])


def test_the_packs_are_files_of_the_package() -> None:
    assert sorted(p.name for p in Path(HERE).glob("*.json")) == sorted(f"{name}.json" for name in NAMES)


def test_every_notice_kind_has_a_name_for_the_settings_page() -> None:
    kinds = [kind.name for kind in ProductsPlugin().notice_kinds()]
    assert kinds
    for language, texts in ProductsPlugin().messages().items():
        assert [kind for kind in kinds if not texts.get(f"{kind}.name")] == [], language


def test_every_field_type_and_rule_kind_has_a_name_for_the_lists_they_are_chosen_from() -> None:
    names = [*(t.name for t in ProductsPlugin().field_types()), *(k.name for k in ProductsPlugin().rule_kinds())]
    assert "products.location" in names and "products.qualified" in names
    for language, texts in ProductsPlugin().messages().items():
        assert [name for name in names if not texts.get(f"{name}.name")] == [], language

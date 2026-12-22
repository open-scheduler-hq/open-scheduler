"""The products' notices speak the products' words (M10 spec §1.4 item 1, §9): what the inbox and the emails say for
Leave, Equipment & rooms and Resource planning, in English and German, never says the engine's words (workspace,
resource, booking type; Arbeitsbereich, Ressource, Ressourcentyp, Buchungsart, Buchungstyp, nor English ones in
German), and Planning's never says booking or type either. The words are the web app's own check's
(`js/app-web/src/products/equipment/admin-words.ts`, `test/planning.ts`)."""

import re
from typing import Final

import pytest

from open_scheduler.plugins.declarations import notice_text_key
from open_scheduler_products.plugin import ProductsPlugin
from open_scheduler_products.texts import MESSAGES

ENGINE_WORDS: Final = {
    "en": ("workspace", r"resource", r"booking[\s-]+type"),
    "de": ("arbeitsbereich", "ressourcentyp", "ressource", "buchungsart", "buchungstyp"),
}
LOOKED_FOR: Final = {"en": ENGINE_WORDS["en"], "de": (*ENGINE_WORDS["de"], *ENGINE_WORDS["en"])}
# At a word's start, any case, to the end of its word: "Resources", "Buchungsarten".
ENGINE: Final = {
    language: re.compile(rf"(?<![^\W_])(?:{'|'.join(words)})\w*", re.IGNORECASE)
    for language, words in LOOKED_FOR.items()
}
# Planning's own: a booking's and a type's (it says allocation and project).
BOOKING: Final = {
    "en": re.compile(r"(?<![^\W_])(?:over)?(?:book|type)\w*", re.IGNORECASE),
    "de": re.compile(
        r"(?<![^\W_])(?:(?:über|aus)?(?:ge)?buch\w*|typ\w*|art(?![^\W_])|(?:over)?book\w*)", re.IGNORECASE
    ),
}
PLACEHOLDER: Final = re.compile(r"\{[\w.]+\}")
PRODUCTS: Final = ("products.leave", "products.equipment", "products.planning")


def notice_keys() -> dict[str, list[str]]:
    """Per product, the keys of its notices' texts: its booking notices' (`notice_texts`), and its own notice kinds'
    (reminders), each a title, numbered lines, and the name the notice settings show."""
    plugin = ProductsPlugin()
    starts: dict[str, list[str]] = {
        product.id: list(product.notice_texts.values()) for product in plugin.products() if product.id in PRODUCTS
    }
    workspaces = {"products.leave_waiting": "products.leave"}  # the kinds the products' names don't start
    for kind in plugin.notice_kinds():
        key = notice_text_key("products", kind.name)
        product = workspaces.get(kind.name) or (
            "products.equipment" if kind.name.startswith(("products.equipment", "products.qualification")) else None
        )
        assert product is not None, f"which product sends {kind.name}?"
        starts[product].append(key)
    found: dict[str, list[str]] = {}
    for product, keys in starts.items():
        found[product] = [
            name
            for name in MESSAGES["en"]
            if any(name in (f"{k}.title", f"{k}.name") or name.startswith(f"{k}.line.") for k in keys)
        ]
    return found


def test_every_product_has_notice_texts_with_a_title_and_lines() -> None:
    found = notice_keys()
    assert set(found) == set(PRODUCTS)
    for product, keys in found.items():
        assert any(k.endswith(".title") for k in keys) and any(".line." in k for k in keys), product


def said(text: str) -> str:
    """The text without its placeholders: a value's name isn't said ("{resource}" becomes an item's name)."""
    return PLACEHOLDER.sub(" ", text)


@pytest.mark.parametrize("language", ["en", "de"])
@pytest.mark.parametrize("product", PRODUCTS)
def test_notices_never_say_the_engines_words(product: str, language: str) -> None:
    keys = notice_keys()[product]
    assert keys
    offenders: dict[str, list[str]] = {}
    for key in keys:
        text = said(MESSAGES[language][key])
        words = ENGINE[language].findall(text)
        if product == "products.planning":
            words += BOOKING[language].findall(text)
        if words:
            offenders[key] = words
    assert offenders == {}


def test_the_check_finds_the_engines_words() -> None:
    assert ENGINE["en"].findall(said("Your {type} in the workspace: booking type, Resources")) == [
        "workspace",
        "booking type",
        "Resources",
    ]
    assert ENGINE["de"].findall("Arbeitsbereich, Buchungsarten, Ressourcentyp, Buchungstyp, resource") == [
        "Arbeitsbereich",
        "Buchungsarten",
        "Ressourcentyp",
        "Buchungstyp",
        "resource",
    ]
    assert BOOKING["en"].findall("Booked for you: a type") == ["Booked", "type"]
    assert BOOKING["de"].findall("Gebucht: Buchung, Art, Typ; Arten") == ["Gebucht", "Buchung", "Art", "Typ"]
    assert ENGINE["en"].findall(said("{resource} is due back")) == []

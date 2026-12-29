"""Names in a list's order: beside each other whatever their case and accents, on SQLite too."""

import string
import unicodedata
import uuid
from collections.abc import Callable
from decimal import Decimal
from typing import Any

import pytest
from hypothesis import given
from hypothesis import strategies as st
from sqlalchemy import select

from open_scheduler.storage import Database, OSSession, by_name, lowercase, name_key
from open_scheduler.storage.models import ResourceType

LATIN = {*string.ascii_lowercase, *"đðħıłøŧæœþ"}


@pytest.mark.parametrize(
    "names",
    [
        ["Olga", "Omar", "Ömer", "Oskar", "Zoe"],
        ["Emil", "Émile", "emma", "Ève", "Fred"],
        ["Oyelaran", "Øystein", "Ozan"],  # letters Unicode doesn't take apart
        ["Lucas", "Łukasz", "Lydia"],
        ["Ada", "Ægir", "Afra"],
        ["Strang", "Straße", "Straub"],
        ["Igor", "İpek", "Irina", "ıtır", "Ivan"],
        ["Åsa", "Zoë", "Ζωή", "Анна", "Иван", "Йордан", "Яна", "かな", "がく", "李雷", "한결"],
    ],
    ids=lambda names: names[1],
)
def test_a_name_stands_where_a_reader_looks_for_it(names: list[str]) -> None:
    assert sorted(reversed(names), key=name_key) == names


@pytest.mark.parametrize(
    "same",
    [["Ömer", "ömer", "O\u0308mer", "OMER"], ["Straße", "STRASSE"], ["ﬁona", "Fiona"], ["Ｋim", "kim"], ["Ǿ", "o"]],
    ids=lambda same: same[0],
)
def test_case_and_accents_alone_tell_no_two_names_apart(same: list[str]) -> None:
    """The id decides between them, as between two of one name."""
    assert len({name_key(name) for name in same}) == 1


@given(st.text(st.characters(min_codepoint=0x370, exclude_categories=("Cs",)), max_size=5))
def test_other_scripts_come_after_latin_as_unicode_numbers_them(text: str) -> None:
    """Case aside, and forms that stand for another letter (`Ｋ`), nothing of another script is folded."""
    apart = unicodedata.normalize("NFKD", text).casefold()
    if not any(c in LATIN for c in apart):
        assert name_key(text) == unicodedata.normalize("NFC", apart)


def test_the_database_orders_by_it(db: Database) -> None:
    names = ["Zoe", "Ömer", "Oskar", "omar", "Olga", "Анна"]
    with db.session("a") as s:
        s.add_all(ResourceType(name=name, capacity_unit="unit", default_capacity=Decimal(1)) for name in names)
        s.commit()
        order = by_name(s)(ResourceType.name)
        found = list(s.scalars(select(ResourceType.name).order_by(order, ResourceType.id)))
        keys = list(s.scalars(select(order).order_by(order, ResourceType.id)))
    assert sorted(found) == sorted(names) and len(keys) == len(names)
    if db.dialect_name == "sqlite":  # PostgreSQL sorts as its own collation says
        assert found == ["Olga", "omar", "Ömer", "Oskar", "Zoe", "Анна"]
        assert keys == [name_key(name) for name in found]


def test_a_number_or_nothing_is_passed_on(db: Database) -> None:
    """SQLite calls the function with what a column holds."""
    if db.dialect_name != "sqlite":
        pytest.skip("SQLite's own function")
    with db.session(str(uuid.uuid4())) as s:
        assert s.scalar(select(by_name(s)(None))) is None
        assert s.scalar(select(by_name(s)(5))) == 5


@pytest.mark.parametrize("function", [by_name, lowercase])
def test_it_is_asked_for_again_while_a_result_is_read(db: Database, function: Callable[[OSSession], Any]) -> None:
    """SQLite takes no function of a name it has while a statement of the connection still runs."""
    with db.session("a") as s:
        s.add_all(ResourceType(name=name, capacity_unit="unit", default_capacity=Decimal(1)) for name in "abc")
        s.commit()
        names = select(ResourceType.name).order_by(ResourceType.name)
        for name in s.scalars(names.execution_options(yield_per=1)):
            assert s.scalars(select(ResourceType.name).where(function(s)(ResourceType.name) == name)).all() == [name]

"""Names in a list's order: where a reader looks for one, whatever its case and accents."""

import re
import unicodedata
from collections.abc import Callable
from typing import Any, Final

from sqlalchemy import func
from sqlalchemy.orm import Session

from .db import sqlite_function

__all__ = ["by_name", "name_key"]

# Unicode takes "ö" apart into its letter and an accent, but not these. They stand with the letter they resemble, as in
# PostgreSQL's usual collations.
_LETTERS: Final = str.maketrans(
    {"æ": "ae", "ð": "d", "đ": "d", "ħ": "h", "ı": "i", "ł": "l", "ø": "o", "œ": "oe", "ŧ": "t", "þ": "th"}
)
_ACCENTS: Final = re.compile("(?<=[a-z])[\u0300-\u036f]+")


def name_key(name: str) -> str:
    """What a list by name sorts by: the Latin letters without their case and accents, so that "Ömer" stands beside
    "Omar" and not after "Zoe". Other scripts come after Latin, in the order Unicode numbers their letters. Names that
    differ only by case or accents share a key: the list's next column, usually the id, decides between them."""
    if name.isascii():
        return name.lower()
    apart = unicodedata.normalize("NFKD", name).casefold().translate(_LETTERS)
    return unicodedata.normalize("NFC", _ACCENTS.sub("", apart))


def _key(value: str | bytes | int | float | None) -> str | bytes | int | float | None:
    return name_key(value) if isinstance(value, str) else value


def by_name(s: Session) -> Callable[[Any], Any]:
    """The SQL function a query orders names by. On SQLite, whose own order puts "Ö" after "Z", it is `name_key`, as
    `os_name_key` (`sqlite_function`); on PostgreSQL `lower`, sorted as the database's collation says."""
    return func.lower if s.get_bind().dialect.name != "sqlite" else sqlite_function(s, "os_name_key", _key)

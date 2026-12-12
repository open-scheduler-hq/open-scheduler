"""Texts in more than one language: which one a reader gets."""

from collections.abc import Iterable
from typing import Final

__all__ = ["TEXT_LOCALE_PATTERN", "best_tag"]

TEXT_LOCALE_PATTERN: Final = r"^[A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{1,8})*$"
"""A locale a text takes as a key: a language of 2 or 3 letters (`de`, `fil`), then subtags. In a template, a longer
first part would read an object of the document, such as `{"default": …, "range": …}`, as localized text; so an export
takes only these (review of M4 part E, M5)."""


def best_tag(tags: Iterable[str], locale: str) -> str | None:
    """The one of `tags` for a reader of `locale`: its own, from its longest tag down (`de-AT`, then `de`), else
    English; None when there's neither."""
    known = {tag.lower().replace("_", "-"): tag for tag in tags}
    subtags = locale.lower().replace("_", "-").split("-")
    for end in range(len(subtags), 0, -1):
        found = known.get("-".join(subtags[:end]))
        if found is not None:
            return found
    return known.get("en")

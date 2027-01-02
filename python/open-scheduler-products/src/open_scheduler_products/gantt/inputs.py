"""What people write into a Gantt plan, as its requests take it: text that every database can hold, names on one
line."""

from typing import Annotated, Any, Final, cast

from pydantic import AfterValidator, Field
from pydantic_core import PydanticCustomError

__all__ = ["Name", "OneLine", "Text", "When", "storable", "storable_all"]

_DEEPEST: Final = 20


def storable(value: str) -> str:
    """Refuse a NUL, which PostgreSQL's text can't hold."""
    if "\x00" in value:
        raise PydanticCustomError("value.invalid", "text can't contain NUL characters", {"reason": "nul_character"})
    return value


def storable_all(value: Any) -> Any:
    """`storable` for every text in a JSON value, its keys too; and no value nested deeper than anything a field takes,
    which couldn't be written down again. What JSON itself can't hold, an infinite number say, is for the value's own
    check."""
    level: list[Any] = [value]
    for _ in range(_DEEPEST):
        below: list[Any] = []
        for found in level:
            if isinstance(found, str):
                storable(found)
            elif isinstance(found, dict):
                for key, item in cast(dict[Any, Any], found).items():
                    below += (key, item)
            elif isinstance(found, list):
                below += cast(list[Any], found)
        if not below:
            return value
        level = below
    raise PydanticCustomError("value.invalid", "this is nested too deep", {"reason": "too_deep"})


def _one_line(value: str) -> str:
    """Without line breaks, and without spaces around it: what is left of an empty name is refused."""
    clean = " ".join(value.split())
    if not clean:
        raise PydanticCustomError("value.invalid", "a name can't be empty", {"reason": "empty"})
    return clean


Text: Final = AfterValidator(storable)
OneLine: Final = AfterValidator(_one_line)
Name = Annotated[str, Field(min_length=1, max_length=200), Text, OneLine]
When = Annotated[str, Field(max_length=40)]
"""A date or a time, which `units.number_of` reads once the plan's unit is known."""

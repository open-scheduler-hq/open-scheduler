"""What a targeted write changes (M10 spec §3.1): the properties whose value it changes, compared as the API reads
them, so a body that sends a property as stored changes nothing."""

import uuid
from collections.abc import Mapping, Sequence
from decimal import Decimal
from enum import Enum
from typing import cast

from pydantic import BaseModel

__all__ = ["changed_keys"]


def _plain(value: object) -> object:
    if isinstance(value, BaseModel):
        return _plain(value.model_dump(mode="python"))
    if isinstance(value, Mapping):
        return {str(k): _plain(v) for k, v in cast(Mapping[object, object], value).items()}
    if isinstance(value, list | tuple):
        return [_plain(v) for v in cast(Sequence[object], value)]
    if isinstance(value, Enum):
        return _plain(value.value)
    if isinstance(value, bool):
        return ("bool", value)  # so that True and 1 differ
    if value is None or isinstance(value, str):
        return value
    if isinstance(value, int | float | Decimal):
        return Decimal(str(value))
    if isinstance(value, uuid.UUID):
        return str(value)
    return value


def changed_keys(sent: Mapping[str, object], before: BaseModel) -> frozenset[str]:
    """The keys of `sent` (a patch's `changes()`) whose value differs from `before`'s, the record's API output as the
    user may see it."""
    stored = before.model_dump(mode="python")
    return frozenset(key for key, value in sent.items() if _plain(value) != _plain(stored.get(key)))

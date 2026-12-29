"""Long lists of ids in several queries: a database takes only so many values in one."""

from collections.abc import Iterable, Iterator, Sequence
from typing import Final, TypeVar

__all__ = ["in_batches"]

BATCH: Final = 500
Value = TypeVar("Value")


def in_batches(values: Iterable[Value]) -> Iterator[Sequence[Value]]:
    """The different `values`, `BATCH` at a time, for the `IN` list of a query each."""
    wanted = list(dict.fromkeys(values))
    for first in range(0, len(wanted), BATCH):
        yield wanted[first : first + BATCH]

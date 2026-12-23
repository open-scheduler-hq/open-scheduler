"""Time limits in tests."""

import gc
import time
from collections.abc import Generator
from contextlib import contextmanager


@contextmanager
def undisturbed() -> Generator[None]:
    """What earlier tests left in memory is set aside meanwhile. Late in a full run that's about two million objects,
    and one garbage collection that happens to start in the block and searches them all takes longer than most blocks
    (0.8 s on a laptop, about 2 s on a CI runner). The block's own objects are still collected. Not for nesting: the
    inner block's end puts everything back."""
    gc.freeze()
    try:
        yield
    finally:
        gc.unfreeze()


@contextmanager
def quick(seconds: float, what: object = "it") -> Generator[None]:
    """The block takes less than `seconds`, whatever ran before it."""
    with undisturbed():
        began = time.perf_counter()
        yield
        took = time.perf_counter() - began
    assert took < seconds, f"{what} took {took:.2f} s, not less than {seconds} s"

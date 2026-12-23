"""`quick`, the time limit other tests use (timing.py)."""

import gc
import time

import pytest

from .timing import quick


def test_it_fails_a_block_that_takes_longer() -> None:
    with pytest.raises(AssertionError, match=r"^it took 0\.\d\d s, not less than 0\.01 s"), quick(0.01):
        time.sleep(0.02)


def test_it_passes_a_blocks_own_error_on() -> None:
    with pytest.raises(KeyError), quick(0.0):
        raise KeyError("its own")
    assert gc.get_freeze_count() == 0


def test_a_collection_in_the_block_leaves_out_what_was_there_before() -> None:
    class Node:
        me: "Node"

    before, inside = Node(), Node()
    before.me = before
    known = id(before)
    with quick(60):
        assert gc.get_freeze_count() > 0
        assert not any(id(found) == known for found in gc.get_objects())
        inside = Node()
        inside.me = inside
        assert any(found is inside for found in gc.get_objects())
    assert gc.get_freeze_count() == 0

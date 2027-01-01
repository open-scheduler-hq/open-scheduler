"""A full plan is calculated in at most 300 ms (M12 spec §3.9), whatever its shape.

The best of five runs counts, so that a busy machine doesn't fail the test. OS_TEST_SPEED_FACTOR gives a slow one more
time: 2 doubles the limit."""

import os
import random
import time
import uuid
from collections.abc import Callable

import pytest

from open_scheduler.engine.network import Direction, LinkType, NetLink, NetTask, solve

from ..timing import undisturbed

TASKS, LINKS = 5_000, 10_000
LIMIT = 0.3 * float(os.environ.get("OS_TEST_SPEED_FACTOR", "1"))
Net = tuple[list[NetTask], list[NetLink]]


def _id(n: int) -> uuid.UUID:
    """Scattered as real ids are, and the same in every run."""
    return uuid.UUID(int=random.Random(n).getrandbits(128))


def _task(n: int, parent: int | None = None) -> NetTask:
    return NetTask(_id(n), None if parent is None else _id(parent), n % 9)


def _link(n: int, source: int, target: int, type: LinkType = "fs") -> NetLink:
    return NetLink(_id(1_000_000 + n), _id(source), _id(target), type, n % 7 - 2)


def ordinary() -> Net:
    """50 phases of 9 groups of 10 or so, each task linked to two after it, and the phases to each other."""
    chance = random.Random(1)
    parents: list[int | None] = []
    leaves: list[int] = []
    for n in range(TASKS):
        in_phase = n % 100
        phase = n - in_phase
        if in_phase == 0:
            parents.append(None)
        elif in_phase % 11 == 1:
            parents.append(phase)
        else:
            parents.append(phase + in_phase - (in_phase - 1) % 11)
            leaves.append(n)
    links = [_link(n, n * 100, n * 100 + 100) for n in range(TASKS // 100 - 1)]
    types: tuple[LinkType, ...] = ("fs", "ss", "ff", "sf")
    while len(links) < LINKS:
        at = chance.randrange(len(leaves) - 1)
        to = min(at + chance.randint(1, 60), len(leaves) - 1)
        links.append(_link(len(links), leaves[at], leaves[to], chance.choice(types)))
    return [_task(n, parent) for n, parent in enumerate(parents)], links


def chain() -> Net:
    """Every task after the one before it, and after the one before that."""
    links = [_link(n, n, n + 1) for n in range(TASKS - 1)]
    links += [_link(TASKS + n, n, n + 2) for n in range(TASKS - 2)]
    return [_task(n) for n in range(TASKS)], links


def one_group() -> Net:
    """All tasks in one group, linked among themselves and, as a group, to a milestone."""
    tasks = [_task(0), _task(1), *(_task(n, 0) for n in range(2, TASKS))]
    links = [_link(n, 2 + n % (TASKS - 3), 3 + n % (TASKS - 3)) for n in range(LINKS - 1)]
    return tasks, [*links, _link(LINKS, 0, 1)]


def big_groups() -> Net:
    """Four groups of 1,249 and links between the groups only: written out leaf by leaf, 15,600 million."""
    tasks = [*(_task(n) for n in range(4)), *(_task(n, n % 4) for n in range(4, TASKS))]
    between = [(0, 1), (0, 2), (0, 3), (1, 2), (1, 3), (2, 3)]
    return tasks, [_link(n, *between[n % 6]) for n in range(LINKS)]


def deep_tree() -> Net:
    """Five trees, each 1,000 deep, and links between groups of every depth."""
    tasks = [_task(n, None if n % 1_000 == 0 else n - 1) for n in range(TASKS)]
    links = [_link(n, n % 4_000, n % 4_000 // 1_000 * 1_000 + 1_000 + n * 7 % 1_000) for n in range(LINKS)]
    return tasks, links


@pytest.mark.parametrize("direction", ["forward", "backward"])
@pytest.mark.parametrize("net", [ordinary, chain, one_group, big_groups, deep_tree])
def test_a_full_plan_is_calculated_in_time(net: Callable[[], Net], direction: Direction):
    tasks, links = net()
    assert len(tasks) == TASKS
    best = float("inf")
    with undisturbed():
        for _ in range(5):
            began = time.perf_counter()
            result = solve(tasks, links, direction=direction, anchor=0)
            best = min(best, time.perf_counter() - began)
            assert len(result.tasks) == TASKS
    print(f"{net.__name__}, {direction}: {best * 1000:.0f} ms")
    assert best < LIMIT

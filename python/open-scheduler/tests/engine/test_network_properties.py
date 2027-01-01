"""Properties of a plan's calculation (M12 spec §11), and the same answers from a slow, obvious solver.

Everything here that says what is right (`pairs`, `holds`, `slow_solve`, `has_circle`) works on the leaves alone: a
link of a group is written out as the same link of each leaf below it (M12 spec §3.3). Nothing of it is the engine's."""

import uuid
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, replace
from typing import TypeVar

from hypothesis import given, settings
from hypothesis import strategies as st

from open_scheduler.engine.network import (
    Circle,
    Direction,
    Held,
    LinkType,
    NetLink,
    NetTask,
    Pin,
    Placed,
    Schedule,
    solve,
)

DIRECTIONS: tuple[Direction, ...] = ("forward", "backward")
TYPES: tuple[LinkType, ...] = ("fs", "ss", "ff", "sf")
PINS: tuple[Pin, ...] = ("fixed", "started", "finished")


@dataclass(frozen=True)
class Plan:
    tasks: list[NetTask]
    links: list[NetLink]
    direction: Direction
    anchor: int

    def solve(self) -> Schedule:
        return solve(self.tasks, self.links, direction=self.direction, anchor=self.anchor)


T = TypeVar("T")


# --- the slow, obvious side ------------------------------------------------------------------------------------------


def ancestors(tasks: Sequence[NetTask], id: uuid.UUID) -> list[uuid.UUID]:
    parents = {task.id: task.parent for task in tasks}
    above: list[uuid.UUID] = []
    parent = parents[id]
    while parent is not None:
        above.append(parent)
        parent = parents[parent]
    return above


def leaves(tasks: Sequence[NetTask]) -> dict[uuid.UUID, NetTask]:
    """The leaves that count: neither off nor below a group that is."""
    groups = {task.parent for task in tasks}
    off = {task.id for task in tasks if task.off}
    return {t.id: t for t in tasks if t.id not in groups and not off & {t.id, *ancestors(tasks, t.id)}}


def below(tasks: Sequence[NetTask], id: uuid.UUID) -> list[uuid.UUID]:
    """The leaves that count at or below a task."""
    return [leaf for leaf in leaves(tasks) if leaf == id or id in ancestors(tasks, leaf)]


def pairs(tasks: Sequence[NetTask], links: Sequence[NetLink]) -> list[NetLink]:
    """Each link written out leaf by leaf, under its own id."""
    return [
        replace(link, source=source, target=target)
        for link in links
        for source in below(tasks, link.source)
        for target in below(tasks, link.target)
    ]


def has_circle(tasks: Sequence[NetTask], links: Sequence[NetLink]) -> bool:
    """Whether some leaf reaches itself: ways are joined until there are no new ones."""
    ways = {(link.source, link.target) for link in pairs(tasks, links)}
    while more := {(a, d) for a, b in ways for c, d in ways if b == c} - ways:
        ways |= more
    return any(a == b for a, b in ways)


def holds(link: NetLink, source: int, target: int, tasks: Mapping[uuid.UUID, NetTask]) -> bool:
    """Whether a link between two leaves holds with their starts at `source` and `target`."""
    source_end, target_end = source + tasks[link.source].duration, target + tasks[link.target].duration
    match link.type:
        case "fs":
            return target >= source_end + link.lag
        case "ss":
            return target >= source + link.lag
        case "ff":
            return target_end >= source_end + link.lag
        case "sf":
            return target_end >= source + link.lag


def settle(rules: Sequence[Callable[[], bool]]) -> None:
    """Repeats all rules until none changes anything."""
    while any([rule() for rule in rules]):
        pass


def slow_solve(plan: Plan) -> Schedule:
    tasks, forward = leaves(plan.tasks), plan.direction == "forward"
    links = pairs(plan.tasks, plan.links)
    if not tasks:
        return Schedule({}, frozenset(), None, None)

    def outermost(task: NetTask) -> int:
        """Where a task stands without links."""
        if task.pin is not None:
            assert task.start is not None
            return task.start
        if forward:
            return max(plan.anchor, plan.anchor if task.bound is None else task.bound)
        return min(plan.anchor, plan.anchor if task.bound is None else task.bound) - task.duration

    start = {id: outermost(task) for id, task in tasks.items()}

    def place(link: NetLink) -> Callable[[], bool]:
        moves, step = (link.target, 1) if forward else (link.source, -1)

        def rule() -> bool:
            if tasks[moves].pin is not None or holds(link, start[link.source], start[link.target], tasks):
                return False
            start[moves] += step
            return True

        return rule

    settle([place(link) for link in links])
    end = {id: start[id] + task.duration for id, task in tasks.items()}
    first, last = min(start.values()), max(end.values())

    # How far each task could go the other way.
    limit = {id: last - task.duration if forward else first for id, task in tasks.items()}

    def slip(link: NetLink) -> Callable[[], bool]:
        moves, other, step = (link.source, link.target, -1) if forward else (link.target, link.source, 1)

        def rule() -> bool:
            there = limit[other] if tasks[other].pin is None else start[other]
            at = (limit[moves], there) if forward else (there, limit[moves])
            if tasks[other].pin == "finished" or holds(link, *at, tasks):
                return False
            limit[moves] += step
            return True

        return rule

    settle([slip(link) for link in links])

    def reason(task: NetTask) -> Held:
        if task.pin is not None:
            return Held(task.pin)
        nearer = {**start, task.id: start[task.id] - (1 if forward else -1)}
        own = [link for link in links if task.id == (link.target if forward else link.source)]
        if tight := [link.id for link in own if not holds(link, nearer[link.source], nearer[link.target], tasks)]:
            return Held("link", min(tight))
        return Held("own_date" if task.bound == (start if forward else end)[task.id] else "plan")

    placed: dict[uuid.UUID, Placed] = {}
    for id, task in tasks.items():
        slack = None if task.pin == "finished" else abs(limit[id] - start[id])
        if slack is not None and (limit[id] < start[id]) == forward:
            slack = -slack
        placed[id] = Placed(start[id], end[id], slack, slack is not None and slack <= 0, reason(task))
    for group in plan.tasks:
        ids = below(plan.tasks, group.id)
        if group.id not in tasks and ids:
            slack = min((spare for id in ids if (spare := placed[id].slack) is not None), default=None)
            spans = min(start[id] for id in ids), max(end[id] for id in ids)
            placed[group.id] = Placed(*spans, slack, slack is not None and slack <= 0, None)
    broken = {link.id for link in links if not holds(link, start[link.source], start[link.target], tasks)}
    return Schedule(placed, frozenset(broken), first, last)


# --- plans -----------------------------------------------------------------------------------------------------------


def mostly_none(strategy: st.SearchStrategy[T]) -> st.SearchStrategy[T | None]:
    return st.one_of(st.none(), st.none(), st.none(), strategy)


@st.composite
def nets(draw: st.DrawFn, *, circles: bool = False) -> Plan:
    """Up to 12 tasks on up to 3 levels and up to 15 links. Without `circles`, a link that closes one is left out."""
    count = draw(st.integers(1, 12))
    ids = [uuid.UUID(int=n) for n in draw(st.permutations(range(1, count + 1)))]
    parents: dict[uuid.UUID, uuid.UUID | None] = {}
    level: dict[uuid.UUID, int] = {}
    for n, id in enumerate(ids):
        parents[id] = draw(st.sampled_from([None, *(i for i in ids[:n] if level[i] < 3)]))
        above = parents[id]
        level[id] = 1 if above is None else level[above] + 1
    groups = set(parents.values())
    dates = st.integers(-5, 30)
    tasks: list[NetTask] = []
    for id in ids:
        off = draw(st.integers(0, 7)) == 7
        if id in groups:
            tasks.append(NetTask(id, parents[id], draw(st.integers(0, 3)), off=off and draw(st.booleans())))
            continue
        pin = draw(mostly_none(st.sampled_from(PINS)))
        stands = None if pin is None else draw(dates)
        duration = draw(st.integers(0, 8))
        tasks.append(NetTask(id, parents[id], duration, draw(mostly_none(dates)), pin, stands, off))

    links: list[NetLink] = []
    numbers = draw(st.permutations(range(1, 16)))
    for number in numbers[: draw(st.integers(0, 15))]:
        source, target = draw(st.sampled_from(ids)), draw(st.sampled_from(ids))
        if source == target or source in ancestors(tasks, target) or target in ancestors(tasks, source):
            continue
        allowed: list[LinkType] = [
            t for t in TYPES if (source not in groups or t[0] == "f") and (target not in groups or t[1] == "s")
        ]
        type = draw(st.sampled_from(allowed))
        link = NetLink(uuid.UUID(int=number), source, target, type, draw(st.integers(-5, 10)))
        if circles or not has_circle(tasks, [*links, link]):
            links.append(link)
    return Plan(tasks, links, draw(st.sampled_from(DIRECTIONS)), draw(st.integers(-3, 20)))


def by_leaf(plan: Plan) -> Plan:
    """The plan with every link of a group written out, each under an id of its own, in the order of the links' ids."""
    links = [replace(p, id=uuid.UUID(int=p.id.int * 1000 + n)) for n, p in enumerate(pairs(plan.tasks, plan.links))]
    return replace(plan, links=links)


# --- properties ------------------------------------------------------------------------------------------------------


@settings(max_examples=1000, deadline=None)
@given(nets())
def test_as_the_slow_solver(plan: Plan):
    assert plan.solve() == slow_solve(plan)


@settings(max_examples=300, deadline=None)
@given(nets())
def test_every_link_holds_or_is_broken_by_a_pinned_task(plan: Plan):
    result, tasks = plan.solve(), leaves(plan.tasks)
    start = {id: placed.start for id, placed in result.tasks.items()}
    failing = [p for p in pairs(plan.tasks, plan.links) if not holds(p, start[p.source], start[p.target], tasks)]
    assert result.broken == {pair.id for pair in failing}
    for pair in failing:
        assert tasks[pair.target if plan.direction == "forward" else pair.source].pin is not None


@settings(max_examples=300, deadline=None)
@given(nets())
def test_no_task_could_start_earlier_or_backwards_later(plan: Plan):
    result, tasks = plan.solve(), leaves(plan.tasks)
    forward = plan.direction == "forward"
    start = {id: placed.start for id, placed in result.tasks.items()}
    links = pairs(plan.tasks, plan.links)
    for id, task in tasks.items():
        if task.pin is not None:
            assert start[id] == task.start
            continue
        nearer = {**start, id: start[id] + (-1 if forward else 1)}
        edge = nearer[id] if forward else nearer[id] + task.duration
        limits = [plan.anchor] if task.bound is None else [plan.anchor, task.bound]
        assert any(edge < limit if forward else edge > limit for limit in limits) or any(
            not holds(link, nearer[link.source], nearer[link.target], tasks)
            for link in links
            if id == (link.target if forward else link.source)
        )


@settings(max_examples=300, deadline=None)
@given(nets())
def test_a_link_of_a_group_is_the_same_link_of_each_leaf(plan: Plan):
    written_out = by_leaf(plan).solve()

    def link_of(held: Held | None) -> Held | None:
        return held if held is None or held.link is None else Held("link", uuid.UUID(int=held.link.int // 1000))

    assert plan.solve() == replace(
        written_out,
        tasks={id: replace(placed, held=link_of(placed.held)) for id, placed in written_out.tasks.items()},
        broken=frozenset(uuid.UUID(int=id.int // 1000) for id in written_out.broken),
    )


@settings(max_examples=300, deadline=None)
@given(nets(circles=True), st.data())
def test_the_order_of_the_input_doesnt_matter(plan: Plan, data: st.DataObject):
    def answer(plan: Plan) -> Schedule | tuple[uuid.UUID, ...]:
        try:
            return plan.solve()
        except Circle as circle:
            return circle.ids

    tasks, links = data.draw(st.permutations(plan.tasks)), data.draw(st.permutations(plan.links))
    assert answer(replace(plan, tasks=tasks, links=links)) == answer(plan) == answer(plan)


@settings(max_examples=300, deadline=None)
@given(nets())
def test_backward_is_forward_in_a_mirror(plan: Plan):
    turned: dict[LinkType, LinkType] = {"fs": "fs", "ss": "ff", "ff": "ss", "sf": "sf"}
    mirrored = solve(
        [
            replace(
                task,
                bound=None if task.bound is None else -task.bound,
                start=None if task.start is None else -(task.start + task.duration),
            )
            for task in plan.tasks
        ],
        [replace(link, source=link.target, target=link.source, type=turned[link.type]) for link in plan.links],
        direction="backward" if plan.direction == "forward" else "forward",
        anchor=-plan.anchor,
    )
    result = plan.solve()
    assert mirrored.broken == result.broken
    assert mirrored.tasks == {
        id: replace(placed, start=-placed.end, end=-placed.start) for id, placed in result.tasks.items()
    }
    if result.start is not None and result.finish is not None:
        assert (mirrored.start, mirrored.finish) == (-result.finish, -result.start)


@settings(max_examples=300, deadline=None)
@given(nets(), st.data())
def test_a_task_can_slip_by_its_slack_and_no_further(plan: Plan, data: st.DataObject):
    """Slipping is moving later in a forward plan and earlier in a backward one. By its slack, a task doesn't
    move the plan's outer edge (its finish, or backwards its start) and breaks no link with a fixed or started task.

    One unit more does, but that can't always be seen in the plan itself: a task further on may stand too late already
    for a reason of its own, and then hides what the slip asks of it. So that half is checked with the slip as the only
    reason: nothing else holds a task back. Where no slack is negative, nothing hides it, and the plan shows it too."""
    plan, forward = by_leaf(plan), plan.direction == "forward"
    result, tasks = plan.solve(), leaves(plan.tasks)
    spares = {id: spare for id in tasks if (spare := result.tasks[id].slack) is not None}
    if not spares:
        return
    id = data.draw(st.sampled_from(sorted(spares)))
    # A finished task bounds nobody, so a link that arrives at one (backwards: leaves from one) doesn't count.
    counted = {k.id for k in plan.links if tasks[k.target if forward else k.source].pin != "finished"}

    def slipped(plan: Plan, by: int) -> Schedule:
        to = result.tasks[id].start + (by if forward else -by)
        return replace(plan, tasks=[replace(t, pin="fixed", start=to) if t.id == id else t for t in plan.tasks]).solve()

    def harms(plan: Plan, by: int, before: frozenset[uuid.UUID] = frozenset()) -> bool:
        """Whether the slip moves the edge, or breaks a link that wasn't broken `before`."""
        after = slipped(plan, by)
        assert after.start is not None and after.finish is not None
        assert result.start is not None and result.finish is not None
        beyond = after.finish > result.finish if forward else after.start < result.start
        return beyond or bool((after.broken - before) & counted)

    others = {t.id for t in plan.tasks if t.pin is not None and t.id != id}
    alone = Plan(
        [replace(t, bound=None) for t in plan.tasks],
        [k for k in plan.links if (k.source if forward else k.target) not in others],
        plan.direction,
        -1000 if forward else 1000,
    )
    slack = spares[id]
    assert not harms(alone, slack)
    assert harms(alone, slack + 1)
    if slack >= 0:
        assert not harms(plan, slack, result.broken)
    if min(spares.values()) >= 0:
        assert harms(plan, slack + 1, result.broken)


@settings(max_examples=600, deadline=None)
@given(nets(circles=True))
def test_a_circle_is_found_exactly_when_there_is_one(plan: Plan):
    try:
        plan.solve()
    except Circle as circle:
        ways = {(pair.source, pair.target) for pair in pairs(plan.tasks, plan.links)}
        ids = circle.ids
        assert len(set(ids)) == len(ids) > 0
        assert all(way in ways for way in zip(ids, [*ids[1:], ids[0]], strict=True))
    else:
        assert not has_circle(plan.tasks, plan.links)

"""The dates of a project plan (M12 spec §3): where each task stands, how far it can slip, and what holds it there.

Plain whole numbers, days or minutes, as the caller has them; an end is exclusive. A forward plan places each task as
early as its links allow, a backward plan as late.

The network is made of points. A leaf task is one point. A group is two, so that a link of a group is one link and not
one for every leaf below it: its *gate* comes before its children and passes down what links into the group ask, and its
*end* comes after them and is where links out of the group leave. Every way from a gate to an end leads through a leaf,
so the points have a circle exactly when the leaves do, and a group without a leaf that counts connects nothing.

A backward plan is a forward plan seen in a mirror: time runs the other way, links turn round, starts and ends change
places. It's turned into one, calculated, and turned back.
"""

import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Literal

__all__ = [
    "AncestorLink",
    "Circle",
    "Direction",
    "GroupLink",
    "Held",
    "LinkType",
    "NetLink",
    "NetTask",
    "Pin",
    "Placed",
    "Schedule",
    "solve",
]

LinkType = Literal["fs", "ss", "ff", "sf"]
Direction = Literal["forward", "backward"]
Pin = Literal["fixed", "started", "finished"]

# Whether a link leaves from its source's end, and whether it arrives at its target's end.
_SIDES: Mapping[LinkType, tuple[bool, bool]] = {
    "fs": (True, False),
    "ss": (False, False),
    "ff": (True, True),
    "sf": (False, True),
}


@dataclass(frozen=True, slots=True)
class NetTask:
    """A task; one that another names as its `parent` is a group, which has no dates of its own."""

    id: uuid.UUID
    parent: uuid.UUID | None
    duration: int  # 0 for a milestone; ignored on a group
    bound: int | None = None  # not before (forward), or not after, as an end (backward)
    pin: Pin | None = None  # it keeps its dates, whatever its links ask
    start: int | None = None  # where a pinned task stands
    off: bool = False  # left out: unscheduled, or parked; a group that is off takes everything below it along


@dataclass(frozen=True, slots=True)
class NetLink:
    """`target` may not come earlier than `source` and `lag` allow. `fs`: its start, not before the source's end."""

    id: uuid.UUID
    source: uuid.UUID
    target: uuid.UUID
    type: LinkType = "fs"
    lag: int = 0


@dataclass(frozen=True, slots=True)
class Held:
    """Why a task stands where it does. On a tie a link goes first (the lowest id), then its own date, then the plan."""

    by: Literal["plan", "own_date", "link", "fixed", "started", "finished"]
    link: uuid.UUID | None = None


@dataclass(frozen=True, slots=True)
class Placed:
    start: int
    end: int  # exclusive
    slack: int | None  # None for a finished task, and for a group of only such
    critical: bool
    held: Held | None  # None for a group


@dataclass(frozen=True, slots=True)
class Schedule:
    tasks: Mapping[uuid.UUID, Placed]  # groups included; tasks that are off, and groups of only such, are missing
    broken: frozenset[uuid.UUID]  # the links that don't hold, because a pinned task stands in their way
    start: int | None  # None when no task counts
    finish: int | None


class Circle(Exception):
    """The links close a circle, through groups or not. `ids`: its leaf tasks in the links' order, lowest id first."""

    def __init__(self, ids: tuple[uuid.UUID, ...]) -> None:
        super().__init__(f"the links of these tasks close a circle: {', '.join(map(str, ids))}")
        self.ids = ids


class GroupLink(Exception):
    """A link of a type that a group can't have: out of a group go `fs` and `ff`, into one `fs` and `ss`."""

    def __init__(self, link: uuid.UUID) -> None:
        super().__init__(f"a group can't have a link of this type: {link}")
        self.link = link


class AncestorLink(Exception):
    """A link between a task and a group it's in."""

    def __init__(self, link: uuid.UUID) -> None:
        super().__init__(f"a link between a task and a group it's in: {link}")
        self.link = link


@dataclass(slots=True)
class _Net:
    """The tasks, as numbers in the order of their ids, and the links that count, in the order of theirs.

    Task `i` is point `i` (a leaf, or a group's gate); the end of group `i` is point `i + len(parent)`."""

    parent: list[int]  # -1 at the top
    children: list[list[int]]  # without those that are off
    group: list[bool]
    off: list[bool]
    duration: list[int]
    bound: list[int | None]
    pin: list[Pin | None]
    stands: list[int]  # where a pinned task starts
    link_ids: list[uuid.UUID]
    source: list[int]
    target: list[int]
    from_end: list[bool]
    to_end: list[bool]
    lag: list[int]
    out: list[list[int]]  # each task's links to others


def solve(tasks: Sequence[NetTask], links: Sequence[NetLink], *, direction: Direction, anchor: int) -> Schedule:
    """Every date of a plan that starts at `anchor` (forward) or ends there (backward). The order of `tasks` and
    `links` doesn't matter.

    Links of a task that is off don't count, so they close no circle either; the rules about groups and ancestors hold
    for every link. Raises `AncestorLink`, `GroupLink` or `Circle` for a plan that isn't allowed, and ValueError for
    input that is no plan at all, such as a parent that isn't there."""
    tasks = sorted(tasks, key=lambda task: task.id.int)
    net = _read(tasks, sorted(links, key=lambda link: link.id.int))
    order = _order(net, tasks)
    backward = direction == "backward"
    if backward:
        _mirror(net, order)
        anchor = -anchor

    start, end, by_link = _place(net, order, anchor)
    finish = max((e for e in end if e is not None), default=None)
    if finish is None:
        return Schedule({}, frozenset(), None, None)
    slack = _slack(net, order, start, end, finish)

    placed: dict[uuid.UUID, Placed] = {}
    first = finish
    for i, task in enumerate(tasks):
        s, e = start[i], end[i]
        if s is None or e is None:
            continue
        first = min(first, s)
        spare = slack[i]
        placed[task.id] = Placed(
            start=-e if backward else s,
            end=-s if backward else e,
            slack=spare,
            critical=spare is not None and spare <= 0,
            held=None if net.group[i] else _held(net, i, s, by_link[i]),
        )
    broken = _broken(net, start, end)
    return Schedule(placed, broken, *((-finish, -first) if backward else (first, finish)))


def _read(tasks: Sequence[NetTask], links: Sequence[NetLink]) -> _Net:
    """The network of `tasks` and `links`, both sorted by id, checked for everything but circles of links."""
    index = {task.id.int: i for i, task in enumerate(tasks)}
    if len(index) < len(tasks):
        raise ValueError("a task is there twice")
    if len({link.id.int for link in links}) < len(links):
        raise ValueError("a link is there twice")
    parent = [-1] * len(tasks)
    below: list[list[int]] = [[] for _ in tasks]
    for i, task in enumerate(tasks):
        if task.parent is not None:
            above = index.get(task.parent.int)
            if above is None:
                raise ValueError(f"the parent of task {task.id} isn't there")
            parent[i] = above
            below[above].append(i)

    # Each task before what is below it, and that all in one piece, so "is below" is a question of positions.
    walk: list[int] = []
    ahead = [i for i, above in enumerate(parent) if above < 0]
    while ahead:
        i = ahead.pop()
        walk.append(i)
        ahead.extend(below[i])
    if len(walk) < len(tasks):
        raise ValueError("there is a circle of parents")
    off = [task.off for task in tasks]
    position = [0] * len(tasks)
    for place, i in enumerate(walk):
        position[i] = place
        if parent[i] >= 0 and off[parent[i]]:
            off[i] = True
    size = [1] * len(tasks)
    for i in reversed(walk):
        if parent[i] >= 0:
            size[parent[i]] += size[i]

    for i, task in enumerate(tasks):
        if below[i]:
            if task.pin is not None or task.bound is not None:
                raise ValueError(f"task {task.id} is a group, which can't have dates of its own")
        elif task.duration < 0:
            raise ValueError(f"the duration of task {task.id} is negative")
        elif task.pin is not None and task.start is None and not off[i]:
            raise ValueError(f"task {task.id} is {task.pin}, but has no start")

    net = _Net(
        parent=parent,
        children=[[child for child in children if not off[child]] for children in below],
        group=[bool(children) for children in below],
        off=off,
        duration=[task.duration for task in tasks],
        bound=[task.bound for task in tasks],
        pin=[task.pin for task in tasks],
        stands=[task.start or 0 for task in tasks],
        link_ids=[],
        source=[],
        target=[],
        from_end=[],
        to_end=[],
        lag=[],
        out=[[] for _ in tasks],
    )
    for link in links:
        source, target = index.get(link.source.int), index.get(link.target.int)
        if source is None or target is None:
            raise ValueError(f"a task of link {link.id} isn't there")
        apart = position[target] - position[source]
        if 0 < apart < size[source] or 0 < -apart < size[target]:
            raise AncestorLink(link.id)
        from_end, to_end = _SIDES[link.type]
        if (net.group[source] and not from_end) or (net.group[target] and to_end):
            raise GroupLink(link.id)
        if off[source] or off[target]:
            continue
        net.out[source].append(len(net.link_ids))
        net.link_ids.append(link.id)
        net.source.append(source)
        net.target.append(target)
        net.from_end.append(from_end)
        net.to_end.append(to_end)
        net.lag.append(link.lag)
    return net


def _next_points(net: _Net, point: int) -> list[int]:
    """The points that wait for `point`."""
    count = len(net.parent)
    if point < count and net.group[point]:
        return net.children[point]
    task = point if point < count else point - count
    after = [net.target[link] for link in net.out[task]]
    if net.parent[task] >= 0:
        after.append(net.parent[task] + count)
    return after


def _order(net: _Net, tasks: Sequence[NetTask]) -> list[int]:
    """The points that count, each after all it waits for (Kahn's algorithm)."""
    count = len(net.parent)
    waits = [0] * (2 * count)
    points: list[int] = []
    for i in range(count):
        if net.off[i]:
            continue
        points.append(i)
        if net.group[i]:
            points.append(i + count)
        if net.parent[i] >= 0:
            waits[i] += 1
            waits[net.parent[i] + count] += 1
    for target in net.target:
        waits[target] += 1

    order = [point for point in points if not waits[point]]
    for point in order:  # it grows meanwhile
        for after in _next_points(net, point):
            waits[after] -= 1
            if not waits[after]:
                order.append(after)
    if len(order) < len(points):
        raise Circle(tuple(tasks[i].id for i in _circle(net, [point for point in points if waits[point]])))
    return order


def _circle(net: _Net, left: Sequence[int]) -> list[int]:
    """The leaves of one circle among the points `left` over by the sort. Each of them waits for another of them, so
    walking back from any one comes round."""
    count = len(net.parent)
    before: dict[int, int] = {}
    for point in left:
        for after in _next_points(net, point):
            before.setdefault(after, point)
    point = left[0]
    seen: dict[int, int] = {}
    walk: list[int] = []
    while point not in seen:
        seen[point] = len(walk)
        walk.append(point)
        point = before[point]
    leaves = [p for p in reversed(walk[seen[point] :]) if p < count and not net.group[p]]
    lowest = leaves.index(min(leaves))
    return leaves[lowest:] + leaves[:lowest]


def _mirror(net: _Net, order: list[int]) -> None:
    """Turns the network into the one whose forward plan, mirrored, is this one's backward plan."""
    count = len(net.parent)
    net.bound = [None if bound is None else -bound for bound in net.bound]
    net.stands = [-(stands + duration) for stands, duration in zip(net.stands, net.duration, strict=True)]
    net.source, net.target = net.target, net.source
    net.from_end, net.to_end = [not end for end in net.to_end], [not end for end in net.from_end]
    net.out = [[] for _ in net.out]
    for link, source in enumerate(net.source):
        net.out[source].append(link)
    # A group's gate and its end change places.
    order[:] = [p - count if p >= count else p + count if net.group[p] else p for p in reversed(order)]


def _place(net: _Net, order: Sequence[int], anchor: int) -> tuple[list[int | None], list[int | None], list[int]]:
    """Each task's earliest start and its end (None without any), and the link that holds it there (-1: none)."""
    count = len(net.parent)
    group, parent, target, lag, duration = net.group, net.parent, net.target, net.lag, net.duration
    start: list[int | None] = [None] * count
    end: list[int | None] = [None] * count
    asked: list[int | None] = [None] * count  # the earliest start that the links into it, or into a group above, allow
    asked_by = [-1] * count
    by_link = [-1] * count

    def ask(task: int, value: int, link: int) -> None:
        most = asked[task]
        if most is None or value > most or (value == most and link < asked_by[task]):
            asked[task], asked_by[task] = value, link

    for point in order:
        if point < count and group[point]:
            value = asked[point]
            if value is not None:
                for child in net.children[point]:
                    ask(child, value, asked_by[point])
            continue
        if point < count:
            task = point
            if net.pin[task] is not None:
                s = net.stands[task]
            else:
                bound, value = net.bound[task], asked[task]
                s = anchor if bound is None or bound < anchor else bound
                if value is not None and value >= s:
                    s, by_link[task] = value, asked_by[task]
            e = s + duration[task]
            start[task], end[task] = s, e
        else:
            task = point - count
            s, e = start[task], end[task]
            if s is None or e is None:
                continue
        above = parent[task]
        if above >= 0:
            first, last = start[above], end[above]
            start[above] = s if first is None or s < first else first
            end[above] = e if last is None or e > last else last
        for link in net.out[task]:
            to = target[link]
            value = (e if net.from_end[link] else s) + lag[link]
            ask(to, value - duration[to] if net.to_end[link] else value, link)
    return start, end, by_link


def _slack(
    net: _Net, order: Sequence[int], start: Sequence[int | None], end: Sequence[int | None], finish: int
) -> list[int | None]:
    """How far each task can slip before the plan's `finish` moves or a pinned task is in the way."""
    count = len(net.parent)
    slack: list[int | None] = [None] * count
    allows: list[int | None] = [None] * count  # the latest start that it leaves to what comes before; None: any
    latest = [finish] * count  # a group's latest end
    for point in reversed(order):
        if point < count and net.group[point]:
            children = net.children[point]
            slack[point] = min((spare for child in children if (spare := slack[child]) is not None), default=None)
            allows[point] = min((value for child in children if (value := allows[child]) is not None), default=None)
            continue
        task = point if point < count else point - count
        limit = finish if net.parent[task] < 0 else latest[net.parent[task]]
        for link in net.out[task]:
            to = net.target[link]
            value = allows[to]
            if value is None:
                continue
            value -= net.lag[link]
            if net.to_end[link]:
                value += net.duration[to]
            if not net.from_end[link]:
                value += net.duration[task]
            limit = min(limit, value)
        if point >= count:
            latest[task] = limit
            continue
        s, e, pin = start[task], end[task], net.pin[task]
        if s is None or e is None or pin == "finished":
            continue
        slack[task] = limit - e
        allows[task] = s if pin is not None else limit - net.duration[task]
    return slack


def _held(net: _Net, task: int, start: int, link: int) -> Held:
    pin = net.pin[task]
    if pin is not None:
        return Held(pin)
    if link >= 0:
        return Held("link", net.link_ids[link])
    return Held("own_date" if net.bound[task] == start else "plan")


def _broken(net: _Net, start: Sequence[int | None], end: Sequence[int | None]) -> frozenset[uuid.UUID]:
    """The links that don't hold. A group's span answers for all its leaves: links leave from its latest end, and
    arrive at its earliest start."""
    broken: list[uuid.UUID] = []
    for link, id in enumerate(net.link_ids):
        source, target = net.source[link], net.target[link]
        leaves = (end if net.from_end[link] else start)[source]
        arrives = (end if net.to_end[link] else start)[target]
        if leaves is not None and arrives is not None and arrives < leaves + net.lag[link]:
            broken.append(id)
    return frozenset(broken)

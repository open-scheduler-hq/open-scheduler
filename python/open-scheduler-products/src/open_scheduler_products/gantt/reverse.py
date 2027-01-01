"""Takes one change of a Gantt plan back, in memory (M12 spec §4.6), however much others changed after it: what they
set stays, or the whole is refused. No database: `history.py` finds the change and those after it.

Value by value: a value of the change goes back to what it was before, unless somebody else has set it since
(`Overtaken`). One that is already as it was stays. A task's place among its neighbours isn't a value to compare: the
old order is found by going back through the history, and the task is put behind the nearest one that stood above it
then and still stands there.

The person's own changes after it need no look: they were taken back themselves, one after the other, before this one
came to its turn."""

import uuid
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from typing import Any, Final, Literal, cast

from open_scheduler.engine.fields import Issue
from open_scheduler.engine.network import Direction, LinkType
from open_scheduler.errors import ValidationFailed

from .apply import check_whole, settle
from .state import Link, PlanState, Task, Values, values_of
from .units import edges

__all__ = ["Change", "Later", "Overtaken", "Step", "cancelled", "latest", "take_back"]

Kind = Literal["undo", "redo"]
Who = tuple[str | None, bool]
"""An account, None for a former user's, and whether the history says who it was at all."""

# What a group takes from its tasks, so that a task loses it when its first one comes (`apply.settle`).
_LEAF: Final = frozenset(
    ("duration", "bound", "fixed", "unscheduled", "status", "progress", "milestone", "start"),
)
_PLACE: Final = frozenset(("parent_id", "after_id"))


@dataclass(frozen=True, slots=True)
class Step:
    """A change in the order of a person's changes; `empty`: it changed nothing."""

    id: uuid.UUID
    kind: str
    undoes_id: uuid.UUID | None
    empty: bool
    skipped: bool = False  # its person left it out, see `latest`


@dataclass(frozen=True, slots=True)
class Change:
    """A change as the history keeps it (`changes.keep`). `seated`: the tasks that were given another place."""

    id: uuid.UUID
    user_id: str | None
    before: Mapping[str, Any]
    after: Mapping[str, Any]
    seated: frozenset[str]
    skipped: bool = False


class Overtaken(Exception):
    """Somebody else changed what would go back: the task (or "source → target") `name`, None for the plan's own dates.
    `parent`: `name` itself is free, but the group it was in is gone."""

    def __init__(self, name: str | None, who: Who, *, parent: bool = False) -> None:
        super().__init__(name)
        self.name, self.parent = name, parent
        self.change: uuid.UUID | None = None  # the one that couldn't be taken back
        self.by, self.known = who


def latest(steps: Iterable[Step], kind: Kind) -> Step | None:
    """The change that a person's next undo or redo takes back, from their `steps`, the newest first. An undo takes back
    their last edit or redo that isn't undone; a redo their last undo that isn't redone, if no edit came after it.
    Changes that changed nothing don't count, nor those that the person skipped: a skipped edit or redo isn't undone,
    and a skipped undo isn't redone."""
    taken: set[uuid.UUID | None] = set()
    for step in steps:
        if step.kind == kind:
            taken.add(step.undoes_id)
        elif step.id in taken or step.empty or (step.skipped and (kind == "undo" or step.kind == "undo")):
            continue
        elif kind == "undo" or step.kind == "undo":
            return step
        else:
            return None  # an edit: what was undone before it stays so
    return None


def cancelled(steps: Iterable[tuple[uuid.UUID, uuid.UUID | None]]) -> set[uuid.UUID]:
    """Of some changes, each with the one it takes back and the oldest first, those that came to nothing: taken back,
    and what took them back."""
    standing: set[uuid.UUID] = set()
    gone: set[uuid.UUID] = set()
    for id, undoes in steps:
        if undoes is not None and undoes in standing:
            standing.remove(undoes)
            gone |= {id, undoes}
        else:
            standing.add(id)
    return gone


class Later:
    """What happened in a plan after a change: `add` every later one, the newest first."""

    def __init__(self, state: PlanState, me: str, cancelled: set[uuid.UUID]) -> None:
        self._me, self._cancelled = me, cancelled
        self.direction: Direction = state.direction  # before all that was added
        self.set_by: dict[tuple[str, str], str | None] = {}  # who of the others set a value last, by id and name
        self.touched: dict[str, str | None] = {}  # the same for a task or link as a whole
        self.seated: dict[str, str | None] = {}  # and for a task's place
        self.gone: dict[str, str] = {}  # a deleted task's name
        self._last: dict[str, str | None] = {}  # as `touched`, with changes that came to nothing
        self.order: dict[str | None, list[str]] = {None: [str(task.id) for task in state.top]}
        for task in state.tasks.values():
            if task.children:
                self.order[str(task.id)] = [str(child.id) for child in task.children]

    def add(self, change: Change) -> None:
        rewind(self.order, change)
        others = change.user_id != self._me or change.skipped  # what the person skipped stays, as others' changes do
        counts = others and change.id not in self._cancelled
        turned = False
        if "plan" in change.before:
            self.direction = change.before["plan"]["direction"]
            turned = self.direction != change.after["plan"]["direction"]
            if counts:
                self._set("plan", change.before["plan"], change.after["plan"], change.user_id)
        for kind in ("tasks", "links"):
            for id, old in change.before[kind].items():
                new = change.after[kind][id]
                if new is None and kind == "tasks":
                    self.gone.setdefault(id, old["name"])
                if others:
                    self._last.setdefault(id, change.user_id)
                if turned and old and new and old.get("bound") is not None and new["bound"] is not None:
                    old = {**old, "bound": new["bound"]}  # the plan runs the other way: the same date, nobody set it
                    if {**old, "after_id": None} == {**new, "after_id": None}:
                        continue
                if counts:
                    self.touched.setdefault(id, change.user_id)
                    self._set(id, old, new, change.user_id)
        if counts:
            for id in change.seated:
                self.seated.setdefault(id, change.user_id)

    def _set(self, id: str, old: Values | None, new: Values | None, by: str | None) -> None:
        """A task that became a group or stopped being one got its values from that: nobody set them."""
        if new is None:
            return
        regrouped = old is not None and "duration" in old and _group(old) != _group(new)
        for name, value in new.items():
            if (old is None or old[name] != value) and not (regrouped and name in _LEAF):
                self.set_by.setdefault((id, name), by)

    def who(self, id: str, *names: str) -> Who:
        """Whom to name for a task or link that isn't as the change left it: who set one of the values `names`, else
        who touched it at all; and whether anybody is known."""
        for name in names:
            if (id, name) in self.set_by:
                return self.set_by[id, name], True
        for found in (self.touched, self._last):
            if id in found:
                return found[id], True
        return None, False

    def name_of(self, id: str) -> str:
        """A task's that isn't there any more."""
        return self.gone.get(id, "")


def _group(values: Values) -> bool:
    return values["duration"] is None


def rewind(order: dict[str | None, list[str]], change: Change) -> None:
    """Turn the order of the tasks below each parent from after `change` into the one before it."""
    left: dict[str | None, set[str]] = {}
    back: dict[str | None, dict[str | None, str]] = {}
    for id, old in change.before["tasks"].items():
        new = change.after["tasks"][id]
        if new is not None and (old is None or id in change.seated):
            left.setdefault(new["parent_id"], set()).add(id)
        if old is not None and (new is None or id in change.seated):
            back.setdefault(old["parent_id"], {})[old["after_id"]] = id
    for parent, ids in left.items():
        order[parent] = [id for id in order.get(parent, ()) if id not in ids]
    for parent, above in back.items():
        found: list[str] = []
        for id in (None, *order.get(parent, ())):
            if id is not None:
                found.append(id)
            while id in above:
                id = above.pop(id)
                found.append(id)
        order[parent] = found


def take_back(state: PlanState, change: Change, later: Later, *, version: int) -> set[uuid.UUID]:
    """Put back in `state` what `change` changed; the tasks that got another place by it. `later` has every change after
    it. `version`: for the tasks that come back, higher than any they had. Raises `Overtaken`, or `ValidationFailed` for
    a plan that can't be; `state` is of no use then. Its dates aren't calculated yet."""
    return _Back(state, change, later, version).run()


class _Back:
    def __init__(self, state: PlanState, change: Change, later: Later, version: int) -> None:
        self.state, self.change, self.later, self.version = state, change, later, version
        before, after = change.before, change.after
        self.tasks: dict[uuid.UUID, tuple[Values | None, Values | None]] = {
            uuid.UUID(id): (old, after["tasks"][id]) for id, old in before["tasks"].items()
        }
        self.links: dict[uuid.UUID, tuple[Values | None, Values | None]] = {
            uuid.UUID(id): (old, after["links"][id]) for id, old in before["links"].items()
        }
        self.groups = {task.id for task in state.tasks.values() if task.children}
        self.turned = False
        self.returned: list[Task] = []  # tasks that take their old values up again

    def run(self) -> set[uuid.UUID]:
        self.plan()
        current = self.look()
        self.remove()
        moved = self.seat()
        self.regroup()
        for id, values in current.items():
            self.put_back(self.state.tasks[id], values)
        self.link()
        for task in self.returned:
            if not task.group:
                self._check(task)
        check_whole(self.state)
        return moved

    def overtaken(self, task: Task, *names: str) -> Overtaken:
        return Overtaken(task.name, self.later.who(str(task.id), *names))

    # --- the plan's own dates -----------------------------------------------------------------------------------------

    def plan(self) -> None:
        state, later = self.state, self.later
        old, new = self.change.before.get("plan"), self.change.after.get("plan")
        now = {"direction": state.direction, "anchor": state.anchor}
        if old is not None and old != now:
            who = later.who("plan", *old)
            if who[1] or now != new:
                raise Overtaken(None, who)
            if old["direction"] != state.direction:
                for task in state.tasks.values():  # a date somebody dropped a bar on would speak of its other edge
                    if task.bound is not None and (str(task.id), "bound") in later.set_by:
                        raise self.overtaken(task, "bound")
            state.direction, state.anchor = old["direction"], old["anchor"]
        self.turned = state.direction != (old["direction"] if old is not None else later.direction)

    def bound(self, task: Task, value: int | None, extent: int | None = None) -> int | None:
        """An own date from the history. If the plan runs the other way now, it speaks of the bar's other edge, as the
        other tasks' do since then. `extent`: the task's, if it is about to change."""
        if value is None or not self.turned:
            return value
        by = self.state.extent(task) if extent is None else extent
        first, last = edges(self.state.unit)
        return min(max(value + (by if self.state.direction == "backward" else -by), first), last)

    # --- what there is ------------------------------------------------------------------------------------------------

    def look(self) -> dict[uuid.UUID, Values]:
        """The present values of the tasks that the change neither added nor deleted. Every one has to be there, and
        nobody else may have moved one that it moved."""
        found: dict[uuid.UUID, Values] = {}
        for id, (old, new) in self.tasks.items():
            task, key = self.state.tasks.get(id), str(id)
            if old is not None and new is not None:
                if task is None:
                    raise Overtaken(self.later.name_of(key) or new["name"], self.later.who(key))
                if key in self.change.seated and key in self.later.seated:
                    raise Overtaken(task.name, (self.later.seated[key], True))
                found[id] = values_of(task.row(), group=task.group)
            elif new is None and task is not None:  # it's back already, by somebody's hand
                raise self.overtaken(task)
        return found

    def remove(self) -> None:
        """What the change added goes, unless somebody else's work would go with it. What is gone already stays so."""
        state, later = self.state, self.later
        links = [link for id, (old, _) in self.links.items() if old is None and (link := state.links.get(id))]
        for link in links:
            if str(link.id) in later.touched:
                raise self._link_overtaken(link)
        out = {id: task for id, (old, _) in self.tasks.items() if old is None and (task := state.tasks.get(id))}
        for task in out.values():
            if str(task.id) in later.touched:
                raise self.overtaken(task)
            for child in task.children:
                if child.id not in out and str(child.id) not in self.change.seated:  # those go elsewhere, see `seat`
                    raise Overtaken(task.name, later.who(str(child.id), "parent_id"))
            for link in state.links_at.get(task.id, ()):
                if link not in links:
                    raise Overtaken(task.name, later.who(str(link.id)))
        for link in links:
            state.drop_link(link)
        self._unseat(out.values())
        for id in out:
            del state.tasks[id]

    def _unseat(self, tasks: Iterable[Task]) -> None:
        going: dict[uuid.UUID | None, set[Task]] = {}
        for task in tasks:
            going.setdefault(task.parent.id if task.parent is not None else None, set()).add(task)
        for some in going.values():
            siblings = self.state.siblings(next(iter(some)).parent)
            siblings[:] = [task for task in siblings if task not in some]

    # --- the tree -----------------------------------------------------------------------------------------------------

    def seat(self) -> set[uuid.UUID]:
        """Bring back what the change deleted, and put it and what was moved where it was."""
        state = self.state
        places: dict[str | None, dict[str, Task]] = {}
        moved: set[uuid.UUID] = set()
        for id, (old, new) in self.tasks.items():
            if old is None or (new is not None and str(id) not in self.change.seated):
                continue
            if new is None:
                task = state.tasks[id] = Task(id=id, name=old["name"], version=self.version)
                self._fill(task, old, old.keys())
                task.start = old["start"]
                self.returned.append(task)
            else:
                task = state.tasks[id]
                moved.add(id)
            places.setdefault(old["parent_id"], {})[str(id)] = task
        self._unseat(state.tasks[id] for id in moved)
        if places:
            rewind(self.later.order, self.change)
        for key, tasks in places.items():
            parent = state.tasks.get(uuid.UUID(key)) if key is not None else None
            if key is not None and parent is None:
                raise Overtaken(next(iter(tasks.values())).name, self.later.who(key), parent=True)
            self._weave(parent, tasks, self.later.order.get(key, []))
        for id in moved:
            self._no_loop(state.tasks[id])
        return moved

    def _weave(self, parent: Task | None, tasks: dict[str, Task], order: list[str]) -> None:
        """Put `tasks` below `parent`, each behind the nearest one above it in the old `order` that stands there still;
        those that others moved since say nothing about the old places."""
        siblings = self.state.siblings(parent)
        steady = {str(task.id) for task in siblings} - self.later.seated.keys()
        behind: dict[str | None, list[Task]] = {}
        above: str | None = None
        for id in order:
            if id in tasks:
                behind.setdefault(above, []).append(tasks[id])
            elif id in steady:
                above = id
        found = behind.get(None, [])
        for task in siblings:
            found += [task, *behind.get(str(task.id), ())]
        siblings[:] = found
        for task in tasks.values():
            task.parent, task.position = parent, None

    def _no_loop(self, task: Task) -> None:
        """Somebody may have put the old group into this very task."""
        seen: set[uuid.UUID] = set()
        above = task.parent
        while above is not None and above.id not in seen:
            if above is task:
                raise _refused("move_into_itself", name=task.name)
            seen.add(above.id)
            above = above.parent

    def regroup(self) -> None:
        """A task that got its first one back becomes a group again, and one that lost its last a task as it was."""
        for task in list(self.state.tasks.values()):
            old, new = self.tasks.get(task.id, (None, None))
            if task.group == (task.id in self.groups) or (old is not None and new is None):
                continue
            if task.group:
                for name in _LEAF:
                    if (str(task.id), name) in self.later.set_by:
                        raise self.overtaken(task, name)
            elif old is not None and not _group(old):
                self._fill(task, old, _LEAF)
                self.returned.append(task)
                if old["fixed"] or old["progress"]:
                    task.start = old["start"]
                continue
            settle(self.state, task)

    # --- values -------------------------------------------------------------------------------------------------------

    def _fill(self, task: Task, values: Values, names: Iterable[str]) -> None:
        """The values `names` of a task, without its place and its start. None for a length is a group's."""
        for name in names:
            of_group = name in ("duration", "progress") and values[name] is None
            if name not in _PLACE and name not in ("bound", "start") and not of_group:
                setattr(task, name, values[name])
        if "bound" in names:  # last, since its other edge is a length away
            task.bound = self.bound(task, values["bound"])

    def put_back(self, task: Task, current: Values) -> None:
        old, new = self.tasks[task.id]
        assert old is not None and new is not None
        set_by, key = self.later.set_by, str(task.id)
        was_group, wanted = task.id in self.groups, set[str]()
        # `bound` last, since it needs to know whether the length comes back; the database gives the names in any order.
        for name in sorted(old, key=lambda each: each == "bound"):
            if name in _PLACE or old[name] == new[name]:
                continue
            if name in _LEAF and (was_group or task.group):
                if was_group and task.group and _group(old) == _group(new):
                    who = (self.later.who(str(child.id), "parent_id") for child in task.children)
                    raise Overtaken(task.name, next((each for each in who if each[1]), self.later.who(key)))
                continue  # `regroup` saw to it
            was = self.bound(task, old[name], self._extent(task, old, wanted)) if name == "bound" else old[name]
            if current[name] == was:
                continue
            left = self.bound(task, new[name]) if name == "bound" else new[name]
            # Different without anybody else's doing: a group that the person's own undo left without tasks, say.
            if (key, name) in set_by or (current[name] != left and key in self.later.touched):
                raise self.overtaken(task, name)
            wanted.add(name)
        pinned, unscheduled = task.pinned, task.unscheduled
        self._fill(task, old, wanted)
        if "start" in wanted and task.pinned and (old["fixed"] or old["progress"]):
            task.start = old["start"]  # else somebody fixed or started it where it stands now
        lost: tuple[str, ...] = ()  # a date somebody gave it since would count for nothing
        if task.unscheduled and not unscheduled:
            lost = "bound", "start", "fixed"
        elif task.pinned != pinned:
            lost = ("bound",) if task.pinned else ("start",)
        for name in lost:
            if (key, name) in set_by:
                raise self.overtaken(task, name)
        if wanted & {"status", "progress", "milestone"}:
            self._check(task)

    def _extent(self, task: Task, old: Values, wanted: set[str]) -> int:
        """The task's once the values `wanted` are `old` again."""
        milestone = old["milestone"] if "milestone" in wanted else task.milestone
        duration = old["duration"] if "duration" in wanted else task.duration
        return int(self.state.unit == "day") if milestone else duration

    def _check(self, task: Task) -> None:
        """Values of different people that don't go together, and a status the plan doesn't have any more."""
        category = {status.key: status.category for status in self.state.statuses}
        if task.status is not None and task.status not in category:
            raise _refused("status_unknown")
        if task.milestone and task.progress not in (0, 100):
            raise _refused("milestone_progress")
        if (task.progress == 100) != (category.get(task.status or "") == "done"):
            raise _refused("status_progress")

    # --- links --------------------------------------------------------------------------------------------------------

    def _link_overtaken(self, link: Link, *names: str) -> Overtaken:
        return Overtaken(f"{link.source.name} → {link.target.name}", self.later.who(str(link.id), *names))

    def link(self) -> None:
        state = self.state
        pairs = {(link.source.id, link.target.id) for link in state.links.values()}
        for id, (old, new) in self.links.items():
            if old is None:
                continue
            found = state.links.get(id)
            if new is not None:
                self._change_link(id, found, old, new)
                continue
            if found is not None:
                raise self._link_overtaken(found)
            source, target = (self._end(old[key]) for key in ("source_id", "target_id"))
            if (source.id, target.id) in pairs:
                raise _refused("link_exists", source=source.name, target=target.name)
            state.add_link(Link(id, source, target, cast(LinkType, old["type"]), old["lag"]))

    def _end(self, id: str) -> Task:
        task = self.state.tasks.get(uuid.UUID(id))
        if task is None:
            raise Overtaken(self.later.name_of(id), self.later.who(id))
        return task

    def _change_link(self, id: uuid.UUID, link: Link | None, old: Values, new: Values) -> None:
        if link is None:
            source, target = (self._end(old[key]) for key in ("source_id", "target_id"))  # one of them took it along
            raise Overtaken(f"{source.name} → {target.name}", self.later.who(str(id)))
        current = link.values()
        for name in ("type", "lag"):
            if old[name] == new[name] or current[name] == old[name]:
                continue
            if current[name] != new[name] or (str(id), name) in self.later.set_by:
                raise self._link_overtaken(link, name)
            setattr(link, name, old[name])


def _refused(code: str, **params: Any) -> ValidationFailed:
    return ValidationFailed([Issue(f"products.gantt_{code}", (), params)])

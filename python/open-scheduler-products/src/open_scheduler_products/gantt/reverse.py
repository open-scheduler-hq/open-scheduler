"""Takes one change of a Gantt plan back, in memory (M12 spec §4.6), however much others changed after it: what they
set stays, or the whole is refused. No database: `history.py` finds the change and those after it.

Value by value: a value of the change goes back to what it was before, unless somebody else has set it since
(`Overtaken`). One that is already as it was stays. A task's place among its neighbours isn't a value to compare: the
old order is found by going back through the history, and the task is put behind the nearest one that stood above it
then and still stands there.

The person's own changes after it need no look: they were taken back themselves, one after the other, before this one
came to its turn.

A change of the plan's settings goes back part by part (its fields, its statuses, ...). What that change did to the
tasks goes back where nobody has done anything to the same values since, and isn't what anybody did to a task: it
keeps nobody from taking back a task they added.

A task that stops being a group has what it had before it was one: from before the oldest change that made it one and
doesn't stand any more, whoever takes the last of them back. What somebody gave it in between, while it had no tasks for
a time, would be lost with that, or with its becoming a group again: then the whole is refused.

A task that comes back, or stops being a group again, has missed what became of the settings meanwhile. It goes through
it now, as if it had been there, and its undo keeps what each of those changes did to it (`Later.missed`): so what a
field or a status took along comes back with that, in whatever order the undos come. A single value that goes back is
kept in the same way, where those changes took it and gave it back, or would have; while it's taken, its undo is
refused.

A status that went and comes again under its key is the same status, so a task may go back to it; a field that comes
again under its key is another field, which gets nothing of the old one's values."""

import uuid
from collections.abc import Callable, Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from functools import partial
from typing import Any, Final, Literal, TypeVar, cast

from open_scheduler.engine.fields import Issue
from open_scheduler.engine.network import Direction, LinkType
from open_scheduler.errors import ValidationFailed

from .apply import check_whole, settle
from .missed import Missed, Pair
from .refit import Mine, categories_of, first_status, left_of, misfits, others
from .settings import MAX_SETTINGS, FieldTypes, PlanSettings, settings_of
from .state import Link, Period, PlanState, Task, Values, values_of
from .units import edges

__all__ = ["Change", "Later", "Overtaken", "Step", "cancelled", "latest", "take_back"]

Kind = Literal["undo", "redo"]
_T = TypeVar("_T")
Who = tuple[str | None, bool]
"""An account, None for a former user's, and whether the history says who it was at all."""

# What a group takes from its tasks, so that a task loses it when its first one comes (`apply.settle`).
_LEAF: Final = frozenset(
    ("duration", "bound", "fixed", "unscheduled", "status", "progress", "milestone", "start"),
)
_OF_SETTINGS: Final = ("fields", "status", "progress")  # the values that the plan's settings decide on
_PARTS: Final = ("numbers", "fields")  # of a `Missed`
_STATE: Final = ("status", "progress", "start")  # what else is in one; they keep step
_PLACE: Final = frozenset(("parent_id", "after_id"))
_OWN: Final = "field:"
"""What the value of an own field is called beside the others, with the field's key."""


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
    """A change as the history keeps it (`changes.keep`). `seated`: the tasks that were given another place. `undoes`:
    the one it takes back, which is an undo itself if this is a `redo`. `instead`: of the statuses that went with it,
    what their tasks got. `missed`: what came back with it went through that (`Later.missed`)."""

    id: uuid.UUID
    user_id: str | None
    before: Mapping[str, Any]
    after: Mapping[str, Any]
    seated: frozenset[str]
    skipped: bool = False
    undoes: uuid.UUID | None = None
    redo: bool = False
    instead: Mapping[str, str] = field(default_factory=dict[str, str])
    missed: Missed = field(default_factory=Missed)


def _over(pair: Pair | None, missed: Pair) -> Pair:
    """What a change did to a task, where it did something else to some of the values that the task has now."""
    old, new = pair or ({}, {})
    return _side(old, missed[0]), _side(new, missed[1])


def _side(values: Values, told: Values) -> Values:
    fields = values.get("fields", {}) | told.get("fields", {}) | told.get("numbers", {})
    state = {name: told[name] for name in _STATE if name in told}
    return {**values, "fields": fields, **state}


def _part(told: Values, names: Collection[str]) -> Values:
    """Only the values `names` of one side of a `Missed`."""
    parts = {part: {key: each for key, each in told.get(part, {}).items() if _OWN + key in names} for part in _PARTS}
    names = {*names, "start"} if "progress" in names else names
    return {name: told[name] for name in _STATE if name in told and name in names} | parts


def _with_older(newer: Values, older: Values) -> Values:
    """One side of what is told of a change, where two undos gave a task different values back."""
    return {**older, **newer, **{part: older.get(part, {}) | newer.get(part, {}) for part in _PARTS}}


def _names(change: Change, of: uuid.UUID, id: str) -> set[str]:
    """The values that `change`, an undo, gave a task back, and of which it says what `of` did to them: whatever
    somebody gave it between the two counts no more."""
    told: Values = change.missed.get(str(of), dict[str, Pair]()).get(id, (Values(), Values()))[0]
    return {_OWN + key for part in _PARTS for key in told.get(part, {})} | (told.keys() & {*_STATE})


def _came_or_went(change: Change) -> tuple[set[str], set[str]]:
    """The tasks that came or went, and those that became a group or stopped being one: they have other values since,
    the latter only of those that a group has none of."""
    pairs = [(id, old, change.after["tasks"][id]) for id, old in change.before["tasks"].items()]
    gone = {id for id, old, new in pairs if old is None or new is None}
    return gone, {id for id, old, new in pairs if old and new and _group(old) != _group(new)}


def _but_for(pair: tuple[Mine, Mine], later: Pair, given: Collection[str]) -> tuple[Mine, Mine]:
    """What a change did, without what a `later` one set, other than the values `given` back. A task that became a group
    or stopped being one got its values from that: nobody set them."""
    (old, new), (was, now) = pair, (_mine(each) for each in later)
    if was.group != now.group:
        return pair
    keys = {key for key in {*was.fields, *now.fields} if was.fields.get(key) != now.fields.get(key)}
    old = old.without({key: new.fields.get(key) for key in keys if _OWN + key not in given})
    if (was.status, was.progress) != (now.status, now.progress) and "status" not in given:
        old = old.at(new)
    return old, new


class _Settled:
    """A later change of the plan's settings. `away`: of the tasks that are about to come `back`, those that weren't
    there then, or were a group. The others had other values than those that come back."""

    def __init__(self, change: Change, back: Collection[str], away: Collection[str]) -> None:
        self.away = frozenset(away)
        self.did: dict[str, tuple[Mine, Mine]] = {}  # to what comes back, once that has gone through it
        self.id, self.undoes, self.redo, self.instead = change.id, change.undoes, change.redo, change.instead
        was, now = (settings_of(side["settings"]) for side in (change.before, change.after))
        self.others, self.numbers = others(was.fields, now.fields), now.numbers()
        self.statuses = now.statuses if "statuses" in change.after["settings"] else None
        self.was, self.now = categories_of(was.statuses), categories_of(now.statuses)
        self.numbers_then = was.numbers()
        self.pairs = _pairs_of(change, back)

    def takes(self, mine: Mine) -> bool:
        """Whether it gave the plan other statuses, of which a task can have this one with this progress."""
        if self.statuses is None or mine.status is None:
            return self.statuses is not None
        return mine.status in self.now and (self.now[mine.status] == "done") == (mine.progress == 100)

    def gone_to(self, status: str | None) -> dict[str, str]:
        """For a status that isn't there any more, the one its tasks get: as it was said then, or else the first of its
        category."""
        if status is None or status in self.now or self.statuses is None:
            return {}
        if (to := self.instead.get(status)) is None:
            was = self.was.get(status, "todo")
            to = first_status(self.statuses, *(("doing", "todo") if was == "doing" else (was,)))
        return {} if to is None else {status: to}


def _pairs_of(change: Change, ids: Collection[str]) -> dict[str, Pair]:
    """What the change did to those of these tasks that were there before and after it."""
    tasks = change.before["tasks"]
    found = {id: (tasks[id], change.after["tasks"][id]) for id in ids if id in tasks}
    return {id: (old, new) for id, (old, new) in found.items() if old is not None and new is not None}


def _regrouped(change: Change) -> set[str]:
    """The tasks that stop being a group once the change is taken back."""
    pairs = _pairs_of(change, change.before["tasks"])
    return {id for id, (old, new) in pairs.items() if _group(new) and not _group(old)}


def _in_or_out(change: Change, group: str) -> bool:
    """Whether the change put a task into this one, or took one out of it."""
    was, now = (
        {id for id, values in side["tasks"].items() if values is not None and values["parent_id"] == group}
        for side in (change.before, change.after)
    )
    return was != now


def _dates_anew(old: Values | None, new: Values | None, *, undo: bool) -> bool:
    """Whether a task got an own date that nobody set: with an undo, or as it stopped being a group."""
    was, now = (None if values is None else values["bound"] for values in (old, new))
    return now is not None and was != now and (undo or (old is not None and was is None))


def _valued(change: Change) -> set[str]:
    """The tasks whose own values, status or progress it changed, otherwise than by the plan's settings."""
    if "settings" in change.before:
        return set()
    pairs = _pairs_of(change, change.before["tasks"])
    return {id for id, (old, new) in pairs.items() if any(old[name] != new[name] for name in _OF_SETTINGS)}


def _only(change: Change, tasks: Collection[str]) -> Change:
    """The change as far as it's about these tasks; one that deleted a large group is large itself."""
    there = [id for id in tasks if id in change.before["tasks"]]
    before, after = ({"tasks": {id: side["tasks"][id] for id in there}} for side in (change.before, change.after))
    return replace(change, before=before, after=after)


class _Told:
    """What changes of the settings did to tasks that came back later, as the undo that brought each back says: `add`
    the changes since, the newest first."""

    def __init__(self) -> None:
        # By whether it's about what a group has too: the tasks with other values since, and what was found.
        self._over: dict[bool, set[str]] = {True: set(), False: set()}
        self._found: dict[tuple[str, bool], dict[str, Pair]] = {}
        self._undone: set[uuid.UUID | None] = set()
        self._keys: dict[tuple[str, str], set[str]] = {}  # the own fields of which something was told

    def _news(self, of: str, id: str, told: Pair) -> Pair:
        """Without the fields of which a later undo has told something: a text's and a number's stand apart."""
        known = self._keys.setdefault((of, id), set())
        keys = {key for part in _PARTS for key in told[0].get(part, {})} - known
        known |= keys
        old, new = (
            {
                name: {key: each[key] for key in each.keys() & keys} if name in _PARTS else each
                for name, each in side.items()
            }
            for side in told
        )
        return old, new

    def add(self, change: Change, cancelled: Collection[uuid.UUID]) -> None:
        """What brought a task back counts until it's undone itself, unless that was undone too. `cancelled`: those
        that came to nothing, so that a task has the same values still: see `_paired`."""
        if change.id not in self._undone:
            self._undone.add(change.undoes)
        for of, tasks in change.missed.items() if change.id not in self._undone else ():
            for id, told in tasks.items():
                pair = self._news(of, id, told)
                for always in (True, False):
                    old, new = ({n: each for n, each in side.items() if (n == "fields") is always} for side in pair)
                    if old and id not in self._over[always]:
                        found = self._found.setdefault((of, always), {})
                        newer = found.get(id, ({}, {}))
                        found[id] = _with_older(newer[0], old), _with_older(newer[1], new)
        gone, regrouped = _came_or_went(change) if change.id not in cancelled else (set[str](), set[str]())
        self._over[True] |= gone
        self._over[False] |= gone | regrouped

    def over(self, change: Change, tasks: Collection[str] | None = None) -> dict[str, Pair]:
        """What `change` did to the tasks, or to some, as far as they have the same values still."""
        pairs = _pairs_of(change, change.before["tasks"] if tasks is None else tasks)
        for always in (True, False):
            for id, pair in self._found.get((str(change.id), always), {}).items():
                if tasks is None or id in tasks:
                    pairs[id] = _over(pairs.get(id), pair)
        return pairs


class Overtaken(Exception):
    """Somebody else changed what would go back: the task, the period or "source → target" `name`, None for the plan's
    own dates or, with `settings`, its settings. `parent`: `name` itself is free, but the group it was in is gone."""

    def __init__(self, name: str | None, who: Who, *, parent: bool = False, settings: bool = False) -> None:
        super().__init__(name)
        self.name, self.parent, self.settings = name, parent, settings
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


def _paired(steps: Sequence[tuple[uuid.UUID, uuid.UUID | None]]) -> set[uuid.UUID]:
    """As `cancelled`, but from the newest on: of an undo that was made twice the first one stands, which said what a
    task got back. The second may have found the task as a group."""
    there = {id for id, _ in steps}
    gone: set[uuid.UUID] = set()
    for id, undoes in reversed(steps):
        if undoes is not None and undoes in there and id not in gone:
            gone |= {id, undoes}
    return gone


def _taken_back(id: uuid.UUID, by: Mapping[uuid.UUID | None, uuid.UUID]) -> bool:
    """Whether a change doesn't stand: `by` says which one took which back, and that may be taken back itself."""
    times = 0
    while id in by:
        id, times = by[id], times + 1
    return times % 2 == 1


def _spread(old: Values | None, new: Values | None) -> tuple[Values | None, Values | None]:
    """A task's values before and after a change, each own field's beside the others: the same names in both, None for
    what had no value. A link's or a period's are as they are."""
    there = [values for values in (old, new) if values is not None]
    if not any(values.get("fields") for values in there):
        return old, new
    keys = {key for values in there for key in values["fields"]}
    return old and _spread_out(old, keys), new and _spread_out(new, keys)


def _spread_out(values: Values, keys: Iterable[str]) -> Values:
    return {**values, "fields": None} | {_OWN + key: values["fields"].get(key) for key in keys}


def _leaf(name: str, numbers: Collection[str]) -> bool:
    """Whether only a task without others below it has this value, where the plan's number fields are `numbers`."""
    return name in _LEAF or (name.startswith(_OWN) and name.removeprefix(_OWN) in numbers)


def _undone(pair: tuple[Mine, Mine], mine: Mine, but: Collection[str] = ()) -> Mine:
    """Without what a change did, where it's still like that; its fields `but` stay."""
    old, new = pair
    keys = {*old.fields, *new.fields}.difference(but)
    back = {key for key in keys if old.fields.get(key) != new.fields.get(key) == mine.fields.get(key)}
    before, after, now = ((each.status, each.progress) for each in (old, new, mine))
    return (mine.at(old) if before != after == now else mine).without({key: old.fields.get(key) for key in back})


def _changed(old: Mine, new: Mine, mine: Mine) -> Mine:
    """With what is different between `old` and `new`."""
    keys = {key for key in {*old.fields, *new.fields} if old.fields.get(key) != new.fields.get(key)}
    same = (old.status, old.progress) == (new.status, new.progress)
    return (mine if same else mine.at(new)).without({key: new.fields.get(key) for key in keys})


def _text(key: str, mine: Mine, numbers: Collection[str]) -> bool:
    """Whether the task has a value there that a group can have too."""
    return key not in numbers and mine.fields.get(key) is not None


def _once(found: list[_T], each: _T) -> _T:
    """The one of `found` that is the same, so that many changes there and back take no more memory than one."""
    for had in found:
        if had == each:
            return had
    found.append(each)
    return each


class Later:
    """What happened in a plan after `change`: `add` every later one, the newest first. `steps`: the same by their ids,
    each with the one it takes back, the oldest first. `earlier` gives those from before it back to a certain one, or
    all, the newest first. `known`: the `missed` of the change that `change` takes back. `since`: what happened after
    one of those from before it, with everybody's changes.

    `missed`: what the later changes of the settings have done to the tasks that come back, once they have gone through
    them (`take_back`); the history keeps it with the undo."""

    def __init__(
        self,
        state: PlanState,
        me: str,
        steps: Sequence[tuple[uuid.UUID, uuid.UUID | None]],
        change: Change,
        earlier: Callable[[uuid.UUID | None], Iterable[Change]],
        since: Callable[[uuid.UUID], "Later"],
        known: Missed | None = None,
    ) -> None:
        self._me, self.change, self._since = me, change, since
        self._cancelled, self._paired = cancelled(steps), _paired(steps)
        self._deleted = {id for id, old in change.before["tasks"].items() if old and change.after["tasks"][id] is None}
        self._back, self._earlier = self._deleted | _regrouped(change), earlier
        self._looked_at = self._back | _valued(change)
        self._away = set(self._back)  # at the time that was come to
        self._settled: list[_Settled] = []  # only where a value goes back or a task comes back
        self._settled_by: dict[uuid.UUID, _Settled] = {}  # the same by their ids
        self._steps: list[tuple[uuid.UUID, uuid.UUID | None]] = []  # each change and the one it takes back
        self._before: dict[uuid.UUID, dict[str, tuple[Mine, Mine]]] = {}  # what was found with `earlier`
        self._known = known or {}
        self.missed: Missed = {
            of: some for of, pairs in self._known.items() if (some := {i: pairs[i] for i in pairs if i in self._back})
        }
        self._told_since = _Told()
        self._given: set[tuple[str, str]] = set()  # the values that an undo gave back since, as they were before it all
        self.taken: set[tuple[str, str]] = set()  # the values that the settings changed last
        self.removed: set[str] = set()  # the fields that went, even if there's a new one with the key
        self.direction: Direction = state.direction  # before all that was added
        self.set_by: dict[tuple[str, str], str | None] = {}  # who of the others set a value last, by id and name
        # The same for what a group has none of, but for the plan's settings, whatever they did to the value after it.
        self.hands: dict[tuple[str, str], str | None] = {}
        # Who of them gave a task an own date without setting one: with an undo, or as it stopped being a group.
        self._dated: dict[str, str | None] = {}
        self.touched: dict[str, str | None] = {}  # the same for a task or link as a whole
        self.seated: dict[str, str | None] = {}  # and for a task's place
        self.gone: dict[str, str] = {}  # a deleted task's or period's name
        # By a task's id: what was taken back since, and isn't made again, and one of its tasks went with it.
        self._left: dict[str, set[uuid.UUID | None]] = {}
        self.numbers = state.settings.numbers()  # the plan's number fields before all that was added
        self._last: dict[str, str | None] = {}  # as `touched`, with changes that came to nothing
        self.order: dict[str | None, list[str]] = {None: [str(task.id) for task in state.top]}
        for task in state.tasks.values():
            if task.children:
                self.order[str(task.id)] = [str(child.id) for child in task.children]

    def add(self, change: Change) -> None:
        rewind(self.order, change)
        self._steps.append((change.id, change.undoes))
        self._told_since.add(change, self._paired)
        others = change.user_id != self._me or change.skipped  # what the person skipped stays, as others' changes do
        counts = others and change.id not in self._cancelled
        turned, of_settings = False, "settings" in change.before
        if "plan" in change.before:
            self.direction = change.before["plan"]["direction"]
            turned = self.direction != change.after["plan"]["direction"]
            if counts:
                self._set("plan", change.before["plan"], change.after["plan"], change.user_id)
        for kind in ("tasks", "links", "periods"):
            pairs = {id: (old, change.after[kind][id]) for id, old in change.before.get(kind, {}).items()}
            if of_settings and kind == "tasks":
                pairs = self.did(change)
            for id, pair in pairs.items():
                old, new = _spread(*pair)
                if new is None and kind != "links":
                    assert old is not None
                    self.gone.setdefault(id, old["name"])
                if others:
                    self._last.setdefault(id, change.user_id)
                parent = old["parent_id"] if kind == "tasks" and old and not of_settings else None
                stands = change.undoes is not None and change.id not in self._cancelled
                if parent is not None and stands and (new is None or new["parent_id"] != parent):
                    self._left.setdefault(parent, set()).add(change.undoes)
                if kind == "tasks" and change.id not in self._cancelled:
                    self._given |= {(id, name) for name in _names(change, self.change.id, id)}
                if turned and old and new and old.get("bound") is not None and new["bound"] is not None:
                    old = {**old, "bound": new["bound"]}  # the plan runs the other way: the same date, nobody set it
                    if {**old, "after_id": None} == {**new, "after_id": None}:
                        continue
                if counts:
                    if kind == "tasks" and not of_settings and _dates_anew(old, new, undo=change.undoes is not None):
                        self._dated.setdefault(id, change.user_id)
                    if not of_settings:
                        self.touched.setdefault(id, change.user_id)
                    if old is not None or change.undoes is None:  # else nobody set what came back
                        self._set(id, old, new, change.user_id, settings=of_settings)
        for id in self._back & change.before["tasks"].keys() if not of_settings else ():
            old = change.before["tasks"][id]
            (self._away.add if old is None or _group(old) else self._away.discard)(id)
        if counts:
            for id in change.seated:
                self.seated.setdefault(id, change.user_id)
        if of_settings:
            if self._looked_at:
                self._settled_by[change.id] = settled = _Settled(change, self._looked_at, self._away)
                self._settled.append(settled)
            if change.id not in self._cancelled and "fields" in change.before["settings"]:
                was, now = (
                    {each["key"] for each in side["settings"]["fields"]} for side in (change.before, change.after)
                )
                self.removed |= was - now
            if "fields" in change.before["settings"]:
                self.numbers = settings_of(change.before["settings"]).numbers()
            if counts:
                self._set("settings", change.before["settings"], change.after["settings"], change.user_id)

    def did(self, change: Change) -> dict[str, Pair]:
        """What a change of the settings did to the tasks, also to those that only came back after it. To be asked once
        every later change is there."""
        return self._told_since.over(change)

    def leaf(self, name: str) -> bool:
        """`_leaf` at the time that was come to."""
        return _leaf(name, self.numbers)

    def _set(self, id: str, old: Values | None, new: Values | None, by: str | None, *, settings: bool = False) -> None:
        """A task that became a group or stopped being one got its values from that: nobody set them. Nor does it count
        for those that were given back then or after it. `settings`: the plan's did."""
        if new is None:
            return
        regrouped = old is not None and "duration" in old and _group(old) != _group(new)
        for name, value in new.items():
            nobody = (id, name) in self._given or (regrouped and self.leaf(name))
            if (old is None or old[name] != value) and not nobody:
                if settings and (id, name) not in self.set_by:
                    self.taken.add((id, name))
                if not settings and self.leaf(name):
                    self.hands.setdefault((id, name), by)
                self.set_by.setdefault((id, name), by)

    def catch_up(self, id: str, mine: Mine, types: FieldTypes) -> Mine:
        """What is left of a task's old values, `mine`, once all that became of the settings since has happened to
        them."""
        had, told = [mine], list[Pair]()
        for change in reversed(self._settled):
            then = _once(had, self._with(change, id, mine, types))
            change.did[id] = mine, then
            if then != mine or id not in change.away:
                self.missed.setdefault(str(change.id), {})[id] = _once(told, self._told(change, id, mine, then))
            mine = then
        return mine

    def _told(self, change: _Settled, id: str, mine: Mine, then: Mine, *, full: bool = False) -> Pair:
        """What the history keeps of it: what is different, or all where the task had other values then. A group has its
        texts all the time, so those aren't among them, unless it's to be `full`."""
        away, keys = id in change.away, {*mine.fields, *then.fields}
        for values in change.pairs.get(id, ()):
            keys |= values["fields"].keys()
        if away:
            keys = {key for key in keys if mine.fields.get(key) != then.fields.get(key)}
        numbers = keys & (change.numbers | change.numbers_then)
        numbers -= {key for key in numbers if _text(key, mine, change.numbers_then) or _text(key, then, change.numbers)}
        both: list[Values] = []
        for each in (mine, then):
            told: Values = {"numbers": {key: each.fields.get(key) for key in numbers}}
            if full or id in self._deleted:
                told["fields"] = {key: each.fields.get(key) for key in keys - numbers}
            if not away or (mine.status, mine.progress) != (then.status, then.progress):
                told |= {"status": each.status, "progress": each.progress, "start": each.start}
            both.append(told)
        return both[0], both[1]

    def given_back(self, id: str, old: Mine, types: FieldTypes) -> Mine:
        """A task's values from before the change, with what was given back since of what they had been before: where
        somebody had set another one meanwhile, that stayed. What a redo takes again was given back here, or else it
        stays: see `taken`. What went because a field had another type or other options for a while, or because
        its status wasn't there, went and came with that, and does so again. `went_back` says it to the history."""
        mine = whole = old  # `whole`: with what doesn't fit at the time
        since: dict[uuid.UUID | None, tuple[Mine, Mine]] = {}  # the same before and after each change
        for change in reversed(self._settled):
            meant, _ = self._undoing(change, id, mine)
            then, was = meant, whole
            if change.redo and change.undoes not in since:
                lost = left_of(mine.fields, change.others, types, group=old.group)
                then = then.without({key: mine.fields[key] for key in lost})
                then = then.at(mine) if change.statuses is not None and not change.takes(mine) else then
            whole = _undone(since[change.undoes], whole) if change.undoes in since else _changed(mine, then, whole)
            # One that comes again is another field: it gets nothing of this one's.
            whole = whole.without({key: None for key, definition in change.others.items() if definition is None})
            since[change.id] = was, whole
            fields = {key: each for key, each in whole.fields.items() if key in change.others}
            left = left_of({**then.fields, **fields}, change.others, types, group=old.group)
            then = then.without(fields | left)
            if change.takes(whole):
                then = then.at(whole)
            elif change.statuses is not None and not change.takes(then):
                moved = then.moved(change.was, change.now, change.gone_to(then.status))
                then = then.at(meant) if change.takes(meant) else moved
            change.did[id] = mine, then
            mine = then
        return whole.without({key: each for key, each in old.fields.items() if key in self.removed})

    def went_back(self, task: Task, names: Collection[str]) -> None:
        """The values `names` of a task are as they were before the change. What the settings did to them since is kept,
        as of a task that comes back."""
        id = str(task.id)
        if self._settled and not {"status", "progress"}.isdisjoint(names):
            now = self._settled[0].did[id][1]
            if (now.status, now.progress) == (task.status, task.progress):
                names = {*names, *_STATE}
        for change in self._settled:
            self._keep_part(str(change.id), id, self._told(change, id, *change.did[id], full=True), names)
        for of, pairs in self._known.items():
            if id in pairs:
                self._keep_part(of, id, pairs[id], names)

    def _keep_part(self, of: str, id: str, pair: Pair, names: Collection[str]) -> None:
        old, new = (_part(side, names) for side in pair)
        if old != new:
            self.missed.setdefault(of, {})[id] = old, new

    def _undoing(self, change: _Settled, id: str, mine: Mine) -> tuple[Mine, bool]:
        """A change that took another one back gives the task what that one had taken; and whether its status too."""
        pair = self._pair(change.undoes, change.id, id)
        if pair is None:
            return mine, False
        found = _undone(pair, mine, change.numbers if mine.group else ())
        back = (found.status, found.progress) != (mine.status, mine.progress)
        return (found, back) if not back or found.status in change.now else (found.at(mine), False)

    def _with(self, change: _Settled, id: str, mine: Mine, types: FieldTypes) -> Mine:
        """What is there goes the way of its field and its status."""
        mine, back = self._undoing(change, id, mine)
        mine = mine.without(left_of(mine.fields, change.others, types, group=mine.group))
        if change.statuses is None:
            return mine
        return mine.moved(change.now if back else change.was, change.now, change.gone_to(mine.status))

    def _pair(self, of: uuid.UUID | None, at: uuid.UUID, id: str) -> tuple[Mine, Mine] | None:
        """What the change `of` did to what comes back of the task. `at`: the one that took it back."""
        if of is None:
            return None
        if (change := self._settled_by.get(of)) is not None:
            return change.did.get(id)
        if of not in self._before:
            self._before[of] = self._look_back(of, at)
        return self._before[of].get(id)

    def _look_back(self, of: uuid.UUID, at: uuid.UUID) -> dict[str, tuple[Mine, Mine]]:
        """What the change `of`, from before the one that is taken back, did to the tasks that come back. What somebody
        set after it is theirs."""
        since: list[Change] = []
        for change in self._earlier(of):
            if change.id != of:
                since.append(_only(change, self._looked_at))
                continue
            steps = [*((each.id, each.undoes) for each in reversed(since)), *reversed(self._steps)]
            steps = steps[: [id for id, _ in steps].index(at)]
            gone, paired, told = cancelled(steps), _paired(steps), _Told()
            for each in since:
                told.add(each, paired)
            did = told.over(change, self._looked_at)
            found = {id: (_mine(old), _mine(new)) for id, (old, new) in did.items()}
            given: dict[str, set[str]] = {id: set() for id in found}
            for each in since:
                for id, pair in _pairs_of(each, found).items() if each.id not in gone else ():
                    given[id] |= _names(each, of, id)
                    found[id] = _but_for(found[id], pair, given[id])
            return found
        return {}

    @property
    def ran(self) -> Direction:
        """The plan's direction before `change`."""
        return self.change.before["plan"]["direction"] if "plan" in self.change.before else self.direction

    def as_task(self, id: str) -> "tuple[Values, Later] | None":
        """What a group had before it was one, and what happened since. Whoever made it one may have taken that back
        when others' tasks were in it too: so it's from before the oldest change that did it and doesn't stand, without
        one in between that does."""
        first = self.change.id if id in _regrouped(self.change) else None
        by = {undoes: change for change, undoes in self._steps}  # without `change`, as if it had never been
        ages = {change: age for age, (change, _) in enumerate(self._steps)}
        had = None  # the age of an undo that made it a task again, with all it had at the time
        for change in self._earlier(None) if self._left_since(id) else ():
            by[change.undoes], ages[change.id] = change.id, len(ages)
            old, new = change.before["tasks"].get(id), change.after["tasks"].get(id)
            undo = change.undoes is not None and not change.redo
            if had is not None and not undo and _taken_back(change.id, by) and _in_or_out(change, id):
                by_then = {of: back for of, back in by.items() if ages[back] >= had}
                if not _taken_back(change.id, by_then):
                    had = None  # that undo left it with what this had made of it, and this was only taken back later
            if new is None or (old is None and undo) or (old is not None and _group(old) == _group(new)):
                continue
            if not undo and not _taken_back(change.id, by):
                break  # it came then, or has been a group since, or was made none
            if old is not None and _group(new):
                first = change.id if had is None else first
            elif undo:
                had = ages[change.id] if had is None else had
        if first is None:
            return None
        since = self if first == self.change.id else self._since(first)
        return since.change.before["tasks"][id], since

    def dated_by(self, id: str, *, now: bool) -> Who | None:
        """Who gave a task an own date since, in whatever way, so that a change that turned the plan can't know it;
        `now`: whether it has one."""
        if id in self._dated:
            return self._dated[id], True
        return self.who(id, "bound") if now and ((id, "bound") in self.set_by or self._left_since(id)) else None

    def _left_since(self, id: str) -> bool:
        """Whether one of a group's tasks went when somebody took a change from before this one back."""
        steps = dict(self._steps) if id in self._left else {}  # asked for every task when a turn is taken back
        for back in self._left.get(id, ()):
            while back is not None and back in steps:
                back = steps[back]
            if back is not None:
                return True
        return False

    def missed_too(self, older: "Later", id: str) -> None:
        """A task has what it had before an `older` change, and went through what came after that."""
        for of, pairs in older.missed.items():
            if older is not self and id in pairs:
                had = self.missed.setdefault(of, {}).get(id, (Values(), Values()))
                self.missed[of][id] = _with_older(pairs[id][0], had[0]), _with_older(pairs[id][1], had[1])

    def by_hand(self, id: str, name: str) -> bool:
        """Whether one of the others set this value last, and not the plan's settings."""
        return (id, name) in self.set_by and (id, name) not in self.taken

    def who(self, id: str, *names: str) -> Who:
        """Whom to name for a task, link or period that isn't as the change left it: who set one of the values `names`,
        else who touched it at all; and whether anybody is known."""
        for name in names:
            if (id, name) in self.set_by:
                return self.set_by[id, name], True
        for found in (self.touched, self._last):
            if id in found:
                return found[id], True
        return None, False

    def name_of(self, id: str) -> str:
        """A task's or a period's that isn't there any more."""
        return self.gone.get(id, "")


def _group(values: Values) -> bool:
    return values["duration"] is None


def _mine(values: Values) -> Mine:
    """Of a task's values, as `_spread` gives them or as they are kept."""
    fields: dict[str, Any] = {name.removeprefix(_OWN): each for name, each in values.items() if name.startswith(_OWN)}
    fields |= values.get("fields") or {}
    fields = {key: value for key, value in fields.items() if value is not None}
    progress = values.get("progress") or 0
    start = values.get("start") if progress and not values.get("fixed") else None
    return Mine(fields, values.get("status"), progress, "duration" in values and _group(values), start)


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


def take_back(
    state: PlanState, change: Change, later: Later, *, version: int, types: FieldTypes | None = None
) -> set[uuid.UUID]:
    """Put back in `state` what `change` changed; the tasks that got another place by it. `later` has every change after
    it. `version`: for the tasks that come back, higher than any they had. `types`: what the values of own fields are
    checked with. Raises `Overtaken`, or `ValidationFailed` for a plan that can't be; `state` is of no use then. Its
    dates aren't calculated yet."""
    return _Back(state, change, later, version, types or FieldTypes()).run()


class _Back:
    def __init__(self, state: PlanState, change: Change, later: Later, version: int, types: FieldTypes) -> None:
        self.state, self.change, self.later, self.version, self.types = state, change, later, version, types
        before, after = change.before, change.after
        tasks = {id: (old, after["tasks"][id]) for id, old in before["tasks"].items()}
        if "settings" in before:
            tasks = later.did(change)
        self.tasks: dict[uuid.UUID, tuple[Values | None, Values | None]] = {
            uuid.UUID(id): _spread(old, new) for id, (old, new) in tasks.items()
        }
        self.links: dict[uuid.UUID, tuple[Values | None, Values | None]] = {
            uuid.UUID(id): (old, after["links"][id]) for id, old in before["links"].items()
        }
        self.groups = {task.id for task in state.tasks.values() if task.children}
        # Tasks that take their old values up again, with those, and what happened since they had them.
        self.returned: dict[uuid.UUID, tuple[Mine, Later]] = {}

    def run(self) -> set[uuid.UUID]:
        self.plan()
        was = self.settings()
        current = self.look()
        self.remove()
        moved = self.seat()
        self.regroup()
        for id, values in current.items():
            self.put_back(self.state.tasks[id], values)
        self.link()
        self.period()
        for id, (mine, since) in self.returned.items():
            task = self.state.tasks[id]
            self._renew(task, mine, since)
            if not task.group:
                self._check(task)
        if was is not None:
            self._check_all(was)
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
                for task in state.tasks.values():  # a date that the change knows nothing of would be the other edge's
                    if (who := later.dated_by(str(task.id), now=task.bound is not None)) is not None:
                        raise Overtaken(task.name, who)
            state.direction, state.anchor = old["direction"], old["anchor"]

    def _turned(self) -> bool:
        """Whether the change turned the plan, and every own date with it."""
        old, new = self.change.before.get("plan"), self.change.after.get("plan")
        return old is not None and new is not None and old["direction"] != new["direction"]

    # --- the plan's settings ------------------------------------------------------------------------------------------

    def settings(self) -> PlanSettings | None:
        """Put the parts back that the change changed; the settings until now, if there are any."""
        old, new = self.change.before.get("settings"), self.change.after.get("settings")
        if old is None or new is None:
            return None
        was = self.state.settings
        now = was.stored()
        for part, value in old.items():
            if now[part] == value:
                continue
            if now[part] != new[part] or ("settings", part) in self.later.set_by:
                raise self._settings_overtaken(part)
            now[part] = value
        self.state.settings = settings_of(now)
        if not self.state.settings.totals.keys() <= self.state.settings.numbers():
            raise self._settings_overtaken("totals", "fields")
        if self.state.settings.size() > max(MAX_SETTINGS, was.size()):  # others made the parts that stay larger
            raise _refused("settings_full", max=MAX_SETTINGS)
        return was

    def _settings_overtaken(self, *parts: str) -> Overtaken:
        return Overtaken(None, self.later.who("settings", *parts), settings=True)

    def _check_all(self, was: PlanSettings) -> None:
        """Each task has to fit the settings that are back: others may have given it a value or a status since that came
        with the change."""
        state = self.state
        wrong = misfits(state.tasks.values(), was.fields, state.settings.fields, self.types)
        categories = categories_of(state.settings.statuses)
        for task in state.tasks.values():
            if task.id in wrong:
                raise self.overtaken(task, *(_OWN + key for key in wrong[task.id]))
            finished = categories.get(task.status or "") == "done"
            if task.status is not None and (task.status not in categories or finished != (task.progress == 100)):
                raise self.overtaken(task, "status", "progress")
            if task.milestone and task.progress not in (0, 100):
                raise self.overtaken(task, "milestone")

    # --- the plan's own dates, and a task's ---------------------------------------------------------------------------

    def bound(self, task: Task, value: int | None, extent: int | None = None, since: Later | None = None) -> int | None:
        """An own date from the history. If the plan runs the other way now, it speaks of the bar's other edge, as the
        other tasks' do since then. `extent`: the task's, if it is about to change. `since`: what happened after the
        change that the date is from before of, if it's an older one."""
        if value is None or self.state.direction == (since or self.later).ran:
            return value
        by = self.state.extent(task) if extent is None else extent
        first, last = edges(self.state.unit)
        return min(max(value + (by if self.state.direction == "backward" else -by), first), last)

    # --- what there is ------------------------------------------------------------------------------------------------

    def look(self) -> dict[uuid.UUID, Values]:
        """The present values of the tasks that the change neither added nor deleted. Every one has to be there, but for
        a change of the settings, and nobody else may have moved one that it moved."""
        found: dict[uuid.UUID, Values] = {}
        for id, (old, new) in self.tasks.items():
            task, key = self.state.tasks.get(id), str(id)
            if old is not None and new is not None:
                if task is None:
                    if "settings" in self.change.before:
                        continue
                    raise Overtaken(self.later.name_of(key) or new["name"], self.later.who(key))
                if key in self.change.seated and key in self.later.seated:
                    raise Overtaken(task.name, (self.later.seated[key], True))
                keys = [name.removeprefix(_OWN) for name in old if name.startswith(_OWN)]
                found[id] = _spread_out(values_of(task.row(), group=task.group), keys)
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
                self.returned[id] = _mine(old), self.later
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
        """A task that got its first one back becomes a group again, and one that lost its last a task as it was. What
        somebody gave it while it was none goes with neither: they are named instead."""
        for task in list(self.state.tasks.values()):
            old, new = self.tasks.get(task.id, (None, None))
            if task.group == (task.id in self.groups) or (old is not None and new is None):
                continue
            key = str(task.id)
            if task.group:
                numbers = (self.later.numbers | self.state.settings.numbers()) & task.fields.keys()
                self._nobodys(task, self.later, {*_LEAF, *(_OWN + each for each in numbers)})
            elif (found := self.later.as_task(key)) is not None:
                had, since = found
                self._nobodys(task, since)
                self._fill(task, had, _LEAF & had.keys(), since)  # for own fields see `_renew`
                self.returned[task.id] = _mine(had), since
                if had["fixed"] or had["progress"]:
                    task.start = had["start"]
                continue
            settle(self.state, task)

    def _nobodys(self, task: Task, since: Later, names: Collection[str] | None = None) -> None:
        """Somebody may have given the task one of these values since, or any that a group has none of."""
        for (id, name), by in since.hands.items():
            if id == str(task.id) and (names is None or name in names):
                raise Overtaken(task.name, (by, True))

    # --- values -------------------------------------------------------------------------------------------------------

    def _fill(self, task: Task, values: Values, names: Collection[str], since: Later | None = None) -> None:
        """The values `names` of a task, without its place and its start. None for a length is a group's. `since`: see
        `bound`."""
        fields = dict(task.fields)
        for name in names:
            of_group = name in ("duration", "progress") and values[name] is None
            if name.startswith(_OWN):
                fields[name.removeprefix(_OWN)] = values[name]
            elif name not in _PLACE and name not in ("bound", "start", "fields") and not of_group:
                setattr(task, name, values[name])
        task.fields = {key: value for key, value in fields.items() if value is not None}
        if "bound" in names:  # last, since its other edge is a length away
            task.bound = self.bound(task, values["bound"], since=since)

    def put_back(self, task: Task, current: Values) -> None:
        old, new = self.tasks[task.id]
        assert old is not None and new is not None
        set_by, key = self.later.set_by, str(task.id)
        was_group, wanted, there, moved = task.id in self.groups, set[str](), set[str](), set[str]()
        of_settings = "settings" in self.change.before
        leaf = partial(_leaf, numbers=self.state.settings.numbers()) if of_settings else self.later.leaf
        untouched = {name for name in old if old[name] == new[name]}
        if not of_settings:
            changed, kept, old = old.keys() - untouched - _PLACE, old, self._given_back(key, old, new)
            moved = {name for name in old if old[name] != kept[name]}  # the plan's settings have no place for it
            there = {name for name in changed if old[name] == current[name] and (key, name) not in set_by}
            untouched = {name for name in untouched if old[name] == new[name]}
        stays = {name for name in old if (key, name) in set_by} if of_settings else set[str]()
        if stays & {"status", "progress"}:
            stays |= {*_STATE}
        # `bound` last, since it needs to know whether the length comes back; the database gives the names in any order.
        for name in sorted(old, key=lambda each: each == "bound"):
            if name in _PLACE or name in untouched or name in stays:
                continue
            same = name.startswith(_OWN) and current[name] == old[name]
            emptied = of_settings and name.startswith(_OWN) and old[name] is None  # a group's text in a number field
            if leaf(name) and (was_group or task.group) and not emptied:
                if was_group and task.group and not of_settings and _group(old) == _group(new):
                    who = (self.later.who(str(child.id), "parent_id") for child in task.children)
                    raise Overtaken(task.name, next((each for each in who if each[1]), self.later.who(key)))
                continue  # `regroup` saw to it
            if not of_settings:
                self._still_there(key, name)
            was = self.bound(task, old[name], self._extent(task, old, wanted)) if name == "bound" else old[name]
            if same or current[name] == was:
                if name in moved:
                    # Nothing would be put, and nobody would know of the value once the settings bring it.
                    raise self._settings_overtaken("statuses" if name in _STATE else "fields")
                continue
            left = self.bound(task, new[name]) if name == "bound" else new[name]
            # Different without anybody else's doing: a group that the person's own undo left without tasks, say. Not a
            # date that was turned with the plan and is gone: nobody ever set the one it would get.
            if (key, name) in set_by or (
                current[name] != left and (key in self.later.touched or (name == "bound" and self._turned()))
            ):
                raise self.overtaken(task, name)
            wanted.add(name)
        if not of_settings:
            self._fits(old, wanted)
            if wanted & {"status", "progress"} and old["start"] is not None and not self.later.by_hand(key, "start"):
                wanted.add("start")  # the settings may have let go of it meanwhile, for the status it had then
        pinned, unscheduled = task.pinned, task.unscheduled
        self._fill(task, old, wanted)
        if "start" in wanted and task.pinned and (old.get("fixed") or old["progress"]):
            task.start = old["start"]  # else somebody fixed or started it where it stands now
        elif task.pinned and not pinned and old.get("start", 0) is None:
            task.start = None  # it was parked before it stood anywhere
        lost: tuple[str, ...] = ()  # a date somebody gave it since would count for nothing
        if task.unscheduled and not unscheduled:
            lost = "bound", "start", "fixed"
        elif task.pinned != pinned:
            lost = ("bound",) if task.pinned else ("start",)
        for name in lost:
            if (key, name) in set_by:
                raise self.overtaken(task, name)
        if not of_settings:
            if wanted & {"status", "progress", "milestone"}:
                self._check(task)
            self.later.went_back(task, wanted | there)

    def _given_back(self, id: str, old: Values, new: Values) -> Values:
        """The values from before the change, as they'd be if it had never been; a value it didn't change stays out."""
        mine = self.later.given_back(id, was := _mine(old), self.types)
        if mine == was:
            return old
        own = {name: mine.fields.get(name.removeprefix(_OWN)) for name in old if name.startswith(_OWN)}
        found = {**old, **{name: value for name, value in own.items() if old[name] != new[name]}}
        if (old["status"], old["progress"]) != (new["status"], new["progress"]) and mine.status is not None:
            found |= {"status": mine.status, "progress": mine.progress}
            found |= {} if old["fixed"] else {"start": mine.start}
        return found

    def _still_there(self, id: str, name: str) -> None:
        """A value can't go back where the plan's settings took it, or its field, since: once they are back it can. A
        new field with the same key is another one."""
        own, taken = name.startswith(_OWN), (id, name) in self.later.taken
        if taken or (own and name.removeprefix(_OWN) in self.later.removed):
            raise self._settings_overtaken("fields" if own else "statuses")

    def _fits(self, old: Values, wanted: set[str]) -> None:
        """A value can't go back into a field that somebody has changed or deleted since, where it doesn't fit it
        now."""
        fields = {each.key: each for each in self.state.settings.fields}
        for name in wanted:
            if not name.startswith(_OWN) or old[name] is None:
                continue
            definition = fields.get(name.removeprefix(_OWN))
            if definition is None or self.types.left(definition, old[name]) != old[name]:
                raise self._settings_overtaken("fields")

    def _renew(self, task: Task, mine: Mine, since: Later) -> None:
        """A task that takes its old values up again goes through what became of the plan's settings meanwhile. One that
        was there as a group did so with its other values, and may have been given some by hand."""
        key = str(task.id)
        mine = since.catch_up(key, mine, self.types)
        self.later.missed_too(since, key)
        numbers = self.state.settings.numbers()
        stays = {each for each in task.fields.keys() | mine.fields.keys() if since.by_hand(key, _OWN + each)}
        stays -= numbers
        kept = {**mine.fields, **{each: task.fields.get(each) for each in stays}}
        task.fields = {each: value for each, value in kept.items() if value is not None}
        if not task.group:
            task.status, task.progress = mine.status, mine.progress
            if task.progress and not task.fixed:
                task.start = mine.start  # None: where its links put it, not where the group began

    def _extent(self, task: Task, old: Values, wanted: set[str]) -> int:
        """The task's once the values `wanted` are `old` again."""
        milestone = old["milestone"] if "milestone" in wanted else task.milestone
        duration = old["duration"] if "duration" in wanted else task.duration
        return int(self.state.unit == "day") if milestone else duration

    def _check(self, task: Task) -> None:
        """Values of different people that don't go together, and a status the plan doesn't have any more."""
        category = categories_of(self.state.settings.statuses)
        unknown = task.status is not None and task.status not in category
        if task.milestone and task.progress not in (0, 100) and not unknown:
            raise _refused("milestone_progress", name=task.name)
        if unknown or (task.progress == 100) != (category.get(task.status or "") == "done"):
            if ("settings", "statuses") in self.later.set_by:
                raise self._settings_overtaken("statuses")
            raise _refused("status_unknown" if unknown else "status_progress")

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

    # --- periods ------------------------------------------------------------------------------------------------------

    def period(self) -> None:
        periods, later = self.state.periods, self.later
        after: Mapping[str, Values | None] = self.change.after.get("periods", {})
        for key, old in self.change.before.get("periods", {}).items():
            id, new, found = uuid.UUID(key), after[key], self.state.periods.get(uuid.UUID(key))
            if new is None:
                if found is not None:
                    raise Overtaken(found.name, later.who(key))
                periods[id] = Period(id, **old)
            elif found is None:
                if old is not None:
                    raise Overtaken(later.name_of(key) or new["name"], later.who(key))
            elif old is None:
                if key in later.touched:
                    raise Overtaken(found.name, later.who(key))
                del periods[id]
            else:
                self._change_period(found, old, new)

    def _change_period(self, period: Period, old: Values, new: Values) -> None:
        current, key = period.values(), str(period.id)
        for name, value in old.items():
            if value == new[name] or current[name] == value:
                continue
            if current[name] != new[name] or (key, name) in self.later.set_by:
                raise Overtaken(period.name, self.later.who(key, name))
            setattr(period, name, value)
        if period.finish <= period.start:
            raise Overtaken(period.name, self.later.who(key, "start", "finish"))


def _refused(code: str, **params: Any) -> ValidationFailed:
    return ValidationFailed([Issue(f"products.gantt_{code}", (), params)])

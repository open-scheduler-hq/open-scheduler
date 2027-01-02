"""What one change of a Gantt plan may ask for (M12 spec §4.3): the operations, told apart by `op`, and what comes back.
Dates are as in `PlanOut`: a day plan's `2027-03-10`, a time plan's times with their offset; every `end` is exclusive.
Lengths and lags are days, or minutes in steps of 5."""

import hashlib
import json
import uuid
from collections.abc import Sequence
from typing import Annotated, Any, Final, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field

from open_scheduler.errors import SchedulerError
from open_scheduler.schemas import Color

from .inputs import Name, Text, When, storable_all

__all__ = [
    "MAX_LINKS",
    "MAX_NOTES",
    "MAX_OPERATIONS",
    "MAX_PERIODS",
    "MAX_TASKS",
    "ChangeIn",
    "ChangeReused",
    "IdTaken",
    "LinkAdd",
    "LinkChange",
    "LinkDelete",
    "Operation",
    "PeriodAdd",
    "PeriodChange",
    "PeriodDelete",
    "PlanArchived",
    "PlanChange",
    "TaskAdd",
    "TaskChange",
    "TaskChanged",
    "TaskDelete",
    "TaskMove",
    "TaskPlace",
    "digest",
]

MAX_TASKS: Final = 5_000
MAX_LINKS: Final = 10_000
MAX_NOTES: Final = 2_000_000
"""The characters of all notes of a plan, and of what is written and chosen in its own fields, together: it's read
whole, and a change that deletes it is kept whole."""
MAX_PERIODS: Final = 200
MAX_OPERATIONS: Final = 2_000

# The longest length there is: a time plan's minutes from 1970 to 2199. A day plan's is checked with the plan at hand.
_MOST: Final = 230 * 366 * 24 * 60
Length = Annotated[int, Field(strict=True, ge=0, le=_MOST)]
Lag = Annotated[int, Field(strict=True, ge=-_MOST, le=_MOST)]
Version = Annotated[int, Field(strict=True, ge=1, le=2**31 - 1)]
Percent = Annotated[int, Field(strict=True, ge=0, le=100)]
Yes = Annotated[bool, Field(strict=True)]
Note = Annotated[str, Field(max_length=10_000), Text]
StatusKey = Annotated[str, Field(min_length=1, max_length=64), Text]
LinkKind = Literal["fs", "ss", "ff", "sf"]
OwnValues = Annotated[dict[str, Any], AfterValidator(storable_all)]
"""Values of the plan's own fields, by their keys."""


class _Operation(BaseModel):
    model_config = ConfigDict(extra="forbid")


class TaskAdd(_Operation):
    """A new task, whose id the client makes. `parent_id`: the group it goes into, or the task that becomes one; null:
    the top. `after_id`: the task right above it there; null: it comes first; left out: last.

    `start`, `end` and `duration` say where it stands, two of them at most, each as in `task.place`: with `start` alone
    or `end` alone it's one unit long, and a milestone, which has no length, is there. They give the task its own date,
    in a forward plan "not before" its `start`, in a backward one "not after" its `end`, whichever of them is sent: what
    the plan or a link asks for beyond that still moves it. Without `start` and `end` the plan and its links place it.
    An `unscheduled` task has no dates, but may have a `duration`.

    `status`, `progress`, `deadline`, `color` and `fields`: as in `task.change`. A started or finished task keeps its
    start. Null is as good as left out. What a group takes from its tasks goes as soon as a task is put into this one:
    its dates, length, progress, status and numbers."""

    op: Literal["task.add"]
    id: uuid.UUID
    parent_id: uuid.UUID | None = None
    after_id: uuid.UUID | None = None
    name: Name
    milestone: Yes = False
    duration: Length | None = None
    start: When | None = None
    end: When | None = None
    unscheduled: Yes = False
    status: StatusKey | None = None
    progress: Percent | None = None
    deadline: When | None = None
    color: Color | None = None
    fields: OwnValues | None = None


class TaskChange(_Operation):
    """What is sent changes, the rest stays; null is as good as left out, but for `deadline` and `color`, which it
    clears. `fixed`: the task keeps its start. `deadline`: the day it should be finished by, that day included, or a
    time plan's time. `status` and `progress` keep step: a status of the category `done` is 100 %, and back.
    `unscheduled: true` takes the task's dates away; `false` lets its links place it. `fields`: values of the plan's own
    fields; the keys that aren't sent stay, and null, an empty text or an empty list takes a value away. A group takes
    its dates, progress, status and numbers from its tasks, so only its name, note, color, deadline, `parked` and the
    other own fields can be changed."""

    op: Literal["task.change"]
    id: uuid.UUID
    version: Version
    name: Name | None = None
    note: Note | None = None
    duration: Length | None = None
    fixed: Yes | None = None
    deadline: When | None = None
    status: StatusKey | None = None
    progress: Percent | None = None
    color: Color | None = None
    milestone: Yes | None = None
    milestone_at: Literal["start", "end"] | None = None
    parked: Yes | None = None
    unscheduled: Yes | None = None
    fields: OwnValues | None = None


class TaskPlace(_Operation):
    """Where a person puts a task (spec §3.5): `start` alone is a drag, `end` alone or `duration` alone a new length,
    two of them both. The task's own date follows: "not before" in a forward plan, "not after" in a backward one; a
    fixed or started task's start. `start: null` takes the own date away, and a fixed task's `fixed`. A group is dragged
    by its `start` (or `end`): the tasks in it move along."""

    op: Literal["task.place"]
    id: uuid.UUID
    version: Version
    start: When | None = None
    end: When | None = None
    duration: Length | None = None


class TaskMove(_Operation):
    """Another place in the tree, for the task with all below it; `parent_id` and `after_id` as in `task.add`."""

    op: Literal["task.move"]
    id: uuid.UUID
    version: Version
    parent_id: uuid.UUID | None = None
    after_id: uuid.UUID | None = None


class TaskDelete(_Operation):
    """Delete the task with everything below it, and their links."""

    op: Literal["task.delete"]
    id: uuid.UUID
    version: Version


class GroupCopy(_Operation):
    """Copy a group with everything below it and the links among these, or a single task, right after itself. Nothing is
    done in the copy, and every bar stands where the first one does: with an own date where a link that isn't copied
    held it. It's the first operation of its change (else 422 `products.gantt_copy_first`), as any before it may move
    what it copies; those after it may already change the copy. `new_id`: the copy's, which the client makes; what is
    below it gets the UUID v5 of the old id in the namespace `new_id`, and so do its links. `name`: the copy's, the same
    one unless given."""

    op: Literal["group.copy"]
    id: uuid.UUID
    new_id: uuid.UUID
    name: Name | None = None


class LinkAdd(_Operation):
    """`target_id` comes not earlier than `source_id` and `lag` allow: `fs`, its start not before the source's end;
    `ss` start to start, `ff` end to end, `sf` its end not before the source's start."""

    op: Literal["link.add"]
    id: uuid.UUID
    source_id: uuid.UUID
    target_id: uuid.UUID
    type: LinkKind = "fs"
    lag: Lag = 0


class LinkChange(_Operation):
    op: Literal["link.change"]
    id: uuid.UUID
    type: LinkKind | None = None
    lag: Lag | None = None


class LinkDelete(_Operation):
    op: Literal["link.delete"]
    id: uuid.UUID


class PlanChange(_Operation):
    """Where the plan runs from. A `forward` plan takes a `start`, a `backward` one an exclusive `end`. With another
    `direction` and no date, it's where the plan starts or ends now."""

    op: Literal["plan.change"]
    direction: Literal["forward", "backward"] | None = None
    start: When | None = None
    end: When | None = None


class PeriodAdd(_Operation):
    """A marked period, which is drawn behind the tasks and moves none of them. `end` is exclusive. Without a `color`
    it has the chart's own."""

    op: Literal["period.add"]
    id: uuid.UUID
    name: Name
    color: Color | None = None
    start: When
    end: When


class PeriodChange(_Operation):
    """What is sent changes, the rest stays; null is as good as left out, but for `color`, which it clears."""

    op: Literal["period.change"]
    id: uuid.UUID
    name: Name | None = None
    color: Color | None = None
    start: When | None = None
    end: When | None = None


class PeriodDelete(_Operation):
    op: Literal["period.delete"]
    id: uuid.UUID


Operation = Annotated[
    TaskAdd
    | TaskChange
    | TaskPlace
    | TaskMove
    | TaskDelete
    | GroupCopy
    | LinkAdd
    | LinkChange
    | LinkDelete
    | PeriodAdd
    | PeriodChange
    | PeriodDelete
    | PlanChange,
    Field(discriminator="op"),
]


class ChangeIn(BaseModel):
    """One change: its `operations`, in their order, all of them or none. `id`: the client's own, a new UUID for every
    change; sent again with the same operations, after a lost connection say, it saves nothing more. `version` in an
    operation is the task's as the client saw it, also in the second operation on one task. An operation starts from the
    dates the client saw, those before the change. `revision`: the plan's as the client saw it. With it, a group isn't
    deleted with a task in it that somebody else added, changed or put there since; without it, everything in the group
    goes. `dry_run`: answer the same, save nothing."""

    model_config = ConfigDict(extra="forbid")

    id: uuid.UUID
    operations: Annotated[list[Operation], Field(min_length=1, max_length=MAX_OPERATIONS)]
    revision: Annotated[int, Field(strict=True, ge=0, le=2**31 - 1)] | None = None
    dry_run: Yes = False


class TaskChanged(SchedulerError):
    """Somebody else changed one of the tasks since the client saw it. `params.tasks`: each as it is now. `inside`:
    "yes" if they would have been deleted with the group named `group`, else "no"."""

    status = 409
    default_code = "products.gantt_task_changed"


class IdTaken(SchedulerError):
    """A new task, link, period or change has the id of one that exists. It says neither which nor where: it may be
    another plan's or another organization's."""

    status = 409
    default_code = "products.gantt_id_taken"

    def __init__(self) -> None:
        super().__init__("an id of this change is in use already: make new ones")


class ChangeReused(SchedulerError):
    """The id of an earlier change of this plan, with other operations."""

    status = 409
    default_code = "products.gantt_change_reused"


class PlanArchived(SchedulerError):
    """An archived plan is there to look at."""

    status = 409
    default_code = "products.gantt_archived"


def digest(operations: Sequence[Operation]) -> str:
    """What the operations ask for, as a short text that is the same whenever they are."""
    said: list[dict[str, Any]] = [operation.model_dump(mode="json", exclude_unset=True) for operation in operations]
    return hashlib.sha256(json.dumps(said, sort_keys=True, separators=(",", ":")).encode()).hexdigest()

"""Where a copy of a Gantt plan's task stands, in a template, a new plan or the same one (M12 spec §4.5). A copy starts
anew, with nothing done, and without the links to what isn't copied. Both may have held its task where it is, and then
the copy gets an own date there. But not if another link, or the plan's edge, holds it there all the same: with a date
of its own it would stay behind when what leads it moves."""

import uuid
from collections.abc import Container

from .state import Link, PlanState, Task

__all__ = ["Standing"]


class Standing:
    """The places of a calculated plan's tasks. `inside`: the ids of the tasks that are copied together. A group they're
    in that isn't among them has the copies in it too, so its links lead them as well."""

    def __init__(self, state: PlanState, inside: Container[uuid.UUID]) -> None:
        self.state, self.inside = state, inside
        self.forward = state.direction == "forward"
        self._starts: dict[uuid.UUID, int | None] = {}

    def own_date(self, task: Task) -> int | None:
        """The `bound` of a leaf's copy."""
        if task.start is None or task.unscheduled or not self._freed(task):
            return task.bound
        edge = task.start if self.forward else task.start + self.state.extent(task)
        within = edge > self.state.anchor if self.forward else edge < self.state.anchor
        if within and not self._led(task):
            return edge
        if task.bound is None or (task.bound <= edge if self.forward else task.bound >= edge):
            return task.bound
        return None  # it would move the copy, now that it counts

    def _freed(self, task: Task) -> bool:
        """Whether the copy loses what holds the task."""
        if task.fixed:
            return False
        if task.progress:
            return True
        link = self.state.links.get(task.held_link_id) if task.held_link_id is not None else None
        return link is not None and not self._stays(*self._ends(link))

    def _ends(self, link: Link) -> tuple[Task, Task]:
        """The task or group that the link leads, and the one that it follows."""
        return (link.target, link.source) if self.forward else (link.source, link.target)

    def _stays(self, here: Task, there: Task) -> bool:
        """Whether a link that leads `here` leads the copies of what is in it."""
        return there.id in self.inside or here.id not in self.inside

    def _led(self, task: Task) -> bool:
        """Whether a link that the copy has too holds the task exactly where it is: one that leads it, or a group it's
        in."""
        at: Task | None = task
        while at is not None:
            for link in self.state.links_at.get(at.id, ()):
                here, there = self._ends(link)
                if here is at and self._stays(here, there) and self._tight(link, task):
                    return True
            at = at.parent
        return False

    def _tight(self, link: Link, task: Task) -> bool:
        """Whether nothing is left between the link's ends, `task` being the one at this end."""
        source, target = (link.source, task) if self.forward else (task, link.target)
        leaves = source.finish if link.type in ("fs", "ff") else self._start(source)
        arrives = target.finish if link.type in ("ff", "sf") else self._start(target)
        return leaves is not None and arrives is not None and arrives == leaves + link.lag

    def _start(self, task: Task) -> int | None:
        """Where a link meets the task's start: a milestone's is the point it stands at, a group's its first task's."""
        if not task.children:
            return task.start + self.state.lead(task) if task.start is not None and task.finish is not None else None
        if task.id not in self._starts:
            leaves = (each for each in self.state.below(task.children) if not each.children)
            starts = [start for each in leaves if (start := self._start(each)) is not None]
            self._starts[task.id] = min(starts, default=None)
        return self._starts[task.id]

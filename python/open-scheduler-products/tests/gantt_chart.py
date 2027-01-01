"""A Gantt plan changed through its route, as the tests of changes and of their races need it (M12 spec §4.3)."""

import uuid
from dataclasses import dataclass
from itertools import pairwise
from typing import Any

from .gantt_helpers import PLANS, Gantt


def new_id() -> str:
    return str(uuid.uuid4())


def adding(name: str, duration: int | None = None, parent: str | None = None, **more: Any) -> dict[str, Any]:
    """The operation that adds a task, with an id of its own."""
    length = {} if duration is None else {"duration": duration}
    return {"op": "task.add", "id": new_id(), "name": name, "parent_id": parent, **length, **more}


def linking(source: str, target: str, type: str = "fs", lag: int = 0) -> dict[str, Any]:
    return {"op": "link.add", "id": new_id(), "source_id": source, "target_id": target, "type": type, "lag": lag}


@dataclass
class Chart:
    """One plan, and `pia`, its manager, who changes it unless another `user` does."""

    gantt: Gantt
    id: str
    tenant: str = "acme"

    def body(self, *operations: dict[str, Any], id: str | None = None, dry_run: bool = False) -> dict[str, Any]:
        return {"id": id or new_id(), "operations": list(operations), **({"dry_run": True} if dry_run else {})}

    def send(self, body: dict[str, Any], *, status: int = 200, user: str = "pia") -> Any:
        return self.gantt.call("POST", f"{PLANS}/{self.id}/changes", body, status=status, user=user, tenant=self.tenant)

    def change(
        self, *operations: dict[str, Any], id: str | None = None, dry_run: bool = False, status: int = 200, **kw: Any
    ) -> Any:
        return self.send(self.body(*operations, id=id, dry_run=dry_run), status=status, **kw)

    def refused(self, *operations: dict[str, Any]) -> list[tuple[str, str, dict[str, Any]]]:
        """A 422's faults: the code without its prefix, where, and the values."""
        answer = self.change(*operations, status=422)
        return [
            (e["code"].removeprefix("products.gantt_"), ".".join(map(str, e["path"])), e["params"])
            for e in answer["errors"]
        ]

    def add(self, name: str, duration: int | None = None, parent: str | None = None, **more: Any) -> str:
        made = adding(name, duration, parent, **more)
        self.change(made)
        return str(made["id"])

    def chain(self, *tasks: tuple[str, int]) -> list[str]:
        """Tasks that each wait for the one before."""
        made = [adding(name, duration) for name, duration in tasks]
        ids = [str(task["id"]) for task in made]
        self.change(*made, *(linking(a, b) for a, b in pairwise(ids)))
        return ids

    def read(self, *, user: str = "pia") -> Any:
        return self.gantt.call("GET", f"{PLANS}/{self.id}", status=200, user=user, tenant=self.tenant)

    def tasks(self) -> dict[str, Any]:
        return {task["name"]: task for task in self.read()["tasks"]}

    def task(self, id: str) -> Any:
        return next(task for task in self.read()["tasks"] if task["id"] == id)

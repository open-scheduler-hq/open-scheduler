"""A Gantt plan changed through its route, as the tests of changes and of their races need it (M12 spec §4.3)."""

import uuid
from dataclasses import dataclass
from itertools import pairwise
from typing import Any

from open_scheduler_products.gantt.settings import PlanSettings, settings_of

from .gantt_helpers import PLANS, Gantt


def new_id() -> str:
    return str(uuid.uuid4())


def adding(name: str, duration: int | None = None, parent: str | None = None, **more: Any) -> dict[str, Any]:
    """The operation that adds a task, with an id of its own."""
    length = {} if duration is None else {"duration": duration}
    return {"op": "task.add", "id": new_id(), "name": name, "parent_id": parent, **length, **more}


def linking(source: str, target: str, type: str = "fs", lag: int = 0) -> dict[str, Any]:
    return {"op": "link.add", "id": new_id(), "source_id": source, "target_id": target, "type": type, "lag": lag}


def changing(id: str, version: int = 1, **said: Any) -> dict[str, Any]:
    return {"op": "task.change", "id": id, "version": version, **said}


def deleting(id: str, version: int = 1) -> dict[str, Any]:
    return {"op": "task.delete", "id": id, "version": version}


def marking(name: str = "Freeze", start: str = "2027-03-10", end: str = "2027-03-13", **more: Any) -> dict[str, Any]:
    return {"op": "period.add", "id": new_id(), "name": name, "color": "#aa3311", "start": start, "end": end, **more}


def field(key: str, type: str = "text", label: str | None = None, **more: Any) -> dict[str, Any]:
    """An own field of a plan, as its settings take it; `options` of a select as their labels."""
    options = {"options": [{"value": o.lower(), "label": o} for o in more.pop("options")]} if "options" in more else {}
    return {"key": key, "type": type, "label": label or key.title(), **options, **more}


def status(key: str, category: str, name: str | None = None, color: str = "#112233") -> dict[str, Any]:
    return {"key": key, "name": name or key.title(), "color": color, "category": category}


def settings(*statuses: dict[str, Any], **more: Any) -> PlanSettings:
    """A plan's settings without a database: these statuses, or one of each category."""
    each = statuses or [status(key, key) for key in ("todo", "doing", "done")]
    return settings_of({"statuses": each, **more})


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

    def settle(
        self, *, dry_run: bool = False, status: int = 200, user: str = "pia", tenant: str | None = None, **said: Any
    ) -> Any:
        """Change the plan's settings."""
        path = f"{PLANS}/{self.id}/settings{'?dry_run=true' if dry_run else ''}"
        return self.gantt.call("PATCH", path, said, status=status, user=user, tenant=tenant or self.tenant)

    def back(self, kind: str = "undo", *, user: str = "pia", status: int = 200, **said: Any) -> Any:
        body = {"id": new_id(), **said}
        return self.gantt.call("POST", f"{PLANS}/{self.id}/{kind}", body, status=status, user=user, tenant=self.tenant)

    def since(self, revision: int, *, user: str = "pia") -> Any:
        path = f"{PLANS}/{self.id}/changes?since={revision}"
        return self.gantt.call("GET", path, status=200, user=user, tenant=self.tenant)

    def history(self, *, user: str = "pia", **params: Any) -> list[Any]:
        """The entries of the history, the newest first."""
        path = f"{PLANS}/{self.id}/history"
        return list(self.gantt.call("GET", path, status=200, user=user, tenant=self.tenant, params=params)["items"])

"""An import writes its rows with a few queries for all of them. Nobody can tell from what it keeps or says: it's what
the rows written one after another give (`write_each`, the way of a file with something refused)."""

import random
import uuid
from collections import Counter
from collections.abc import Collection
from contextlib import AbstractContextManager
from typing import Any, cast

import pytest
from sqlalchemy import select

import open_scheduler.data_out.csv_import as csv_import
from open_scheduler.data_out.csv_import import import_resources
from open_scheduler.schemas import NodeOut, ResourceImportOut, ResourceTypeIn, ResourceTypePatch, WorkspaceIn
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database
from open_scheduler.storage.models import Event

from .test_csv_import import BOSS, CODE, EMAIL, LEAD, OWNER, SIZE

Rows = list[dict[str, str]]
Events = list[dict[str, Any]]


@pytest.fixture(autouse=True)
def _before_the_bookings(before_the_bookings: None) -> None:
    """The process runs from 2026-12-01 (../conftest.py)."""


def text_of(rows: Rows) -> str:
    return "\n".join([",".join(rows[0]), *(",".join(row.values()) for row in rows)])


class Side:
    """One tenant's import: its type, its workspace, and what's in them in a form without ids."""

    DEFS = (CODE, SIZE, LEAD, EMAIL)
    seen = 0  # the last event `logged` gave

    def __init__(self, db: Database, tenant: str) -> None:
        self.scheduler, self.tenant = Scheduler(db, load_entry_points=False), tenant
        with self.session() as s:
            self.kind = s.resource_types.create(ResourceTypeIn(name=f"Kind {uuid.uuid4()}", field_defs=[*self.DEFS])).id
            self.workspace = s.workspaces.create(WorkspaceIn(name="Team")).id
        self.logged()

    def has_a_boss(self) -> None:
        """From here on each of them names one: a row of a new resource waits for the one it names."""
        with self.session() as s:
            s.resource_types.update(self.kind, ResourceTypePatch(field_defs=[*self.DEFS, BOSS]))

    def session(self) -> AbstractContextManager[SchedulerSession]:
        return self.scheduler.session(self.tenant, OWNER)

    def run(self, rows: Rows) -> list[Any]:
        with self.session() as s:
            answer = import_resources(
                s, csv=text_of(rows), resource_type_id=self.kind, match="external_id", workspace_id=self.workspace
            )
            return self.told(s, answer)

    def told(self, s: SchedulerSession, answer: ResourceImportOut) -> list[Any]:
        names = s.resources.get_many(row.resource_id for row in answer.rows if row.resource_id)
        said = [(r.outcome, r.resource_id in names, [(e.code, e.column) for e in r.errors]) for r in answer.rows]
        return [answer.applied, *said]

    def kept(self) -> tuple[Any, Any]:
        """The resources by external id, and the tree as nested names in their order."""
        with self.session() as s:
            found = s.resources.list(limit=500, resource_type_id=self.kind).items
            keys = {str(r.id): r.external_id for r in found}
            resources = {
                r.external_id: (
                    r.name,
                    r.capacity,
                    r.description,
                    {k: keys.get(str(v), v) for k, v in r.fields.items()},
                )
                for r in found
            }
            children: dict[uuid.UUID | None, list[NodeOut]] = {}
            for node in sorted(s.nodes.list(self.workspace), key=lambda n: n.position):
                children.setdefault(node.parent_id, []).append(node)
            for nodes in children.values():
                assert [n.position for n in nodes] == list(range(len(nodes)))

            def under(parent: uuid.UUID | None) -> list[Any]:
                return [(n.label or keys[str(n.resource_id)], under(n.id)) for n in children.get(parent, [])]

            return resources, under(None)

    def names(self) -> dict[str, str]:
        """What `logged` calls each record: a resource by its external id, a group by its path."""
        with self.session() as s:
            names = {str(r.id): f"{r.external_id}" for r in s.resources.list(limit=500).items}
            nodes = {n.id: n for n in s.nodes.list(self.workspace)}

        def path(node: NodeOut) -> str:
            if node.resource_id is not None:
                return f"the node of {names[str(node.resource_id)]}"
            return f"{path(nodes[node.parent_id]) if node.parent_id else ''}/{node.label}"

        named = {str(id): path(node) for id, node in nodes.items()}
        return {**names, **named, str(self.kind): "the type", str(self.workspace): "the workspace"}

    def logged(self) -> Events:
        """The events since the last call as the log keeps them, `facts` too, without times and in names for ids: what
        a host's handlers, the webhooks and the live streams get is made from nothing else."""
        with self.session() as s, s.read() as read:
            found = list(read.scalars(select(Event).where(Event.seq > self.seen).order_by(Event.seq)))
        self.seen = max((e.seq for e in found), default=self.seen)
        names = self.names()

        def told(value: Any) -> Any:
            if isinstance(value, dict):
                pairs = cast(dict[str, Any], value).items()
                return {key: told(v) for key, v in pairs if key not in ("created_at", "updated_at")}
            return names.get(str(value), value)

        kept = ("type", "subject_kind", "subject_id", "workspace_id", "actor", "via", "comment", "overridden", "facts")
        writes = list(dict.fromkeys(e.write_id for e in found))
        return [
            {"write": writes.index(e.write_id), **{key: told(getattr(e, key)) for key in (*kept, "data", "changes")}}
            for e in found
        ]


def of(events: Events, type: str) -> Events:
    return [e for e in events if e["type"] == type]


def places(events: Events) -> dict[str, tuple[str | None, int]]:
    """Where someone who only follows the events has each node they name."""
    nodes = [e["data"] for e in events if e["subject_kind"] == "node"]
    return {node["id"]: (node["parent_id"], node["position"]) for node in nodes}


def compare(together: Events, each: Events, before: Collection[str]) -> None:
    """The events of a file written together against those of the same file row by row. Written together they come
    sorted: the new resources, the changed ones, their places. And a move tells each node that ends up elsewhere once,
    not at every step (`move_many`). Nothing else differs. `before`: the names of what was there."""
    for type in ("resource.created", "resource.updated"):
        assert of(together, type) == of(each, type)
    new, made = of(together, "node.created"), of(each, "node.created")
    moved, stepwise = ({e["subject_id"] for e in of(events, "node.updated")} for events in (together, each))
    for group in (True, False):  # each in the file's order
        ours, theirs = ([e for e in events if (e["data"]["label"] is not None) == group] for events in (new, made))
        assert [e["subject_id"] for e in ours] == [e["subject_id"] for e in theirs]
        if not stepwise:
            assert ours == theirs
        elif not group:
            assert moved.isdisjoint({e["subject_id"] for e in ours} - stepwise)  # told where it stays
    ours, theirs = places(together), places(each)
    assert all(theirs[node] == place for node, place in ours.items())
    known = set(before)
    for e in together:  # nothing is named before it's told
        if e["subject_kind"] == "node":
            assert {e["data"]["parent_id"], e["data"]["resource_id"]} <= known | {None}
        assert e["type"].endswith(".updated") == (e["subject_id"] in known)
        known.add(e["subject_id"])


def a_file(some: random.Random, x: str, known: int, *, required: bool) -> Rows:
    """Rows for new resources and for some of the `known` ones, in any order: names that change, paths that name groups
    and other rows' resources, references to rows before and after. `x`: what
    their external ids begin with. `required`: each has a boss too."""
    numbers = some.sample(range(known + 8), some.randint(4, known + 8))
    names = [f"N{some.randint(0, 9)}" for _ in numbers]
    paths = ["", "A", "B", "A / B", "A / C", "B / D / E", *(f"A / {n}" for n in names[:2]), *names[:2]]
    rows: Rows = []
    for number, name in zip(numbers, names, strict=True):
        row = {
            "external_id": f"{x}{number}",
            "name": name,
            "path": some.choice(paths),
            "field.code": some.choice(["", "one", "two"]),
            "field.size": some.choice(["", "1", "2", "2", "2", "big"] if some.random() < 0.05 else ["", "1", "2"]),
            "field.lead": some.choice(["", f"{x}{some.choice(numbers)}"]),
            "field.email": some.choice(["", f"m{some.randint(0, 60)}@x.example"]),
        }
        if required:
            row["field.boss"] = f"{x}{some.choice([*range(known), *numbers[:4]])}"
        rows.append(row)
    return rows


@pytest.mark.parametrize("required", [False, True], ids=["no required reference", "required references"])
def test_what_it_keeps_and_says_is_what_row_by_row_gives(
    db: Database, monkeypatch: pytest.MonkeyPatch, required: bool
) -> None:
    importer = csv_import._Import  # pyright: ignore[reportPrivateUsage]
    together, ways = importer.write_together, Counter[bool]()

    def refused(self: Any, rows: Any) -> bool:
        return False

    def counted(self: Any, rows: Any) -> bool:
        done = together(self, rows)
        ways[done] += 1
        return done

    some = random.Random(7 + required)
    for x in "abcdefgh":  # a type and a workspace of its own each
        ours, theirs = Side(db, "acme"), Side(db, "globex")
        if required:
            for side in (ours, theirs):
                side.run([{"external_id": f"{x}{n}", "name": f"N{n}"} for n in range(8)])
                side.has_a_boss()
                side.logged()
        for _ in range(4):
            rows = a_file(some, x, 8, required=required)
            known, fast = ours.names().values(), ways[True]
            monkeypatch.setattr(importer, "write_together", counted)
            said = ours.run(rows)
            monkeypatch.setattr(importer, "write_together", refused)
            assert said == theirs.run(rows), text_of(rows)
            assert ours.kept() == theirs.kept(), text_of(rows)
            events, others = ours.logged(), theirs.logged()
            if ways[True] == fast:
                assert events == others, text_of(rows)
            else:
                compare(events, others, known)
    assert ways[True] >= 10 and ways[False] >= 5, ways  # else it shows nothing

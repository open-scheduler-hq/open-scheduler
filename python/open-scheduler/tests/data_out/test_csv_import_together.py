"""An import writes its rows with a few queries for all of them. Nobody can tell from what it keeps or says: it's what
the rows written one after another give (`write_each`, the way of a file with something refused)."""

import random
import uuid
from collections import Counter
from contextlib import AbstractContextManager
from typing import Any

import pytest

import open_scheduler.data_out.csv_import as csv_import
from open_scheduler.data_out.csv_import import import_resources
from open_scheduler.schemas import NodeOut, ResourceImportOut, ResourceTypeIn, ResourceTypePatch, WorkspaceIn
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database

from .test_csv_import import BOSS, CODE, EMAIL, LEAD, OWNER, SIZE

Rows = list[dict[str, str]]


@pytest.fixture(autouse=True)
def _before_the_bookings(before_the_bookings: None) -> None:
    """The process runs from 2026-12-01 (../conftest.py)."""


def text_of(rows: Rows) -> str:
    return "\n".join([",".join(rows[0]), *(",".join(row.values()) for row in rows)])


class Side:
    """One tenant's import: its type, its workspace, and what's in them in a form without ids."""

    DEFS = (CODE, SIZE, LEAD, EMAIL)

    def __init__(self, db: Database, tenant: str) -> None:
        self.scheduler, self.tenant = Scheduler(db, load_entry_points=False), tenant
        with self.session() as s:
            self.kind = s.resource_types.create(ResourceTypeIn(name=f"Kind {uuid.uuid4()}", field_defs=[*self.DEFS])).id
            self.workspace = s.workspaces.create(WorkspaceIn(name="Team")).id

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
        for _ in range(4):
            rows = a_file(some, x, 8, required=required)
            monkeypatch.setattr(importer, "write_together", counted)
            said = ours.run(rows)
            monkeypatch.setattr(importer, "write_together", refused)
            assert said == theirs.run(rows), text_of(rows)
            assert ours.kept() == theirs.kept(), text_of(rows)
    assert ways[True] >= 10 and ways[False] >= 5, ways  # else it shows nothing

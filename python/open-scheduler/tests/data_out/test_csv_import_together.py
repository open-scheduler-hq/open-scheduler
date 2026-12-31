"""An import writes its rows with a few queries for all of them. Nobody can tell from what it keeps or says: it's what
the rows written one after another give (`write_each`, the way of a file with something refused)."""

import random
import uuid
from collections import Counter
from collections.abc import Collection, Sequence
from contextlib import AbstractContextManager
from typing import Any, cast

import pytest
from sqlalchemy import select
from starlette.requests import Request

import open_scheduler.data_out.csv_import as csv_import
from open_scheduler.data_out.csv_import import import_resources
from open_scheduler.engine.fields import FieldDef, FieldType
from open_scheduler.hooks import AuthCheck, User
from open_scheduler.schemas import (
    NodeOut,
    ResourceImportOut,
    ResourceOut,
    ResourceTypeIn,
    ResourceTypePatch,
    WorkspaceIn,
)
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


def called(resource: ResourceOut) -> str:
    return resource.external_id or f"{resource.fields.get('email')}".lower()


class Side:
    """One tenant's import: its type, its workspace, and what's in them in a form without ids."""

    DEFS = (CODE, SIZE, LEAD, EMAIL)
    seen = 0  # the last event `logged` gave

    def __init__(self, db: Database, tenant: str, defs: Sequence[FieldDef] = DEFS, hooks: Any = None) -> None:
        self.scheduler, self.tenant = Scheduler(db, hooks, load_entry_points=False), tenant
        with self.session() as s:
            self.kind = s.resource_types.create(ResourceTypeIn(name=f"Kind {uuid.uuid4()}", field_defs=[*defs])).id
            self.workspace = s.workspaces.create(WorkspaceIn(name="Team")).id
        self.logged()

    def has_a_boss(self) -> None:
        """From here on each of them names one: a row of a new resource waits for the one it names."""
        with self.session() as s:
            s.resource_types.update(self.kind, ResourceTypePatch(field_defs=[*self.DEFS, BOSS]))

    def session(self, user: User = OWNER) -> AbstractContextManager[SchedulerSession]:
        return self.scheduler.session(self.tenant, user)

    def run(self, rows: Rows, *, match: str = "external_id", user: User = OWNER) -> list[Any]:
        with self.session(user) as s:
            answer = import_resources(
                s, csv=text_of(rows), resource_type_id=self.kind, match=match, workspace_id=self.workspace
            )
            return self.told(s, answer)

    def told(self, s: SchedulerSession, answer: ResourceImportOut) -> list[Any]:
        names = s.resources.get_many(row.resource_id for row in answer.rows if row.resource_id)
        said = [(r.outcome, r.resource_id in names, [e.model_dump() for e in r.errors]) for r in answer.rows]
        return [answer.applied, *said]

    def kept(self) -> tuple[Any, Any]:
        """The resources by external id, and the tree as nested names in their order."""
        with self.session() as s:
            found = s.resources.list(limit=500, resource_type_id=self.kind).items
            keys = {str(r.id): called(r) for r in found}
            resources = {
                called(r): (
                    r.external_id,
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
            names = {str(r.id): called(r) for r in s.resources.list(limit=500).items}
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


class Ways:
    """Imports a file into one side together and into the other row by row, and compares all there is to compare."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.importer = csv_import._Import  # pyright: ignore[reportPrivateUsage]
        self.write_together, self.patch, self.done = self.importer.write_together, monkeypatch, Counter[bool]()

    def compare(self, ours: Side, theirs: Side, rows: Rows, **how: Any) -> None:
        def counted(importer: Any, planned: Any) -> bool:
            done = self.write_together(importer, planned)
            self.done[done] += 1
            return done

        def refused(importer: Any, planned: Any) -> bool:
            return False

        there, before = ours.names().keys(), self.done[True]
        self.patch.setattr(self.importer, "write_together", counted)
        said = ours.run(rows, **how)
        self.patch.setattr(self.importer, "write_together", refused)
        assert said == theirs.run(rows, **how), text_of(rows)
        assert ours.kept() == theirs.kept(), text_of(rows)
        events, others = ours.logged(), theirs.logged()
        if self.done[True] == before:
            assert events == others, text_of(rows)
        else:
            compare(events, others, {name for id, name in ours.names().items() if id in there})


@pytest.mark.parametrize("required", [False, True], ids=["no required reference", "required references"])
def test_what_it_keeps_and_says_is_what_row_by_row_gives(
    db: Database, monkeypatch: pytest.MonkeyPatch, required: bool
) -> None:
    some, ways = random.Random(7 + required), Ways(monkeypatch)
    for x in "abcdefgh":  # a type and a workspace of its own each
        ours, theirs = Side(db, "acme"), Side(db, "globex")
        if required:
            for side in (ours, theirs):
                side.run([{"external_id": f"{x}{n}", "name": f"N{n}"} for n in range(8)])
                side.has_a_boss()
                side.logged()
        for _ in range(4):
            ways.compare(ours, theirs, a_file(some, x, 8, required=required))
    assert ways.done[True] >= 10 and ways.done[False] >= 5, ways.done  # else it shows nothing


# --- matched by a unique field ---------------------------------------------------------------------------------------


def spelled(some: random.Random, value: str) -> str:
    """The value as someone may type it: it's the same one to a unique field."""
    return some.choice([value, value, value.upper(), f"  {value} ", value.title()])


def test_matched_by_a_unique_field_too(db: Database, monkeypatch: pytest.MonkeyPatch) -> None:
    """The rows name theirs in any spelling, and other unique values move among them: a file may take one from a row
    that gives it up before, after, or not at all."""
    some, ways, moved = random.Random(11), Ways(monkeypatch), 0
    badge = FieldDef(key="badge", label="Badge", type=FieldType.TEXT, unique=True)
    for x in "abcdefghij":
        ours, theirs = (Side(db, tenant, (CODE, LEAD, EMAIL, badge)) for tenant in ("acme", "globex"))
        held: dict[str, str] = {}  # each address's badge, as far as the files say
        for _ in range(4):
            numbers = some.sample(range(12), some.randint(3, 9))
            mails = [f"{'ä' if n == 3 else 'm'}{n}@{x}.example" for n in numbers]
            badges = [held.get(mail, f"b{n}") for mail, n in zip(mails, numbers, strict=True)]
            for _ in range(some.choice([0, 0, 1, 2])):  # one goes from a row to another, which had one or not
                taker, giver = some.randrange(len(mails)), some.randrange(len(mails))
                badges[taker] = badges[giver]
                badges[giver] = some.choice(["", "", badges[giver], f"new{some.randint(0, 9)}"])
                moved += 1
            if some.random() < 0.1:
                mails[0] = mails[-1]  # two rows for one address
            rows = [
                {
                    "field.email": spelled(some, mail),
                    "external_id": some.choice(
                        ["", f"{x}{n}", f"{x}{n}", f"{x}{some.randint(0, 11)}"][: some.choice([3, 4])]
                    ),
                    "name": f"N{some.randint(0, 9)}",
                    "path": some.choice(["", "A", "B / C", "A / N1"]),
                    "field.badge": spelled(some, badge),
                    "field.lead": some.choice(["", "", spelled(some, some.choice(mails))]),
                }
                for mail, n, badge in zip(mails, numbers, badges, strict=True)
            ]
            ways.compare(ours, theirs, rows, match="email")
            with ours.session() as s:
                kept = s.resources.list(limit=500, resource_type_id=ours.kind).items
            held = {str(r.fields["email"]).lower(): str(r.fields.get("badge", "")).lower() for r in kept}
    assert ways.done[True] >= 10 and ways.done[False] >= 10 and moved >= 10, (ways.done, moved)


# --- by someone who may not do or see everything ---------------------------------------------------------------------

CLERK = User(id="clerk")
SECRET = FieldDef(key="secret", label="Secret", type=FieldType.TEXT, unique=True, private=True)
NOTE = FieldDef(key="note", label="Note", type=FieldType.TEXT, private=True)


class House:
    """A host where the clerk may not write everything: `closed` groups take nothing in, `names` are not theirs to
    write, and they see the private fields of only the resources whose names `shows` has."""

    def __init__(self) -> None:
        self.closed, self.names, self.shows = set[Any](), set[str](), set[str]()

    def get_tenant_id(self, request: Request) -> str:
        return "acme"

    def get_current_user(self, request: Request) -> User | None:
        return None

    def authorize(self, check: AuthCheck) -> bool:
        if check.user.id != CLERK.id:
            return True
        target: Any = check.target
        if check.action == "resource.view_private":
            return target.name in self.shows
        if check.action == "resource.write":
            of = {getattr(target.body, "name", None), getattr(target.record, "name", None)}
            return self.names.isdisjoint(of)
        if check.action == "node.write":
            return getattr(target.body, "label", None) != "D" and target.body.parent_id not in self.closed
        return check.action == "workspace.view"


def close(side: Side, house: House, label: str) -> None:
    with side.session() as s:
        house.closed = {n.id for n in s.nodes.list(side.workspace) if n.label == label}


@pytest.mark.parametrize("match", ["external_id", "secret"])
def test_someone_who_may_not_do_or_see_everything(db: Database, monkeypatch: pytest.MonkeyPatch, match: str) -> None:
    """The same rows are refused in the same words, also those that name what the clerk can't see: a private value, a
    resource of another type or tenant."""
    some, ways, codes = random.Random(13), Ways(monkeypatch), Counter[str]()
    defs = (CODE, LEAD, SECRET, NOTE)
    for x in "abcdefghij":
        houses = House(), House()
        ours, theirs = sides = tuple(
            Side(db, tenant, defs, house) for tenant, house in zip(("acme", "globex"), houses, strict=True)
        )
        rooms = Side(db, "initech")
        rooms.run([{"external_id": f"room {x}", "name": "Room"}])
        with rooms.session() as s:
            foreign = str(s.resources.list(limit=1).items[0].id)
        start = [
            {
                "external_id": f"{x}{n}",
                "name": f"N{n}",
                "path": ["A", "B", "A / C"][n % 3],
                "field.secret": f"s{n}",
                "field.note": "x",
            }
            for n in range(8)
        ]
        shows, names = (
            {f"N{n}" for n in range(16) if some.random() < (0.98 if n < 8 else 0.9)},
            {some.choice(["N1", "N4", "no one"])},
        )
        for side, house in zip(sides, houses, strict=True):
            side.run(start)
            side.logged()
            house.shows, house.names = shows, names
        for _ in range(4):
            first = some.choice([0, 0, 8])  # some files are of new ones only
            numbers = some.sample(range(first, 16), some.randint(2, 5))
            rows = [
                {
                    "external_id": f"{x}{n}",
                    "name": f"N{n if some.random() < 0.8 else some.randint(0, 11)}",
                    "path": some.choice(
                        ["", "", "A", "A / C", "A / C", "B", "D"] if some.random() < 0.4 else ["", "A"]
                    ),
                    "field.code": some.choice(["", "one", "two"]),
                    "field.lead": some.choice(
                        ["", "", "", f"{x}{some.randint(0, 11)}", f"s{some.randint(0, 11)}", f"room {x}", foreign]
                        if some.random() < 0.3
                        else [""]
                    ),
                    **({"field.secret": f"s{n}"} if match == "secret" or some_column else {}),
                }
                for some_column in [some.random() < 0.3]
                for n in numbers
            ]
            for side, house in zip(sides, houses, strict=True):
                close(side, house, "B")
            ways.compare(ours, theirs, rows, match=match, user=CLERK)
            with ours.session(CLERK) as s:
                answer = import_resources(
                    s, csv=text_of(rows), resource_type_id=ours.kind, match=match, workspace_id=ours.workspace,
                    dry_run=True,
                )  # fmt: skip
            codes.update(e.code for row in answer.rows for e in row.errors)
    assert ways.done[True] >= 6 and ways.done[False] >= 8, (ways.done, codes)
    assert {"forbidden", "field.private"} <= set(codes), codes


@pytest.mark.parametrize("match", ["external_id", "secret"])
def test_a_value_they_cant_see_changes_no_answer(db: Database, match: str) -> None:
    """The clerk imports the same files where the hidden values are others: they can't tell from any answer."""
    some, said = random.Random(17), Counter[str]()
    for x in "abcdef":
        sides: list[Side] = []
        for tenant, secret in (("acme", "s"), ("globex", "t")):
            side = Side(db, tenant, (CODE, LEAD, SECRET), House())
            side.run([{"external_id": f"{x}{n}", "name": f"N{n}", "field.secret": f"{secret}{n}"} for n in range(6)])
            sides.append(side)
        for _ in range(5):
            with_secret = match == "secret" or some.random() < 0.5
            rows = [
                {
                    "external_id": f"{x}{n}",
                    "name": f"N{some.randint(0, 9)}",
                    "field.lead": some.choice(["", "", "", "", f"s{some.randint(0, 5)}", f"{x}{some.randint(0, 5)}"]),
                    **(
                        {"field.secret": some.choice([f"s{n}", f"t{n}", f"s{some.randint(0, 9)}"])}
                        if with_secret
                        else {}
                    ),
                }
                for n in some.sample(range(some.choice([0, 6]), 14), 4)
            ]
            ours, theirs = (side.run(rows, match=match, user=CLERK) for side in sides)
            assert ours == theirs, text_of(rows)
            said.update([str(ours[0])])
    assert said["False"] >= 10 and (match == "secret" or said["True"] >= 3), said

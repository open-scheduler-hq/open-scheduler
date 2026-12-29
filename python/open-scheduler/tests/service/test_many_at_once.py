"""The `*_many` methods (nodes, resources, calendars, allowances): each writes many records in one write with a few
queries, and gives, records and refuses what writing them one after another does."""

import random
import re
import uuid
from collections.abc import Callable, Generator, Iterator
from contextlib import contextmanager
from datetime import date
from decimal import Decimal
from typing import Any

import pytest
from sqlalchemy import event

from open_scheduler.engine.fields import FieldDef, FieldType
from open_scheduler.errors import ExternalIdTaken, Forbidden, NotFound, UserIdTaken, ValidationFailed
from open_scheduler.hooks import AuthCheck
from open_scheduler.schemas import (
    CalendarIn,
    CalendarPatch,
    NodeIn,
    NodeOut,
    NodePatch,
    QuotaAllowanceIn,
    QuotaIn,
    QuotaOut,
    ResourceIn,
    ResourcePatch,
    WorkspaceOut,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.service.nodes import MAX_DEPTH
from open_scheduler.storage import Database

from .build import booking_type, calendar, issue_codes, place, resource, resource_type, week, workspace
from .conftest import ALICE
from .targeted import Recording

EMAIL = FieldDef(key="email", label="Email", type=FieldType.TEXT, unique=True)
TEAM = FieldDef(key="team", label="Team", type=FieldType.TEXT)
_ID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
_WHEN = re.compile(r"\d{4}-\d\d-\d\dT[\d:.]+(Z|\+00:00)")


def vacation_days(s: SchedulerSession, ws: WorkspaceOut) -> QuotaOut:
    kind = booking_type(s, ws, "Vacation")
    return s.quotas.create(
        QuotaIn(
            workspace_id=ws.id,
            name="Days",
            booking_type_ids=[kind.id],
            unit="days",
            per="resource",
            period="year",
            allowance=Decimal(25),
        )
    )


@contextmanager
def statements(db: Database) -> Generator[list[str]]:
    seen: list[str] = []

    def count(_c: Any, _u: Any, statement: str, *_: Any) -> None:
        seen.append(statement)

    event.listen(db.engine, "before_cursor_execute", count)
    try:
        yield seen
    finally:
        event.remove(db.engine, "before_cursor_execute", count)


def logged(s: SchedulerSession) -> list[tuple[str, str]]:
    """The event log, without what differs between two tenants: ids and times."""
    entries = s.events.list(after=0, limit=1000).items
    return [(e.type, _WHEN.sub("then", _ID.sub("id", str((e.data, e.changes))))) for e in entries]


@pytest.fixture
def both(scheduler: Scheduler) -> Iterator[tuple[SchedulerSession, SchedulerSession]]:
    """Two tenants: what one gets one after another, the other gets together."""
    with scheduler.session("acme", ALICE) as one, scheduler.session("globex", ALICE) as other:
        yield one, other


# --- they do what one after another does ------------------------------------------------------------------------------


def test_resources_made_and_changed(both: tuple[SchedulerSession, SchedulerSession]) -> None:
    told: list[Any] = []
    for s, together in zip(both, (False, True), strict=True):
        kind, office = resource_type(s, "Person", field_defs=[EMAIL, TEAM]), calendar(s)
        new = [
            ResourceIn(resource_type_id=kind.id, name=f"P{n}", user_id=f"u{n}", fields={"email": f"p{n}@x.example"})
            for n in range(4)
        ]
        made = list(s.resources.create_many(new)) if together else [s.resources.create(data) for data in new]
        patches = {
            made[1].id: ResourcePatch(name="First", capacity=Decimal(7), calendar_id=office.id),
            made[2].id: ResourcePatch(fields={"email": "new@x.example", "team": "Sales"}),
            made[3].id: ResourcePatch(name="P3"),  # no change: no event
            made[0].id: ResourcePatch(fields={"email": "p2@x.example"}, active_until=date(2027, 1, 31)),  # just freed
        }
        if together:
            changed = list(s.resources.update_many(patches).values())
        else:
            changed = [s.resources.update(id, patch) for id, patch in patches.items()]
        told.append([logged(s), [(r.name, r.user_id, r.capacity, r.fields, r.active_until) for r in [*made, *changed]]])
    assert told[0] == told[1]


def test_calendars_made_and_changed(both: tuple[SchedulerSession, SchedulerSession]) -> None:
    told: list[Any] = []
    for s, together in zip(both, (False, True), strict=True):
        berlin, tokyo = calendar(s, "Berlin"), calendar(s, "Tokyo", time_zone="Asia/Tokyo")
        new = [
            CalendarIn(name="A", parent_id=berlin.id, external_id="a"),
            CalendarIn(name="B", time_zone="Asia/Tokyo", weeks=[week(mon="09:00-17:00")]),
            CalendarIn(name="C", parent_id=tokyo.id),
        ]
        made = list(s.calendars.create_many(new)) if together else [s.calendars.create(data) for data in new]
        a, b, c = (row.id for row in made)
        patches = {
            a: CalendarPatch(parent_id=tokyo.id),
            b: CalendarPatch(parent_id=a, time_zone=None),
            c: CalendarPatch(name="C"),  # no change: no event
        }
        if together:
            changed = list(s.calendars.update_many(patches).values())
        else:
            changed = [s.calendars.update(id, patch) for id, patch in patches.items()]
        names = {row.id: row.name for row in [berlin, tokyo, *made]}
        shown = [(r.name, names.get(r.parent_id or r.id), r.time_zone, r.external_id) for r in [*made, *changed]]
        told.append([logged(s), shown])
        assert set(s.calendars.of_external_ids(["a", "other"])) == {"a"}
    assert told[0] == told[1]


def test_allowances_made(both: tuple[SchedulerSession, SchedulerSession]) -> None:
    told: list[Any] = []
    for s, together in zip(both, (False, True), strict=True):
        ws = workspace(s)
        days = vacation_days(s, ws)
        people = [resource(s, f"P{n}") for n in range(3)]
        new = [
            QuotaAllowanceIn(subject=str(person.id), amount=Decimal(20 + n), valid_from=date(2027, n + 1, 1))
            for n, person in enumerate([*people, people[0]])
        ]
        if together:
            made = list(s.quota_allowances.create_many(days.id, new))
        else:
            made = [s.quota_allowances.create(days.id, data) for data in new]
        told.append([logged(s), [(a.amount, a.valid_from, a.pro_rate) for a in made]])
    assert told[0] == told[1]


def shape(nodes: list[NodeOut]) -> dict[str | None, list[str]]:
    """The labels of each node's children, in their order."""
    labels = {n.id: n.label or "" for n in nodes}
    children: dict[str | None, list[str]] = {}
    for node in sorted(nodes, key=lambda n: n.position):
        children.setdefault(labels[node.parent_id] if node.parent_id else None, []).append(labels[node.id])
    return children


def test_nodes_made(both: tuple[SchedulerSession, SchedulerSession]) -> None:
    told: list[Any] = []
    for s, together in zip(both, (False, True), strict=True):
        ws = workspace(s)
        group, scope = place(s, ws, "Group"), resource(s, "Scope")
        place(s, ws, "First", parent=group)
        new = [
            NodeIn(label="A", parent_id=group.id),
            NodeIn(label="B"),
            NodeIn(resource_id=scope.id, parent_id=group.id),
            NodeIn(label="C", parent_id=group.id),
        ]
        made = list(s.nodes.create_many(ws.id, new)) if together else [s.nodes.create(ws.id, data) for data in new]
        told.append([logged(s), [n.position for n in made], shape(s.nodes.list(ws.id))])
    assert told[0] == told[1]
    assert told[1][1] == [1, 1, 2, 3]


def test_nodes_moved(both: tuple[SchedulerSession, SchedulerSession]) -> None:
    """The tree is the same; its log is shorter: each node that ends up elsewhere makes one event."""
    some = random.Random(3)
    ends: list[Any] = []
    moves: list[tuple[int, int | None]] = []
    while len(moves) < 12:
        node, parent = some.randint(0, 11), some.choice([None, *range(12)])
        if parent is None or (parent < node and node not in {n for n, _ in moves}):  # never below itself
            moves = [m for m in moves if m[0] != node]
            moves.append((node, parent))
        if len({n for n, _ in moves}) == 12:
            break
    for s, together in zip(both, (False, True), strict=True):
        ws = workspace(s)
        nodes = [place(s, ws, f"N{n}") for n in range(12)]
        parents = {nodes[node].id: None if to is None else nodes[to].id for node, to in moves}
        start = s.events.list().last_seq
        if together:
            moved = s.nodes.move_many(ws.id, parents)
            after = {n.id: n for n in s.nodes.list(ws.id)}
            assert moved == {id: after[id] for id in parents}
            changed = {n.id for n in nodes if (after[n.id].parent_id, after[n.id].position) != (None, n.position)}
            events = s.events.list(after=start, limit=1000).items
            assert {e.type for e in events} == {"node.updated"}
            assert sorted(str(e.subject_id) for e in events) == sorted(str(id) for id in changed)
        else:
            for id, parent_id in parents.items():
                s.nodes.update(id, NodePatch(parent_id=parent_id))
        ends.append(shape(s.nodes.list(ws.id)))
        assert all(
            sorted(n.position for n in s.nodes.list(ws.id) if n.parent_id == parent) == list(range(len(labels)))
            for parent, labels in ((None, ends[-1][None]),)
        )
    assert ends[0] == ends[1]


# --- one that can't be written: none is -------------------------------------------------------------------------------


def refused(write: Callable[[], object]) -> list[tuple[str, tuple[str | int, ...]]]:
    with pytest.raises(ValidationFailed) as error:
        write()
    return issue_codes(error.value)


def test_one_refused_keeps_none(s: SchedulerSession) -> None:
    kind, ws = resource_type(s, "Person", field_defs=[EMAIL]), workspace(s)
    office, group = calendar(s), place(s, ws, "Group")
    days = vacation_days(s, ws)
    ann, ben = (resource(s, name, type_=kind, fields={"email": f"{name}@x.example"}) for name in ("ann", "ben"))
    start = s.events.list().last_seq

    def new(name: str, **more: Any) -> ResourceIn:
        return ResourceIn(resource_type_id=kind.id, name=name, **more)

    twice = {"fields": {"email": "Two@x.example"}}
    also = {"fields": {"email": "two@x.example"}}
    taken = {"fields": {"email": "ANN@x.example"}}
    many = s.resources.create_many
    assert refused(lambda: many([new("One"), new("Two", **twice), new("Three", **also)])) == [
        ("field.not_unique", ("fields", "email"))
    ]
    assert refused(lambda: many([new("One"), new("Two", **taken)])) == [("field.not_unique", ("fields", "email"))]
    with pytest.raises(UserIdTaken):
        many([new("One", user_id="u"), new("Two", user_id="u")])
    with pytest.raises(ExternalIdTaken):
        many([new("One", external_id="x"), new("Two", external_id="x")])
    assert refused(lambda: many([new("One"), new("Two", fields={"other": "1"})]))
    assert refused(
        lambda: s.resources.update_many({ben.id: ResourcePatch(name="Ben"), ann.id: ResourcePatch(calendar_id=ann.id)})
    ) == [("reference.not_found", ("calendar_id",))]
    with pytest.raises(NotFound):
        s.resources.update_many({ben.id: ResourcePatch(name="Ben"), uuid.uuid4(): ResourcePatch(name="?")})

    under = CalendarIn(name="Under", parent_id=office.id)
    assert refused(lambda: s.calendars.create_many([under, CalendarIn(name="No zone")]))
    assert refused(lambda: s.calendars.create_many([under, CalendarIn(name="Lost", parent_id=ann.id)])) == [
        ("reference.not_found", ("parent_id",))
    ]
    below = calendar(s, "Below", parent=office)
    start += 1
    swap = {below.id: CalendarPatch(name="New"), office.id: CalendarPatch(parent_id=below.id, time_zone=None)}
    assert ("calendar.cycle", ("parent_id",)) in refused(lambda: s.calendars.update_many(swap))

    def allowance(day: int) -> QuotaAllowanceIn:
        return QuotaAllowanceIn(subject=str(ann.id), amount=Decimal(1), valid_from=date(2027, 1, day))

    assert refused(lambda: s.quota_allowances.create_many(days.id, [allowance(1), allowance(2), allowance(1)]))
    other = QuotaAllowanceIn(subject=str(uuid.uuid4()), amount=Decimal(1), valid_from=date(2027, 1, 1))
    assert refused(lambda: s.quota_allowances.create_many(days.id, [allowance(1), other]))

    here = NodeIn(resource_id=ann.id, parent_id=group.id)
    assert refused(lambda: s.nodes.create_many(ws.id, [here, here])) == [("node.duplicate_resource", ("resource_id",))]
    lost = NodeIn(label="Lost", parent_id=uuid.uuid4())
    assert refused(lambda: s.nodes.create_many(ws.id, [here, lost])) == [("reference.not_found", ("parent_id",))]
    with pytest.raises(ValueError, match="appends"):
        s.nodes.create_many(ws.id, [here, NodeIn(label="First", position=0)])

    assert s.events.list().last_seq == start
    assert {r.name for r in s.resources.list().items} == {"ann", "ben"}
    assert {c.name for c in s.calendars.list().items} == {"Office", "Below"}
    assert [n.label for n in s.nodes.list(ws.id)] == ["Group"]
    assert s.quota_allowances.list(days.id).items == []


def test_a_move_that_cant_be_made_moves_none(s: SchedulerSession) -> None:
    ws, other = workspace(s), workspace(s, "Other")
    a, b, c = (place(s, ws, name) for name in "ABC")
    deep = [place(s, ws, "D0")]
    for level in range(1, MAX_DEPTH):
        deep.append(place(s, ws, f"D{level}", parent=deep[-1]))
    elsewhere = place(s, other, "Elsewhere")
    before = s.nodes.list(ws.id)

    def move(parents: dict[uuid.UUID, uuid.UUID | None]) -> list[tuple[str, tuple[str | int, ...]]]:
        return refused(lambda: s.nodes.move_many(ws.id, parents))

    assert move({c.id: a.id, a.id: b.id, b.id: c.id}) == [("node.cycle", ("parent_id",))]  # only together a cycle
    assert move({a.id: a.id}) == [("node.cycle", ("parent_id",))]
    assert move({a.id: b.id, b.id: deep[-1].id}) == move({b.id: deep[-1].id})  # too deep
    assert move({a.id: b.id, b.id: deep[-2].id})  # b fits there, a below it doesn't
    assert move({a.id: b.id, c.id: elsewhere.id})  # another workspace's
    with pytest.raises(NotFound):
        s.nodes.move_many(ws.id, {a.id: b.id, elsewhere.id: None})
    assert s.nodes.list(ws.id) == before
    s.nodes.move_many(ws.id, {b.id: deep[-3].id, a.id: b.id})
    assert {n.label: n.parent_id for n in s.nodes.list(ws.id)}["A"] == b.id


def test_each_is_checked_as_the_caller(db: Database) -> None:
    """The host refuses one of them: none is written."""

    def answer(check: AuthCheck) -> bool:
        target = check.target
        body = getattr(target, "body", None)
        return "Secret" not in (getattr(body, "name", None), getattr(body, "label", None))

    hooks: Any = Recording(answer)
    with Scheduler(db, hooks, load_entry_points=False).session("acme", ALICE) as s:
        kind, ws, office = resource_type(s, "Person"), workspace(s), calendar(s)
        ann, ben = resource(s, "Ann", type_=kind), resource(s, "Ben", type_=kind)
        start = s.events.list().last_seq
        writes: list[Callable[[], object]] = [
            lambda: s.resources.create_many([ResourceIn(resource_type_id=kind.id, name=n) for n in ("Open", "Secret")]),
            lambda: s.resources.update_many({ann.id: ResourcePatch(name="A"), ben.id: ResourcePatch(name="Secret")}),
            lambda: s.calendars.create_many([CalendarIn(name=n, parent_id=office.id) for n in ("Open", "Secret")]),
            lambda: s.calendars.update_many({office.id: CalendarPatch(name="Secret")}),
            lambda: s.nodes.create_many(ws.id, [NodeIn(label=n) for n in ("Open", "Secret")]),
        ]
        for write in writes:
            with pytest.raises(Forbidden):
                write()
        assert s.events.list().last_seq == start


def test_another_tenants_records_arent_there(both: tuple[SchedulerSession, SchedulerSession]) -> None:
    ours, theirs = both
    kind, ws, office = resource_type(theirs, "Person"), workspace(theirs), calendar(theirs)
    person, group = resource(theirs, "Ann", type_=kind), place(theirs, ws, "Group")
    days = vacation_days(theirs, ws)
    mine, own_ws = resource_type(ours, "Person"), workspace(ours)
    bob, node = resource(ours, "Bob", type_=mine), place(ours, own_ws, "Mine")
    new = ResourceIn(resource_type_id=mine.id, name="New")
    allowance = QuotaAllowanceIn(subject=str(bob.id), amount=Decimal(1), valid_from=date(2027, 1, 1))
    for write in (
        lambda: ours.resources.create_many([new, new.model_copy(update={"resource_type_id": kind.id})]),
        lambda: ours.resources.create_many([new, new.model_copy(update={"calendar_id": office.id})]),
        lambda: ours.resources.update_many({bob.id: ResourcePatch(calendar_id=office.id)}),
        lambda: ours.calendars.create_many([CalendarIn(name="Under", parent_id=office.id)]),
        lambda: ours.nodes.create_many(own_ws.id, [NodeIn(resource_id=person.id)]),
        lambda: ours.nodes.create_many(own_ws.id, [NodeIn(label="Under", parent_id=group.id)]),
        lambda: ours.nodes.move_many(own_ws.id, {node.id: group.id}),
    ):
        assert [code for code, _ in refused(write)] == ["reference.not_found"]
    for lost in (
        lambda: ours.resources.update_many({person.id: ResourcePatch(name="Ours")}),
        lambda: ours.calendars.update_many({office.id: CalendarPatch(name="Ours")}),
        lambda: ours.nodes.create_many(ws.id, [NodeIn(label="Ours")]),
        lambda: ours.nodes.move_many(ws.id, {group.id: None}),
        lambda: ours.nodes.move_many(own_ws.id, {group.id: None}),
        lambda: ours.quota_allowances.create_many(days.id, [allowance]),
    ):
        with pytest.raises(NotFound):
            lost()
    assert ours.calendars.of_external_ids(["their"]) == {}


# --- a few queries, however many --------------------------------------------------------------------------------------


def test_the_queries_dont_grow_with_the_records(s: SchedulerSession, db: Database) -> None:
    kind, ws = resource_type(s, "Person", field_defs=[EMAIL]), workspace(s)
    office, group, end = calendar(s), place(s, ws, "Group"), place(s, ws, "End")
    days = vacation_days(s, ws)

    def all_of_it(name: str, count: int) -> int:
        with statements(db) as seen:
            new = [
                ResourceIn(resource_type_id=kind.id, name=f"{name}{n}", fields={"email": f"{name}{n}@x.example"})
                for n in range(count)
            ]
            people = s.resources.create_many(new)
            under = CalendarIn(name="Own", parent_id=office.id)
            own = s.calendars.create_many(
                [under.model_copy(update={"external_id": f"{name}{n}"}) for n in range(count)]
            )
            s.calendars.update_many({c.id: CalendarPatch(weeks=[week(mon="09:00-12:00")]) for c in own})
            s.resources.update_many(
                {p.id: ResourcePatch(calendar_id=c.id, capacity=Decimal(3)) for p, c in zip(people, own, strict=True)}
            )
            nodes = s.nodes.create_many(ws.id, [NodeIn(resource_id=p.id, parent_id=group.id) for p in people])
            s.nodes.move_many(ws.id, {node.id: end.id for node in nodes})
            first = date(2027, 1, 1)
            s.quota_allowances.create_many(
                days.id, [QuotaAllowanceIn(subject=str(p.id), amount=Decimal(1), valid_from=first) for p in people]
            )
        return len(seen)

    few = all_of_it("a", 3)
    assert all_of_it("b", 60) <= few + 5  # an insert of more rows than fit in one statement, at most

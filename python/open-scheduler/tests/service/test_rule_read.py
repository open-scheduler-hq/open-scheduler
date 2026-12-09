"""The read view rules get (M8 spec §2.3): a rule kind reads the workspace's tree, resources, their types and active
bookings, and the groups of a user, through `RuleCheck.read`, within the tenant and the workspace; a read past the
cap is `rule.read_limit`."""

import logging
from collections.abc import Callable, Generator
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Any

import pytest
from pydantic import BaseModel, ConfigDict

from open_scheduler.engine import Blocks, BookingSpec, OnConflict
from open_scheduler.engine.fields import FieldDef, FieldType
from open_scheduler.errors import ValidationFailed
from open_scheduler.hooks import AllowAll, User
from open_scheduler.plugins import (
    BookingCheck,
    ReadLimitExceeded,
    RuleCheck,
    RuleKind,
    RuleViolation,
    WorkspaceRead,
    hookimpl,
)
from open_scheduler.schemas import BookingTypeOut, PluginRuleIn, ResourceOut
from open_scheduler.service import Scheduler, SchedulerSession, rule_read
from open_scheduler.storage import Database

from .build import at, book, booking_type, place, problems, resource, resource_type, workspace
from .series_build import repeat


class Nothing(BaseModel):
    model_config = ConfigDict(extra="forbid")


@dataclass
class Peek:
    """A rule kind that runs `look` on each check's view and records what it gives."""

    look: Callable[[WorkspaceRead], Any] = lambda read: None
    seen: list[Any] = field(default_factory=list[Any])
    reads: list[WorkspaceRead | None] = field(default_factory=list["WorkspaceRead | None"])

    def check(self, rule: RuleCheck) -> list[RuleViolation]:
        self.reads.append(rule.read)
        if rule.read is not None:
            self.seen.append(self.look(rule.read))
        return []


class PeekPlugin:
    OPEN_SCHEDULER_NAME = "peek"
    OPEN_SCHEDULER_REQUIRES = ">=0.1.0.dev0,<0.2"

    def __init__(self, peek: Peek) -> None:
        self.peek = peek

    @hookimpl
    def rule_kinds(self) -> list[RuleKind]:
        return [RuleKind("peek.look", Nothing, self.peek.check)]

    @hookimpl
    def messages(self) -> dict[str, dict[str, str]]:
        return {"en": {}}


class Groups(AllowAll):
    """Hooks whose `get_user` gives Bob the group `imaging`, fails for `broken`, and knows nobody else."""

    def get_user(self, tenant_id: str, user_id: str) -> User:  # pyright: ignore[reportIncompatibleMethodOverride]
        if user_id == "broken":
            raise RuntimeError("the directory is down")
        if user_id == "bob":
            return User(id="bob", groups=("imaging",))
        return None  # type: ignore[return-value]  # the host doesn't know them


@contextmanager
def scheduled(
    db: Database, peek: Peek, *, hooks: object = None, user: User | None = None
) -> Generator[tuple[Scheduler, SchedulerSession]]:
    scheduler = Scheduler(db, hooks, plugins=[PeekPlugin(peek)], load_entry_points=False)  # pyright: ignore[reportArgumentType]
    with scheduler.session("acme", user or User(id="alice", groups=("staff",))) as s:
        yield scheduler, s


PEEK = PluginRuleIn(kind="plugin", name="peek.look", on_violation="reject", params={})
SKILL = FieldDef(key="skill", label="Skill", type=FieldType.TEXT)


@dataclass
class Lab:
    team: str  # the node id of Team A
    ann: ResourceOut
    ben: ResourceOut
    outside: ResourceOut  # a resource of the tenant, not in this workspace's tree
    leave: BookingTypeOut  # with the peek rule
    other: BookingTypeOut  # without it


def lab(s: SchedulerSession) -> Lab:
    ws = workspace(s, "Lab")
    person = resource_type(s, "Person", field_defs=[SKILL])
    ann = resource(s, "Ann", type_=person, fields={"skill": "python"})
    ben = resource(s, "Ben", type_=person)
    outside = resource(s, "Outside", type_=person)
    team = place(s, ws, "Team A")
    place(s, ws, ann, parent=team)
    place(s, ws, ben, parent=team)
    leave = booking_type(s, ws, "Leave", rules=[PEEK])
    other = booking_type(s, ws, "Other")
    elsewhere = workspace(s, "Elsewhere")
    place(s, elsewhere, outside)
    place(s, elsewhere, ann)
    book(s, booking_type(s, elsewhere, "Theirs"), at(9, 20), at(17, 20), ann)  # another workspace's: never read
    return Lab(str(team.id), ann, ben, outside, leave, other)


def test_it_sees_the_tree_resources_types_and_active_bookings(db: Database) -> None:
    peek = Peek()
    with scheduled(db, peek) as (_, s):
        world = lab(s)
        book(s, world.other, at(9), at(17), world.ben)
        cancelled = book(s, world.other, at(9), at(17), world.ann)
        s.bookings.cancel(cancelled.id)

        def look(read: WorkspaceRead) -> Any:
            nodes = read.nodes()
            ids = [n.resource_id for n in nodes if n.resource_id is not None]
            found = read.resources([*ids, str(world.outside.id)])
            kinds = read.resource_types()
            busy = read.bookings(at(0), at(24, 30))
            mine = read.bookings(at(0), at(24), resource_ids=[str(world.ann.id)])
            typed = read.bookings(at(0), at(24), booking_type_ids=[str(world.leave.id)])
            return nodes, found, kinds, busy, mine, typed

        peek.look = look
        book(s, world.leave, at(9), at(10), world.ann)
    nodes, found, kinds, busy, mine, typed = peek.seen[0]
    assert [(n.label, n.parent_id) for n in nodes if n.resource_id is None] == [("Team A", None)]
    assert {n.resource_id for n in nodes if n.parent_id == world.team} == {str(world.ann.id), str(world.ben.id)}
    assert set(found) == {str(world.ann.id), str(world.ben.id)}  # not Outside: it isn't in this tree
    assert found[str(world.ann.id)].fields == {"skill": "python"}
    assert [d.key for d in kinds[found[str(world.ann.id)].resource_type_id].field_defs] == ["skill"]
    assert [b.allocations[0].resource_id for b in busy] == [str(world.ben.id)]  # active, this workspace's only
    assert mine == []
    assert typed == []


def test_the_callers_groups_and_another_users_from_the_host(db: Database, caplog: pytest.LogCaptureFixture) -> None:
    peek = Peek(look=lambda read: (read.user_groups("alice"), read.user_groups("bob"), read.user_groups("zed")))
    with scheduled(db, peek, hooks=Groups()) as (_, s):
        world = lab(s)
        book(s, world.leave, at(9), at(10), world.ann)
        peek.look = lambda read: read.user_groups("broken")
        with caplog.at_level(logging.ERROR):
            book(s, world.leave, at(11), at(12), world.ann)
    assert peek.seen == [(("staff",), ("imaging",), ()), ()]
    assert "get_user" in caplog.text


def test_without_get_user_another_user_has_no_groups(db: Database) -> None:
    class NoLookup:
        def authorize(self, check: object) -> bool:
            return True

    peek = Peek(look=lambda read: read.user_groups("bob"))
    with scheduled(db, peek, hooks=NoLookup()) as (_, s):
        world = lab(s)
        book(s, world.leave, at(9), at(10), world.ann)
    assert peek.seen == [()]


def test_reading_past_the_cap_is_rule_read_limit(db: Database, caplog: pytest.LogCaptureFixture) -> None:
    peek = Peek()
    with scheduled(db, peek) as (scheduler, s):
        world = lab(s)
        for hour in (9, 11, 13):
            book(s, world.other, at(hour), at(hour + 1), world.ben)
        scheduler.rule_read_limit = 2  # a session takes the cap when it opens
        peek.look = lambda read: read.bookings(at(0), at(24))
        with scheduler.session("acme", User(id="alice")) as later:
            with caplog.at_level(logging.WARNING), pytest.raises(ValidationFailed) as error:
                book(later, world.leave, at(9), at(10), world.ann)
            assert problems(error.value) == [("rule.read_limit", ("booking_type_id",), {"rule": 0, "limit": 2})]
            assert error.value.issues[0].overridable
            assert "peek.look" in caplog.text
            saved = book(later, world.leave, at(9), at(10), world.ann, override_rules=True)
            assert [w.code for w in saved.warnings] == ["rule.read_limit"]


def test_under_the_cap_it_reads_everything(db: Database) -> None:
    peek = Peek(look=lambda read: len(read.bookings(at(0), at(24))))
    with scheduled(db, peek) as (scheduler, s):
        world = lab(s)
        book(s, world.other, at(9), at(10), world.ben)
        book(s, world.other, at(11), at(12), world.ben)
        scheduler.rule_read_limit = 2
        with scheduler.session("acme", User(id="alice")) as later:
            book(later, world.leave, at(9), at(10), world.ann)
    assert peek.seen == [2]


def test_a_series_builds_one_view_and_reads_the_tree_once(db: Database, monkeypatch: pytest.MonkeyPatch) -> None:
    peek = Peek(look=lambda read: len(read.nodes()))
    made: list[object] = []
    built = rule_read.SessionRead.__init__

    def counting(self: rule_read.SessionRead, *args: Any, **kw: Any) -> None:
        made.append(self)
        built(self, *args, **kw)

    with scheduled(db, peek) as (_, s):
        world = lab(s)
        monkeypatch.setattr(rule_read.SessionRead, "__init__", counting)
        tree_reads: list[int] = []
        nodes = rule_read.SessionRead._load_nodes  # pyright: ignore[reportPrivateUsage]

        def loading(self: rule_read.SessionRead) -> Any:
            tree_reads.append(1)
            return nodes(self)

        monkeypatch.setattr(rule_read.SessionRead, "_load_nodes", loading)
        repeat(s, world.leave, at(9), at(10), world.ann, rule="FREQ=DAILY;COUNT=5")
    assert len(peek.seen) == 5
    assert len(made) == 1 and len(tree_reads) == 1


def test_a_check_built_without_a_view_gives_none() -> None:
    peek = Peek()
    spec = BookingSpec("b", "w", Blocks.SHARED, OnConflict.REJECT, at(9), at(10), ())
    check = BookingCheck(candidate=spec, stored=None, existing=(), capacities={}, now=at(0))
    assert check.read is None
    peek.check(RuleCheck(check, Nothing(), True, 0))
    assert peek.reads == [None]


def test_read_limit_exceeded_names_the_limit() -> None:
    assert ReadLimitExceeded(5).limit == 5

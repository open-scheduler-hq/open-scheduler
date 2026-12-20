"""Plugins guard the records they need (the `protect` hook): asked for every targeted write after the decision allowed
it, also inside `as_plugin()` and without hooks; it refuses by raising, and never allows anything."""

import logging
from collections.abc import Iterator

import pytest
from sqlalchemy.orm import Session

from open_scheduler.errors import Forbidden, SchedulerError
from open_scheduler.hooks import User, Write
from open_scheduler.permissions import decide
from open_scheduler.plugins import Action, Permission, hookimpl
from open_scheduler.schemas import ResourceTypeIn, ResourceTypeOut, ResourceTypePatch
from open_scheduler.service import Scheduler
from open_scheduler.storage import Database

from .targeted import Recording

OWNER, MIA = User(id="owner"), User(id="mia")


class Kept(SchedulerError):
    status = 409
    default_code = "guarded.kept"


class Guard:
    """Keeps the resource type whose external id is `guarded` from being deleted; `broken` makes the guard fail."""

    OPEN_SCHEDULER_NAME = "guard"
    OPEN_SCHEDULER_REQUIRES = ">=0"

    def __init__(self) -> None:
        self.broken = False

    @hookimpl
    def permissions(self) -> list[Permission]:
        return [Permission("guard.act")]

    @hookimpl
    def actions(self) -> list[Action]:
        return [Action("guard.act", lambda check: True)]

    @hookimpl
    def protect(self, action: str, write: Write, read: Session) -> None:
        if self.broken:
            raise RuntimeError("the guard broke")
        kept = getattr(write.record, "external_id", None) == "guarded"
        if action == "resource_type.write" and write.op == "delete" and kept:
            raise Kept("this type is kept")


GUARD = Guard()


@pytest.fixture(autouse=True)
def mend() -> Iterator[None]:
    yield
    GUARD.broken = False


def scheduler(db: Database, *, plugins: list[object] | None = None, hooks: bool = True) -> Scheduler:
    chosen: list[object] = [GUARD] if plugins is None else plugins
    owner_or_decide = Recording(lambda check: check.user.id == "owner" or decide(check))
    return Scheduler(db, owner_or_decide if hooks else None, plugins=chosen, load_entry_points=False)


def make(db: Database, external_id: str = "guarded") -> ResourceTypeOut:
    with scheduler(db).session("acme", OWNER) as s:
        return s.resource_types.create(ResourceTypeIn(name=f"T {external_id}", external_id=external_id))


def exists(db: Database, kind: ResourceTypeOut) -> bool:
    with scheduler(db).session("acme", OWNER) as s:
        return any(found.id == kind.id for found in s.resource_types.list().items)


def test_a_plugin_keeps_a_record(db: Database) -> None:
    kind = make(db)
    with scheduler(db).session("acme", OWNER) as s, pytest.raises(Kept):
        s.resource_types.delete(kind.id)
    assert exists(db, kind)


def test_a_member_still_gets_403(db: Database) -> None:
    kind = make(db)
    with scheduler(db).session("acme", MIA) as s, pytest.raises(Forbidden):
        s.resource_types.delete(kind.id)


def test_the_guard_sees_writes_as_the_plugin(db: Database) -> None:
    kind = make(db)
    with scheduler(db).session("acme", MIA, plugin="guard") as s, pytest.raises(Kept), s.write():
        s.authorize("guard.act")
        with s.as_plugin():
            s.resource_types.delete(kind.id)
    assert exists(db, kind)


def test_the_guard_sees_writes_without_hooks(db: Database) -> None:
    kind = make(db)
    with scheduler(db, hooks=False).session("acme", OWNER) as s, pytest.raises(Kept):
        s.resource_types.delete(kind.id)
    assert exists(db, kind)


def test_a_guard_that_breaks_refuses(db: Database, caplog: pytest.LogCaptureFixture) -> None:
    kind = make(db, "plain")
    GUARD.broken = True
    with (
        caplog.at_level(logging.ERROR),
        scheduler(db).session("acme", OWNER) as s,
        pytest.raises(SchedulerError) as raised,
    ):
        s.resource_types.delete(kind.id)
    assert raised.value.status == 500
    assert "protect() raised" in caplog.text
    assert exists(db, kind)


def test_other_writes_pass(db: Database) -> None:
    kind, other = make(db), make(db, "plain")
    with scheduler(db).session("acme", OWNER) as s:
        assert s.resource_types.update(kind.id, ResourceTypePatch(name="Renamed")).name == "Renamed"
        s.resource_types.delete(other.id)
    assert not exists(db, other)


def test_without_the_plugin_nothing_is_guarded(db: Database) -> None:
    kind = make(db)
    with scheduler(db, plugins=[]).session("acme", OWNER) as s:
        s.resource_types.delete(kind.id)
    assert not exists(db, kind)

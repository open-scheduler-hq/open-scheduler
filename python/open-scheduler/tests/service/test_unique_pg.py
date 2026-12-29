"""Unique values under writes at once, on PostgreSQL (M10 spec §3.4): two resources given one value at once leave
one, and a field made unique while a resource is written with a repeated value is refused.

On SQLite one write transaction runs at a time, and the paused writes below would wait for each other, so these run
on PostgreSQL only."""

import threading
from collections.abc import Callable
from typing import Any

import pytest

import open_scheduler.service.resources as resources_module
from open_scheduler.engine.fields import FieldDef
from open_scheduler.errors import Issue, ValidationFailed
from open_scheduler.hooks import User
from open_scheduler.schemas import ResourceIn, ResourcePatch, ResourceTypeIn, ResourceTypePatch
from open_scheduler.service import Scheduler
from open_scheduler.service.references import new_unique_issues, unique_issues
from open_scheduler.storage import Database

from .build import problems
from .test_prototypes_pg import Gated, in_thread

SETUP = User(id="setup")
EMAIL = FieldDef(key="email", label="E-mail", type="text")
UNIQUE = EMAIL.model_copy(update={"unique": True})


@pytest.fixture(autouse=True)
def _postgres_only(db: Database) -> None:
    if db.engine.dialect.name != "postgresql":
        pytest.skip("the race needs PostgreSQL's locks")


def paused_after_unique(monkeypatch: pytest.MonkeyPatch, thread: str) -> tuple[threading.Event, threading.Event]:
    """Each resource write in `thread` waits after its unique check until released."""
    reached, release = threading.Event(), threading.Event()

    def slowly(real: Callable[..., list[Issue]]) -> Callable[..., list[Issue]]:
        def slow(*args: Any, **kwargs: Any) -> list[Issue]:
            found = real(*args, **kwargs)
            if threading.current_thread().name == thread:
                reached.set()
                release.wait(20)
            return found

        return slow

    # what the resource writes call, by name in their module
    monkeypatch.setattr(resources_module, "unique_issues", slowly(unique_issues))
    monkeypatch.setattr(resources_module, "new_unique_issues", slowly(new_unique_issues))
    return reached, release


@pytest.mark.parametrize("together", [False, True], ids=["alone", "with others"])
def test_two_resources_given_one_value_at_once_leave_one(
    db: Database, monkeypatch: pytest.MonkeyPatch, together: bool
) -> None:
    scheduler = Scheduler(db, Gated(), load_entry_points=False)
    with scheduler.session("acme", SETUP) as s:
        member = s.resource_types.create(ResourceTypeIn(name="Member", field_defs=[UNIQUE]))
    reached, release = paused_after_unique(monkeypatch, "first")
    box: dict[str, Any] = {}

    def create(name: str, email: str) -> Any:
        with scheduler.session("acme", SETUP) as s:
            new = ResourceIn(resource_type_id=member.id, name=name, fields={"email": email})
            if together:
                other = {"fields": {"email": f"other-{email}"}}
                return s.resources.create_many([new.model_copy(update=other), new])
            return s.resources.create(new)

    first = in_thread("first", lambda: create("Ann", "a@example.org"), box)
    assert reached.wait(20)
    second = in_thread("second", lambda: create("Ann 2", "A@example.org"), box)
    second.join(2)
    assert second.is_alive()  # it waits for the first write's unique values
    release.set()
    first.join(30)
    second.join(30)
    assert not isinstance(box["first"], Exception), box
    refused = box["second"]
    assert isinstance(refused, ValidationFailed), box
    assert problems(refused) == [("field.not_unique", ("fields", "email"), {"key": "email"})]


def test_a_field_made_unique_while_a_repeat_is_written_is_refused(
    db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    scheduler = Scheduler(db, Gated(), load_entry_points=False)
    with scheduler.session("acme", SETUP) as s:
        member = s.resource_types.create(ResourceTypeIn(name="Member", field_defs=[EMAIL]))
        s.resources.create(ResourceIn(resource_type_id=member.id, name="Ann", fields={"email": "a@example.org"}))
        ben = s.resources.create(ResourceIn(resource_type_id=member.id, name="Ben", fields={"email": "b@example.org"}))
    reached, release = paused_after_unique(monkeypatch, "repeat")
    box: dict[str, Any] = {}

    def repeat() -> Any:
        with scheduler.session("acme", SETUP) as s:
            return s.resources.update(ben.id, ResourcePatch(fields={"email": "A@example.org"}))

    def make_unique() -> Any:
        with scheduler.session("acme", SETUP) as s:
            return s.resource_types.update(member.id, ResourceTypePatch(field_defs=[UNIQUE]))

    writing = in_thread("repeat", repeat, box)
    assert reached.wait(20)
    making = in_thread("unique", make_unique, box)
    making.join(2)
    assert making.is_alive()  # it waits for the resource's write
    release.set()
    writing.join(30)
    making.join(30)
    assert not isinstance(box["repeat"], Exception), box
    refused = box["unique"]
    assert isinstance(refused, ValidationFailed), box
    assert problems(refused) == [("field.not_unique", ("field_defs", 0, "unique"), {"key": "email"})]

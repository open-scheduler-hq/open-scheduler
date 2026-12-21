"""`Bookings.get_many`: many bookings in one read, each as `get` gives it, those the user may not see left out."""

import uuid
from typing import Any

import pytest
from sqlalchemy import event

from open_scheduler.engine.fields import FieldDef
from open_scheduler.errors import Forbidden
from open_scheduler.hooks import AuthCheck, User
from open_scheduler.schemas import BookingOut
from open_scheduler.service import Scheduler
from open_scheduler.service import bookings as module
from open_scheduler.storage import Database

from .build import at, book, booking_type, place, resource, workspace

HIDDEN = "Hidden"  # the workspace nobody but its admin may view


class Partly:
    """Everyone may do everything, except see private fields, view the workspace "Hidden" or see `hidden_type`'s
    bookings."""

    def __init__(self) -> None:
        self.hidden_type: uuid.UUID | None = None

    def get_current_user(self, request: Any) -> User | None:
        raise AssertionError("called without HTTP")

    def get_tenant_id(self, request: Any) -> str:
        raise AssertionError("called without HTTP")

    def authorize(self, check: AuthCheck) -> bool:
        if check.action == "booking.view_private":
            return False
        if check.action == "workspace.view" and getattr(check.target, "name", None) == HIDDEN:
            return False
        target = check.target
        return not (
            check.action == "booking.view"
            and isinstance(target, BookingOut)
            and target.booking_type_id == self.hidden_type
        )


def make(scheduler: Scheduler, tenant: str, count: int) -> tuple[list[uuid.UUID], uuid.UUID, uuid.UUID]:
    """`count` bookings in a workspace, one of a second type, one in the workspace "Hidden"."""
    with scheduler.session(tenant_id=tenant, user=User(id="admin")) as s:
        note = FieldDef.model_validate({"key": "note", "label": "Note", "type": "text", "private": True})
        lab, hidden = workspace(s, "Lab"), workspace(s, HIDDEN)
        kind, other = booking_type(s, lab, field_defs=[note]), booking_type(s, lab, "Other")
        elsewhere = booking_type(s, hidden)
        items = [resource(s, f"{tenant} {n}") for n in range(count + 2)]
        for item in items:
            place(s, lab, item)
            place(s, hidden, item)
        made = [book(s, kind, at(9), at(10), item, fields={"note": "secret"}).id for item in items[:count]]
        mark = book(s, other, at(9), at(10), items[count]).id
        away = book(s, elsewhere, at(11), at(12), items[count + 1]).id
        return [*made, mark], other.id, away


def test_they_are_as_get_gives_them_and_only_the_tenants_own(db: Database, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(module, "_BATCH", 2)  # several batches
    ours, other_type, away = make(Scheduler(db), "acme", 4)
    theirs, _, _ = make(Scheduler(db), "globex", 2)
    hooks = Partly()
    with Scheduler(db).session(tenant_id="acme", user=User(id="bob")) as s:
        everything = {id: s.bookings.get(id) for id in [*ours, away]}
        assert s.bookings.get_many([*ours, away, *theirs, *ours, uuid.uuid4()]) == everything
        assert {b.fields.get("note") for b in everything.values()} == {"secret", None}
    hooks.hidden_type = other_type
    with Scheduler(db, hooks=hooks).session(tenant_id="acme", user=User(id="bob")) as s:
        seen = {id: s.bookings.get(id) for id in ours[:-1]}
        for unseen in (ours[-1], away):
            with pytest.raises(Forbidden):
                s.bookings.get(unseen)
        assert s.bookings.get_many([*ours, away, *theirs]) == seen
        assert {b.fields.get("note") for b in seen.values()} == {None}
        assert s.bookings.get_many([]) == {}


def test_they_are_read_in_a_few_queries(db: Database) -> None:
    scheduler = Scheduler(db)
    few, _, _ = make(scheduler, "acme", 2)
    many, _, _ = make(scheduler, "beta", 12)

    def counted(tenant: str, ids: list[uuid.UUID]) -> int:
        count = 0

        def add(*_: object) -> None:
            nonlocal count
            count += 1

        with scheduler.session(tenant_id=tenant, user=User(id="bob")) as s:
            event.listen(db.engine, "before_cursor_execute", add)
            try:
                assert len(s.bookings.get_many(ids)) == len(ids)
            finally:
                event.remove(db.engine, "before_cursor_execute", add)
        return count

    assert counted("beta", many) == counted("acme", few)

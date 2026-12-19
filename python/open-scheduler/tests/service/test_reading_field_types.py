"""Plugin field types that read (M10 spec §3.4): a type that asks for it gets the write's session in its check, filtered
to the tenant and covering the plugin's own tables, on resource and booking writes alike."""

import uuid
from collections.abc import Mapping

import pytest
from sqlalchemy import select

from open_scheduler.engine.fields import FieldDef
from open_scheduler.errors import ValidationFailed
from open_scheduler.hooks import User
from open_scheduler.plugins import CustomFieldType, hookimpl
from open_scheduler.schemas import BookingPatch
from open_scheduler.service import Scheduler
from open_scheduler.storage import Database, OSSession

from ..plugins.notes import NOTES, Note
from .build import at, book, booking_type, place, problems, resource, resource_type, workspace

SETUP = User(id="setup")
PASS = FieldDef(key="pass_key", label="Pass", type="passes.key")


def check_pass(value: object, settings: object, read: OSSession) -> tuple[str, Mapping[str, object]] | None:  # pyright: ignore[reportUnusedParameter]
    """A pass is a note's text in the tenant (the notes plugin's own table)."""
    if read.scalar(select(Note.id).where(Note.text == value).limit(1)) is None:
        return ("passes.unknown", {})
    return None


class PassesPlugin:
    OPEN_SCHEDULER_NAME = "passes"
    OPEN_SCHEDULER_REQUIRES = ">=0.1.0.dev0,<0.2"

    @hookimpl
    def field_types(self) -> list[CustomFieldType]:
        return [CustomFieldType("passes.key", check_pass, reads=True)]


@pytest.fixture
def scheduler(db: Database) -> Scheduler:
    return Scheduler(db, plugins=[NOTES, PassesPlugin()], load_entry_points=False)


def noted(scheduler: Scheduler, tenant: str, text: str) -> uuid.UUID:
    """A booking in the tenant with a note `text`; the booking's id."""
    with scheduler.session(tenant, SETUP) as s:
        ws = workspace(s)
        room = resource(s, "Room")
        place(s, ws, room)
        booking = book(s, booking_type(s, ws), at(9), at(10), room)
        with s.write() as raw:
            raw.add(Note(booking_id=booking.id, author="setup", text=text))
        return booking.id


def refused(write: object) -> list[tuple[str, tuple[str | int, ...], dict[str, object]]]:
    assert callable(write)
    with pytest.raises(ValidationFailed) as error:
        write()
    return problems(error.value)


def test_a_resource_value_is_checked_against_the_tenants_own_rows(scheduler: Scheduler) -> None:
    noted(scheduler, "acme", "ACME-1")
    noted(scheduler, "globex", "GLOBEX-1")
    with scheduler.session("acme", SETUP) as s:
        member = resource_type(s, "Member", field_defs=[PASS])
        assert resource(s, "Ann", type_=member, fields={"pass_key": "ACME-1"}).fields == {"pass_key": "ACME-1"}
        unknown = ("passes.unknown", ("fields", "pass_key"), {})
        assert refused(lambda: resource(s, "Ben", type_=member, fields={"pass_key": "GLOBEX-1"})) == [unknown]


def test_a_booking_value_is_checked_the_same_way(scheduler: Scheduler) -> None:
    noted(scheduler, "acme", "ACME-1")
    noted(scheduler, "globex", "GLOBEX-1")
    with scheduler.session("acme", SETUP) as s:
        ws = workspace(s, "Other")
        room = resource(s, "Desk")
        place(s, ws, room)
        kind = booking_type(s, ws, name="Visit", field_defs=[PASS])
        booking = book(s, kind, at(11), at(12), room, fields={"pass_key": "ACME-1"})
        unknown = ("passes.unknown", ("fields", "pass_key"), {})
        assert refused(lambda: s.bookings.update(booking.id, BookingPatch(fields={"pass_key": "GLOBEX-1"}))) == [
            unknown
        ]

"""Plugin field types through the services (M4 spec §7): an active plugin's check decides its fields' values; a type
no active plugin has is refused in new definitions; without the plugin, its fields keep their definitions and their
values, read-only, and the other fields stay writable."""

from collections.abc import Generator
from contextlib import contextmanager
from dataclasses import dataclass

import pytest

from open_scheduler.engine.fields import FieldDef, validate_values
from open_scheduler.errors import ValidationFailed
from open_scheduler.hooks import User
from open_scheduler.schemas import (
    BookingIn,
    BookingPatch,
    BookingTypeOut,
    BookingTypePatch,
    ResourceOut,
    ResourcePatch,
    ResourceTypeOut,
    ResourceTypePatch,
    SeriesPatch,
    WorkspaceOut,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database

from ..plugins.kinds import KINDS
from .build import alloc, at, book, booking_type, issue_codes, place, problems, resource, resource_type, workspace
from .privacy_build import open_clinic
from .series_build import repeat
from .test_decide_flows import DecideHooks

SETUP = User(id="setup")
TICKET = FieldDef(key="ticket", label="Ticket", type="kinds.code")
NOTE = FieldDef(key="note", label="Note", type="text")
BAD = ("kinds.code.invalid", ("fields", "ticket"), {"pattern": "[A-Z]{2,5}-[0-9]+"})
UNAVAILABLE = ("field.type_unavailable", ("fields", "ticket"), {"type": "kinds.code"})
DAILY_3 = "FREQ=DAILY;COUNT=3"


@contextmanager
def session(db: Database, *plugins: object, user: str = "setup", hooks: object = None) -> Generator[SchedulerSession]:
    scheduler = Scheduler(db, hooks, plugins=list(plugins), load_entry_points=False)  # pyright: ignore[reportArgumentType]
    with scheduler.session("acme", User(id=user)) as s:
        yield s


@dataclass
class World:
    ws: WorkspaceOut
    room: ResourceOut
    kind: BookingTypeOut  # a required ticket and a note
    device: ResourceTypeOut  # a ticket and a note
    scope: ResourceOut  # a device with a ticket


def build(s: SchedulerSession) -> World:
    ws = workspace(s)
    room = resource(s, "Room")
    place(s, ws, room)
    kind = booking_type(s, ws, field_defs=[TICKET.model_copy(update={"required": True}), NOTE])
    device = resource_type(s, "Device", field_defs=[TICKET, NOTE])
    scope = resource(s, "Scope", type_=device, fields={"ticket": "LAB-3", "note": "old"})
    return World(ws, room, kind, device, scope)


def refused(write: object) -> list[tuple[str, tuple[str | int, ...], dict[str, object]]]:
    assert callable(write)
    with pytest.raises(ValidationFailed) as error:
        write()
    return problems(error.value)


def test_a_type_with_a_plugin_field_saves_good_values_and_refuses_bad_ones(db: Database) -> None:
    with session(db, KINDS) as s:
        w = build(s)
        made = book(s, w.kind, at(9), at(10), w.room, fields={"ticket": "OPS-12"})
        assert made.fields == {"ticket": "OPS-12"}
        for fields in ({"ticket": "12"}, {"ticket": 12}):
            assert refused(lambda: book(s, w.kind, at(11), at(12), w.room, fields=fields)) == [BAD]  # noqa: B023
            assert refused(lambda: s.bookings.update(made.id, BookingPatch(fields=fields))) == [BAD]  # noqa: B023
        assert refused(lambda: book(s, w.kind, at(11), at(12), w.room)) == [
            ("field.required", ("fields", "ticket"), {})
        ]
        assert w.scope.fields == {"ticket": "LAB-3", "note": "old"}
        assert refused(lambda: resource(s, "Other", type_=w.device, fields={"ticket": "lab-3"})) == [BAD]
        assert refused(lambda: s.resources.update(w.scope.id, ResourcePatch(fields={"ticket": "x"}))) == [BAD]
        assert s.resources.update(w.scope.id, ResourcePatch(fields={"ticket": "LAB-4"})).fields == {"ticket": "LAB-4"}


def test_a_plugin_learns_the_active_field_types_for_fields_of_its_own(db: Database) -> None:
    with session(db, KINDS) as s:
        assert "kinds.code" in s.field_types
        with pytest.raises(TypeError):  # they are the server's: a plugin can read them, and nothing else
            del s.field_types["kinds.code"]  # type: ignore[attr-defined]  # pyright: ignore[reportIndexIssue]
        assert [issue.code for issue in validate_values([TICKET], {"ticket": "12"}, s.field_types)] == [BAD[0]]
    with session(db) as s:
        assert "kinds.code" not in s.field_types


def test_an_unknown_field_type_is_refused(db: Database) -> None:
    unknown = [("field.unknown_type", ("field_defs", 0, "type"), {"type": "kinds.code"})]
    with session(db) as s:
        ws = workspace(s)
        assert refused(lambda: booking_type(s, ws, field_defs=[TICKET])) == unknown
        assert refused(lambda: resource_type(s, field_defs=[TICKET])) == unknown
        kind = booking_type(s, ws, field_defs=[NOTE])
        device = resource_type(s, field_defs=[NOTE])
        assert refused(lambda: s.booking_types.update(kind.id, BookingTypePatch(field_defs=[TICKET]))) == unknown
        assert refused(lambda: s.resource_types.update(device.id, ResourceTypePatch(field_defs=[TICKET]))) == unknown


def test_series_and_dry_runs_check_plugin_fields(db: Database) -> None:
    with session(db, KINDS) as s:
        w = build(s)
        assert refused(lambda: repeat(s, w.kind, at(9), at(10), w.room, rule=DAILY_3, fields={"ticket": "12"})) == [
            BAD
        ]  # once, not for each occurrence
        draft = BookingIn(
            booking_type_id=w.kind.id, start=at(9), end=at(10), resources=[alloc(w.room)], fields={"ticket": "12"}
        )
        assert refused(lambda: s.bookings.create(draft, dry_run=True)) == [BAD]
        series = repeat(s, w.kind, at(9), at(10), w.room, rule=DAILY_3, fields={"ticket": "OPS-1"})
        assert [b.fields for b in series.bookings] == [{"ticket": "OPS-1"}] * 3  # nothing was saved before
        assert refused(lambda: s.series.update(series.id, SeriesPatch(fields={"ticket": "1"}))) == [BAD]
        assert refused(lambda: s.series.update(series.id, SeriesPatch(fields={"ticket": "1"}, rule=DAILY_3))) == [BAD]


def test_without_the_plugin_its_fields_read_and_keep_their_values(db: Database) -> None:
    with session(db, KINDS) as s:
        w = build(s)
        made = book(s, w.kind, at(9), at(10), w.room, fields={"ticket": "OPS-12", "note": "a"})
        series = repeat(s, w.kind, at(11), at(12), w.room, rule=DAILY_3, fields={"ticket": "OPS-13"})
    with session(db) as s:
        assert [d.key for d in s.booking_types.get(w.kind.id).field_defs] == ["ticket", "note"]
        assert s.bookings.get(made.id).fields == {"ticket": "OPS-12", "note": "a"}
        assert s.bookings.update(made.id, BookingPatch(description="x")).fields == {"ticket": "OPS-12", "note": "a"}
        assert s.bookings.update(made.id, BookingPatch(fields={"note": "b"})).fields == {
            "ticket": "OPS-12",
            "note": "b",
        }
        unchanged = BookingPatch(fields={"ticket": "OPS-12", "note": "c"})
        assert s.bookings.update(made.id, unchanged).fields == {"ticket": "OPS-12", "note": "c"}
        assert refused(lambda: s.bookings.update(made.id, BookingPatch(fields={"ticket": "OPS-99", "note": 5}))) == [
            UNAVAILABLE,
            ("field.invalid_type", ("fields", "note"), {"expected": "text"}),
        ]  # all at once
        assert book(s, w.kind, at(13), at(14), w.room, fields={"note": "new"}).fields == {"note": "new"}  # not required
        assert refused(lambda: book(s, w.kind, at(15), at(16), w.room, fields={"ticket": "OPS-1"})) == [UNAVAILABLE]
        retemplated = s.series.update(series.id, SeriesPatch(fields={"note": "s"}))
        assert retemplated.fields == {"ticket": "OPS-13", "note": "s"}
        assert [b.fields for b in retemplated.bookings] == [{"ticket": "OPS-13", "note": "s"}] * 3
        rescheduled = s.series.update(series.id, SeriesPatch(fields={"note": "r"}, rule=DAILY_3))
        assert rescheduled.fields == {"ticket": "OPS-13", "note": "r"}
        assert refused(lambda: s.series.update(series.id, SeriesPatch(fields={"ticket": "OPS-14"}))) == [UNAVAILABLE]
        assert s.resources.get(w.scope.id).fields == {"ticket": "LAB-3", "note": "old"}
        assert s.resources.update(w.scope.id, ResourcePatch(fields={"note": "n"})).fields == {
            "ticket": "LAB-3",
            "note": "n",
        }
        assert refused(lambda: s.resources.update(w.scope.id, ResourcePatch(fields={"ticket": "LAB-4"}))) == [
            UNAVAILABLE
        ]
        assert resource(s, "New", type_=w.device, fields={"note": "x"}).fields == {"note": "x"}


def test_an_admin_edits_a_type_whose_plugin_is_gone(db: Database) -> None:
    with session(db, KINDS) as s:
        w = build(s)
    unknown = [("field.unknown_type", ("field_defs", 0, "type"), {"type": "kinds.code"})]
    room_no = FieldDef(key="room_no", label="Room", type="text")
    with session(db) as s:
        stored = s.booking_types.get(w.kind.id).field_defs
        added = s.booking_types.update(w.kind.id, BookingTypePatch(field_defs=[*stored, room_no]))
        assert [d.key for d in added.field_defs] == ["ticket", "note", "room_no"]
        relabelled = [stored[0].model_copy(update={"label": "Issue"}), *stored[1:]]
        assert refused(lambda: s.booking_types.update(w.kind.id, BookingTypePatch(field_defs=relabelled))) == unknown
        dropped = s.booking_types.update(w.kind.id, BookingTypePatch(field_defs=stored[1:]))
        assert [d.key for d in dropped.field_defs] == ["note"]
        stored = s.resource_types.get(w.device.id).field_defs
        added_too = s.resource_types.update(w.device.id, ResourceTypePatch(field_defs=[*stored, room_no]))
        assert [d.key for d in added_too.field_defs] == ["ticket", "note", "room_no"]
        relabelled = [stored[0].model_copy(update={"label": "Issue"}), *stored[1:]]
        assert (
            refused(lambda: s.resource_types.update(w.device.id, ResourceTypePatch(field_defs=relabelled))) == unknown
        )


def test_a_private_plugin_field_follows_the_private_rules(db: Database) -> None:
    """Paula, a planner, may change Chris's booking but not see its private ticket: it's left out of what she reads,
    sending it is `field.private` (whatever its value), and leaving it out keeps it, with the plugin or without."""
    with session(db, KINDS) as setup:
        clinic = open_clinic(setup)
        kind = booking_type(
            setup, clinic.ws, "Ticketed", field_defs=[TICKET.model_copy(update={"private": True}), NOTE]
        )
        made = book(setup, kind, at(9), at(10), clinic.chris, fields={"ticket": "OPS-1", "note": "n"})
    with session(db, KINDS, user="paula", hooks=DecideHooks()) as paula:
        assert paula.bookings.get(made.id).fields == {"note": "n"}
        for ticket in ("OPS-2", "bad", None):
            write = lambda: paula.bookings.update(made.id, BookingPatch(fields={"ticket": ticket}))  # noqa: B023, E731
            assert [code for code, *_ in refused(write)] == ["field.private"]
        assert paula.bookings.update(made.id, BookingPatch(fields={"note": "m"})).fields == {"note": "m"}
    with session(db, user="paula", hooks=DecideHooks()) as paula:
        assert paula.bookings.update(made.id, BookingPatch(fields={"note": "o"})).fields == {"note": "o"}
        write = lambda: paula.bookings.update(made.id, BookingPatch(fields={"ticket": "OPS-1"}))  # noqa: E731
        assert issue_codes(refused_error(write)) == [("field.private", ("fields", "ticket"))]
    with session(db) as setup:
        assert setup.bookings.get(made.id).fields == {"ticket": "OPS-1", "note": "o"}


def refused_error(write: object) -> ValidationFailed:
    assert callable(write)
    with pytest.raises(ValidationFailed) as error:
        write()
    return error.value


def test_an_occurrence_changed_on_its_own_keeps_its_value_when_the_series_changes(db: Database) -> None:
    """Sending the series' unavailable value back is no change, even for an occurrence that has another value of its
    own: it keeps that. Sending a value the series doesn't have is `field.type_unavailable`, once."""
    with session(db, KINDS) as s:
        w = build(s)
        series = repeat(s, w.kind, at(11), at(12), w.room, rule=DAILY_3, fields={"ticket": "OPS-13"})
        s.bookings.update(series.bookings[1].id, BookingPatch(fields={"ticket": "OPS-99"}))
    with session(db) as s:
        changed = s.series.update(series.id, SeriesPatch(fields={"ticket": "OPS-13", "note": "s"}))
        assert [b.fields for b in changed.bookings] == [
            {"ticket": "OPS-13", "note": "s"},
            {"ticket": "OPS-99", "note": "s"},
            {"ticket": "OPS-13", "note": "s"},
        ]
        assert refused(lambda: s.series.update(series.id, SeriesPatch(fields={"ticket": "OPS-99"}))) == [UNAVAILABLE]

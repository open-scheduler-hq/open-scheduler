"""Booking types (spec §2.2)."""

from decimal import Decimal

import pytest

from open_scheduler.engine import Blocks, OnConflict
from open_scheduler.engine.fields import FieldDef, FieldType
from open_scheduler.errors import InUse, NotFound, ValidationFailed
from open_scheduler.ids import uuid7
from open_scheduler.schemas import BookingTypeIn, BookingTypePatch
from open_scheduler.service import SchedulerSession

from .build import at, book, booking_type, issue_codes, place, resource, workspace


def test_crud(s: SchedulerSession) -> None:
    ws = workspace(s)
    created = s.booking_types.create(
        BookingTypeIn(
            workspace_id=ws.id,
            name="Allocation",
            color="#ff8800",
            blocks=Blocks.SHARED,
            on_conflict=OnConflict.WARN,
            default_amount=Decimal(50),
        )
    )
    assert s.booking_types.get(created.id) == created
    assert (created.default_amount, created.blocks, created.on_conflict) == (Decimal(50), "shared", "warn")
    updated = s.booking_types.update(created.id, BookingTypePatch(default_amount=None, blocks=Blocks.EVERYWHERE))
    assert (updated.default_amount, updated.blocks, updated.color) == (None, "everywhere", "#ff8800")
    s.booking_types.delete(created.id)
    with pytest.raises(NotFound):
        s.booking_types.get(created.id)


def test_list_is_per_workspace(s: SchedulerSession) -> None:
    ws = workspace(s)
    other = workspace(s, "Other")
    mine = booking_type(s, ws)
    booking_type(s, other)
    assert [t.id for t in s.booking_types.list(ws.id).items] == [mine.id]
    with pytest.raises(NotFound):
        s.booking_types.list(uuid7())


def test_workspace_must_exist(s: SchedulerSession) -> None:
    with pytest.raises(ValidationFailed) as error:
        s.booking_types.create(BookingTypeIn(workspace_id=uuid7(), name="Booking"))
    assert issue_codes(error.value) == [("reference.not_found", ("workspace_id",))]


def test_field_defs_are_checked(s: SchedulerSession) -> None:
    ws = workspace(s)
    select_without_options = FieldDef(key="kind", label="Kind", type=FieldType.SELECT)
    with pytest.raises(ValidationFailed) as error:
        s.booking_types.create(BookingTypeIn(workspace_id=ws.id, name="B", field_defs=[select_without_options]))
    assert issue_codes(error.value) == [("value.invalid", ("field_defs", 0, "options"))]


def test_in_use(s: SchedulerSession) -> None:
    ws = workspace(s)
    scope = resource(s, "Microscope")
    place(s, ws, scope)
    type_ = booking_type(s, ws)
    booking = book(s, type_, at(9), at(10), scope)
    with pytest.raises(InUse) as error:
        s.booking_types.delete(type_.id)
    assert error.value.code == "booking_type.in_use"
    s.bookings.delete(booking.id)
    s.booking_types.delete(type_.id)

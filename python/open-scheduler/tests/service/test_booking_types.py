"""Booking types (spec §2.2)."""

from decimal import Decimal

import pytest
from pydantic import ValidationError as PydanticError

from open_scheduler.engine import Blocks, OnConflict
from open_scheduler.engine.fields import FieldDef, FieldType
from open_scheduler.errors import InUse, NotFound, ValidationFailed
from open_scheduler.ids import uuid7
from open_scheduler.schemas import (
    BookingTypeIn,
    BookingTypePatch,
    DurationRuleIn,
    NoticeRuleIn,
    OverlapRuleIn,
    WorkingTimeRuleIn,
)
from open_scheduler.service import SchedulerSession

from .build import at, book, booking_type, issue_codes, place, problems, resource, workspace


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


# --- granularity and rules (M2 spec §4.1, §4.2) -------------------------------------------------------------------


def test_granularity_step_and_rules_round_trip(s: SchedulerSession) -> None:
    ws = workspace(s)
    vacation = booking_type(s, ws, "Vacation")
    assert (vacation.granularity, vacation.minute_step, vacation.rules) == ("any", 1, [])
    rules = [
        DurationRuleIn(kind="duration", min="PT30M", max="PT8H"),
        NoticeRuleIn(kind="notice", max="P90D", on_violation="warn"),
        WorkingTimeRuleIn(kind="working_time", scope="endpoints"),
        OverlapRuleIn(kind="overlap", booking_type_ids=[vacation.id]),
        DurationRuleIn(kind="duration", max="PT4H", on_violation="warn"),  # a kind may appear more than once
    ]
    device = booking_type(s, ws, "Device", granularity="minute", minute_step=30, rules=rules)
    assert (device.granularity, device.minute_step, device.rules) == ("minute", 30, rules)
    assert s.booking_types.get(device.id) == device
    changed = s.booking_types.update(device.id, BookingTypePatch(granularity="half_day", rules=[]))
    assert (changed.granularity, changed.minute_step, changed.rules) == ("half_day", 30, [])
    itself = s.booking_types.update(
        vacation.id, BookingTypePatch(rules=[OverlapRuleIn(kind="overlap", booking_type_ids=[vacation.id])])
    )
    assert itself.rules == [OverlapRuleIn(kind="overlap", booking_type_ids=[vacation.id])]


def test_steps_divide_a_day_and_rules_are_complete(s: SchedulerSession) -> None:
    ws, other = workspace(s), workspace(s, "Other")
    mine, theirs = booking_type(s, ws), booking_type(s, other)
    missing = uuid7()
    with pytest.raises(ValidationFailed) as error:
        booking_type(
            s,
            ws,
            "x",
            minute_step=50,
            rules=[
                DurationRuleIn(kind="duration"),
                NoticeRuleIn(kind="notice", min="P2D", max="P1D"),
                DurationRuleIn(kind="duration", min="P1M", max="P30D"),  # from 2001-01-01 a month is 31 days
                OverlapRuleIn(kind="overlap", booking_type_ids=[mine.id, theirs.id, missing]),
                NoticeRuleIn(kind="notice", min="P1D", max="PT24H"),  # equal is fine
            ],
        )
    assert problems(error.value) == [
        ("value.invalid", ("minute_step",), {"reason": "not_a_divisor"}),
        ("value.invalid", ("rules", 0), {"reason": "min_or_max_required"}),
        ("value.invalid", ("rules", 1, "max"), {"reason": "shorter_than_min"}),
        ("value.invalid", ("rules", 2, "max"), {"reason": "shorter_than_min"}),
        ("reference.not_found", ("rules", 3, "booking_type_ids", 1), {"id": str(theirs.id)}),
        ("reference.not_found", ("rules", 3, "booking_type_ids", 2), {"id": str(missing)}),
    ]
    for patch, path in (
        (BookingTypePatch(minute_step=7), ("minute_step",)),
        (BookingTypePatch(rules=[NoticeRuleIn(kind="notice")]), ("rules", 0)),
        (
            BookingTypePatch(rules=[OverlapRuleIn(kind="overlap", booking_type_ids=[theirs.id])]),
            ("rules", 0, "booking_type_ids", 0),
        ),
    ):
        with pytest.raises(ValidationFailed) as error:
            s.booking_types.update(mine.id, patch)
        assert [where for _, where in issue_codes(error.value)] == [path]
    assert s.booking_types.update(mine.id, BookingTypePatch(minute_step=45)).minute_step == 45


def test_rule_lists_and_steps_have_limits() -> None:
    workspace_id = uuid7()
    with pytest.raises(PydanticError):
        BookingTypeIn(workspace_id=workspace_id, name="x", rules=[WorkingTimeRuleIn(kind="working_time")] * 21)
    for step in (0, 1441):
        with pytest.raises(PydanticError):
            BookingTypeIn(workspace_id=workspace_id, name="x", minute_step=step)
    with pytest.raises(PydanticError):
        BookingTypeIn.model_validate({"workspace_id": workspace_id, "name": "x", "rules": [{"kind": "lunar"}]})
    for field in ("granularity", "minute_step", "rules"):
        with pytest.raises(PydanticError):
            BookingTypePatch.model_validate({field: None})

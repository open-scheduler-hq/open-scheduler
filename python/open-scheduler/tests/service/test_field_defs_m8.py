"""Where `principals` fields may be, and changes of a field's shape under stored values (M8 spec §2.1, §2.2)."""

from collections.abc import Callable
from typing import Any

import pytest

from open_scheduler.engine.fields import FieldDef, FieldOption, FieldType
from open_scheduler.errors import ValidationFailed
from open_scheduler.schemas import BookingPatch, BookingTypeIn, BookingTypePatch, ResourcePatch, ResourceTypePatch
from open_scheduler.service import SchedulerSession

from .build import at, book, booking_type, place, problems, resource, resource_type, workspace

OPTIONS = [FieldOption(value=v, label=v.title()) for v in ("python", "go")]


def text(key: str = "skills") -> FieldDef:
    return FieldDef(key=key, label=key.title(), type=FieldType.TEXT)


def choice(key: str = "skills", *, multiple: bool = False) -> FieldDef:
    return FieldDef(key=key, label=key.title(), type=FieldType.SELECT, options=OPTIONS, multiple=multiple)


def people(key: str = "skills") -> FieldDef:
    return FieldDef(key=key, label=key.title(), type=FieldType.PRINCIPALS)


def test_principals_refused_on_a_new_booking_type(s: SchedulerSession) -> None:
    ws = workspace(s)
    with pytest.raises(ValidationFailed) as error:
        s.booking_types.create(BookingTypeIn(workspace_id=ws.id, name="Leave", field_defs=[text("a"), people("who")]))
    assert problems(error.value) == [("field.type_not_allowed", ("field_defs", 1, "type"), {"key": "who"})]


def test_principals_refused_when_a_booking_type_changes(s: SchedulerSession) -> None:
    kind = booking_type(s, workspace(s), "Leave")
    with pytest.raises(ValidationFailed) as error:
        s.booking_types.update(kind.id, BookingTypePatch(field_defs=[people("who")]))
    assert problems(error.value) == [("field.type_not_allowed", ("field_defs", 0, "type"), {"key": "who"})]


def test_principals_allowed_on_a_resource_type(s: SchedulerSession) -> None:
    kind = resource_type(s, "Microscope", field_defs=[people("qualified")])
    assert kind.field_defs[0].type == "principals"


# --- shape changes ------------------------------------------------------------------------------------------------

Steps = list[list[FieldDef]]  # the PATCHes after the first definition, the last one refused

SHAPE_CHANGES: dict[str, tuple[FieldDef, Steps, str, str]] = {
    # name: (first definition and its stored value's field, the patches, refused path's last part, value stored)
    "multiple on": (choice(), [[choice(multiple=True)]], "multiple", "python"),
    "multiple off": (choice(multiple=True), [[choice()]], "multiple", "list"),
    "text to principals": (text(), [[people()]], "type", "python"),
    "removed and re-added in one write": (choice(), [[text("other"), choice(multiple=True)]], "multiple", "python"),
    "re-added later": (choice(), [[text("other")], [text("other"), choice(multiple=True)]], "multiple", "python"),
}


def _value(stored: str) -> object:
    return ["python"] if stored == "list" else "python"


def _resource_holding(s: SchedulerSession, first: FieldDef, stored: str) -> Callable[[list[FieldDef]], Any]:
    kind = resource_type(s, "Person", field_defs=[first])
    resource(s, "Ann", type_=kind, fields={"skills": _value(stored)})
    return lambda defs: s.resource_types.update(kind.id, ResourceTypePatch(field_defs=defs))


def _booking_holding(s: SchedulerSession, first: FieldDef, stored: str) -> Callable[[list[FieldDef]], Any]:
    ws = workspace(s)
    kind = booking_type(s, ws, "Training", field_defs=[first])
    room = resource(s, "Room")
    place(s, ws, room)
    book(s, kind, at(9), at(10), room, fields={"skills": _value(stored)})
    return lambda defs: s.booking_types.update(kind.id, BookingTypePatch(field_defs=defs))


HOLDERS = {"resource type": _resource_holding, "booking type": _booking_holding}


@pytest.mark.parametrize("holder", HOLDERS)
@pytest.mark.parametrize("change", SHAPE_CHANGES)
def test_shape_change_refused_with_stored_values(s: SchedulerSession, holder: str, change: str) -> None:
    first, steps, part, stored = SHAPE_CHANGES[change]
    if holder == "booking type" and any(d.type == FieldType.PRINCIPALS for step in steps for d in step):
        pytest.skip("booking types refuse principals before any shape check")
    patch = HOLDERS[holder](s, first, stored)
    for step in steps[:-1]:
        patch(step)
    last = steps[-1]
    index = next(i for i, d in enumerate(last) if d.key == "skills")
    with pytest.raises(ValidationFailed) as error:
        patch(last)
    assert problems(error.value) == [("field.shape_change", ("field_defs", index, part), {"key": "skills"})]


@pytest.mark.parametrize("change", ["multiple on", "text to principals"])
def test_shape_change_allowed_without_stored_values(s: SchedulerSession, change: str) -> None:
    first, steps, _, _ = SHAPE_CHANGES[change]
    kind = resource_type(s, "Person", field_defs=[first])
    resource(s, "Ann", type_=kind)
    out = s.resource_types.update(kind.id, ResourceTypePatch(field_defs=steps[-1]))
    assert out.field_defs[0].key == "skills"


def test_shape_change_allowed_once_the_only_value_is_cleared(s: SchedulerSession) -> None:
    kind = resource_type(s, "Person", field_defs=[choice()])
    ann = resource(s, "Ann", type_=kind, fields={"skills": "go"})
    s.resources.update(ann.id, ResourcePatch(fields={"skills": None}))
    out = s.resource_types.update(kind.id, ResourceTypePatch(field_defs=[choice(multiple=True)]))
    assert out.field_defs[0].multiple


def test_shape_change_allowed_once_a_bookings_value_is_cleared(s: SchedulerSession) -> None:
    ws = workspace(s)
    kind = booking_type(s, ws, "Training", field_defs=[choice()])
    room = resource(s, "Room")
    place(s, ws, room)
    booking = book(s, kind, at(9), at(10), room, fields={"skills": "go"})
    s.bookings.update(booking.id, BookingPatch(fields={"skills": None}))
    out = s.booking_types.update(kind.id, BookingTypePatch(field_defs=[choice(multiple=True)]))
    assert out.field_defs[0].multiple


def test_other_type_changes_stay_allowed_with_values(s: SchedulerSession) -> None:
    kind = resource_type(s, "Person", field_defs=[text()])
    resource(s, "Ann", type_=kind, fields={"skills": "python"})
    number = FieldDef(key="skills", label="Skills", type=FieldType.NUMBER)
    out = s.resource_types.update(kind.id, ResourceTypePatch(field_defs=[number]))
    assert out.field_defs[0].type == "number"


def test_other_types_values_dont_count(s: SchedulerSession) -> None:
    kind = resource_type(s, "Person", field_defs=[choice()])
    other = resource_type(s, "Device", field_defs=[choice()])
    resource(s, "Scope", type_=other, fields={"skills": "go"})
    resource(s, "Ann", type_=kind)
    out = s.resource_types.update(kind.id, ResourceTypePatch(field_defs=[choice(multiple=True)]))
    assert out.field_defs[0].multiple

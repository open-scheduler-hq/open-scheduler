"""A booking type's `tentative`, `category` and `archived` (M8 spec §7; part F plan decisions 1, 8, 8a)."""

import pytest
from pydantic import ValidationError as PydanticError

from open_scheduler.schemas import BookingTypeIn, BookingTypePatch
from open_scheduler.service import SchedulerSession
from open_scheduler.templates import TEXT_KEYS

from .build import booking_type, workspace


def test_a_new_type_is_firm_open_and_without_category(s: SchedulerSession) -> None:
    made = booking_type(s, workspace(s))
    assert (made.tentative, made.category, made.archived) == (False, None, False)


def test_the_fields_are_set_and_patched(s: SchedulerSession) -> None:
    made = booking_type(s, workspace(s), "Apollo", tentative=True, category="  Acme GmbH ", archived=False)
    assert (made.tentative, made.category) == (True, "Acme GmbH")
    patched = s.booking_types.update(made.id, BookingTypePatch(archived=True, tentative=False))
    assert (patched.tentative, patched.category, patched.archived) == (False, "Acme GmbH", True)
    cleared = s.booking_types.update(made.id, BookingTypePatch(category=None))
    assert cleared.category is None and cleared.archived
    assert s.booking_types.get(made.id) == cleared


@pytest.mark.parametrize("blank", ["", "   "])
def test_a_blank_category_is_none(s: SchedulerSession, blank: str) -> None:
    made = booking_type(s, workspace(s), category=blank)
    assert made.category is None
    assert s.booking_types.update(made.id, BookingTypePatch(category=blank)).category is None


def test_a_category_is_at_most_100_characters() -> None:
    ws = "018f0000-0000-7000-8000-000000000000"
    assert BookingTypeIn.model_validate({"workspace_id": ws, "name": "x", "category": "c" * 100}).category == "c" * 100
    with pytest.raises(PydanticError):
        BookingTypeIn.model_validate({"workspace_id": ws, "name": "x", "category": "c" * 101})


@pytest.mark.parametrize("name", ["tentative", "archived"])
def test_flags_refuse_null_in_a_patch(name: str) -> None:
    with pytest.raises(PydanticError):
        BookingTypePatch.model_validate({name: None})


def test_a_category_is_translatable_in_templates() -> None:
    assert "category" in TEXT_KEYS

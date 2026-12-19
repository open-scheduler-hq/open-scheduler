"""The template format's items as the API's input models (M4 spec §13.1): each section's
model, and the keys a template names otherwise than its model (`RENAMES`). Applying a template validates each item
against these, and anything describing the format (such as the AI plugin's guide) reads them, so both agree."""

from collections.abc import Mapping
from typing import Final

from pydantic import BaseModel, ConfigDict

from ..schemas import (
    BlockedPeriodIn,
    BookingIn,
    BookingTypeIn,
    CalendarIn,
    NodeIn,
    PresetName,
    Principal,
    QuotaAllowanceIn,
    QuotaIn,
    ResourceIn,
    ResourceTypeIn,
    WorkspaceIn,
)

__all__ = ["IN_WORKSPACE", "RENAMES", "AssignmentItem", "section_models"]

RENAMES: Final[Mapping[str, Mapping[str, str]]] = {
    "calendars": {"parent": "parent_id"},
    "resource_types": {"calendar": "calendar_id"},
    "resources": {"type": "resource_type_id", "calendar": "calendar_id"},
    "tree": {"resource": "resource_id"},
    "booking_types": {"resource_types": "resource_type_ids"},
    "quotas": {"booking_types": "booking_type_ids"},
    "blocked_periods": {"booking_types": "booking_type_ids", "nodes": "node_ids"},
    "bookings": {"type": "booking_type_id"},
}
"""Template keys where the API takes ids, by section: the item's key → the input model's (spec §13.1)."""

IN_WORKSPACE: Final = frozenset({"booking_types", "quotas", "blocked_periods"})
"""Sections whose input models take the workspace's id, which applying adds."""


class AssignmentItem(BaseModel):
    """An item of `assignments`: a preset role, in the new workspace, for a principal (spec §13.1)."""

    model_config = ConfigDict(extra="forbid")

    preset: PresetName
    principal: Principal


_MODELS: Final[Mapping[str, type[BaseModel]]] = {
    "workspace": WorkspaceIn,
    "calendars": CalendarIn,
    "resource_types": ResourceTypeIn,
    "resources": ResourceIn,
    "tree": NodeIn,
    "booking_types": BookingTypeIn,
    "quotas": QuotaIn,
    "allowances": QuotaAllowanceIn,
    "blocked_periods": BlockedPeriodIn,
    "assignments": AssignmentItem,
    "bookings": BookingIn,
}


def section_models() -> Mapping[str, type[BaseModel]]:
    """Each section's input model, by the section's name; `workspace` for the document's workspace and `allowances` for
    a quota's `allowances` items."""
    return _MODELS

"""Input and output models: the same shapes for the service and the REST API (spec §5).

Inputs forbid unknown properties. Patch models change only the properties they set (`model_fields_set`). Times must
carry an offset and come back in UTC; decimals have at most 4 decimal places and serialize as JSON numbers. Inputs
refuse what a database can't store, so both behave alike: NUL characters (PostgreSQL text can't hold them) and NaN or
Infinity (JSON has no such numbers, though Python's parser reads them).
"""

import json
import math
import re
import uuid
from datetime import UTC, datetime
from decimal import Decimal
from typing import Annotated, Any, Generic, TypeVar, cast

from pydantic import (
    AfterValidator,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    PlainSerializer,
    WithJsonSchema,
    field_validator,
)
from pydantic_core import PydanticCustomError

from .engine.fields import FieldDef
from .engine.types import Blocks, OnConflict

__all__ = [
    "MAX_METADATA_BYTES",
    "AllocationIn",
    "AllocationOut",
    "BookingDraft",
    "BookingIn",
    "BookingOut",
    "BookingPatch",
    "BookingTypeIn",
    "BookingTypeOut",
    "BookingTypePatch",
    "BookingWrite",
    "BusyBlock",
    "NodeIn",
    "NodeOut",
    "NodePatch",
    "Page",
    "ResourceIn",
    "ResourceOut",
    "ResourcePatch",
    "ResourceTypeIn",
    "ResourceTypeOut",
    "ResourceTypePatch",
    "TimelineOut",
    "UtcDateTime",
    "WarningOut",
    "WorkspaceIn",
    "WorkspaceOut",
    "WorkspacePatch",
    "to_json_value",
]

MAX_METADATA_BYTES = 16 * 1024


_NUMERIC = re.compile(r"^\s*[-+]?\d+(\.\d*)?\s*$")


def _timestamp_text(value: Any) -> Any:
    """Timestamps are RFC 3339 strings (or datetimes in Python): no Unix numbers, not even as strings."""
    if isinstance(value, datetime):
        return value
    if isinstance(value, str) and not _NUMERIC.match(value):
        return value
    raise PydanticCustomError("value.invalid", "a timestamp must be an RFC 3339 string such as 2026-12-14T09:00:00Z")


def _to_utc(value: datetime) -> datetime:
    if value.tzinfo is None or value.utcoffset() is None:
        raise PydanticCustomError("time.missing_offset", "the timestamp has no offset (e.g. Z or +01:00)")
    try:
        return value.astimezone(UTC)
    except OverflowError as error:  # e.g. 0001-01-01T00:00:00+01:00
        raise PydanticCustomError(
            "value.invalid", "the timestamp is outside the years 1 to 9999 in UTC", {"reason": "out_of_range"}
        ) from error


def _json_number(value: Decimal) -> int | float:
    """Exact for our range (≤ 12 significant digits): the shortest float repr reproduces the decimal."""
    return int(value) if value == value.to_integral_value() else float(value)


def _metadata_size(value: dict[str, Any]) -> dict[str, Any]:
    try:
        size = len(json.dumps(value, separators=(",", ":"), ensure_ascii=False).encode())
    except (TypeError, ValueError) as error:
        raise PydanticCustomError("value.invalid", "metadata must be JSON") from error
    if size > MAX_METADATA_BYTES:
        raise PydanticCustomError(
            "value.invalid", "metadata is larger than {max_bytes} bytes", {"max_bytes": MAX_METADATA_BYTES}
        )
    return value


# Lax parsing, because FastAPI validates request bodies in Python mode (a strict datetime refuses strings there).
UtcDateTime = Annotated[datetime, BeforeValidator(_timestamp_text), AfterValidator(_to_utc)]
Number = Annotated[Decimal, PlainSerializer(_json_number, return_type=int | float, when_used="json")]


def _number_only(value: Any) -> Any:
    """Decimals travel as JSON numbers, never strings (spec §5.1); `true` isn't 1 either."""
    if isinstance(value, str | bool):
        raise PydanticCustomError("value.invalid", "a number is expected, not {kind}", {"kind": type(value).__name__})
    return value


Amount = Annotated[
    Decimal,
    BeforeValidator(_number_only),
    Field(gt=0, max_digits=12, decimal_places=4),
    PlainSerializer(_json_number, when_used="json"),
    WithJsonSchema({"type": "number", "exclusiveMinimum": 0, "maximum": 99999999.9999}, mode="validation"),
]
Name = Annotated[str, Field(min_length=1, max_length=200)]
Description = Annotated[str, Field(max_length=10_000)]
ExternalId = Annotated[str, Field(min_length=1, max_length=255)]
Metadata = Annotated[dict[str, Any], AfterValidator(_metadata_size)]
Fields = dict[str, Any]
Color = Annotated[str, Field(pattern=r"^#[0-9a-fA-F]{6}$")]
CapacityUnit = Annotated[str, Field(min_length=1, max_length=20)]

T = TypeVar("T")


def to_json_value(value: Any) -> Any:
    """Make problem/warning params JSON-ready: UTC `Z` timestamps, decimals as numbers, ids as strings."""
    if isinstance(value, datetime):
        return value.astimezone(UTC).isoformat().replace("+00:00", "Z")
    if isinstance(value, Decimal):
        return _json_number(value)
    if isinstance(value, uuid.UUID):
        return str(value)
    if isinstance(value, dict):
        return {str(k): to_json_value(v) for k, v in cast(dict[Any, Any], value).items()}
    if isinstance(value, list | tuple | set | frozenset):
        return [to_json_value(v) for v in cast(list[Any], value)]
    return value


def _check_storable(value: Any) -> None:
    """Refuse NUL characters in text (keys included) and non-finite numbers, at any depth."""
    if isinstance(value, str):
        if "\x00" in value:
            raise PydanticCustomError("value.invalid", "text can't contain NUL characters", {"reason": "nul_character"})
    elif isinstance(value, float | Decimal):
        if not (value.is_finite() if isinstance(value, Decimal) else math.isfinite(value)):
            raise PydanticCustomError("value.invalid", "numbers must be finite", {"reason": "not_finite"})
    elif isinstance(value, dict):
        for key, item in cast(dict[Any, Any], value).items():
            _check_storable(key)
            _check_storable(item)
    elif isinstance(value, list | tuple):
        for item in cast(list[Any], value):
            _check_storable(item)
    elif isinstance(value, BaseModel):
        for name in type(value).model_fields:
            _check_storable(getattr(value, name))


class _In(BaseModel):
    model_config = ConfigDict(extra="forbid")

    @field_validator("*")
    @classmethod
    def _storable(cls, value: Any) -> Any:
        _check_storable(value)
        return value


class _Patch(_In):
    """Only the properties that are set change. `None` clears a nullable property; non-nullable ones refuse it."""

    def changes(self) -> dict[str, Any]:
        return {name: getattr(self, name) for name in self.model_fields_set}


def _refuse_null(value: Any) -> Any:
    if value is None:
        raise PydanticCustomError("value.invalid", "this property can't be null")
    return value


class _Out(BaseModel):
    model_config = ConfigDict(frozen=True)


class Page(BaseModel, Generic[T]):
    items: list[T]
    next_cursor: str | None = None


# --- workspaces ---------------------------------------------------------------------------------------------------


class WorkspaceIn(_In):
    name: Name
    description: Description | None = None
    metadata: Metadata = Field(default_factory=dict)
    external_id: ExternalId | None = None


class WorkspacePatch(_Patch):
    name: Name | None = None
    description: Description | None = None
    metadata: Metadata | None = None
    external_id: ExternalId | None = None

    _check = field_validator("name", "metadata")(_refuse_null)


class WorkspaceOut(_Out):
    id: uuid.UUID
    name: str
    description: str | None
    metadata: dict[str, Any]
    external_id: str | None
    created_at: datetime
    updated_at: datetime


# --- resource types -----------------------------------------------------------------------------------------------


class ResourceTypeIn(_In):
    name: Name
    capacity_unit: CapacityUnit = "units"
    default_capacity: Amount = Decimal(1)
    field_defs: list[FieldDef] = Field(default_factory=list[FieldDef])
    description: Description | None = None
    metadata: Metadata = Field(default_factory=dict)
    external_id: ExternalId | None = None


class ResourceTypePatch(_Patch):
    name: Name | None = None
    capacity_unit: CapacityUnit | None = None
    default_capacity: Amount | None = None
    field_defs: list[FieldDef] | None = None
    description: Description | None = None
    metadata: Metadata | None = None
    external_id: ExternalId | None = None

    _check = field_validator("name", "capacity_unit", "default_capacity", "field_defs", "metadata")(_refuse_null)


class ResourceTypeOut(_Out):
    id: uuid.UUID
    name: str
    capacity_unit: str
    default_capacity: Number
    field_defs: list[FieldDef]
    description: str | None
    metadata: dict[str, Any]
    external_id: str | None
    created_at: datetime
    updated_at: datetime


# --- resources ----------------------------------------------------------------------------------------------------


class ResourceIn(_In):
    resource_type_id: uuid.UUID
    name: Name
    capacity: Amount | None = None  # left out: the type's default_capacity
    fields: Fields = Field(default_factory=dict)
    description: Description | None = None
    metadata: Metadata = Field(default_factory=dict)
    external_id: ExternalId | None = None

    _check = field_validator("capacity")(_refuse_null)


class ResourcePatch(_Patch):
    resource_type_id: uuid.UUID | None = None
    name: Name | None = None
    capacity: Amount | None = None
    fields: Fields | None = None
    description: Description | None = None
    metadata: Metadata | None = None
    external_id: ExternalId | None = None

    _check = field_validator("resource_type_id", "name", "capacity", "fields", "metadata")(_refuse_null)


class ResourceOut(_Out):
    id: uuid.UUID
    resource_type_id: uuid.UUID
    name: str
    capacity: Number
    fields: dict[str, Any]
    description: str | None
    metadata: dict[str, Any]
    external_id: str | None
    created_at: datetime
    updated_at: datetime


# --- workspace tree -----------------------------------------------------------------------------------------------


class NodeIn(_In):
    """A resource node (`resource_id`) or a group node (`label`): exactly one of the two."""

    parent_id: uuid.UUID | None = None
    resource_id: uuid.UUID | None = None
    label: Name | None = None
    position: Annotated[int, Field(ge=0)] | None = None  # left out or past the end: last


class NodePatch(_Patch):
    """Rename a group, or move a node: `parent_id` (null = root) and/or `position`."""

    label: Name | None = None
    parent_id: uuid.UUID | None = None
    position: Annotated[int, Field(ge=0)] | None = None

    _check = field_validator("label", "position")(_refuse_null)


class NodeOut(_Out):
    id: uuid.UUID
    workspace_id: uuid.UUID
    parent_id: uuid.UUID | None
    resource_id: uuid.UUID | None
    label: str | None
    position: int


# --- booking types ------------------------------------------------------------------------------------------------


class BookingTypeIn(_In):
    workspace_id: uuid.UUID
    name: Name
    color: Color = "#3b82f6"
    field_defs: list[FieldDef] = Field(default_factory=list[FieldDef])
    blocks: Blocks = Blocks.SHARED
    default_amount: Amount | None = None  # None: the resource's full capacity
    on_conflict: OnConflict = OnConflict.REJECT
    description: Description | None = None
    metadata: Metadata = Field(default_factory=dict)
    external_id: ExternalId | None = None


class BookingTypePatch(_Patch):
    name: Name | None = None
    color: Color | None = None
    field_defs: list[FieldDef] | None = None
    blocks: Blocks | None = None
    default_amount: Amount | None = None
    on_conflict: OnConflict | None = None
    description: Description | None = None
    metadata: Metadata | None = None
    external_id: ExternalId | None = None

    _check = field_validator("name", "color", "field_defs", "blocks", "on_conflict", "metadata")(_refuse_null)


class BookingTypeOut(_Out):
    id: uuid.UUID
    workspace_id: uuid.UUID
    name: str
    color: str
    field_defs: list[FieldDef]
    blocks: Blocks
    default_amount: Number | None
    on_conflict: OnConflict
    description: str | None
    metadata: dict[str, Any]
    external_id: str | None
    created_at: datetime
    updated_at: datetime


# --- bookings -----------------------------------------------------------------------------------------------------


class AllocationIn(_In):
    """`amount` left out: the booking type's default. `null`: the resource's full capacity (spec §2.2)."""

    resource_id: uuid.UUID
    amount: Amount | None = None

    @property
    def amount_given(self) -> bool:
        return "amount" in self.model_fields_set


class AllocationOut(_Out):
    resource_id: uuid.UUID
    amount: Number | None


class BookingIn(_In):
    booking_type_id: uuid.UUID
    start: UtcDateTime
    end: UtcDateTime
    resources: list[AllocationIn]
    fields: Fields = Field(default_factory=dict)
    description: Description | None = None
    metadata: Metadata = Field(default_factory=dict)
    external_id: ExternalId | None = None


class BookingPatch(_Patch):
    booking_type_id: uuid.UUID | None = None
    start: UtcDateTime | None = None
    end: UtcDateTime | None = None
    resources: list[AllocationIn] | None = None
    fields: Fields | None = None
    description: Description | None = None
    metadata: Metadata | None = None
    external_id: ExternalId | None = None

    _check = field_validator("booking_type_id", "start", "end", "resources", "fields", "metadata")(_refuse_null)


class BookingDraft(_Out):
    """A booking as it would be saved: the target of `booking.create` and of the second `booking.update` check."""

    workspace_id: uuid.UUID
    booking_type_id: uuid.UUID
    start: datetime
    end: datetime
    resources: list[AllocationOut]
    fields: dict[str, Any]
    description: str | None
    metadata: dict[str, Any]
    external_id: str | None


class BookingOut(_Out):
    id: uuid.UUID
    workspace_id: uuid.UUID
    booking_type_id: uuid.UUID
    start: datetime
    end: datetime
    resources: list[AllocationOut]
    fields: dict[str, Any]
    description: str | None
    metadata: dict[str, Any]
    external_id: str | None
    created_by: str | None
    version: int
    created_at: datetime
    updated_at: datetime


class WarningOut(_Out):
    code: str
    params: dict[str, Any]


class BookingWrite(BookingOut):
    """The response to a create or update: the booking plus its warnings (e.g. `booking.over_capacity`)."""

    warnings: list[WarningOut] = Field(default_factory=list[WarningOut])


# --- timeline -----------------------------------------------------------------------------------------------------


class BusyBlock(_Out):
    """Load that other workspaces put on a resource: no ids, types or details (spec §5.3)."""

    resource_id: uuid.UUID
    start: datetime
    end: datetime
    load: Number


class TimelineOut(_Out):
    workspace: WorkspaceOut
    nodes: list[NodeOut]
    resources: list[ResourceOut]
    resource_types: list[ResourceTypeOut]
    booking_types: list[BookingTypeOut]
    bookings: list[BookingOut]
    busy: list[BusyBlock]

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
from collections.abc import Iterable, Mapping
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Annotated, Any, Final, Generic, Literal, TypeVar, cast

from pydantic import (
    AfterValidator,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    PlainSerializer,
    PlainValidator,
    StringConstraints,
    TypeAdapter,
    ValidationInfo,
    WithJsonSchema,
    field_validator,
)
from pydantic_core import PydanticCustomError

from .engine.durations import parse_duration
from .engine.fields import FieldDef, FieldOption, FieldType, json_object_check
from .engine.localtime import MAX_ZONE_LENGTH, UnknownZone, zone
from .engine.texts import TEXT_LOCALE_PATTERN, best_tag
from .engine.types import Blocks, OnConflict
from .hooks import reserved_user_id

__all__ = [
    "EARLIEST_DATE",
    "EVENT_ACTIONS",
    "IMPORT_MAX_CHARS",
    "LATEST_DATE",
    "LOCALE_PATTERN",
    "MAX_BOOKING_RESOURCES",
    "MAX_METADATA_BYTES",
    "AllocationIn",
    "AllocationOut",
    "AllowedResourcesOut",
    "AllowedUsersRuleIn",
    "Approval",
    "ApprovalStageIn",
    "ApprovalSubstituteIn",
    "ApprovalSubstituteOut",
    "ApprovalSubstitutePage",
    "ApprovalSubstituteShared",
    "BalanceOut",
    "BlockedPeriodIn",
    "BlockedPeriodOut",
    "BlockedPeriodPatch",
    "BookingAction",
    "BookingDraft",
    "BookingIn",
    "BookingOut",
    "BookingPatch",
    "BookingStatusName",
    "BookingTypeCopyIn",
    "BookingTypeIn",
    "BookingTypeOut",
    "BookingTypePatch",
    "BookingWrite",
    "BookingsExportIn",
    "BridgeDaysOut",
    "BridgeOffOut",
    "BridgeOut",
    "BusyBlock",
    "CalendarExceptionIn",
    "CalendarIn",
    "CalendarOut",
    "CalendarPatch",
    "CarryOverIn",
    "CarryOverOut",
    "CarryOverRunIn",
    "ChosenStatus",
    "ConcurrentRuleIn",
    "CurrentUserOut",
    "DurationRuleIn",
    "EventOut",
    "EventPage",
    "EventTypeOut",
    "ExpiringOut",
    "FieldApprovers",
    "FieldDef",
    "FieldOption",
    "FieldScope",
    "FieldType",
    "FreeIssueOut",
    "FreeSlotOut",
    "FreeTimeOut",
    "GroupOut",
    "HolidayCountryDetail",
    "HolidayCountryOut",
    "HolidayRegionIn",
    "HolidayRegionOut",
    "HoursIn",
    "ImportIssueOut",
    "ImportOutcome",
    "IntervalOut",
    "IsoDuration",
    "Kind",
    "LiveBookingOp",
    "LiveBookingRemovedOp",
    "LiveOp",
    "LiveOps",
    "LiveOtherOp",
    "LiveOtherRemovedOp",
    "LivePluginOp",
    "LivePrivateOp",
    "LivePrivateRemovedOp",
    "LiveReloadOp",
    "LocalDate",
    "LocaleTag",
    "MeOut",
    "NamedPrincipalOut",
    "NodeIn",
    "NodeOut",
    "NodePatch",
    "NonWorkingOut",
    "NoticeCountOut",
    "NoticeItem",
    "NoticeLevel",
    "NoticePage",
    "NoticeRuleIn",
    "NoticesReadIn",
    "OccurrenceIssue",
    "OccurrenceProblem",
    "OtherBookingTypeOut",
    "OtherWorkspaceOut",
    "OverlapRuleIn",
    "Page",
    "PermissionApprovers",
    "PermissionOut",
    "PluginOut",
    "PluginRuleIn",
    "PresetName",
    "PresetRoleOut",
    "Principal",
    "PrincipalKind",
    "PrincipalOut",
    "PrivateBookingOut",
    "ProRateBy",
    "ProRateIn",
    "ProRateRound",
    "ProductActivationOut",
    "ProductOut",
    "ProductPageOut",
    "ProductRoleOut",
    "PurgeReport",
    "QuotaAllowanceIn",
    "QuotaAllowanceOut",
    "QuotaAllowancePatch",
    "QuotaBalancesName",
    "QuotaCopyIn",
    "QuotaDate",
    "QuotaGrantIn",
    "QuotaGrantOut",
    "QuotaGrantPatch",
    "QuotaIn",
    "QuotaOut",
    "QuotaPatch",
    "QuotaPerName",
    "QuotaPeriodName",
    "QuotaRecomputeIn",
    "QuotaRecomputeOut",
    "QuotaUnitName",
    "QuotaWeightName",
    "RefusedResource",
    "RejectedOccurrence",
    "ResourceFreeOut",
    "ResourceImportIn",
    "ResourceImportOut",
    "ResourceImportRowOut",
    "ResourceIn",
    "ResourceOut",
    "ResourcePage",
    "ResourcePatch",
    "ResourceTypeIn",
    "ResourceTypeOut",
    "ResourceTypePatch",
    "RoleAssignmentIn",
    "RoleAssignmentOut",
    "RoleIn",
    "RoleOut",
    "RolePatch",
    "RuleIn",
    "RuleText",
    "ScheduleRunOut",
    "SeriesConflictMode",
    "SeriesIn",
    "SeriesOut",
    "SeriesPatch",
    "SeriesWrite",
    "StatusChangeIn",
    "StatusChangeOut",
    "TemplateAppliedOut",
    "TemplateApplyIn",
    "TemplateDescriptionIn",
    "TemplateDescriptionOut",
    "TemplateName",
    "TemplateSummaryOut",
    "TemplateWarningOut",
    "TenantDeleteReport",
    "TimeZoneName",
    "TimelineOut",
    "UnitText",
    "UnitTextOut",
    "UsageOut",
    "UserOut",
    "UtcDateTime",
    "WarningOut",
    "WebhookAttemptOut",
    "WebhookIn",
    "WebhookOut",
    "WebhookPatch",
    "WebhookPingOut",
    "WebhookSecretOut",
    "WeekPatternIn",
    "WizardOptionOut",
    "WizardQuestionOut",
    "WorkingTimeOut",
    "WorkingTimeRuleIn",
    "WorkingTimeUseOut",
    "WorkspaceAction",
    "WorkspaceIn",
    "WorkspaceOut",
    "WorkspacePage",
    "WorkspacePatch",
    "event_patterns_match",
    "is_event_pattern",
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
# Quota amounts (M2 spec §6): NUMERIC(12,4) like `Amount`, but zero is fine and grants may be negative.
NonNegativeAmount = Annotated[
    Decimal,
    BeforeValidator(_number_only),
    Field(ge=0, max_digits=12, decimal_places=4),
    PlainSerializer(_json_number, when_used="json"),
    WithJsonSchema({"type": "number", "minimum": 0, "maximum": 99999999.9999}, mode="validation"),
]
SignedAmount = Annotated[
    Decimal,
    BeforeValidator(_number_only),
    Field(max_digits=12, decimal_places=4),
    PlainSerializer(_json_number, when_used="json"),
    WithJsonSchema({"type": "number", "minimum": -99999999.9999, "maximum": 99999999.9999}, mode="validation"),
]
Name = Annotated[str, Field(min_length=1, max_length=200)]
Description = Annotated[str, Field(max_length=10_000)]
ExternalId = Annotated[str, Field(min_length=1, max_length=255)]
UserId = Annotated[str, Field(min_length=1, max_length=255)]  # a user as the host knows them (M3 spec §2)
GroupId = Annotated[str, Field(min_length=1, max_length=255)]  # a group as the host knows it (M3 spec §3.2)


def _hosts_own(value: str) -> str:
    if reserved_user_id(value):  # a row that is a guest or a plugin would let anyone book for them by leaving it out
        raise PydanticCustomError("value.invalid", "this user id is reserved for the library", {"reason": "reserved"})
    return value


ResourceUserId = Annotated[UserId, AfterValidator(_hosts_own)]  # whom a resource is: somebody the host knows
Metadata = Annotated[dict[str, Any], AfterValidator(_metadata_size)]
Fields = dict[str, Any]
Color = Annotated[str, Field(pattern=r"^#[0-9a-fA-F]{6}$")]
UnitLabel = Annotated[str, Field(min_length=1, max_length=20)]


def _zone_name(value: str) -> str:
    try:
        zone(value)
    except UnknownZone as error:
        raise PydanticCustomError(
            "time.unknown_zone",
            "{zone} is not an IANA time zone this server knows, such as Europe/Berlin",
            {"zone": value},
        ) from error
    return value


def _duration_text(value: str) -> str:
    try:
        parse_duration(value)
    except ValueError as error:
        raise PydanticCustomError(
            "value.invalid", "a duration is ISO 8601, such as P1D or PT30M, at most 10 years", {"reason": "duration"}
        ) from error
    return value


_DATE = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")


def _date_text(value: Any) -> Any:
    """Dates are `YYYY-MM-DD` strings (or dates in Python): no numbers, no times."""
    if isinstance(value, date) and not isinstance(value, datetime):
        return value
    if isinstance(value, str) and _DATE.match(value):
        return value
    raise PydanticCustomError("value.invalid", "a date must be YYYY-MM-DD", {"reason": "date"})


# An IANA zone that zoneinfo lists, matched exactly (M2 spec §2.1).
TimeZoneName = Annotated[
    str,
    AfterValidator(_zone_name),
    WithJsonSchema({"type": "string", "minLength": 1, "maxLength": MAX_ZONE_LENGTH, "examples": ["Europe/Berlin"]}),
]
# An ISO 8601 duration such as P1D, PT30M or P1Y2M, at most 10 years (M2 spec §2.2).
IsoDuration = Annotated[
    str,
    AfterValidator(_duration_text),
    WithJsonSchema({"type": "string", "maxLength": 64, "examples": ["P1D", "PT30M"]}),
]
LocalDate = Annotated[date, BeforeValidator(_date_text)]

# The dates of quotas' grants, allowances, balances and recomputes. Periods and buckets are computed past their ends,
# so, like booking times (service/context.py), they stay within the years 2 to 9998 (M2 spec §6).
EARLIEST_DATE = date(2, 1, 1)
LATEST_DATE = date(9998, 12, 31)


def _quota_date(value: date) -> date:
    if not EARLIEST_DATE <= value <= LATEST_DATE:
        raise PydanticCustomError(
            "value.invalid", "the date is outside the years 2 to 9998", {"reason": "out_of_range"}
        )
    return value


QuotaDate = Annotated[LocalDate, AfterValidator(_quota_date)]
StartTime = Annotated[str, Field(pattern=r"^([01][0-9]|2[0-3]):[0-5][0-9]$", examples=["09:00"])]
EndTime = Annotated[str, Field(pattern=r"^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$", examples=["17:00", "24:00"])]
DayValue = Annotated[
    Decimal,
    BeforeValidator(_number_only),
    Field(ge=0, le=1, max_digits=5, decimal_places=4),
    PlainSerializer(_json_number, when_used="json"),
    WithJsonSchema({"type": "number", "minimum": 0, "maximum": 1}),  # both ways: calendars send back what they take
]
DayName = Literal["mon", "tue", "wed", "thu", "fri", "sat", "sun"]
# What a broken rule or blocked period does: fail the request (422), or save and return a warning (M2 spec §4.2).
OnViolation = Literal["reject", "warn"]
Granularity = Literal["any", "minute", "half_day", "day"]
Approval = Literal["none", "required"]
Privacy = Literal["public", "private"]
# Who checks a type's bookings out and in (M8 spec §5.1): nobody, holders of `booking.handover`, or also the person
# the booking is for.
Handover = Literal["none", "staff", "self"]
PrivateLabel = Annotated[str, Field(max_length=200)]


def _blank_is_none(value: Any) -> Any:
    if isinstance(value, str):
        value = value.strip()
        return value or None
    return value


# A booking type's group in filters and legends (M8 spec §7.2): trimmed; blank means none.
Category = Annotated[Annotated[str, Field(max_length=100)] | None, BeforeValidator(_blank_is_none)]
BookingStatusName = Literal["requested", "confirmed", "declined", "cancelled"]
ChosenStatus = Literal["requested", "confirmed"]  # what a create or update may ask for (M2 spec §5.2)
Comment = Annotated[str, Field(max_length=2000)]
QuotaUnitName = Literal["days", "hours", "working_hours", "bookings"]
QuotaPerName = Literal["resource", "user", "group", "workspace"]
QuotaWeightName = Literal["time", "share"]  # M8 spec §4.4
QuotaBalancesName = Literal["everyone", "own"]  # M8 spec §4.5
ProRateBy = Literal["full_months", "months_15", "days"]  # M8 spec §4.3
ProRateRound = Literal["none", "up_half_day", "half_up_half_day", "half_or_more_up", "up_day"]
FieldKey = Annotated[str, Field(pattern=r"^[a-z][a-z0-9_]{0,63}$")]
CarryMax = Annotated[
    Decimal,
    BeforeValidator(_number_only),
    Field(ge=0, max_digits=12, decimal_places=4),
    PlainSerializer(_json_number, when_used="json"),
    WithJsonSchema({"type": "number", "minimum": 0, "maximum": 99999999.9999}),  # both ways: quotas send it back
]
QuotaPeriodName = Literal["year", "quarter", "month", "week", "day", "none"]
# Whose balance: a resource id (`per: resource`), a user id (`per: user`), a group id (`per: group`) or "" (`per:
# workspace`).
Subject = Annotated[str, Field(max_length=255)]
YearStartMonth = Annotated[int, Field(strict=True, ge=1, le=12)]

T = TypeVar("T")


def to_json_value(value: Any) -> Any:
    """Make problem/warning params JSON-ready: UTC `Z` timestamps, `YYYY-MM-DD` dates, decimals as numbers, ids as
    strings."""
    if isinstance(value, datetime):
        return value.astimezone(UTC).isoformat().replace("+00:00", "Z")
    if isinstance(value, date):
        return value.isoformat()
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
    """Refuse NUL characters in text (keys included) and non-finite numbers, at any depth. Iterative: a document
    nested deeper than Python recurses (a template's, M4 spec §13.1) is looked through, not a `RecursionError`."""
    stack: list[Any] = [value]
    while stack:
        current = stack.pop()
        if isinstance(current, str):
            if "\x00" in current:
                raise PydanticCustomError(
                    "value.invalid", "text can't contain NUL characters", {"reason": "nul_character"}
                )
        elif isinstance(current, float | Decimal):
            if not (current.is_finite() if isinstance(current, Decimal) else math.isfinite(current)):
                raise PydanticCustomError("value.invalid", "numbers must be finite", {"reason": "not_finite"})
        elif isinstance(current, dict):
            for key, item in cast(dict[Any, Any], current).items():
                stack.extend((key, item))
        elif isinstance(current, list | tuple):
            stack.extend(cast(list[Any], current))
        elif isinstance(current, BaseModel):
            stack.extend(getattr(current, name) for name in type(current).model_fields)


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


# What a UI may offer, as the host's hook decides (M3 spec §3.8, M5 spec §3.2): `workspace.<name>` for a workspace's,
# `booking.<name>` for a booking's (`approve` covers declining). `view_private`: the user may see the booking's private
# fields, listed only for bookings of types that have some (M5 spec §3.3).
WorkspaceAction = Literal["book", "book_others", "approve", "override", "admin"]
BookingAction = Literal["update", "delete", "cancel", "approve", "check_out", "return", "view_private"]
SeriesAction = Literal["update", "delete", "cancel", "approve"]  # asked on the series' template (M5 spec §7.1)
# What a series read with `include=allowed` lists: its actions, and `view_private` as for a booking (M5 spec §7.1).
SeriesRight = Literal["update", "delete", "cancel", "approve", "view_private"]


# --- users (M5 spec §3.1) ---------------------------------------------------------------------------------------------


class UserOut(_Out):
    """A user as UIs name them: the id and the name the host gives (empty when it gives none)."""

    id: str
    display_name: str


class GroupOut(_Out):
    """A group as UIs name it (M8 spec §2.1): the host's id and the name its `get_groups` gives."""

    id: str
    name: str


class NamedPrincipalOut(_Out):
    """A user or a group with its name, as `GET /v1/principals` answers (M8 spec §2.1). `known`: the host named it;
    one it can't is listed with its id as name."""

    kind: Literal["user", "group"]
    id: str
    name: str
    known: bool


class RefusedResource(_Out):
    """A resource of the tree that an `allowed_users` rule of the type would refuse the user (M8 spec §2.5): the rule's
    index in the type's list, whether it rejects or warns, and whether `override_rules` can book it anyway."""

    resource_id: uuid.UUID
    rule_index: int
    reject: bool
    overridable: bool


class AllowedResourcesOut(_Out):
    """The tree's resources the type's `allowed_users` rules would refuse the user, from the same check bookings get; a
    form marks them and never hides them."""

    refused: list[RefusedResource]


class CurrentUserOut(_Out):
    """The calling user, as the host's `get_current_user` gives them."""

    id: str
    display_name: str
    groups: list[str]


class MeOut(_Out):
    """`GET /v1/me`: who the user is, and whether the host's hook allows them `tenant.admin`. With `workspace_id`,
    `permissions` are the user's in that workspace from their role assignments (the tenant-wide ones too): a hint for a
    UI choosing what to show, since the host's hook decides each request; null without it."""

    user: CurrentUserOut
    tenant_admin: bool
    permissions: list[str] | None = None


# --- workspaces ---------------------------------------------------------------------------------------------------


class WorkspaceViews(BaseModel):
    """The defaults a workspace's elements start with (M8 spec §5.2); an element's own attributes override them.
    Every key is optional (null: the element's own default); at most 4 KiB as JSON. Reads give every key."""

    model_config = ConfigDict(extra="forbid")

    default: Literal["timeline", "calendar", "list"] | None = Field(
        default=None, description="The view a host starts with. The library's elements don't switch to another."
    )
    range: Literal["day", "week", "month", "year"] | None = Field(
        default=None, description="The timeline's and the calendar's starting range."
    )
    group_by: str | None = Field(
        default=None, max_length=200, description="The timeline's grouping: `tree`, `none` or a field's key."
    )
    utilization: Literal["off", "percent", "left"] | None = Field(
        default=None,
        description="The timeline's utilization strip: off, the share of capacity booked, or for quantities the "
        'fewest units left in each cell ("3 of 5").',
    )
    host: dict[str, Any] | None = Field(
        default=None, description="The host's own view settings, a JSON object the library keeps as it is."
    )


def _views_size(value: WorkspaceViews) -> WorkspaceViews:
    json_object_check("views")(value.model_dump(mode="json", exclude_none=True))
    return value


Views = Annotated[WorkspaceViews, AfterValidator(_views_size)]
_VIEWS_DOC = "The defaults the workspace's elements start with (M8 spec §5.2); a PATCH replaces the whole object."


class WorkspaceIn(_In):
    name: Name
    time_zone: TimeZoneName = "UTC"  # the reference zone of days, half days and rule durations (M2 spec §2.1)
    description: Description | None = None
    views: Views = Field(default_factory=WorkspaceViews, description=_VIEWS_DOC)
    metadata: Metadata = Field(default_factory=dict)
    external_id: ExternalId | None = None


class WorkspacePatch(_Patch):
    name: Name | None = None
    time_zone: TimeZoneName | None = None
    description: Description | None = None
    views: Views | None = Field(default=None, description=_VIEWS_DOC)
    metadata: Metadata | None = None
    external_id: ExternalId | None = None

    _check = field_validator("name", "time_zone", "views", "metadata")(_refuse_null)


class WorkspaceOut(_Out):
    id: uuid.UUID
    name: str
    time_zone: str
    description: str | None
    views: WorkspaceViews = Field(default_factory=WorkspaceViews, description=_VIEWS_DOC)
    metadata: dict[str, Any]
    external_id: str | None
    created_at: datetime
    updated_at: datetime
    product: str | None = Field(
        default=None,
        description="The product whose workspace this is (M10 spec §2.2), set only when the product is activated; "
        "its external id is then `product:<product>`.",
    )


class WorkspacePage(Page[WorkspaceOut]):
    """A page of workspaces; with `include=actions`, what the user may do in each (M5 spec §3.2)."""

    actions: dict[uuid.UUID, list[WorkspaceAction]] | None = None


# --- resource types -----------------------------------------------------------------------------------------------


class UnitText(_In):
    """A capacity unit in one language: `other`, its label ("units"), and optionally `one`, the label for exactly one
    ("unit")."""

    other: UnitLabel
    one: UnitLabel | None = None


def _unit_text(value: Any) -> Any:
    return {"other": value} if isinstance(value, str) else value


_UNIT_LABEL: TypeAdapter[str] = TypeAdapter(UnitLabel)
_UNIT_TEXTS: TypeAdapter[dict[str, UnitText]] = TypeAdapter(
    Annotated[
        dict[
            Annotated[str, StringConstraints(pattern=TEXT_LOCALE_PATTERN, max_length=35)],
            Annotated[UnitText, BeforeValidator(_unit_text)],
        ],
        Field(min_length=1, max_length=50),
    ]
)


def _capacity_unit(value: Any) -> str | dict[str, UnitText]:
    """One string, or texts by locale. Not a union: its errors would name Pydantic's branches, not the body's keys."""
    return _UNIT_TEXTS.validate_python(value) if isinstance(value, dict) else _UNIT_LABEL.validate_python(value)


CapacityUnit = Annotated[
    str | Mapping[str, str | UnitText],
    PlainValidator(_capacity_unit, json_schema_input_type=UnitLabel | dict[str, UnitLabel | UnitText]),
    Field(
        description="What the capacity counts, as people read it: one text for everyone (`seats`), or a text by "
        'language, with a label for exactly one where the language has one: `{"en": {"one": "seat", "other": "seats"}, '
        '"de": "Plätze"}`.'
    ),
]
DEFAULT_UNIT: Final[dict[str, str | UnitText]] = {
    "en": UnitText(one="unit", other="units"),
    "de": UnitText(other="Stück"),
}
_UNIT_DOC = (
    "The capacity unit as one string, whatever the reader's language: the text it was given, or of texts by language "
    "the English one, else the first."
)
_UNIT_TEXTS_DOC = (
    "The capacity unit by language, for a UI to pick from (the reader's language, then English, then "
    "`capacity_unit`); empty when it's one text for everyone."
)


_PEOPLE_DOC = (
    "Its resources are people (M3 spec §2.3): one that isn't linked to a user (`user_id` null) is someone else, so a "
    "booking on it is never a user's own, whoever it's for; and their `active_until`, a person's last day, shows only "
    "to users who may see their private fields. False: things, such as rooms and devices, which a booking for oneself "
    "may name. Turning it off takes `tenant.admin`, since it shows those dates."
)


class ResourceTypeIn(_In):
    name: Name
    capacity_unit: CapacityUnit = DEFAULT_UNIT
    default_capacity: Amount = Decimal(1)
    field_defs: list[FieldDef] = Field(default_factory=list[FieldDef])
    calendar_id: uuid.UUID | None = None  # the calendar of its resources that have none of their own
    people: bool = Field(default=False, description=_PEOPLE_DOC)
    description: Description | None = None
    metadata: Metadata = Field(default_factory=dict)
    external_id: ExternalId | None = None


class ResourceTypePatch(_Patch):
    name: Name | None = None
    capacity_unit: CapacityUnit | None = None
    default_capacity: Amount | None = None
    field_defs: list[FieldDef] | None = None
    calendar_id: uuid.UUID | None = None
    people: bool | None = Field(default=None, description=_PEOPLE_DOC)
    description: Description | None = None
    metadata: Metadata | None = None
    external_id: ExternalId | None = None

    _check = field_validator("name", "capacity_unit", "default_capacity", "field_defs", "people", "metadata")(
        _refuse_null
    )


class UnitTextOut(_Out):
    """A capacity unit in one language: its label, and the label for exactly one (null: the same)."""

    other: str
    one: str | None = None


class ResourceTypeOut(_Out):
    id: uuid.UUID
    name: str
    capacity_unit: str = Field(description=_UNIT_DOC)
    capacity_unit_texts: dict[str, UnitTextOut] = Field(description=_UNIT_TEXTS_DOC)
    default_capacity: Number
    field_defs: list[FieldDef]
    calendar_id: uuid.UUID | None
    people: bool = Field(description=_PEOPLE_DOC)
    description: str | None
    metadata: dict[str, Any]
    external_id: str | None
    created_at: datetime
    updated_at: datetime

    def unit_label(self, locale: str) -> str:
        """The capacity unit for a reader of `locale`: in their language, else in English, else `capacity_unit`."""
        tag = best_tag(self.capacity_unit_texts, locale)
        return self.capacity_unit if tag is None else self.capacity_unit_texts[tag].other


# --- resources ----------------------------------------------------------------------------------------------------


_ACTIVE_UNTIL_DOC = (
    "The last day it's in use (M10 spec §3.15), in the workspace's zone: a timeline of a window that starts after it "
    "leaves the resource out unless it has a booking there; listing and booking it are unchanged. None: always. A "
    "person's (a resource of a type that holds `people`) shows only to users who may see their private fields: null "
    "to others, whose timelines leave the person out only once it has passed, whatever the window; sent back as null "
    "by them it changes nothing, and a date or a move to a type that doesn't hold people is 422 `field.private`."
)


class ResourceIn(_In):
    resource_type_id: uuid.UUID
    name: Name
    capacity: Amount | None = None  # left out: the type's default_capacity
    fields: Fields = Field(default_factory=dict)
    calendar_id: uuid.UUID | None = None  # None: the type's calendar, if it has one (M2 spec §3.4)
    user_id: ResourceUserId | None = None  # the user this resource is, for people (M3 spec §2.1)
    active_until: date | None = Field(default=None, description=_ACTIVE_UNTIL_DOC)
    description: Description | None = None
    metadata: Metadata = Field(default_factory=dict)
    external_id: ExternalId | None = None

    _check = field_validator("capacity")(_refuse_null)


class ResourcePatch(_Patch):
    resource_type_id: uuid.UUID | None = None
    name: Name | None = None
    capacity: Amount | None = None
    fields: Fields | None = None
    calendar_id: uuid.UUID | None = None
    user_id: ResourceUserId | None = None
    active_until: date | None = Field(default=None, description=_ACTIVE_UNTIL_DOC)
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
    calendar_id: uuid.UUID | None  # its own; without one it uses its type's
    user_id: str | None  # the user this resource is, if it's a person (M3 spec §2.1)
    active_until: date | None = Field(default=None, description=_ACTIVE_UNTIL_DOC)
    description: str | None
    metadata: dict[str, Any]
    external_id: str | None
    created_at: datetime
    updated_at: datetime


class ResourcePage(Page[ResourceOut]):
    """A page of resources; with `include=users`, the names of the users and groups their `principals` fields name
    (M8 spec §2.1), as far as the reader sees those fields."""

    users: list[UserOut] | None = None
    groups: list[GroupOut] | None = None


# --- calendars ----------------------------------------------------------------------------------------------------


class HoursIn(_In):
    """An interval of local time in a day, `HH:MM`: `start` before `end`, `end` at most `24:00`."""

    start: StartTime
    end: EndTime

    @field_validator("end")
    @classmethod
    def _after_start(cls, value: str, info: ValidationInfo) -> str:
        start = info.data.get("start")
        if isinstance(start, str) and value <= start:
            raise PydanticCustomError("value.invalid", "end must be after start", {"reason": "not_after_start"})
        return value


DayHours = Annotated[list[HoursIn], Field(max_length=10)]


class WeekPatternIn(_In):
    """Weekly working hours in force from `from` (null: before every other pattern). A day left out doesn't work."""

    model_config = ConfigDict(extra="forbid", populate_by_name=True, serialize_by_alias=True)

    valid_from: LocalDate | None = Field(default=None, alias="from")
    days: dict[DayName, DayHours] = Field(default_factory=dict[DayName, DayHours])


class HolidayRegionIn(_In):
    """Public holidays of a country (ISO 3166-1 alpha-2) or one of its subdivisions, from the `holidays` library."""

    country: Annotated[str, Field(min_length=1, max_length=8)]
    subdivision: Annotated[str, Field(min_length=1, max_length=16)] | None = None
    categories: Annotated[
        list[Annotated[str, Field(min_length=1, max_length=32)]], Field(min_length=1, max_length=10)
    ] = Field(default_factory=lambda: ["public"])
    observed: bool = True  # the library's substitute days, e.g. a US holiday on a Saturday observed on the Friday


class HolidayCountryOut(_Out):
    """A country the holiday library knows, by its ISO 3166-1 alpha-2 code. A UI names it in its own language
    (`Intl.DisplayNames(locale, {type: 'region'})`) (M7 spec §3.5)."""

    code: str


class HolidayRegionOut(_Out):
    """A country's subdivision: its code (a calendar's `subdivision`) and the holiday library's name for it, often in
    the country's language ("Bayern") but not always ("British Columbia"), or the code when the library has none."""

    code: str
    name: str


class HolidayCountryDetail(_Out):
    """What a calendar's holidays may name in a country (M7 spec §3.5): its `categories`, the `languages` (BCP 47) the
    holidays' names come in, and its `regions`."""

    code: str
    categories: list[str]
    languages: list[str]
    regions: list[HolidayRegionOut]


class CalendarExceptionIn(_In):
    """Dated working hours, `start_date` to `end_date` (both included); `hours: []` means closed."""

    start_date: LocalDate
    end_date: LocalDate
    hours: DayHours = Field(default_factory=list[HoursIn])
    name: Annotated[str, Field(max_length=200)] = ""
    # What a whole day off on these dates counts in day quotas. A factory, so that the documented default is the
    # number 1 both ways (a plain Decimal default is documented as "1" for requests).
    day_value: DayValue = Field(default_factory=lambda: Decimal(1), json_schema_extra={"default": 1})

    @field_validator("end_date")
    @classmethod
    def _not_before_start(cls, value: date, info: ValidationInfo) -> date:
        start = info.data.get("start_date")
        if isinstance(start, date) and value < start:
            raise PydanticCustomError("value.invalid", "end_date is before start_date", {"reason": "before_start_date"})
        return value


Weeks = Annotated[list[WeekPatternIn], Field(max_length=50)]
HolidayRegions = Annotated[list[HolidayRegionIn], Field(max_length=10)]
CalendarExceptions = Annotated[list[CalendarExceptionIn], Field(max_length=2000)]


class CalendarIn(_In):
    """When something works (M2 spec §3.1). Without a parent it needs a `time_zone`; `weeks: []` inherits the parent's
    weeks, or works around the clock without a parent."""

    name: Name
    parent_id: uuid.UUID | None = None
    time_zone: TimeZoneName | None = None
    weeks: Weeks = Field(default_factory=list[WeekPatternIn])
    holidays: HolidayRegions = Field(default_factory=list[HolidayRegionIn])
    exceptions: CalendarExceptions = Field(default_factory=list[CalendarExceptionIn])
    description: Description | None = None
    metadata: Metadata = Field(default_factory=dict)
    external_id: ExternalId | None = None


class CalendarPatch(_Patch):
    name: Name | None = None
    parent_id: uuid.UUID | None = None
    time_zone: TimeZoneName | None = None
    weeks: Weeks | None = None
    holidays: HolidayRegions | None = None
    exceptions: CalendarExceptions | None = None
    description: Description | None = None
    metadata: Metadata | None = None
    external_id: ExternalId | None = None

    _check = field_validator("name", "weeks", "holidays", "exceptions", "metadata")(_refuse_null)


class CalendarOut(_Out):
    id: uuid.UUID
    name: str
    parent_id: uuid.UUID | None
    time_zone: str | None
    weeks: list[WeekPatternIn]
    holidays: list[HolidayRegionIn]
    exceptions: list[CalendarExceptionIn]
    description: str | None
    metadata: dict[str, Any]
    external_id: str | None
    created_at: datetime
    updated_at: datetime


class IntervalOut(_Out):
    start: datetime
    end: datetime


class NonWorkingOut(_Out):
    """Time a calendar doesn't work: `off` (outside its week's hours), a `holiday` or an `exception`, with a name."""

    calendar_id: uuid.UUID
    start: datetime
    end: datetime
    kind: Literal["off", "holiday", "exception"]
    name: str


class WorkingTimeOut(_Out):
    """A calendar's working and non-working time in a window, as resolved with its ancestors (M2 spec §3.3)."""

    calendar_id: uuid.UUID
    time_zone: str
    working: list[IntervalOut]
    non_working: list[NonWorkingOut]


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


_RULE_RESOURCES_DOC = (
    "Only for these resources, replacing the type's rule of this kind for them (M10 spec §3.7); empty: every resource "
    "the type's limited rules of this kind don't cover. Two limited rules of a kind (a plugin's: of a name) may not "
    "share a resource."
)
RuleResources = Annotated[list[uuid.UUID], Field(max_length=100)]


def _rule_resources() -> Any:
    return Field(default_factory=list[uuid.UUID], description=_RULE_RESOURCES_DOC)


class DurationRuleIn(_In):
    """A booking lasts at least `min` and at most `max` (at least one of them), added in the workspace's zone."""

    kind: Literal["duration"]
    min: IsoDuration | None = None
    max: IsoDuration | None = None
    on_violation: OnViolation = "reject"
    resource_ids: RuleResources = _rule_resources()


class NoticeRuleIn(_In):
    """A booking starts at least `min` and at most `max` (at least one of them) after the time it's made."""

    kind: Literal["notice"]
    min: IsoDuration | None = None
    max: IsoDuration | None = None
    on_violation: OnViolation = "reject"
    resource_ids: RuleResources = _rule_resources()


class WorkingTimeRuleIn(_In):
    """`entire`: the whole booking lies in each resource's working time; `endpoints`: its start and its end do;
    `some`: each resource has some working time in it (leave may span a weekend, but not be one)."""

    kind: Literal["working_time"]
    scope: Literal["entire", "endpoints", "some"] = "entire"
    on_violation: OnViolation = "reject"
    resource_ids: RuleResources = _rule_resources()


class OverlapRuleIn(_In):
    """None of the booking's resources has another booking of these types (empty: this type) at the same time."""

    kind: Literal["overlap"]
    booking_type_ids: list[uuid.UUID] = Field(default_factory=list[uuid.UUID], max_length=100)
    on_violation: OnViolation = "reject"
    resource_ids: RuleResources = _rule_resources()


class FieldScope(_In):
    """A `concurrent` rule's scope by a field (M8 spec §2.4): the resources sharing the candidate resource's value of
    this `select` (single or multiple) or `text` field."""

    field: str = Field(min_length=1, max_length=100)


class ConcurrentRuleIn(_In):
    """At most `max` resources of a scope busy at once with bookings of the counted types (M8 spec §2.4): `workspace`,
    `group` (the resource's group in the tree: its parent's subtree; at the top level, the top-level resources), or a
    field (`{"field": key}`). `booking_type_ids`: the types counted (empty: this type); checked on this type's
    bookings, for the time a change adds. A rejecting one serializes the workspace's booking writes."""

    kind: Literal["concurrent"]
    max: int = Field(ge=0, le=1000)
    scope: Literal["workspace", "group"] | FieldScope = "group"
    booking_type_ids: list[uuid.UUID] = Field(default_factory=list[uuid.UUID], max_length=100)
    on_violation: OnViolation = "reject"
    resource_ids: RuleResources = _rule_resources()


class AllowedUsersRuleIn(_In):
    """The booking's user (whom it's for, else its creator) must be named, as a user or through one of their groups,
    in the `principals` field `field` of each of the booking's resources that has the field (M8 spec §2.5).
    `if_empty`: what an empty field means. Checked on a create and when the resources, the type or the user change."""

    kind: Literal["allowed_users"]
    field: str = Field(min_length=1, max_length=100)
    if_empty: Literal["anyone", "no_one"] = "anyone"
    on_violation: OnViolation = "reject"
    resource_ids: RuleResources = _rule_resources()


class PluginRuleIn(_In):
    """A rule of an active plugin's kind (M4 spec §8). `name`: the kind's, `<plugin>.<kind>`, as `GET /v1/plugins`
    lists them; `params`: its settings, checked against the kind's model (`rules.<i>.params.<param>`) and stored as
    the model gives them. Without the plugin, a type keeps its plugin rules: they read as stored, sending one back
    unchanged keeps it, and its bookings get `rule.unavailable`, which `override_rules` can override."""

    kind: Literal["plugin"]
    name: str = Field(pattern=r"^[a-z][a-z0-9]{1,31}\.[a-z][a-z0-9_]*$", max_length=64)
    on_violation: OnViolation = "reject"
    params: Annotated[dict[str, Any], AfterValidator(json_object_check("params"))] = Field(
        default_factory=dict[str, Any], description="A JSON object of at most 4 KiB."
    )
    resource_ids: RuleResources = _rule_resources()


RuleIn = Annotated[
    DurationRuleIn
    | NoticeRuleIn
    | WorkingTimeRuleIn
    | OverlapRuleIn
    | ConcurrentRuleIn
    | AllowedUsersRuleIn
    | PluginRuleIn,
    Field(discriminator="kind"),
]
Rules = Annotated[list[RuleIn], Field(max_length=20)]
MinuteStep = Annotated[int, Field(ge=1, le=1440)]


class PermissionApprovers(_In):
    """A stage approved by the holders of `permission` in the workspace (M8 spec §3.2): core's `booking.approve`, or
    any permission of the role model, an active plugin's included."""

    permission: str = Field(min_length=1, max_length=100)


class FieldApprovers(_In):
    """A stage approved by the users and groups the `principals` field `field` names on any of the booking's
    resources (M8 spec §3.2). When none of them is left but people involved in the booking, it falls back to the
    holders of `booking.approve`."""

    field: str = Field(min_length=1, max_length=100)


class ApprovalStageIn(_In):
    """One approval stage (M8 spec §3.1): `key` names it in bookings' `approval_stage` and the history; `label` is what
    UIs show ("Waiting for: <label>"); `approvers`, who approves it."""

    key: str = Field(pattern=r"^[a-z][a-z0-9_]{0,63}$")
    label: str = Field(min_length=1, max_length=100)
    approvers: PermissionApprovers | FieldApprovers


ApprovalStages = Annotated[list[ApprovalStageIn], Field(max_length=5)]
_STAGES_DOC = (
    "The approval stages, in order, at most five (M8 spec §3.1); used while `approval` is `required`. None: one "
    "implicit stage, `approval`, approved by the holders of `booking.approve`."
)


_HANDOVER_DOC = (
    "Who checks its bookings out and returns them (M8 spec §5.1): `none`, `staff` (holders of `booking.handover`) or "
    "`self` (also the person a booking is for, when none of its resources is someone else)."
)


_TENTATIVE_TYPE_DOC = "Whether its bookings may be saved as tentative (M8 spec §7.1)."
_CATEGORY_DOC = (
    "A group the filter panel puts the type under, such as a client (M8 spec §7.2): trimmed, at most 100 characters; "
    "blank or null: none."
)
_ARCHIVED_DOC = (
    "Closed to new bookings, series and moves to it (M8 spec §7.3); what's stored stays. Hidden from the booking form "
    "and, by default, the filter."
)
Kind = Annotated[str, Field(max_length=40, pattern=r"^(?:[a-z][a-z0-9_-]*)?$")]
_KIND_DOC = (
    "What a host or plugin tells its booking types apart by, such as `course` (M10 spec §3.6): lowercase letters, "
    "digits, `_` and `-`; empty for none. Roles may hold `booking_type.manage:<kind>`."
)
_PROTOTYPE_DOC = (
    "The kind's prototype (M10 spec §3.6): takes no bookings and isn't offered in booking forms; managers of the kind "
    "create types by copying it. At most one per kind and workspace."
)
_RESOURCE_TYPE_IDS_DOC = (
    "The resource types its bookings may book (M10 spec §3.6); empty: any. A booking that adds a resource of another "
    "type is refused (`booking.resource_type`); resources a booking already has keep passing."
)
ResourceTypeIds = Annotated[list[uuid.UUID], Field(max_length=100)]
_QUOTA_PROTOTYPE_DOC = (
    "The prototype of its booking type's kind (M10 spec §3.6): counts exactly one prototype booking type, counts no "
    "bookings and shows no balances; managers of the kind copy it."
)


class BookingTypeIn(_In):
    workspace_id: uuid.UUID
    name: Name
    color: Color = "#3b82f6"
    field_defs: list[FieldDef] = Field(default_factory=list[FieldDef])
    blocks: Blocks = Blocks.SHARED
    default_amount: Amount | None = None  # None: the resource's full capacity
    on_conflict: OnConflict = OnConflict.REJECT
    granularity: Granularity = "any"  # where bookings start and end, in the workspace's zone (M2 spec §4.1)
    minute_step: MinuteStep = 1  # with `minute`: on a multiple of this many minutes after midnight; divides 1440
    rules: Rules = Field(default_factory=list[RuleIn])
    approval: Approval = "none"  # `required`: new bookings wait for approval (M2 spec §5.1)
    approval_stages: ApprovalStages = Field(default_factory=list[ApprovalStageIn], description=_STAGES_DOC)
    privacy: Privacy = "public"  # `private`: users who may not see its bookings see a block instead (M3 spec §4.1)
    private_label: PrivateLabel = ""  # what that block says; empty: the UI's word for "Private"
    handover: Handover = Field(default="none", description=_HANDOVER_DOC)
    tentative: bool = Field(default=False, description=_TENTATIVE_TYPE_DOC)
    category: Category = Field(default=None, description=_CATEGORY_DOC)
    archived: bool = Field(default=False, description=_ARCHIVED_DOC)
    kind: Kind = Field(default="", description=_KIND_DOC)
    prototype: bool = Field(default=False, description=_PROTOTYPE_DOC)
    resource_type_ids: ResourceTypeIds = Field(default_factory=list[uuid.UUID], description=_RESOURCE_TYPE_IDS_DOC)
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
    granularity: Granularity | None = None
    minute_step: MinuteStep | None = None
    rules: Rules | None = None
    approval: Approval | None = None
    approval_stages: ApprovalStages | None = Field(default=None, description=_STAGES_DOC)
    privacy: Privacy | None = None
    private_label: PrivateLabel | None = None
    handover: Handover | None = Field(default=None, description=_HANDOVER_DOC)
    tentative: bool | None = Field(default=None, description=_TENTATIVE_TYPE_DOC)
    category: Category = Field(default=None, description=_CATEGORY_DOC)
    archived: bool | None = Field(default=None, description=_ARCHIVED_DOC)
    kind: Kind | None = Field(default=None, description=_KIND_DOC)
    prototype: bool | None = Field(default=None, description=_PROTOTYPE_DOC)
    resource_type_ids: ResourceTypeIds | None = Field(default=None, description=_RESOURCE_TYPE_IDS_DOC)
    description: Description | None = None
    metadata: Metadata | None = None
    external_id: ExternalId | None = None

    _check = field_validator(
        "name",
        "color",
        "field_defs",
        "blocks",
        "on_conflict",
        "granularity",
        "minute_step",
        "rules",
        "approval",
        "approval_stages",
        "privacy",
        "private_label",
        "handover",
        "tentative",
        "archived",
        "kind",
        "prototype",
        "resource_type_ids",
        "metadata",
    )(_refuse_null)


class BookingTypeCopyIn(_In):
    """A copy of a booking type (M10 spec §3.6): every property of the original but these, where given, and
    `prototype` false; its quotas aren't copied. Managers of a kind copy only the kind's prototype."""

    name: Name
    color: Color | None = None
    category: Category = Field(default=None, description=_CATEGORY_DOC)
    archived: bool | None = None
    default_amount: Amount | None = None
    tentative: bool | None = None
    field_defs: list[FieldDef] | None = None
    external_id: ExternalId | None = None


class BookingTypeOut(_Out):
    id: uuid.UUID
    workspace_id: uuid.UUID
    name: str
    color: str
    field_defs: list[FieldDef]
    blocks: Blocks
    default_amount: Number | None
    on_conflict: OnConflict
    granularity: Granularity
    minute_step: int
    rules: list[RuleIn]
    approval: Approval
    approval_stages: list[ApprovalStageIn] = Field(default_factory=list[ApprovalStageIn], description=_STAGES_DOC)
    privacy: Privacy
    private_label: str
    handover: Handover = Field(default="none", description=_HANDOVER_DOC)
    tentative: bool = Field(default=False, description=_TENTATIVE_TYPE_DOC)
    category: str | None = Field(default=None, description=_CATEGORY_DOC)
    archived: bool = Field(default=False, description=_ARCHIVED_DOC)
    kind: str = Field(default="", description=_KIND_DOC)
    prototype: bool = Field(default=False, description=_PROTOTYPE_DOC)
    resource_type_ids: list[uuid.UUID] = Field(default_factory=list[uuid.UUID], description=_RESOURCE_TYPE_IDS_DOC)
    description: str | None
    metadata: dict[str, Any]
    external_id: str | None
    created_at: datetime
    updated_at: datetime


# --- blocked periods ----------------------------------------------------------------------------------------------


class BlockedPeriodIn(_In):
    """No bookings of `booking_type_ids` (empty: every type) on `node_ids` (empty: the whole tree; a node covers its
    resource and everything below it) in `[start, end)` (M2 spec §4.4)."""

    workspace_id: uuid.UUID
    name: Name
    start: UtcDateTime
    end: UtcDateTime
    booking_type_ids: list[uuid.UUID] = Field(default_factory=list[uuid.UUID], max_length=100)
    node_ids: list[uuid.UUID] = Field(default_factory=list[uuid.UUID], max_length=1000)
    on_violation: OnViolation = "reject"
    description: Description | None = None
    metadata: Metadata = Field(default_factory=dict)
    external_id: ExternalId | None = None


class BlockedPeriodPatch(_Patch):
    name: Name | None = None
    start: UtcDateTime | None = None
    end: UtcDateTime | None = None
    booking_type_ids: list[uuid.UUID] | None = Field(default=None, max_length=100)
    node_ids: list[uuid.UUID] | None = Field(default=None, max_length=1000)
    on_violation: OnViolation | None = None
    description: Description | None = None
    metadata: Metadata | None = None
    external_id: ExternalId | None = None

    _check = field_validator("name", "start", "end", "booking_type_ids", "node_ids", "on_violation", "metadata")(
        _refuse_null
    )


class BlockedPeriodOut(_Out):
    id: uuid.UUID
    workspace_id: uuid.UUID
    name: str
    start: datetime
    end: datetime
    booking_type_ids: list[uuid.UUID]
    node_ids: list[uuid.UUID]
    on_violation: OnViolation
    description: str | None
    metadata: dict[str, Any]
    external_id: str | None
    created_at: datetime
    updated_at: datetime


# --- quotas (M2 spec §6) --------------------------------------------------------------------------------------------


class CarryOverIn(_In):
    """What's left at a period's end, carried into the next as a grant (M8 spec §4.2): at most `max` (null: all of
    it), valid for `expires_after` (an ISO 8601 period of years, months, weeks or days, at least a day; null: without
    end). Needs a `period` other than `none`."""

    max: CarryMax | None = None
    expires_after: Annotated[str, Field(min_length=2, max_length=32)] | None = None


class ProRateIn(_In):
    """How a `per: resource` quota pro-rates its allowance (M8 spec §4.3): by the resource's date fields `start_field`
    and `end_field` (the first and last day employed; at least one), the employed share counted `by` whole months,
    months of 15 days or more, or days, times the part-time share (the days a week the resource's calendar works over
    `part_time_days`; null: none), rounded by `round`."""

    start_field: FieldKey | None = None
    end_field: FieldKey | None = None
    by: ProRateBy = "full_months"
    part_time_days: Annotated[int, Field(strict=True, ge=1, le=7)] | None = None
    round: ProRateRound = "half_or_more_up"


_GROUP_IDS_DOC = (
    "The groups a quota `per: group` covers, by the host's ids: 1 to 50, and none for any other quota. A booking "
    "counts whole in the balance of every one of them that the person it's for is in, and is refused as soon as one "
    "is full; a person in none of them isn't limited (M8 spec §14.9). Empty for a quota whose groups were all deleted: "
    "it limits nobody."
)
_SUBJECT_NAME_DOC = "The group's name for a quota `per: group`, its id where the host names none; null for others."


class QuotaIn(_In):
    """How much bookings of `booking_type_ids` may use per `period`, per resource, user, group or workspace (M2 spec
    §6.1). `allowance` is what each subject gets per period; null: only what grants give."""

    workspace_id: uuid.UUID
    name: Name
    booking_type_ids: list[uuid.UUID] = Field(min_length=1, max_length=50)
    unit: QuotaUnitName
    per: QuotaPerName
    group_ids: list[GroupId] = Field(default_factory=list[str], max_length=50, description=_GROUP_IDS_DOC)
    period: QuotaPeriodName
    year_start_month: YearStartMonth = 1
    allowance: NonNegativeAmount | None = None
    on_exceed: OnViolation = "reject"
    carry_over: CarryOverIn | None = None
    pro_rate: ProRateIn | None = None
    weight: QuotaWeightName = "time"
    balances: QuotaBalancesName = "everyone"
    prototype: bool = Field(default=False, description=_QUOTA_PROTOTYPE_DOC)
    description: Description | None = None
    metadata: Metadata = Field(default_factory=dict)
    external_id: ExternalId | None = None


class QuotaPatch(_Patch):
    """`unit`, `per` and `weight` can't change: only their current value is accepted."""

    name: Name | None = None
    booking_type_ids: list[uuid.UUID] | None = Field(default=None, min_length=1, max_length=50)
    unit: QuotaUnitName | None = None
    per: QuotaPerName | None = None
    group_ids: list[GroupId] | None = Field(default=None, max_length=50, description=_GROUP_IDS_DOC)
    period: QuotaPeriodName | None = None
    year_start_month: YearStartMonth | None = None
    allowance: NonNegativeAmount | None = None
    on_exceed: OnViolation | None = None
    carry_over: CarryOverIn | None = None
    pro_rate: ProRateIn | None = None
    weight: QuotaWeightName | None = None
    balances: QuotaBalancesName | None = None
    prototype: bool | None = Field(default=None, description=_QUOTA_PROTOTYPE_DOC)
    description: Description | None = None
    metadata: Metadata | None = None
    external_id: ExternalId | None = None

    _check = field_validator(
        "name",
        "booking_type_ids",
        "unit",
        "per",
        "group_ids",
        "period",
        "year_start_month",
        "on_exceed",
        "weight",
        "balances",
        "prototype",
        "metadata",
    )(_refuse_null)


class QuotaCopyIn(_In):
    """A copy of a prototype quota counting one booking type of its kind (M10 spec §3.6), named after the type, with
    `allowance` where given, else the prototype's."""

    booking_type_id: uuid.UUID
    allowance: NonNegativeAmount | None = None
    external_id: ExternalId | None = None


class CountedDaysOut(_Out):
    """Days on which a quota counts a booking type: from `counts_from` to `counts_until`, both included (null: no
    bound). A type that left and came back has more than one."""

    booking_type_id: uuid.UUID
    counts_from: date | None
    counts_until: date | None


_COUNTED_DAYS_DOC = (
    "The days a booking type counts on, where that isn't always: it joined or left the quota as of a day. Also those "
    "of a type that is no longer in `booking_type_ids`, for the days it counted on. Read-only."
)


class QuotaOut(_Out):
    id: uuid.UUID
    workspace_id: uuid.UUID
    name: str
    booking_type_ids: list[uuid.UUID]
    counted_days: list[CountedDaysOut] = Field(default_factory=list[CountedDaysOut], description=_COUNTED_DAYS_DOC)
    unit: QuotaUnitName
    per: QuotaPerName
    group_ids: list[str] = Field(default_factory=list[str], description=_GROUP_IDS_DOC)
    period: QuotaPeriodName
    year_start_month: int
    allowance: Number | None
    on_exceed: OnViolation
    carry_over: CarryOverIn | None = None
    pro_rate: ProRateIn | None = None
    weight: QuotaWeightName = "time"
    balances: QuotaBalancesName = "everyone"
    prototype: bool = Field(default=False, description=_QUOTA_PROTOTYPE_DOC)
    description: str | None
    metadata: dict[str, Any]
    external_id: str | None
    created_at: datetime
    updated_at: datetime


class QuotaGrantIn(_In):
    """An extra amount for one subject, valid from `valid_from` to `valid_until` (both included; null: no end). A
    negative amount is a deduction, used on `valid_from` (M2 spec §6.3)."""

    subject: Subject = ""
    amount: SignedAmount
    valid_from: QuotaDate
    valid_until: QuotaDate | None = None
    note: Comment | None = None
    metadata: Metadata = Field(default_factory=dict)
    external_id: ExternalId | None = None


class QuotaGrantPatch(_Patch):
    amount: SignedAmount | None = None
    valid_from: QuotaDate | None = None
    valid_until: QuotaDate | None = None
    note: Comment | None = None
    metadata: Metadata | None = None
    external_id: ExternalId | None = None

    _check = field_validator("amount", "valid_from", "metadata")(_refuse_null)


class QuotaGrantOut(_Out):
    id: uuid.UUID
    quota_id: uuid.UUID
    subject: str
    amount: Number
    valid_from: date
    valid_until: date | None
    note: str | None
    metadata: dict[str, Any]
    external_id: str | None
    carried_from: date | None = None  # a carry-over's: the first day of the period it came from (M8 spec §4.2)
    created_at: datetime
    updated_at: datetime


class QuotaAllowanceIn(_In):
    """A subject's own allowance per period, from the period that contains `valid_from` on, until a later row
    (M2 spec §6.3). `pro_rate` false: taken as it is, even when the quota pro-rates (M8 spec §4.3)."""

    subject: Subject = ""
    amount: NonNegativeAmount
    valid_from: QuotaDate
    pro_rate: bool = True


class QuotaAllowancePatch(_Patch):
    amount: NonNegativeAmount | None = None
    valid_from: QuotaDate | None = None
    pro_rate: bool | None = None

    _check = field_validator("amount", "valid_from", "pro_rate")(_refuse_null)


class QuotaAllowanceOut(_Out):
    id: uuid.UUID
    quota_id: uuid.UUID
    subject: str
    amount: Number
    valid_from: date
    pro_rate: bool = True
    created_at: datetime
    updated_at: datetime


class ExpiringOut(_Out):
    """What's left in a bucket that runs out before the period ends, and its last day."""

    amount: Number
    on: date


class BalanceOut(_Out):
    """A subject's balance for the period that contains the requested date (M2 spec §6.5). `carried_over` is the part
    of `granted` carried from the period before; `used_past` and `used_future` split the confirmed part of `used`
    (`used − requested`) by whether its booking had ended at the time of the read (M10 spec §3.10)."""

    subject: str
    subject_name: str | None = Field(default=None, description=_SUBJECT_NAME_DOC)
    period_start: date | None
    period_end: date | None
    allowance: Number | None
    allowance_full: Number | None = None  # before pro-rating (M8 spec §4.3); the same as `allowance` without it
    granted: Number
    deducted: Number
    used: Number
    requested: Number
    remaining: Number
    expiring: list[ExpiringOut]
    carried_over: Number = Decimal(0)
    used_past: Number = Decimal(0)
    used_future: Number = Decimal(0)


class QuotaRecomputeIn(_In):
    """Recompute the stored usage of the quota's bookings (of `subject`, or all) from `from` on (null: all dates),
    with today's calendars (M2 spec §6.2) and, for a quota per group, the groups people are in today."""

    model_config = ConfigDict(extra="forbid", populate_by_name=True, serialize_by_alias=True)

    subject: Subject | None = None
    from_: QuotaDate | None = Field(default=None, alias="from")


class QuotaRecomputeOut(_Out):
    bookings: int  # how many bookings got their usage recomputed


class CarryOverRunIn(_In):
    """Carry one period over now (`POST /v1/quotas/{id}/carry-over`): `period`, any day of the
    period to carry *from* (null: the one before the current period, in the workspace's zone). `force` includes a
    period that ended before the quota was set up and resources added after it ended, which the schedule skips."""

    period: QuotaDate | None = None
    force: bool = False


class CarryOverOut(_Out):
    """What a carry-over did: grants made, grants changed, and subjects whose grant (or nothing to carry) stood. All
    null when that would tell about private bookings the caller may not see (M3 spec §4.5); the run did its work."""

    created: int | None
    updated: int | None
    unchanged: int | None


# --- bookings -----------------------------------------------------------------------------------------------------


class AllocationIn(_In):
    """`amount` left out: the booking type's default. `null`: the resource's full capacity (spec §2.2)."""

    resource_id: uuid.UUID
    amount: Amount | None = None

    @property
    def amount_given(self) -> bool:
        return "amount" in self.model_fields_set


MAX_BOOKING_RESOURCES: Final = 100
BookingResources = Annotated[list[AllocationIn], Field(max_length=MAX_BOOKING_RESOURCES)]
"""A booking's or a series' resources: at most 100, since its checks and quotas look at each."""


class AllocationOut(_Out):
    resource_id: uuid.UUID
    amount: Number | None


_TENTATIVE_DOC = (
    "Not yet firm (M8 spec §7.1): counts like any active booking, drawn hatched; only on a type with `tentative`. "
    "Changing it alone needs no approval."
)


class BookingIn(_In):
    booking_type_id: uuid.UUID
    start: UtcDateTime
    end: UtcDateTime
    resources: BookingResources
    fields: Fields = Field(default_factory=dict)
    description: Description | None = None
    metadata: Metadata = Field(default_factory=dict)
    external_id: ExternalId | None = None
    # Left out: the type decides (`requested` with approval, else `confirmed`). `confirmed` on a type with approval
    # needs `booking.approve` (M2 spec §5.2).
    status: ChosenStatus | None = None
    # The user it's for; null: nobody. Left out: the user of its only resource that is a user, else its creator (M3
    # spec §2.2).
    booked_for: UserId | None = None
    # Save despite the rules a user allowed `booking.override` may book around: the type's rules and blocked periods.
    # They come back as warnings marked `overridden` (M3 spec §3.7).
    override_rules: bool = False
    tentative: bool = Field(default=False, description=_TENTATIVE_DOC)


class BookingPatch(_Patch):
    booking_type_id: uuid.UUID | None = None
    start: UtcDateTime | None = None
    end: UtcDateTime | None = None
    resources: BookingResources | None = None
    fields: Fields | None = None
    description: Description | None = None
    metadata: Metadata | None = None
    external_id: ExternalId | None = None
    status: ChosenStatus | None = None
    # Left out while the resources change: it follows the row (M3 spec §2.2).
    booked_for: UserId | None = None
    override_rules: bool = False  # as on a create (M3 spec §3.7)
    tentative: bool | None = Field(default=None, description=_TENTATIVE_DOC)

    _check = field_validator(
        "booking_type_id", "start", "end", "resources", "fields", "metadata", "status", "tentative"
    )(_refuse_null)

    def changes(self) -> dict[str, Any]:
        """The properties to change: `override_rules` isn't one."""
        return {name: value for name, value in super().changes().items() if name != "override_rules"}


class BookingDraft(_Out):
    """A booking as it would be saved: the target of `booking.create` and of the second `booking.update` check, and
    of `booking.approve` when the request asks for `confirmed`. `created_by` lets a host refuse self-approval, and
    `booked_for` lets it refuse users it doesn't know (M3 spec §2.2)."""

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
    booked_for: str | None
    status: BookingStatusName
    approval_stage: str | None = Field(
        default=None,
        description="The key of the approval stage the request waits at (M8 spec §3.1); null unless it's requested.",
    )
    tentative: bool = Field(default=False, description=_TENTATIVE_DOC)


class QuotaSubject(_Out):
    """One subject of a quota, the target of `quota.view_private` (M3 spec §4.5). `subject` is as balances name it;
    `user_id` is the user it is: the subject itself for `per: user`, the resource's `user_id` for `per: resource`, None
    for `per: group` and `per: workspace`; `group_id` the group it is, for `per: group`. It's asked in its quota's
    workspace."""

    quota: QuotaOut
    subject: str
    user_id: str | None
    group_id: str | None = None

    @property
    def workspace_id(self) -> uuid.UUID:
        return self.quota.workspace_id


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
    booked_for: str | None  # the user it's for; null: nobody (M3 spec §2.2)
    status: BookingStatusName
    version: int
    created_at: datetime
    updated_at: datetime
    series_id: uuid.UUID | None  # an occurrence's series (M2 spec §7.1)
    recurrence_id: datetime | None  # an occurrence's start as the rule produced it
    approval_stage: str | None = Field(
        default=None,
        description="The key of the approval stage the request waits at (M8 spec §3.1); null unless it's requested.",
    )
    handover: Handover = Field(default="none", description="Its type's `handover`, for the menus (M8 spec §5.1).")
    checked_out_at: datetime | None = Field(default=None, description="When it was checked out (M8 spec §5.1).")
    checked_out_by: str | None = Field(default=None, description="Who checked it out.")
    returned_at: datetime | None = Field(default=None, description="When it was returned.")
    returned_by: str | None = Field(default=None, description="Who took it back.")
    overdue: bool = Field(
        default=False, description="Checked out, not returned, and past its end, at the time of the read."
    )
    tentative: bool = Field(default=False, description=_TENTATIVE_DOC)


class BookingPage(Page[BookingOut]):
    """A page of bookings; with `include=allowed`, what the user may do with each (as the timeline says), and with
    `include=users`, the names of their people (M5 spec §12.4, §12.5)."""

    allowed: dict[uuid.UUID, list[BookingAction]] | None = None
    users: list[UserOut] | None = None


class WarningOut(_Out):
    """`overridden`: the finding would have rejected the booking, which `override_rules` saved anyway (M3 spec
    §3.7)."""

    code: str
    params: dict[str, Any]
    overridden: bool


class UsageOut(_Out):
    """What a booking uses of a quota for one subject in one period (`period_start`/`period_end` None for a quota
    without periods)."""

    quota_id: uuid.UUID
    subject: str
    subject_name: str | None = Field(default=None, description=_SUBJECT_NAME_DOC)
    period_start: date | None
    period_end: date | None
    amount: Number
    remaining: Number  # what the subject has left in the period after the write, as the balances say (M5 spec §3.5)


# --- CSV files: the bookings of many resources (M4 spec §11.1), the resource import (M10 spec §3.13) ----------------

EXPORT_MAX_RESOURCES: Final = 10_000


class BookingsExportIn(_In):
    """The bookings export of more resources than an address has room for. `resource_ids`: only the rows of these, at
    least one; an id that names nothing in the workspace has no rows."""

    resource_ids: list[uuid.UUID] = Field(min_length=1, max_length=EXPORT_MAX_RESOURCES)


IMPORT_MAX_CHARS: Final = 5_000_000
ImportOutcome = Literal["create", "update", "unchanged", "error"]


class ResourceImportIn(_In):
    """A resource import (M10 spec §3.13). `csv`: the file as text, comma or semicolon, up to 5,000,000 characters and
    5,000 rows. `match`: how rows find their resource, `external_id` or the key of a `unique` field of the type.
    `workspace_id`: with it, the `path` column places each resource in that workspace's tree, making groups as needed.
    `columns`: the file's own headers mapped to the import's columns. `dry_run`: check everything, keep nothing."""

    csv: str = Field(max_length=IMPORT_MAX_CHARS)
    resource_type_id: uuid.UUID
    match: str = Field(min_length=1, max_length=100)
    workspace_id: uuid.UUID | None = None
    columns: dict[str, str] | None = Field(default=None, max_length=500)
    dry_run: bool = False


class ImportIssueOut(_Out):
    """One problem of a row: its code, the column it's in (None: the row as a whole) and values for the message."""

    code: str
    column: str | None
    params: dict[str, Any]


class ResourceImportRowOut(_Out):
    """A row's outcome. `row`: its number among the file's data rows, from 1. `resource_id`: the resource it created or
    matched, when the caller may see it."""

    row: int
    outcome: ImportOutcome
    resource_id: uuid.UUID | None
    errors: list[ImportIssueOut]


class ResourceImportOut(_Out):
    """`applied`: whether the rows were kept, which is never on a dry run nor when any row has an error."""

    applied: bool
    rows: list[ResourceImportRowOut]


class WorkingTimeUseOut(_Out):
    """The working days and hours a booking covers on one of its resources, on that resource's calendar in the
    workspace's zone, as a `days` and a `working_hours` quota count them (M10 spec §3.9)."""

    resource_id: uuid.UUID
    days: Number
    hours: Number


class BookingWrite(BookingOut):
    """The response to a create or update: the booking plus its warnings (e.g. `booking.over_capacity`). A dry run
    adds `usage`, what the booking would use of each quota (M2 spec §8.5), and `working_time`, the working days and
    hours it covers on each resource, whether or not a quota counts it (M10 spec §3.9). A series' dry run answers no
    `working_time`."""

    warnings: list[WarningOut] = Field(default_factory=list[WarningOut])
    usage: list[UsageOut] | None = None
    working_time: list[WorkingTimeUseOut] | None = None


class StatusChangeIn(_In):
    """The optional body of approve, decline and cancel."""

    comment: Comment | None = None


class HandoverIn(_In):
    """The optional body of a check-out (M8 spec §5.1)."""

    comment: Comment | None = None
    at: UtcDateTime | None = Field(
        default=None, description="When it happened; now when left out. Never in the future."
    )


class ReturnIn(HandoverIn):
    """The optional body of a return (M8 spec §5.1)."""

    release: bool = Field(
        default=False,
        description="Before its end: end the booking at the return, rounded up to its type's grid. Exempt from the "
        "type's rules and from approval.",
    )


class StatusChangeOut(_Out):
    """One entry of a booking's history. `comment` is None for users who neither made the booking nor may approve
    it (M2 spec §5.3). `stage`: the approval stage the action was at (M8 spec §3.1); an entry with status
    `requested` and a `stage` is that stage's approval, which moved the request on to the next stage.
    `on_behalf_of`: the user a substitute acted for (§3.3)."""

    id: uuid.UUID
    booking_id: uuid.UUID
    status: BookingStatusName
    comment: str | None
    user_id: str | None
    created_at: datetime
    stage: str | None = None
    on_behalf_of: str | None = None
    handover: Literal["check_out", "return"] | None = Field(
        default=None,
        description="A check-out or a return (M8 spec §5.1); its `status` is the booking's, which it kept.",
    )


# --- series (M2 spec §7) ------------------------------------------------------------------------------------------

SeriesConflictMode = Literal["fail", "skip"]
# An RFC 5545 RRULE value without the `RRULE:` prefix, such as `FREQ=WEEKLY;BYDAY=MO,WE;COUNT=10` (M2 spec §7.2). The
# service reads it: a rule it can't read is `series.invalid_rule`.
RuleText = Annotated[str, Field(min_length=1, max_length=500, examples=["FREQ=WEEKLY;BYDAY=MO,WE;COUNT=10"])]


class HistoryPage(Page[StatusChangeOut]):
    """A page of a booking's history; with `include=users`, the names of the people who acted and of those a substitute
    acted for."""

    users: list[UserOut] | None = None


class SeriesIn(_In):
    """A booking that repeats: a booking's template plus `rule` and `time_zone` (default: the workspace's). `start`
    and `end` are the first occurrence's; their local times set the pattern. `on_conflict` is how the request treats
    rejected occurrences: `fail` saves nothing, `skip` leaves them out (M2 spec §7.3)."""

    booking_type_id: uuid.UUID
    start: UtcDateTime
    end: UtcDateTime
    resources: BookingResources
    fields: Fields = Field(default_factory=dict)
    description: Description | None = None
    metadata: Metadata = Field(default_factory=dict)
    external_id: ExternalId | None = None  # the series'; its occurrences have none
    status: ChosenStatus | None = None  # for every occurrence, as on a booking
    booked_for: UserId | None = None  # for every occurrence, with a booking's default (M3 spec §2.2)
    rule: RuleText
    time_zone: TimeZoneName | None = None
    on_conflict: SeriesConflictMode = "fail"
    override_rules: bool = False  # for every occurrence, as on a booking (M3 spec §3.7)
    tentative: bool = Field(default=False, description=f"For every occurrence. {_TENTATIVE_DOC}")


class SeriesPatch(_Patch):
    """A template change (`resources`, `fields`, `description`, `metadata`, `external_id`, `booked_for`, `tentative`)
    updates each
    requested or confirmed occurrence that hasn't started, in place. A schedule change (`rule`, `start`, `end`,
    `time_zone`) ends the series before its next occurrence and starts a new series there (M2 spec §7.4).
    `on_conflict` is how this request treats rejected occurrences."""

    resources: BookingResources | None = None
    fields: Fields | None = None
    description: Description | None = None
    metadata: Metadata | None = None
    external_id: ExternalId | None = None
    booked_for: UserId | None = None  # left out while the resources change: each occurrence follows its row
    rule: RuleText | None = None
    start: UtcDateTime | None = None
    end: UtcDateTime | None = None
    time_zone: TimeZoneName | None = None
    on_conflict: SeriesConflictMode = "fail"
    override_rules: bool = False  # for every occurrence this request writes (M3 spec §3.7)
    tentative: bool | None = Field(
        default=None,
        description="For every occurrence of the series' type; one of a type without `tentative` stays firm.",
    )

    _check = field_validator("resources", "fields", "metadata", "rule", "start", "end", "time_zone", "tentative")(
        _refuse_null
    )

    def changes(self) -> dict[str, Any]:
        """The properties to change: `on_conflict` and `override_rules` aren't."""
        return {
            name: value for name, value in super().changes().items() if name not in ("on_conflict", "override_rules")
        }


class SeriesOut(_Out):
    """`start`/`end`: the first occurrence's. `excluded`: the `recurrence_id`s of the occurrences taken out of it.
    `allowed`: only in `GET /v1/series/{id}?include=allowed`, what the user may do with the series, asked on its
    template, with `view_private` when its type has private fields and the user may see them; null otherwise."""

    id: uuid.UUID
    workspace_id: uuid.UUID
    booking_type_id: uuid.UUID
    rule: str
    time_zone: str
    start: datetime
    end: datetime
    resources: list[AllocationOut]
    fields: dict[str, Any]
    description: str | None
    metadata: dict[str, Any]
    external_id: str | None
    created_by: str | None
    booked_for: str | None
    excluded: list[datetime]
    version: int
    created_at: datetime
    updated_at: datetime
    allowed: list[SeriesRight] | None = None
    approval_stage: str | None = Field(
        default=None,
        description=(
            "The approval stage of the series' earliest requested occurrence that hasn't started (M8 spec §3.1), what "
            "approving the series approves; null when there's none."
        ),
    )
    tentative: bool = Field(default=False, description="Its occurrences' `tentative`, as the template has it.")


class OccurrenceIssue(_Out):
    code: str
    path: list[str | int]
    params: dict[str, Any]
    overridable: bool = False  # as a problem item's (M5 spec §3.4)


class OccurrenceProblem(_Out):
    """What a single booking at the occurrence's times would have got: a 422 with `errors`, or a 409 with
    `conflicts`."""

    status: int
    code: str
    detail: str
    params: dict[str, Any]
    errors: list[OccurrenceIssue] | None = None
    conflicts: list[dict[str, Any]] | None = None


class RejectedOccurrence(_Out):
    recurrence_id: datetime
    start: datetime
    end: datetime
    problem: OccurrenceProblem


class SeriesWrite(SeriesOut):
    """The response to a series write: the series, the occurrences it saved (each with its warnings) and, with
    `skip`, the ones it left out."""

    bookings: list[BookingWrite]
    skipped: list[RejectedOccurrence]


# --- roles (M3 spec §3.2) -----------------------------------------------------------------------------------------

PermissionName = Annotated[str, Field(min_length=1, max_length=64)]  # one of `permissions.PERMISSIONS`
PresetName = Literal["viewer", "member", "planner", "approver", "admin", "owner"]  # `permissions.PRESETS`' keys
PrincipalKind = Literal["user", "group", "everyone"]
PrincipalId = Annotated[str, Field(min_length=1, max_length=255)]


class RoleIn(_In):
    """A named set of permissions; each must be one of the model's, once (M3 spec §3.2)."""

    name: Name
    permissions: list[PermissionName] = Field(default_factory=list, max_length=64)
    description: Description | None = None
    metadata: Metadata = Field(default_factory=dict)
    external_id: ExternalId | None = None


class RolePatch(_Patch):
    name: Name | None = None
    permissions: list[PermissionName] | None = Field(default=None, max_length=64)
    description: Description | None = None
    metadata: Metadata | None = None
    external_id: ExternalId | None = None

    _check = field_validator("name", "permissions", "metadata")(_refuse_null)


class RoleOut(_Out):
    """`preset`: the preset the role was created as (`viewer` … `owner`), None for the tenant's own roles."""

    id: uuid.UUID
    name: str
    permissions: list[str]
    preset: PresetName | None
    description: str | None
    metadata: dict[str, Any]
    external_id: str | None
    created_at: datetime
    updated_at: datetime


class PresetRoleOut(RoleOut):
    """A preset role as `POST /roles/presets` leaves it (M4 spec §5.2): `created`, whether this call created it;
    `gained`, the permissions this call gave it, those its preset gained since the role was created or last caught
    up."""

    created: bool
    gained: list[str]


class PermissionOut(_Out):
    """A permission roles can hold (M4 spec §5.1): its name, the presets that include it (in the presets' order) and
    the plugin it comes from, None for the core's."""

    name: str
    presets: list[PresetName]
    plugin: str | None


class Principal(_In):
    """Whom a role is given to: a user or a group, by the id the host gives them, or everyone signed in to the tenant
    (no id)."""

    kind: PrincipalKind
    id: PrincipalId | None = Field(default=None, validate_default=True)

    @field_validator("id")
    @classmethod
    def _id_by_kind(cls, value: str | None, info: ValidationInfo) -> str | None:
        kind = info.data.get("kind")
        if kind == "everyone" and value is not None:
            raise PydanticCustomError("value.invalid", "everyone has no id", {"reason": "not_allowed"})
        if kind in ("user", "group") and value is None:
            raise PydanticCustomError("value.invalid", "a user or a group needs an id", {"reason": "required"})
        return value


class PrincipalOut(_Out):
    kind: PrincipalKind
    id: str | None


class RoleAssignmentIn(_In):
    """A role given to a principal in one workspace, or tenant-wide without `workspace_id` (M3 spec §3.2)."""

    role_id: uuid.UUID
    principal: Principal
    workspace_id: uuid.UUID | None = None


class RoleAssignmentOut(_Out):
    id: uuid.UUID
    role_id: uuid.UUID
    role: RoleOut
    principal: PrincipalOut
    workspace_id: uuid.UUID | None  # None: tenant-wide
    created_at: datetime
    updated_at: datetime


# --- approval substitutes (M8 spec §3.3) -----------------------------------------------------------------------------


class ApprovalSubstituteIn(_In):
    """Someone who approves for `user_id` (default: the caller) while they're away, from `start` to `end`, both
    included, in each workspace's zone; in `workspace_id`, or without it in every workspace of the tenant (M8 spec
    §3.3). At most a year; never oneself; rows have no update (delete and create)."""

    user_id: UserId | None = None
    substitute_id: UserId
    workspace_id: uuid.UUID | None = None
    start: QuotaDate
    end: QuotaDate
    note: Annotated[str, Field(max_length=500)] | None = None


class ApprovalSubstituteShared(_Out):
    """A substitute row as events carry it: without its note, which may hold a health reason."""

    id: uuid.UUID
    user_id: str
    substitute_id: str
    workspace_id: uuid.UUID | None  # None: every workspace of the tenant
    start: date
    end: date
    created_by: str | None
    created_at: datetime


class ApprovalSubstituteOut(ApprovalSubstituteShared):
    note: str | None


class ApprovalSubstitutePage(Page[ApprovalSubstituteOut]):
    """A page of substitute rows, with `users` naming both sides of each, as the host's `get_user` does."""

    users: dict[str, str] = Field(default_factory=dict[str, str])


class TenantDeleteReport(_Out):
    """What deleting a tenant removed (M10 spec §3.14). `rows`: per library table, how many rows went. `files`: how
    many files' bytes were deleted; `files_failed`: how many the store failed to delete, each left to a `files.delete`
    job that tries again. `plugins`: each active plugin's count (its `purge_tenant`). `skipped`: the plugins that purge
    but don't run (switched off or left out), whose rows of the tenant stay."""

    tenant_id: str
    rows: dict[str, int]
    files: int
    files_failed: int
    plugins: dict[str, int]
    skipped: list[str] = Field(default_factory=list[str])


class PurgeReport(_Out):
    """What purging a user removed (M7 spec §3.6): their role assignments, their rows among notices' recipients, and
    each active plugin's count (its `purge_user`). `skipped`: the plugins that purge but don't run (switched off or
    left out), whose data of the user stays, such as `ics`'s feeds while it's disabled."""

    user_id: str
    role_assignments: int
    notices: int
    resources: int = 0  # resources whose `principals` fields named them (M8 spec §2.1)
    approval_substitutes: int = 0  # substitute rows naming them, on either side (M8 spec §3.3)
    plugins: dict[str, int]
    skipped: list[str] = Field(default_factory=list[str])


class BridgeOffOut(_Out):
    """The run of days off a bridge gives: `from` to `to`, `days` long."""

    model_config = ConfigDict(populate_by_name=True, serialize_by_alias=True)

    from_: date = Field(alias="from")
    to: date
    days: int


class BridgeOut(_Out):
    """A bridge-day suggestion (M8 spec §4.6): the working days to `take`, the days `off` that gives, and the names of
    the holidays and days off by exception in it, in the order they fall."""

    take: list[date]
    off: BridgeOffOut
    holidays: list[str]


class BridgeDaysOut(_Out):
    items: list[BridgeOut]


class ScheduleRunOut(_Out):
    """A periodic schedule's job, queued for the caller's tenant: the worker runs it."""

    name: str
    job_id: uuid.UUID


# --- timeline -----------------------------------------------------------------------------------------------------


class BusyBlock(_Out):
    """Load that other workspaces put on a resource: no ids, types or details (spec §5.3)."""

    resource_id: uuid.UUID
    start: datetime
    end: datetime
    load: Number


class PrivateBookingOut(_Out):
    """A booking the user may not view, as the timeline shows it (M3 spec §4.7): where, when, and its type's
    `private_label` (empty: the UI's word for "Private"). `id` is derived from the booking's id (a name-based UUID): the
    same across changes, without telling when the booking was made."""

    id: uuid.UUID
    resources: list[AllocationOut]
    start: datetime
    end: datetime
    label: str


class OtherBookingTypeOut(_Out):
    """A booking type of another workspace, as the timeline names the bookings in `others` (M3 spec §4.7)."""

    id: uuid.UUID
    workspace_id: uuid.UUID
    name: str
    color: str


class OtherWorkspaceOut(_Out):
    """Another workspace, as the timeline names it for the bookings in `others` (M3 spec §4.7)."""

    id: uuid.UUID
    name: str


class TimelineOut(_Out):
    """Everything one view needs (spec §5.3), and what the user may do there (M3 spec §3.8). Each requested or
    confirmed booking of the window shows once (M3 spec §4.7): in `bookings`, `private_bookings`, `others` or the load
    of `busy`."""

    workspace: WorkspaceOut
    user: UserOut  # the caller (M5 spec §3.3)
    nodes: list[NodeOut]
    resources: list[ResourceOut]
    resource_types: list[ResourceTypeOut]
    booking_types: list[BookingTypeOut]
    bookings: list[BookingOut]  # the workspace's, that the user may view
    private_bookings: list[PrivateBookingOut]  # the workspace's, that the user may not view
    others: list[BookingOut]  # other workspaces' bookings that block this tree's resources, that the user may view
    other_booking_types: list[OtherBookingTypeOut]  # the types of `others`
    other_workspaces: list[OtherWorkspaceOut]  # the workspaces of `others`
    busy: list[BusyBlock]  # the load of other workspaces' bookings that the user may not view
    non_working: list[NonWorkingOut]  # once per calendar a resource of the tree uses, clipped to the window
    blocked_periods: list[BlockedPeriodOut]  # the workspace's, overlapping the window
    actions: list[WorkspaceAction]  # what the host's hook allows in the workspace
    allowed: dict[uuid.UUID, list[BookingAction]]  # for each booking listed, what the hook allows on it
    series_allowed: dict[uuid.UUID, list[SeriesAction]]  # for each series with an occurrence listed (M5 spec §7.1)
    # The names of the people of `bookings` (creators and booked for) the host's `get_user` knows (M5 spec §12.5), and
    # of the users the resources' `principals` fields name, as far as the reader sees them (M8 spec §2.1)
    users: list[UserOut]
    groups: list[GroupOut] = Field(default_factory=list[GroupOut])  # the groups those fields name (M8 spec §2.1)
    last_seq: int  # the log's last seq, read first: the timeline holds at least the events up to it (M3 spec §6.1)


# --- utilization (M5 spec §13) ----------------------------------------------------------------------------------------


class UtilizationBucketOut(_Out):
    """A day, week or month of the workspace's zone, clipped to the window; its bounds carry the zone's offset."""

    start: datetime
    end: datetime


class UtilizationValueOut(_Out):
    """One resource in one bucket (M5 spec §13.2), in hours. `present`: the working time it isn't wholly away.
    `available` and `booked`: what's left of its capacity and what this workspace's shared bookings use, as shares
    of its capacity over that time; other workspaces' `shared` bookings count as time away. `ratio`:
    `booked ÷ available` while `working`, else null. `off`: no working time in the bucket; `away`: working time, all
    of it away."""

    state: Literal["off", "away", "working"]
    present: Number
    available: Number
    booked: Number
    ratio: Number | None
    peak: Number | None = Field(
        default=None,
        description="The most units in use at once in the bucket's working time, booked or away, in the resource's "
        "capacity unit (M8 spec §5.2); null without working time.",
    )
    tentative: Number = Field(
        default=Decimal(0),
        description="The part of `booked` that tentative bookings use (M8 spec §7.1), in the same hours; only this "
        "workspace's bookings of types that aren't private count here: its private ones count as firm, and other "
        "workspaces' as time away.",
    )


class ResourceUtilizationOut(_Out):
    """A resource's values, one per bucket."""

    resource_id: uuid.UUID
    capacity: Number
    capacity_unit: str = Field(description=_UNIT_DOC)
    capacity_unit_texts: dict[str, UnitTextOut] = Field(description=_UNIT_TEXTS_DOC)
    values: list[UtilizationValueOut]


class UtilizationOut(_Out):
    """Each resource of the workspace's tree, once, in tree order, bucket by bucket (M5 spec §13.3). Only loads: no
    booking, type or reason."""

    step: Literal["day", "week", "month"]
    time_zone: str
    buckets: list[UtilizationBucketOut]
    resources: list[ResourceUtilizationOut]


# --- free time (M9 spec §5.1) -----------------------------------------------------------------------------------------


class FreeSlotOut(_Out):
    """A slot in which every resource asked is free, times with the workspace's offset."""

    start: datetime
    end: datetime
    resources: list[uuid.UUID]


class FreeTimeOut(_Out):
    """The free slots, in time order, at most 50 (`cut` when there were more). `refused`: resources the type's
    `allowed_users` rule refuses the caller, or of a resource type it doesn't book (M10 spec §3.6); with any, no slot is
    offered. Nothing about who holds a resource or why."""

    slots: list[FreeSlotOut]
    cut: bool
    refused: list[uuid.UUID]


class FreeIssueOut(_Out):
    """What a booking of that time would draw on the resource: a code of the booking checks (`booking.too_soon`,
    `booking.conflict`, …) or `booking.refused`, when a rule refuses the user the resource; with the code's params."""

    code: str
    params: dict[str, Any]


class ResourceFreeOut(_Out):
    """One resource at one time (M10 spec §6.3): `left`, the fewest units free at any moment of it; `issues`, empty when
    a booking of it draws nothing from the checks free time makes. Nothing about who holds it or why."""

    resource_id: uuid.UUID
    left: NonNegativeAmount
    issues: list[FreeIssueOut]


# --- live updates (M3 spec §6.2) --------------------------------------------------------------------------------------


class LiveBookingOp(_Out):
    """Put the booking in `bookings`, unless the client holds a later version; `allowed`, what the user may do with
    it; `users`, the names of its people, as the timeline's `users` has them."""

    op: Literal["booking"]
    booking: BookingOut
    allowed: list[BookingAction]
    users: list[UserOut] = []


class LiveBookingRemovedOp(_Out):
    """Remove the booking from `bookings`."""

    op: Literal["booking_removed"]
    id: uuid.UUID


class LivePrivateOp(_Out):
    """Put the block in `private_bookings`."""

    op: Literal["private"]
    block: PrivateBookingOut


class LivePrivateRemovedOp(_Out):
    """Remove the block from `private_bookings` (`id`: the block's)."""

    op: Literal["private_removed"]
    id: uuid.UUID


class LiveOtherOp(_Out):
    """Put another workspace's booking in `others`, unless the client holds a later version; its type and workspace,
    as `other_booking_types` and `other_workspaces` name them."""

    op: Literal["other"]
    booking: BookingOut
    booking_type: OtherBookingTypeOut
    workspace: OtherWorkspaceOut


class LiveOtherRemovedOp(_Out):
    """Remove the booking from `others`."""

    op: Literal["other_removed"]
    id: uuid.UUID


class LiveReloadOp(_Out):
    """Load the timeline again (at most once a second) and go on. `reason`: the kind of record whose change the ops
    don't carry (`workspace`, `node`, `booking_type`, …), or `busy` when another workspace's booking changed its load
    on the tree."""

    op: Literal["reload"]
    reason: str


class LivePluginOp(_Out):
    """A plugin's own change in the workspace (M12 spec §4.7), which changes nothing on the timeline: the event's `type`
    (`<plugin>.<what_happened>`), the id of what it's about and the small data the plugin gave it, ids and numbers. A
    client that doesn't know the type skips it."""

    op: Literal["plugin"]
    type: str
    subject_id: uuid.UUID
    data: dict[str, str | int | bool | None]


LiveOp = Annotated[
    LiveBookingOp
    | LiveBookingRemovedOp
    | LivePrivateOp
    | LivePrivateRemovedOp
    | LiveOtherOp
    | LiveOtherRemovedOp
    | LiveReloadOp
    | LivePluginOp,
    Field(discriminator="op"),
]


class LiveOps(_Out):
    """One message of a workspace's stream: the ops one event makes in the user's timeline, applied in order."""

    ops: list[LiveOp]


# --- events (M3 spec §5) ----------------------------------------------------------------------------------------------


class EventOut(_Out):
    """One event of the log, as the reader may see it (M3 spec §5.1, §5.3). `type` is `<kind>.<action>`; `data` is
    the subject's API output after the change (before it, for `deleted`); `changes`, for updates and status actions,
    each changed property with its previous value, null when the reader may not see the subject as it was; `comment`,
    an approval's, a decline's or a cancellation's, as history comments show; `overridden`, the codes of the findings
    `override_rules` let through; `write`, the same for every event of one write, so a series' occurrences changed
    with it can be told from changes made one by one (null for events logged before it was kept). `via`: the plugin a
    write was made through for the user (`session.as_plugin()`, M10 spec §3.3); null for none. In a plugin's own event
    (M12 spec §4.7), `subject_kind` is the plugin's name, `data` the small data it gave the event, `changes` null."""

    id: uuid.UUID
    seq: int
    type: str
    occurred_at: datetime
    actor: str
    workspace_id: uuid.UUID | None
    subject_kind: str
    subject_id: uuid.UUID
    data: dict[str, Any]
    changes: dict[str, Any] | None
    comment: str | None
    overridden: list[str]
    write: uuid.UUID | None = None
    via: str | None = None


class EventPage(_Out):
    """The events after `after` that the reader may see, and `last_seq`, the last seq looked at: the next call's
    `after`. Fewer than `limit` events may come back while more follow; the reader has caught up when `last_seq` comes
    back as the `after` it sent (M3 spec §5.3)."""

    items: list[EventOut]
    last_seq: int


# --- webhooks (M3 spec §7.3–§7.5) -------------------------------------------------------------------------------------

_CHANGED = ("created", "updated", "deleted")
_DECIDED = ("approved", "declined", "cancelled")
EVENT_ACTIONS: dict[str, tuple[str, ...]] = {
    **dict.fromkeys(
        (
            "workspace",
            "node",
            "resource_type",
            "resource",
            "calendar",
            "booking_type",
            "blocked_period",
            "quota",
            "quota_allowance",
            "quota_grant",
            "role",
            "webhook",
        ),
        _CHANGED,
    ),
    "workspace": (*_CHANGED, "reminded"),  # a plugin's reminder (M10 spec §3.12)
    "role_assignment": ("created", "deleted"),  # assignments are made and removed, never changed
    "approval_substitute": ("created", "deleted"),  # rows too (M8 spec §3.3)
    # a stage approved, the request moved on (M8 spec §3.4); checked out, returned, overdue (§5.1); a plugin's reminder
    # (M10 spec §3.12)
    "booking": (*_CHANGED, *_DECIDED, "stage_approved", "checked_out", "returned", "overdue", "reminded"),
    "series": (*_CHANGED, *_DECIDED, "stage_approved"),
}
"""The kinds of the event log, each with the actions its writes append (M3 spec §5.2): an event's type is
`<kind>.<action>`, and the patterns of webhooks and of plugins' event handlers name them. Plugins add kinds of their
own, each named as its plugin (`Plugins.event_actions`)."""


class EventTypeOut(_Out):
    """A kind of the event log with the actions its writes append (`GET /v1/event-types`): an event's type is
    `<kind>.<action>`, and webhooks' and plugins' patterns name them."""

    kind: str
    actions: list[str]


def is_event_pattern(pattern: str, actions: Mapping[str, tuple[str, ...]] = EVENT_ACTIONS) -> bool:
    """`*`, `<kind>.*` or `<kind>.<action>`, with a kind and an action of the event log: the patterns webhooks (M3 spec
    §5.2) and plugins' event handlers (M4 spec §4.2) take. `actions`: the log's kinds with their actions, by default
    the core's."""
    if pattern == "*":
        return True
    kind, dot, action = pattern.partition(".")
    known = actions.get(kind)
    return bool(dot) and known is not None and (action == "*" or action in known)


def event_patterns_match(patterns: Iterable[str], event_type: str) -> bool:
    """Whether one of the patterns names events of the type: `*`, the type's kind with `.*`, or the type itself."""
    kind = event_type.partition(".")[0]
    return any(pattern in ("*", event_type, f"{kind}.*") for pattern in patterns)


WebhookUrl = Annotated[str, Field(min_length=1, max_length=2048)]  # `http` or `https`, checked by the service
EventPattern = Annotated[str, Field(max_length=64)]  # `*`, `<kind>.*` or `<kind>.<action>`, checked by the service


class WebhookIn(_In):
    """Where the tenant's events go (M3 spec §7.3). `url`: `http` or `https`, without a user name or password, in
    printable ASCII (a host with other letters in its punycode form; 422 `webhook.url_invalid`). `events`: patterns,
    each once: `*` (every event), `<kind>.*` or `<kind>.<action>`, such as `booking.*` or `booking.approved`.
    `workspace_ids`: only these workspaces' events; empty, every event, also those of no workspace. `include_private`:
    deliver private bookings' events, private fields and comments too, which needs `workspace.view_private` in every
    workspace the webhook reaches (reaching all of them: also tenant-wide). `active`: off, nothing is delivered."""

    url: WebhookUrl
    events: list[EventPattern] = Field(default_factory=lambda: ["*"], min_length=1, max_length=100)
    workspace_ids: list[uuid.UUID] = Field(default_factory=list[uuid.UUID], max_length=1000)
    include_private: bool = False
    active: bool = True
    description: Description | None = None
    metadata: Metadata = Field(default_factory=dict)
    external_id: ExternalId | None = None


class WebhookPatch(_Patch):
    """Pointing private data somewhere new needs what creating the webhook does: with `include_private` on, changing
    `url`, `events` or `workspace_ids`, or turning `include_private` or `active` on, asks `workspace.view_private` in
    every workspace it then reaches. `workspace_ids` may keep the ids of workspaces deleted since."""

    url: WebhookUrl | None = None
    events: list[EventPattern] | None = Field(default=None, min_length=1, max_length=100)
    workspace_ids: list[uuid.UUID] | None = Field(default=None, max_length=1000)
    include_private: bool | None = None
    active: bool | None = None
    description: Description | None = None
    metadata: Metadata | None = None
    external_id: ExternalId | None = None

    _check = field_validator("url", "events", "workspace_ids", "include_private", "active", "metadata")(_refuse_null)


class WebhookOut(_Out):
    """A webhook, without its secret (M3 spec §7.4): `secret_rotated_at` says when the secret last changed, null if
    never."""

    id: uuid.UUID
    url: str
    events: list[str]
    workspace_ids: list[uuid.UUID]
    include_private: bool
    active: bool
    description: str | None
    metadata: dict[str, Any]
    external_id: str | None
    secret_rotated_at: datetime | None
    created_at: datetime
    updated_at: datetime


class WebhookSecretOut(WebhookOut):
    """A webhook with its secret, `whsec_` and the base64 of the 32 bytes that sign its messages (Standard Webhooks):
    the answer to creating the webhook and to rotating its secret, and to nothing else. Keep it."""

    secret: str


class WebhookPingOut(_Out):
    """A ping on its way: `message_id` is its `webhook-id`, which its attempt carries (M3 spec §7.5)."""

    message_id: uuid.UUID


class WebhookAttemptOut(_Out):
    """One try at delivering a message (M3 spec §7.5). `message_id`: the event's id, or a ping's; `attempt`: 1 for the
    first try; `status_code`: the receiver's answer, or `error` says why there was none (a timeout, a refused
    address), in English for a log; `error_code` (`webhook.timeout`, `webhook.refused`, …) and `error_params` say the
    same for a UI to put into the reader's language, null and empty without one; `response`: the first 1 KiB of the
    answer. `private`: the message held private data (`include_private`); a receiver may echo what it got, so then
    `response` is null unless the reader may see private data tenant-wide."""

    id: uuid.UUID
    webhook_id: uuid.UUID
    message_id: uuid.UUID
    type: str
    attempt: int
    attempted_at: datetime
    duration_ms: int
    status_code: int | None
    error: str | None
    error_code: str | None
    error_params: dict[str, Any]
    response: str | None
    succeeded: bool
    private: bool


# --- plugins (M4 spec §2.4) -----------------------------------------------------------------------------------------


class PluginOut(_Out):
    """An active plugin, so a UI can tell which features the server has: `version` if known; `builtin`, one of the
    library's own; `routes`, whether it serves any (under `/v1/plugins/<name>/`); `permissions`, those it adds to
    the role model; `field_types` and `rule_kinds`, those it adds for fields and booking-type rules;
    `field_types_without_settings` and `rule_kinds_without_settings`, those of them that take no `settings` or
    `params`, so a UI needn't ask for any (a type and a rule may share a name); `templates`, the names of its
    workspace templates (`GET /v1/templates`). `messages`: the plugin's texts in the asked locale, falling back
    key by key to English, so a UI translates its codes and labels without loading any of its code.
    `notice_kinds` and `channels`: the kinds of notices it makes and the ways it delivers them (M7 spec §2.2,
    §2.6). `ui`: the address of its UI module relative to where the API is mounted,
    `/v1/plugins/<name>/ui.js?v=<digest>`, or null (M7 spec §3.1); `loadPluginUi` of `@open-scheduler/core` loads
    them."""

    name: str
    version: str | None
    builtin: bool
    routes: bool
    permissions: list[str]
    field_types: list[str]
    rule_kinds: list[str]
    field_types_without_settings: list[str]
    rule_kinds_without_settings: list[str]
    templates: list[str]
    messages: dict[str, str]
    notice_kinds: list["NoticeKindOut"]
    channels: list[str]
    ui: str | None


class NoticeKindOut(_Out):
    """A plugin's kind of notice: its name, and whether hosts should email it unless a user says otherwise."""

    name: str
    email_default: bool


# --- templates (M4 spec §13) ----------------------------------------------------------------------------------------

LOCALE_PATTERN = r"^[A-Za-z]{2,8}(?:[-_][A-Za-z0-9]{1,8})*$"
"""A locale as the API takes one: a language, then subtags, joined by `-` or `_` (`de`, `de-AT`, `zh-Hant-TW`)."""

LocaleTag = Annotated[str, StringConstraints(min_length=2, max_length=35, pattern=LOCALE_PATTERN)]

TemplateName = Annotated[
    str,
    StringConstraints(pattern=r"^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$", max_length=64),
    Field(description="A pack's template, `<plugin>.<name>`, as `GET /v1/templates` lists it."),
]


class TemplateSummaryOut(_Out):
    """A pack's template, in the asked locale: what a UI shows to choose one, and the parameters to ask for."""

    id: str
    name: str
    description: str | None
    product: str | None = Field(
        default=None,
        description="The product whose workspace it makes, which the organization adds as a product; null for a "
        "template to start any workspace from.",
    )
    parameters: list[FieldDef]
    defaults: dict[str, Any] = Field(
        default_factory=dict[str, Any],
        description="Each parameter's default, by key: what applying uses when the parameter isn't given (M8 spec "
        "§8.3). A given null leaves the parameter out instead.",
    )


class TemplateApplyIn(_In):
    """What to apply (M4 spec §13.3): a pack's template by id, or a whole document; the values of its parameters; the
    locale its texts are picked in; `dry_run`, to check everything and keep nothing; `samples`, whether to make its
    sample bookings."""

    template: TemplateName | dict[str, Any]
    parameters: dict[str, Any] = Field(default_factory=dict[str, Any])
    locale: LocaleTag = "en"
    dry_run: bool = False
    samples: bool = True


class TemplateDescriptionIn(_In):
    """A template to describe: a pack's by id or a whole document; the locale its texts
    are picked in; and the values of its parameters the preview shows it with (M9 spec §3.5), checked as values (an
    unknown key or an invalid value is refused; a required one may be missing)."""

    template: TemplateName | dict[str, Any]
    locale: LocaleTag = "en"
    parameters: dict[str, Any] = Field(default_factory=dict[str, Any])


class PreviewWorkspaceOut(_Out):
    """The workspace a template makes: its name, time zone (None: a parameter left out) and views."""

    name: str
    time_zone: str | None
    views: dict[str, Any]


class PreviewFieldOut(_Out):
    key: str
    name: str
    type: str
    required: bool


class PreviewResourceTypeOut(_Out):
    """A resource type: its name, fields, and how many of the template's resources are of it."""

    name: str
    fields: list[PreviewFieldOut]
    resources: int


class PreviewNodeOut(_Out):
    """A node of the tree: a group's label or a resource's name; its children to the third level; below that, `more`
    counts the nodes left out."""

    label: str | None
    resource: str | None
    children: list["PreviewNodeOut"]
    more: int


class PreviewRuleOut(_Out):
    """A booking type's rule: its kind (a plugin's rule: the plugin kind's name), its settings (a plugin's: its
    params) with the names of what they refer to, and whether it rejects or warns."""

    kind: str
    settings: dict[str, Any]
    on_violation: str


class PreviewBookingTypeOut(_Out):
    """A booking type: its name, color, granularity, how many approval stages, the names of the quotas that count it,
    and its rules."""

    name: str
    color: str | None
    granularity: str | None
    approval_stages: int
    quotas: list[str]
    rules: list[PreviewRuleOut]


class PreviewQuotaOut(_Out):
    name: str
    booking_types: list[str]
    allowance: Any
    unit: str | None
    per: str | None
    period: str | None


class PreviewBlockedPeriodOut(_Out):
    """A blocked period, its times as the template gives them; a `$relative` one as the instant applying it now would
    make, in the workspace's zone."""

    name: str
    start: Any
    end: Any


class PreviewAssignmentOut(_Out):
    """A preset role and whom it goes to; `principal` None: everyone."""

    role: str
    principal: dict[str, Any] | None


class TemplatePreviewOut(_Out):
    """What applying a template would make (M9 spec §3.5), as facts a UI words in its own language: read from the
    document with the given parameters, never from the tenant."""

    workspace: PreviewWorkspaceOut
    resource_types: list[PreviewResourceTypeOut]
    tree: list[PreviewNodeOut]
    booking_types: list[PreviewBookingTypeOut]
    quotas: list[PreviewQuotaOut]
    blocked_periods: list[PreviewBlockedPeriodOut]
    assignments: list[PreviewAssignmentOut]
    samples: int


class TemplateDescriptionOut(_Out):
    """A template's name, description and parameters in the asked locale: what a UI shows before applying a template
    file, as `TemplateSummaryOut` for a pack's; and its `preview` with the given parameters."""

    name: str
    description: str | None
    parameters: list[FieldDef]
    defaults: dict[str, Any] = Field(
        default_factory=dict[str, Any],
        description="Each parameter's default, by key: what applying uses when the parameter isn't given (M8 spec "
        "§8.3). A given null leaves the parameter out instead.",
    )
    preview: TemplatePreviewOut


class TemplateWarningOut(_Out):
    """What a sample booking ran into (M4 spec §13.3): a rule that warns (`left_out` false), or the reason it was left
    out (`left_out` true), at its path in the document."""

    path: list[str | int]
    code: str
    params: dict[str, Any]
    left_out: bool


class TemplateAppliedOut(_Out):
    """The workspace a template made; `refs`, each ref of the document with the id of the record it became (or
    matched); `warnings`, about its sample bookings."""

    workspace: WorkspaceOut
    refs: dict[str, uuid.UUID]
    warnings: list[TemplateWarningOut]
    dry_run: bool


# --- products (M10 spec §2) -----------------------------------------------------------------------------------------


class WizardOptionOut(_Out):
    value: str
    label: str


class WizardQuestionOut(_Out):
    """One question of a product's wizard (M10 spec §2.1): `label` and `help` are message keys of the product's
    plugin; `default`, the organization's when the product gives defaults per country or zone."""

    key: str
    kind: Literal["text", "number", "choice", "time", "date", "month", "list"]
    label: str
    help: str | None
    default: Any
    required: bool
    options: list[WizardOptionOut]


class ProductRoleOut(_Out):
    """A role a product brings (M10 spec §3.2): its permissions in the product's workspace (with its `preset`'s) and
    across the organization; `name` is a message key."""

    id: str
    name: str
    permissions: list[str]
    organization_permissions: list[str]
    preset: str | None


class ProductPageOut(_Out):
    """One navigation entry of a product (M10 spec §2.1); `label` is a message key, `delivery` says how it is shown."""

    id: str
    label: str
    icon: str
    delivery: dict[str, str]
    permissions: list[str]


class ProductOut(_Out):
    """A product an active plugin offers (M10 spec §2.1): `name` and `description` are message keys of `plugin`'s
    messages; `uses_people`, whether its workspace holds the organization's people."""

    id: str
    plugin: str
    name: str
    description: str
    template: str
    samples: str | None
    uses_people: bool
    roles: list[ProductRoleOut]
    pages: list[ProductPageOut]
    home: str | None


class ProductActivationOut(_Out):
    """An activated product (M10 spec §2.3): its workspace; its roles' ids by role id, the organization-wide part as
    `<role>:organization`; `created`, false when the product already had its workspace and nothing changed."""

    workspace: WorkspaceOut
    roles: dict[str, uuid.UUID]
    created: bool


# --- notices (M7 spec §2.6) -------------------------------------------------------------------------------------------

NoticeLevel = Literal["full", "private", "ids"]
NoticeSubject = Literal["booking", "series", "workspace"]


class NoticeItem(_Out):
    """A notice in the caller's inbox, as they may see it now (M7 spec §2.5): `level` `full`, `subject` is the booking
    or series as its `GET` gives it to them; `private`, its private block; `ids`, no subject (it's gone, or they may
    no longer see even that). `title` and `lines` are its texts in the asked locale and time zone, cut to the level, as
    are `actor_name` and `comment`; once its booking or series is deleted, they still say its type, its dates and the
    notice's own values, to who could see it as it was deleted. A notice about a workspace has no `subject`. `read_at`:
    when they marked it read."""

    id: uuid.UUID
    kind: str
    created_at: datetime
    read_at: datetime | None
    workspace_id: uuid.UUID | None
    subject_kind: NoticeSubject
    subject_id: uuid.UUID
    level: NoticeLevel
    subject: BookingOut | SeriesOut | PrivateBookingOut | None
    title: str
    lines: list[str]
    actor_name: str | None
    comment: str | None


class NoticePage(_Out):
    """The caller's notices, newest first; `next_cursor`, the next page's `after`, or null at the end."""

    items: list[NoticeItem]
    next_cursor: str | None


class NoticeCountOut(_Out):
    """How many of the caller's notices are unread."""

    unread: int


class NoticesReadIn(_In):
    """Which notices to mark read: `ids` (others' and unknown ids are ignored), or `all`."""

    ids: list[uuid.UUID] = Field(default_factory=list[uuid.UUID], max_length=1000)
    all: bool = False


class FileOut(_Out):
    """A picture (M8 spec §6.1): its type, size and hash as its bytes said. `GET /v1/files/{id}` serves the bytes."""

    id: uuid.UUID
    content_type: Literal["image/png", "image/jpeg", "image/webp"]
    size: int
    sha256: str
    width: int
    height: int
    created_at: datetime

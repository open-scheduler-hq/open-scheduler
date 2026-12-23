"""Errors the service raises. Each maps to one HTTP status and a stable `code` (spec §5.6)."""

from collections.abc import Mapping, Sequence
from typing import Any, ClassVar

from .engine.fields import Issue
from .schemas import RejectedOccurrence

__all__ = [
    "AssignmentExists",
    "Conflict",
    "EventsExpired",
    "ExternalIdTaken",
    "ExternalIdUnavailable",
    "Forbidden",
    "InUse",
    "InvalidState",
    "Issue",
    "LastAdmin",
    "NotFound",
    "ProductActive",
    "RoleNameTaken",
    "RuleRejected",
    "SchedulerError",
    "SeriesRejected",
    "ServiceUnavailable",
    "Stale",
    "Unauthenticated",
    "Unsupported",
    "UnsupportedMediaType",
    "UserIdTaken",
    "ValidationFailed",
]


class SchedulerError(Exception):
    """Base class: `status`, `code`, an English `detail` for developers and JSON-ready `params`. `headers` go on the
    API's answer as they are, such as a 401's `WWW-Authenticate` or a 503's `Retry-After` (M6 spec §2.6)."""

    status: ClassVar[int] = 500
    default_code: ClassVar[str] = "internal_error"

    def __init__(
        self,
        detail: str,
        *,
        code: str | None = None,
        params: Mapping[str, Any] | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> None:
        super().__init__(detail)
        self.detail = detail
        self.code = code or self.default_code
        self.params: dict[str, Any] = dict(params or {})
        self.headers: dict[str, str] = dict(headers or {})


class Unauthenticated(SchedulerError):
    status = 401
    default_code = "unauthenticated"


class ServiceUnavailable(SchedulerError):
    """Something the request needs can't be reached now, such as an identity provider's keys (M6 spec §2.2): try again
    later, as `Retry-After` says when it's set."""

    status = 503
    default_code = "service_unavailable"


class Forbidden(SchedulerError):
    status = 403
    default_code = "forbidden"


class NotFound(SchedulerError):
    status = 404
    default_code = "not_found"


class Conflict(SchedulerError):
    """The capacity check (or a plugin rule) rejected a booking. `conflicts` lists every overflow (spec §5.6)."""

    status = 409
    default_code = "booking.conflict"

    def __init__(
        self,
        detail: str,
        *,
        code: str | None = None,
        params: Mapping[str, Any] | None = None,
        conflicts: Sequence[Mapping[str, Any]] = (),
    ) -> None:
        super().__init__(detail, code=code, params=params)
        self.conflicts = [dict(c) for c in conflicts]


class InUse(SchedulerError):
    """A delete is blocked: `resource.in_use`, `resource_type.in_use`, `booking_type.in_use` or `node.in_use`; or a
    change is: `field.in_use`, a resource type's field that a `concurrent` rule groups by."""

    status = 409


class InvalidState(SchedulerError):
    """The booking's status doesn't allow the change: `booking.inactive` (declined or cancelled bookings can only be
    deleted) or `booking.invalid_transition` (an action from a status it doesn't start from) (M2 spec §5.2)."""

    status = 409


class SeriesRejected(SchedulerError):
    """A series write saved nothing because occurrences were rejected (M2 spec §7.3): with `fail`, any of them; with
    `skip`, all of them. `occurrences` lists each with the problem a single booking would have got."""

    status = 409
    default_code = "series.rejected"

    def __init__(self, detail: str, occurrences: Sequence[RejectedOccurrence]) -> None:
        super().__init__(detail, params={"count": len(occurrences)})
        self.occurrences = list(occurrences)


class ProductActive(SchedulerError):
    """The organization already has the product's workspace (M10 spec §2.2): one per product and tenant."""

    status = 409
    default_code = "product.active"


class ExternalIdTaken(SchedulerError):
    status = 409
    default_code = "external_id.taken"


class ExternalIdUnavailable(ExternalIdTaken):
    """The external id is held by a record the caller may not see (M1 spec §2.1): the answer doesn't say which, nor
    where; the refusal itself still tells that the id is held."""

    default_code = "external_id.unavailable"


class UserIdTaken(SchedulerError):
    """Another resource already is this user (M3 spec §2.1): a user is at most one resource."""

    status = 409
    default_code = "resource.user_id_taken"


class RoleNameTaken(SchedulerError):
    """Another role of the tenant has this name (M3 spec §3.2)."""

    status = 409
    default_code = "role.name_taken"


class AssignmentExists(SchedulerError):
    """The role is already assigned to this principal in this scope (M3 spec §3.2)."""

    status = 409
    default_code = "role_assignment.exists"


class LastAdmin(SchedulerError):
    """The change would leave the tenant without a tenant-wide assignment of a role with `tenant.admin` (M3 spec
    §3.4)."""

    status = 409
    default_code = "role_assignment.last_admin"


class Stale(SchedulerError):
    status = 412
    default_code = "booking.stale"


class RequestTooLarge(SchedulerError):
    """A request body larger than the server takes (M6 spec §3.4): `params.limit` is the most it takes, in bytes.
    Raised by the engine's body limit, as the body arrives."""

    status = 413
    default_code = "request.too_large"

    def __init__(self, limit: int, *, code: str | None = None) -> None:
        super().__init__(f"the request body is larger than {limit} bytes", code=code, params={"limit": limit})


class Unsupported(SchedulerError):
    """The host's hooks lack an optional method the request needs, such as `search_principals` for
    `GET /v1/principals` (M8 spec §2.1): 501, with the code saying which."""

    status = 501
    default_code = "unsupported"


class TooManyRequests(SchedulerError):
    """Too many of something at once, such as pictures no resource names yet (M8 spec §6.1): try again later."""

    status = 429
    default_code = "too_many_requests"


class Unprocessable(SchedulerError):
    """A body the server understood but won't keep, with its own code (`files.not_an_image`, `files.dimensions`):
    a 422 that has no field to point at, unlike `ValidationFailed`."""

    status = 422
    default_code = "unprocessable"


class UnsupportedMediaType(SchedulerError):
    """A request body that isn't `application/json` (spec §5.1). Raised by the API only."""

    status = 415
    default_code = "unsupported_media_type"


class EventsExpired(SchedulerError):
    """The events after the reader's `after` aren't all kept any more, or `after` is past the log's end (a restored
    database): the reader must start again from now (M3 spec §5.3, §6.5)."""

    status = 410
    default_code = "events.expired"


class ValidationFailed(SchedulerError):
    """The request is invalid; `issues` lists each problem with its code, path and params."""

    status = 422
    default_code = "validation_failed"

    def __init__(self, issues: Sequence[Issue], detail: str | None = None) -> None:
        self.issues = list(issues)
        first = self.issues[0] if self.issues else None
        super().__init__(detail or (f"{first.code} at {list(first.path)}" if first else "the request is invalid"))


class RuleRejected(ValidationFailed):
    """A booking's rules rejected it (its type's, a blocked period's, a quota's or a plugin's): 422, as any
    `ValidationFailed`, one issue per broken rule. Its own class, so a caller can tell the rules' answer from a
    mistake in the request, as applying a template does for its sample bookings (M4 spec §13.3)."""

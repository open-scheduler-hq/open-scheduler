"""What every route shares: the user and media-type checks, the session, query parameters, If-Match and ETag.

`SchedulerRoute` runs before FastAPI reads the request, so a missing user is always 401 (spec §4.7, step 1), even for
a malformed body, and a body that isn't JSON is 415 before anything else looks at it (spec §5.1).
"""

import logging
import re
import uuid
from collections.abc import Callable, Coroutine, Iterator
from typing import Annotated, Any, Final

from fastapi import APIRouter, Depends, Header, Query, Request, Response
from fastapi.routing import APIRoute
from starlette.concurrency import run_in_threadpool

from ..engine.fields import Issue
from ..errors import Unauthenticated, UnsupportedMediaType, ValidationFailed
from ..hooks import Challenge, ClaimsHook, Hooks, reserved_user_id
from ..schemas import LOCALE_PATTERN, UtcDateTime
from ..service import Scheduler, SchedulerSession
from .problems import PROBLEM_JSON, status_phrase

__all__ = [
    "Approvable",
    "Cursor",
    "ExternalIdFilter",
    "IfMatch",
    "Limit",
    "Locale",
    "Mine",
    "OptionalTimeFrom",
    "OptionalTimeTo",
    "ResourceIdFilter",
    "Session",
    "TimeFrom",
    "TimeTo",
    "UserIdFilter",
    "WorkspaceFilter",
    "expected_version",
    "make_router",
    "no_content",
    "problems",
    "set_etag",
]

_log = logging.getLogger(__name__)

_BODY_METHODS = frozenset({"POST", "PUT", "PATCH"})
_ETAG = re.compile(r'^(?:W/)?"(\d{1,18})"$')
STATE_KEY = "open_scheduler"


def scheduler_of(request: Request) -> Scheduler:
    scheduler: Scheduler = getattr(request.app.state, STATE_KEY)
    return scheduler


def _hooks(scheduler: Scheduler) -> Hooks:
    assert scheduler.hooks is not None, "create_app() always sets hooks"
    return scheduler.hooks


def hooks_of(request: Request) -> Hooks:
    """The hooks of the app that serves the request."""
    return _hooks(scheduler_of(request))


async def _require_json(request: Request) -> None:
    content_type = request.headers.get("content-type")
    body = await request.body()
    if not body and content_type is None:
        return  # no body at all: the shape check reports what's missing
    media_type = (content_type or "").split(";", 1)[0].strip().lower()
    if media_type != "application/json":
        raise UnsupportedMediaType("the request body must be application/json")


def _header_value(value: object) -> str | None:
    """`value` if it can be an HTTP header's value: text in Latin-1 without control characters."""
    if not isinstance(value, str) or any((ord(c) < 0x20 and c != "\t") or ord(c) == 0x7F for c in value):
        return None
    try:
        value.encode("latin-1")
    except UnicodeEncodeError:
        return None
    return value


async def _challenge(hooks: Hooks, request: Request) -> dict[str, str]:
    """The 401's `WWW-Authenticate`, from the hooks' optional `challenge` (M6 spec §2.6, §2.7). A failing hook, or an
    answer that can't be a header, is logged as the host's bug and leaves the header out: the 401 stands."""
    if not isinstance(hooks, Challenge):
        return {}
    try:
        answer: object = await run_in_threadpool(hooks.challenge, request)
    except Exception:
        _log.exception("the host's challenge() failed; the 401 goes without WWW-Authenticate")
        return {}
    if answer is None:
        return {}
    value = _header_value(answer)
    if value is None:
        _log.error("the host's challenge() answered %.100r, which can't be a header; it's left out", answer)
        return {}
    return {"WWW-Authenticate": value}


RAW_BODY: Final = "x-raw-body"
"""In a route's `openapi_extra`: its body isn't JSON, and the route reads it itself (`POST /v1/files`)."""


def if_none_match(request: Request, etag: str) -> bool:
    """Whether `If-None-Match` names the tag, compared weakly (RFC 9110 §13.1.2), or is `*`."""
    for value in request.headers.getlist("if-none-match"):
        for tag in value.split(","):
            tag = tag.strip()
            if tag == "*" or tag.removeprefix("W/") == etag.removeprefix("W/"):
                return True
    return False


class SchedulerRoute(APIRoute):
    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        handler = super().get_route_handler()
        raw = bool((self.openapi_extra or {}).get(RAW_BODY))

        async def run(request: Request) -> Response:
            hooks = _hooks(scheduler_of(request))
            user = await run_in_threadpool(hooks.get_current_user, request)
            if user is None:
                headers = await _challenge(hooks, request)
                raise Unauthenticated("no user: log in or send credentials", headers=headers)
            if reserved_user_id(user.id):  # the library's own: nobody may pass for a plugin or the system
                headers = await _challenge(hooks, request)
                raise Unauthenticated("this user id is reserved for the library", headers=headers)
            request.state.open_scheduler_user = user
            request.state.open_scheduler_tenant = await run_in_threadpool(hooks.get_tenant_id, request)
            if request.method in _BODY_METHODS and not raw:
                await _require_json(request)
            return await handler(request)

        return run


def make_router(tag: str) -> APIRouter:
    return APIRouter(route_class=SchedulerRoute, tags=[tag], generate_unique_id_function=lambda route: route.name)


def _session(request: Request) -> Iterator[SchedulerSession]:
    scheduler = scheduler_of(request)
    hooks = _hooks(scheduler)
    claims = hooks.request_claims(request) if isinstance(hooks, ClaimsHook) else None
    plugin: str | None = getattr(request.state, "open_scheduler_plugin", None)  # a plugin's route (M10 spec §3.3)
    with scheduler.session(
        request.state.open_scheduler_tenant, request.state.open_scheduler_user, claims=claims, plugin=plugin
    ) as session:
        yield session


Session = Annotated[SchedulerSession, Depends(_session)]

# --- query parameters and headers -----------------------------------------------------------------------------------

Limit = Annotated[int, Query(ge=1, le=1000, description="Page size (1–1000).")]
Cursor = Annotated[str | None, Query(description="`next_cursor` of the previous page.")]
ExternalIdFilter = Annotated[str | None, Query(min_length=1, max_length=255)]
WorkspaceFilter = Annotated[
    uuid.UUID | None,
    Query(description="Only this workspace's. Without it, `mine` or `approvable` is needed (M7 spec §3.5)."),
]
Mine = Annotated[
    bool,
    Query(
        description="Only the caller's: made by them, for them, or on their row. Without `workspace_id`, in every "
        "workspace they may view (M7 spec §3.5)."
    ),
]
Approvable = Annotated[
    bool,
    Query(
        description="Only requested ones the caller may approve, as the approve endpoint decides. Without "
        "`workspace_id`, in every workspace they may approve in (M7 spec §3.5)."
    ),
]
Include = Annotated[
    str | None,
    Query(max_length=200, description="What to add to the page, comma-separated (M5 spec §3.2, §12.4)."),
]


def included(value: str | None, known: tuple[str, ...]) -> set[str]:
    """The values of an `include` parameter; 422 `value.invalid` at `include` for one that isn't among `known`."""
    if value is None:
        return set()
    values = {part.strip() for part in value.split(",")}
    unknown = sorted(values - set(known))
    if unknown:
        raise ValidationFailed(
            [Issue("value.invalid", ("include",), {"reason": "unknown_include", "value": unknown[0]})]
        )
    return values


UserIdFilter = Annotated[str | None, Query(min_length=1, max_length=255)]
ResourceIdFilter = Annotated[
    uuid.UUID | None,
    Query(description="Only those with this resource: a workspace whose tree has it, a booking that books it."),
]
TimeFrom = Annotated[UtcDateTime, Query(alias="from", description="Window start, with an offset (e.g. `Z`).")]
TimeTo = Annotated[UtcDateTime, Query(alias="to", description="Window end (exclusive), at most 400 days after `from`.")]
OptionalTimeFrom = Annotated[UtcDateTime | None, Query(alias="from", description="Window start, with an offset.")]
OptionalTimeTo = Annotated[UtcDateTime | None, Query(alias="to", description="Window end (exclusive).")]
Locale = Annotated[
    str,
    Query(
        min_length=2,
        max_length=35,
        pattern=LOCALE_PATTERN,
        description="The language of holiday names, such as `en` or `de-AT`. Where a country's holidays have no "
        "names in it, they come in the country's own language.",
    ),
]
IfMatch = Annotated[
    str | None,
    Header(alias="If-Match", description='`"<version>"`, `W/"<version>"` or `*`. An outdated version gives 412.'),
]


def expected_version(if_match: str | None) -> int | None:
    """`"3"` and `W/"3"` → 3; `*` or no header → None (any version) (spec §5.5)."""
    if if_match is None or if_match.strip() == "*":
        return None
    match = _ETAG.match(if_match.strip())
    if match is None:
        raise ValidationFailed([Issue("value.invalid", ("If-Match",), {"reason": "etag_format"})])
    return int(match.group(1))


def set_etag(response: Response, version: int) -> None:
    response.headers["ETag"] = f'"{version}"'


def no_content() -> Response:
    return Response(status_code=204)


# --- OpenAPI ----------------------------------------------------------------------------------------------------------

PROBLEM_REF = {"$ref": "#/components/schemas/Problem"}
_ALWAYS = (401, 403, 404, 422, 503)
_DESCRIPTIONS = {
    503: (
        "Service Unavailable: also `identity.keys_unavailable`, with `Retry-After`, when the identity provider's keys "
        "can't be fetched to check the caller's token (service mode), `database.busy`, with `Retry-After`, when a "
        "write waited too long for another one (SQLite), and `database.conflict`, with `Retry-After`, when a write was "
        "ended for another one of the same data (PostgreSQL)"
    )
}


def problems(*statuses: int) -> dict[int | str, dict[str, Any]]:
    """OpenAPI `responses` for the problem statuses a route can return, besides 401/403/404/422/503. Any route that
    reads the caller can answer 503: `JwtHooks` answer `identity.keys_unavailable` while the keys can't be fetched. So
    can any that writes: `database.busy`, when another write holds the database too long (SQLite), and
    `database.conflict`, when it was ended for another one of the same data (PostgreSQL)."""
    return {
        status: {
            "description": _DESCRIPTIONS.get(status, status_phrase(status)),
            "content": {PROBLEM_JSON: {"schema": PROBLEM_REF}},
        }
        for status in sorted({*_ALWAYS, *statuses})
    }

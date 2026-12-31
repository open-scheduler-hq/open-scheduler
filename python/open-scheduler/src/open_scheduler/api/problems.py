"""Errors as RFC 9457 problems (`application/problem+json`) with a stable `code` and `params` (spec §5.6).

`type` is left out, which means `about:blank`; `title` is the HTTP status phrase as RFC 9110 names it. Validation
errors from FastAPI and Pydantic become 422 `validation_failed`, one item per problem: our own codes
(`time.missing_offset`, `time.unknown_zone`, `value.invalid`) stay, every other Pydantic error becomes `value.invalid`
with the Pydantic type as `params.reason`. An item's `path` points into the JSON that was sent: parts Pydantic adds
that aren't in it, such as a union's tag (`rules/0/duration/min`), are left out (`rules/0/min`). A write that waited
too long for another one on SQLite becomes 503 `database.busy`, and one that PostgreSQL ended for the sake of another
one (a deadlock) 503 `database.conflict`, whatever the route. Any other error becomes 500 `internal_error`.
"""

import logging
import sqlite3
from collections.abc import Mapping, Sequence
from http import HTTPStatus
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel
from sqlalchemy.exc import OperationalError
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.requests import ClientDisconnect

from ..engine.fields import Issue
from ..errors import Conflict, SchedulerError, SeriesRejected, ValidationFailed
from ..schemas import RejectedOccurrence, to_json_value
from ..storage.db import database_busy, sqlstate, write_conflict
from ..validation import body_path, pydantic_issue

__all__ = [
    "PROBLEM_JSON",
    "Problem",
    "ProblemItem",
    "install_problem_handlers",
    "problem_response",
    "validation_problem",
]

_log = logging.getLogger(__name__)

PROBLEM_JSON = "application/problem+json"
BUSY_RETRY_SECONDS = 60  # a large import takes a minute or two, and who is refused has waited half a minute already
CONFLICT_RETRY_SECONDS = 1  # the other write went on at once, and an ordinary one takes some milliseconds

_SOURCES = frozenset({"body", "query", "path", "header", "cookie"})
_HTTP_CODES = {404: "not_found", 405: "method_not_allowed"}

# Python 3.13 renamed these reason phrases to RFC 9110's names. We use RFC 9110's names on every Python, so titles,
# codes and openapi.json don't change with the Python version the server runs on.
_RFC_9110_PHRASES = {
    413: "Content Too Large",
    414: "URI Too Long",
    416: "Range Not Satisfiable",
    422: "Unprocessable Content",
}


def status_phrase(status: int) -> str:
    """The reason phrase of an HTTP status, as RFC 9110 names it."""
    return _RFC_9110_PHRASES.get(status) or HTTPStatus(status).phrase


class ProblemItem(BaseModel):
    code: str
    path: list[str | int]
    params: dict[str, Any]
    overridable: bool = False  # `override_rules` would lift this refusal (M3 spec §3.7, M5 spec §3.4)


class Problem(BaseModel):
    """An error response. `errors` comes with 422, `conflicts` with 409 `booking.conflict`, `occurrences` with 409
    `series.rejected`: each rejected occurrence with the problem a single booking at its times would have got."""

    status: int
    title: str
    code: str
    detail: str
    params: dict[str, Any]
    errors: list[ProblemItem] | None = None
    conflicts: list[dict[str, Any]] | None = None
    occurrences: list[RejectedOccurrence] | None = None


def problem_response(
    status: int,
    code: str,
    detail: str,
    params: Mapping[str, Any] | None = None,
    *,
    errors: Sequence[Mapping[str, Any]] | None = None,
    conflicts: Sequence[Mapping[str, Any]] | None = None,
    occurrences: Sequence[RejectedOccurrence] | None = None,
    headers: Mapping[str, str] | None = None,
) -> JSONResponse:
    body: dict[str, Any] = {
        "status": status,
        "title": status_phrase(status),
        "code": code,
        "detail": detail,
        "params": to_json_value(dict(params or {})),
    }
    if errors is not None:
        body["errors"] = to_json_value([dict(e) for e in errors])
    if conflicts is not None:
        body["conflicts"] = to_json_value([dict(c) for c in conflicts])
    if occurrences is not None:
        body["occurrences"] = [o.model_dump(mode="json") for o in occurrences]
    return JSONResponse(body, status_code=status, media_type=PROBLEM_JSON, headers=dict(headers or {}))


def _issue_item(issue: Issue) -> dict[str, Any]:
    return {
        "code": issue.code,
        "path": list(issue.path),
        "params": dict(issue.params),
        "overridable": issue.overridable,
    }


def _pydantic_item(error: Mapping[str, Any], body: Any = None) -> dict[str, Any]:
    loc: list[str | int] = list(error.get("loc", ()))
    source = loc[0] if loc and loc[0] in _SOURCES else None
    if source is not None:
        loc = loc[1:]
    if source == "body":
        loc = body_path(loc, body)
    if error.get("type") == "json_invalid":
        loc = []
    return _issue_item(pydantic_issue(error, loc))


def validation_problem(items: Sequence[Mapping[str, Any]], detail: str) -> JSONResponse:
    return problem_response(422, "validation_failed", detail, errors=items)


async def _scheduler_error(request: Request, error: Exception) -> JSONResponse:
    assert isinstance(error, SchedulerError)
    if isinstance(error, ValidationFailed):
        return validation_problem([_issue_item(i) for i in error.issues], error.detail)
    conflicts = error.conflicts if isinstance(error, Conflict) else None
    occurrences = error.occurrences if isinstance(error, SeriesRejected) else None
    return problem_response(
        error.status,
        error.code,
        error.detail,
        error.params,
        conflicts=conflicts,
        occurrences=occurrences,
        headers=error.headers,
    )


async def _request_validation_error(request: Request, error: Exception) -> JSONResponse:
    assert isinstance(error, RequestValidationError)
    items = [_pydantic_item(e, error.body) for e in error.errors()]
    first = items[0] if items else None
    detail = f"{first['code']} at {first['path']}" if first else "the request is invalid"
    return validation_problem(items, detail)


async def _http_error(request: Request, error: Exception) -> JSONResponse:
    assert isinstance(error, StarletteHTTPException)
    status = error.status_code
    code = _HTTP_CODES.get(status, status_phrase(status).lower().replace(" ", "_"))
    return problem_response(status, code, str(error.detail), headers=error.headers)


async def _database_error(request: Request, error: Exception) -> JSONResponse:
    """SQLite lets one write in at a time. A write that waited half a minute for a longer one, such as a large import,
    kept nothing, so it can simply be sent again: 503 with `Retry-After`. So can one that PostgreSQL ended for the sake
    of another one; we don't send it again ourselves, as a request may do more than its write (an email taken back).
    Any other error of the database is ours."""
    if write_conflict(error):
        said = "a %s request was ended for another write of the same data (SQLSTATE %s)"
        _log.warning(said, request.method, sqlstate(error))
        detail = "somebody else was changing the same data at that moment: nothing was saved, try again"
        headers = {"Retry-After": str(CONFLICT_RETRY_SECONDS)}
        return problem_response(503, "database.conflict", detail, headers=headers)
    if not database_busy(error):
        raise error
    _log.warning("a %s request kept nothing: another write held the database too long", request.method)
    detail = "another write is taking long, and the database lets one in at a time: nothing was kept, try again"
    return problem_response(503, "database.busy", detail, headers={"Retry-After": str(BUSY_RETRY_SECONDS)})


async def _unexpected_error(request: Request, error: Exception) -> JSONResponse:
    """Any other error: a 500 problem without the exception's text, which may hold anything. Starlette still raises
    it after this answer, so the server logs it with its traceback."""
    return problem_response(500, "internal_error", "internal error")


async def _client_gone(request: Request, error: Exception) -> Response:
    """The client went away before its whole request came: no error of ours, so no traceback in the server's log. Nobody
    reads the answer; its status is the one proxies log for this."""
    _log.debug("a client went away before its whole %s request came", request.method)
    return Response(status_code=499)


def install_problem_handlers(app: FastAPI) -> None:
    app.add_exception_handler(SchedulerError, _scheduler_error)
    app.add_exception_handler(RequestValidationError, _request_validation_error)
    app.add_exception_handler(StarletteHTTPException, _http_error)
    app.add_exception_handler(ClientDisconnect, _client_gone)
    # A statement's error, as SQLAlchemy raises it, and the driver's own, where a write begins.
    for raised in (OperationalError, sqlite3.OperationalError):
        app.add_exception_handler(raised, _database_error)
    app.add_exception_handler(Exception, _unexpected_error)

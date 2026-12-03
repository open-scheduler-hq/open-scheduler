"""Errors as RFC 9457 problems (`application/problem+json`) with a stable `code` and `params` (spec §5.6).

`type` is left out, which means `about:blank`; `title` is the HTTP status phrase as RFC 9110 names it. Validation
errors from FastAPI and Pydantic become 422 `validation_failed`, one item per problem: our own codes
(`time.missing_offset`, `time.unknown_zone`, `value.invalid`) stay, every other Pydantic error becomes `value.invalid`
with the Pydantic type as `params.reason`. An item's `path` points into the JSON that was sent: parts Pydantic adds
that aren't in it, such as a union's tag (`rules/0/duration/min`), are left out (`rules/0/min`).
"""

from collections.abc import Mapping, Sequence
from decimal import Decimal
from http import HTTPStatus
from typing import Any, cast

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from starlette.exceptions import HTTPException as StarletteHTTPException

from ..engine.fields import Issue
from ..errors import Conflict, SchedulerError, SeriesRejected, ValidationFailed
from ..schemas import RejectedOccurrence, to_json_value

__all__ = ["PROBLEM_JSON", "Problem", "ProblemItem", "install_problem_handlers", "problem_response"]

PROBLEM_JSON = "application/problem+json"

_OWN_CODES = frozenset({"time.missing_offset", "time.unknown_zone", "value.invalid"})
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
    return {"code": issue.code, "path": list(issue.path), "params": dict(issue.params)}


def _plain(value: Any) -> Any:
    if value is None or isinstance(value, str | int | float | bool | Decimal):
        return value
    if isinstance(value, list | tuple):
        return [_plain(v) for v in value]  # pyright: ignore[reportUnknownVariableType]
    return str(value)


_ABSENT = object()


def _child(node: object, part: str | int) -> object:
    """`node[part]` of a JSON value, or `_ABSENT`."""
    if isinstance(node, dict) and isinstance(part, str):
        return cast(dict[str, object], node).get(part, _ABSENT)
    if isinstance(node, list) and isinstance(part, int):
        items = cast(list[object], node)
        return items[part] if 0 <= part < len(items) else _ABSENT
    return _ABSENT


def _body_path(loc: Sequence[str | int], body: object) -> list[str | int]:
    """`loc` without the parts that aren't in `body`, the JSON that was sent. The last part always stays: it may
    name a property that's missing."""
    path: list[str | int] = []
    node = body
    for position, part in enumerate(loc):
        child = _child(node, part)
        if child is not _ABSENT:
            node = child
        elif position < len(loc) - 1:
            continue  # added by Pydantic, such as a union's tag
        path.append(part)
    return path


def _pydantic_item(error: Mapping[str, Any], body: Any = None) -> dict[str, Any]:
    loc: list[str | int] = list(error.get("loc", ()))
    source = loc[0] if loc and loc[0] in _SOURCES else None
    if source is not None:
        loc = loc[1:]
    if source == "body":
        loc = _body_path(loc, body)
    kind = str(error.get("type", "value_error"))
    if kind == "json_invalid":
        loc = []
    code = kind if kind in _OWN_CODES else "value.invalid"
    params: dict[str, Any] = {} if kind in _OWN_CODES else {"reason": kind}
    context: Mapping[str, Any] = error.get("ctx") or {}
    params.update({key: _plain(value) for key, value in context.items() if key != "error"})
    return {"code": code, "path": loc, "params": params}


def validation_problem(items: Sequence[Mapping[str, Any]], detail: str) -> JSONResponse:
    return problem_response(422, "validation_failed", detail, errors=items)


async def _scheduler_error(request: Request, error: Exception) -> JSONResponse:
    assert isinstance(error, SchedulerError)
    if isinstance(error, ValidationFailed):
        return validation_problem([_issue_item(i) for i in error.issues], error.detail)
    conflicts = error.conflicts if isinstance(error, Conflict) else None
    occurrences = error.occurrences if isinstance(error, SeriesRejected) else None
    return problem_response(
        error.status, error.code, error.detail, error.params, conflicts=conflicts, occurrences=occurrences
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


def install_problem_handlers(app: FastAPI) -> None:
    app.add_exception_handler(SchedulerError, _scheduler_error)
    app.add_exception_handler(RequestValidationError, _request_validation_error)
    app.add_exception_handler(StarletteHTTPException, _http_error)

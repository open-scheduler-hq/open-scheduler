"""`POST /v1/plugins/ai/mcp` (M9 spec §5.2): MCP over Streamable HTTP, stateless, one JSON
answer per request. Bearer tokens only (a browser's cookie never reaches the tools), and only while the organization
has MCP on. Each tool call counts against the person's 60 a minute."""

import json
import logging
from datetime import timedelta
from typing import Any, Final, cast

from fastapi import Request, Response
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

from open_scheduler.api.problems import BUSY_RETRY_SECONDS, CONFLICT_RETRY_SECONDS
from open_scheduler.errors import TooManyRequests
from open_scheduler.plugins import RAW_BODY, Public, Session, credential_of, router
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import database_busy, write_conflict

from ..limits import check_throttle
from ..messages import MESSAGES
from ..plugin import ai_plugin
from ..settings import effective
from .protocol import INVALID_REQUEST, PARSE_ERROR, SERVER_ERROR, ToolCaller, error, handle, tool_result
from .tools import tool_caller

__all__ = ["MAX_BODY", "PER_MINUTE", "mcp_routes"]

mcp_routes = router()
_log = logging.getLogger("open_scheduler_ai")

MAX_BODY: Final = 1024 * 1024
PER_MINUTE: Final = 60
A_MOMENT: Final = 0.25  # seconds a call waits to be counted: an ordinary write takes some milliseconds
_BUSY: Final = "The server is busy with a large import or change, so nothing was saved; try again in a minute."
_CONFLICT: Final = "Somebody else was changing the same data at that moment, so nothing was saved; try again."
_JSON_RPC = {"schema": {"type": "object", "additionalProperties": True}}
_OPENAPI: dict[str, Any] = {
    RAW_BODY: True,
    "requestBody": {"required": True, "content": {"application/json": _JSON_RPC}},
}
_RESPONSES: dict[int | str, dict[str, Any]] = {
    200: {"description": "The JSON-RPC response.", "content": {"application/json": _JSON_RPC}},
    202: {"description": "A notification or a response object: accepted, no body."},
    400: {
        "description": "A body that isn't one JSON-RPC object: -32700 or -32600.",
        "content": {"application/json": _JSON_RPC},
    },
    403: {
        "description": "`ai.mcp_bearer_only` or `ai.mcp_off`, as a JSON-RPC error whose `data` is the problem.",
        "content": {"application/json": _JSON_RPC},
    },
}


def _refusal(code: str) -> JSONResponse:
    sentence = MESSAGES["en"][code]
    problem: dict[str, Any] = {"status": 403, "title": "Forbidden", "code": code, "detail": sentence, "params": {}}
    return JSONResponse(error(None, SERVER_ERROR, sentence, problem), status_code=403)


def _later(code: str, message: str, seconds: int) -> dict[str, Any]:
    """A tool error that says when to try again."""
    return tool_result({"error": {"code": code, "message": message, "params": {"retry_after": seconds}}}, is_error=True)


def _throttled(session: SchedulerSession, scheduler: Scheduler, caller: ToolCaller) -> ToolCaller:
    """`caller`, each tool call counted first; past the limit, a tool error with `retry_after` (decision 9), and so for
    a tool that writes while another write holds SQLite's one write lock (one that only reads isn't held up by it), or
    that PostgreSQL ended for the sake of another write."""

    def call(name: str, arguments: dict[str, Any]) -> dict[str, Any] | None:
        try:
            check_throttle(
                scheduler, session.tenant_id, session.user.id, "mcp", PER_MINUTE, timedelta(minutes=1), wait=A_MOMENT
            )
            return caller.call(name, arguments)
        except TooManyRequests as refused:
            wait = int(refused.headers.get("Retry-After", "60"))
            return _later("ai.throttled", MESSAGES["en"]["ai.throttled"], wait)
        except Exception as error:
            if write_conflict(error):
                _log.warning("the MCP tool %.100s was ended for another write of the same data", name)
                return _later("database.conflict", _CONFLICT, CONFLICT_RETRY_SECONDS)
            if not database_busy(error):
                raise
            _log.warning("the MCP tool %.100s kept nothing: another write held the database too long", name)
            return _later("database.busy", _BUSY, BUSY_RETRY_SECONDS)

    return ToolCaller(tools=caller.tools, call=call, version=caller.version, instructions=caller.instructions)


async def _body(request: Request) -> bytes | None:
    chunks: list[bytes] = []
    received = 0
    async for chunk in request.stream():
        received += len(chunk)
        if received > MAX_BODY:
            return None
        chunks.append(chunk)
    return b"".join(chunks)


@mcp_routes.post("/mcp", openapi_extra=_OPENAPI, response_class=Response, responses=_RESPONSES)
async def mcp(request: Request, session: Session, scheduler: Public) -> Response:
    """The MCP server (spec §5): `initialize`, `ping`, `tools/list` and `tools/call`, as the token's person. Speaks
    protocol versions 2025-03-26 to 2025-11-25, without sessions. 403 `ai.mcp_bearer_only` for anything but an API
    token in `Authorization`, 403 `ai.mcp_off` unless the organization turned MCP on, both as JSON-RPC errors."""
    credential = await run_in_threadpool(credential_of, request)
    if credential is None or credential.kind != "bearer":
        return _refusal("ai.mcp_bearer_only")
    found = await run_in_threadpool(effective, scheduler, ai_plugin(scheduler.plugins), session.tenant_id)
    if not found.mcp:
        return _refusal("ai.mcp_off")
    body = await _body(request)
    if body is None:
        return JSONResponse(error(None, INVALID_REQUEST, "Invalid request: the body is too large"), status_code=413)
    try:
        message: object = json.loads(body)
    except (ValueError, UnicodeDecodeError, RecursionError):  # nested deeper than Python recurses
        return JSONResponse(error(None, PARSE_ERROR, "Parse error: the body isn't JSON"), status_code=400)
    caller = _throttled(session, scheduler, tool_caller(session, scheduler, read_only=credential.read_only))
    answer = await run_in_threadpool(handle, message, caller)
    if answer is None:
        return Response(status_code=202)
    failed: object = answer.get("error")
    code = cast(dict[str, Any], failed).get("code") if isinstance(failed, dict) else None
    status = 400 if code in (PARSE_ERROR, INVALID_REQUEST) else 200
    return JSONResponse(answer, status_code=status)


@mcp_routes.api_route("/mcp", methods=["GET", "DELETE"], include_in_schema=False)
def mcp_other(session: Session) -> Response:
    """No stream to open and no session to end: POST only."""
    return Response(status_code=405, headers={"Allow": "POST"})

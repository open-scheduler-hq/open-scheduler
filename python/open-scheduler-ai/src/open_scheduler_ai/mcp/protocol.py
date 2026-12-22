"""MCP's JSON-RPC, stateless, in the handshake era (M9 spec §5.2). Pure of HTTP: `handle`
answers one parsed message, or None where HTTP answers 202 with no body.

We speak protocol versions 2025-03-26, 2025-06-18 and 2025-11-25: `initialize` answers the client's version when it's
one of them, else the latest. Newer clients first probe `server/discover` (the "modern" era, 2026-07-28); it answers
"method not found", and they fall back to `initialize`. No session: every request stands alone."""

import json
import logging
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any, Final, cast

__all__ = [
    "INTERNAL_ERROR",
    "INVALID_PARAMS",
    "INVALID_REQUEST",
    "LATEST",
    "METHOD_NOT_FOUND",
    "PARSE_ERROR",
    "SERVER_ERROR",
    "VERSIONS",
    "ToolCaller",
    "error",
    "handle",
    "tool_result",
]

_log = logging.getLogger("open_scheduler_ai")

VERSIONS: Final = ("2025-03-26", "2025-06-18", "2025-11-25")
LATEST: Final = "2025-11-25"
PARSE_ERROR: Final = -32700
INVALID_REQUEST: Final = -32600
METHOD_NOT_FOUND: Final = -32601
INVALID_PARAMS: Final = -32602
INTERNAL_ERROR: Final = -32603
SERVER_ERROR: Final = -32001  # the route's refusals (decision 9): the problem goes in `data`


@dataclass(frozen=True)
class ToolCaller:
    """What a request may use: `tools()` the descriptors for `tools/list`; `call(name, arguments)` a tool's result
    (`tool_result`), or None for a tool that isn't there."""

    tools: Callable[[], list[dict[str, Any]]]
    call: Callable[[str, dict[str, Any]], dict[str, Any] | None]
    version: str
    instructions: str


def error(id: object, code: int, message: str, data: object = None) -> dict[str, Any]:
    body: dict[str, Any] = {"code": code, "message": message}
    if data is not None:
        body["data"] = data
    return {"jsonrpc": "2.0", "id": id, "error": body}


def _result(id: object, result: dict[str, Any]) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": id, "result": result}


def tool_result(value: Mapping[str, Any], *, is_error: bool = False) -> dict[str, Any]:
    """A tool's answer (decision 10): the object as text, for clients that read text, and as structured content."""
    text = json.dumps(value, ensure_ascii=False, separators=(",", ":"), default=str)
    return {"content": [{"type": "text", "text": text}], "structuredContent": dict(value), "isError": is_error}


def _initialize(params: Mapping[str, Any], caller: ToolCaller) -> dict[str, Any]:
    asked = params.get("protocolVersion")
    return {
        "protocolVersion": asked if asked in VERSIONS else LATEST,
        "capabilities": {"tools": {"listChanged": False}},
        "serverInfo": {"name": "open-scheduler", "title": "Open Scheduler", "version": caller.version},
        "instructions": caller.instructions,
    }


def handle(message: object, caller: ToolCaller) -> dict[str, Any] | None:
    """The answer to one JSON-RPC message: a response, or None for a notification or a response object (HTTP 202).
    A batch (an array) and anything that isn't a request are -32600; the route answers those, and -32700, with 400."""
    if not isinstance(message, dict):
        return error(None, INVALID_REQUEST, "Invalid request: send one JSON-RPC object")
    found = cast(dict[str, Any], message)
    unfit = _unfit(found)
    if unfit is not None:  # not even its id can be echoed
        return error(None, INVALID_REQUEST, f"Invalid request: {unfit}")
    id: object = found.get("id")
    if found.get("jsonrpc") != "2.0":
        return error(id if _valid_id(id) else None, INVALID_REQUEST, 'Invalid request: jsonrpc must be "2.0"')
    method = found.get("method")
    if method is None and ("result" in found or "error" in found):
        return None  # a response to something we never ask: nothing to say
    if not isinstance(method, str):
        return error(id if _valid_id(id) else None, INVALID_REQUEST, "Invalid request: no method")
    if "id" not in found:
        return None  # a notification (notifications/initialized, cancelled, …): nothing to answer
    if not _valid_id(id):
        return error(None, INVALID_REQUEST, "Invalid request: the id must be a string or a number")
    params = found.get("params", {})
    if not isinstance(params, dict):
        return error(id, INVALID_PARAMS, "Invalid params: params must be an object")
    params = cast(dict[str, Any], params)
    match method:
        case "initialize":
            if not isinstance(params.get("protocolVersion"), str):
                return error(id, INVALID_PARAMS, "Invalid params: protocolVersion is required")
            return _result(id, _initialize(params, caller))
        case "ping":
            return _result(id, {})
        case "tools/list":
            return _result(id, {"tools": caller.tools()})
        case "tools/call":
            name, arguments = params.get("name"), params.get("arguments", {})
            if not isinstance(name, str) or not isinstance(arguments, dict):
                return error(id, INVALID_PARAMS, "Invalid params: name must be a string and arguments an object")
            try:
                answer = caller.call(name, cast(dict[str, Any], arguments))
            except Exception:
                _log.exception("the MCP tool %.100s failed", name)
                return error(id, INTERNAL_ERROR, "Internal error")
            if answer is None:
                return error(id, INVALID_PARAMS, f"Unknown tool: {name[:100]}")
            return _result(id, answer)
        case _:
            return error(id, METHOD_NOT_FOUND, f"Method not found: {method[:100]}")


def _unfit(message: object) -> str | None:
    """Why no answer could carry the message's strings, or None: a string, a key too, that isn't valid Unicode (JSON
    may escape half of a UTF-16 pair, `"\\ud800"`, which no UTF-8 answer, log line or database holds), or nesting
    deeper than Python recurses."""
    try:
        json.dumps(message, ensure_ascii=False).encode()
    except UnicodeEncodeError:
        return "a string isn't valid Unicode (a lone surrogate)"
    except RecursionError:
        return "the message is nested too deeply"
    return None


def _valid_id(id: object) -> bool:
    return isinstance(id, str) or (isinstance(id, int) and not isinstance(id, bool))

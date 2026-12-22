"""MCP's JSON-RPC over HTTP (M9 spec §5.2): stateless, the handshake era, bearer tokens only,
only while the organization has it on, and 60 tool calls a minute. The tools here are a stub (`echo`)."""

from collections.abc import Generator
from contextlib import contextmanager
from typing import Any

import pytest

from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database
from open_scheduler_ai.mcp import routes as mcp_routes
from open_scheduler_ai.mcp.protocol import ToolCaller, tool_result

from ..helpers import Env, Hooks, call, client_for, own_key

PATH = "/v1/plugins/ai/mcp"
ECHO = {"name": "echo", "description": "Says it back.", "inputSchema": {"type": "object"}}


def stub(session: SchedulerSession, scheduler: Scheduler, *, read_only: bool) -> ToolCaller:
    def run(name: str, arguments: dict[str, Any]) -> dict[str, Any] | None:
        if name != "echo":
            return None
        if arguments.get("fail"):
            raise RuntimeError("the tool's bug")
        return tool_result({"said": arguments.get("text"), "read_only": read_only, "user": session.user.id})

    return ToolCaller(tools=lambda: [ECHO], call=run, version="0.0.0", instructions="Test.")


@pytest.fixture(autouse=True)
def echo_tools(monkeypatch: pytest.MonkeyPatch) -> None:  # this module's tests only
    monkeypatch.setattr(mcp_routes, "tool_caller", stub)


@contextmanager
def on(db: Database, environ: dict[str, str] | None = None, hooks: Hooks | None = None) -> Generator[Env]:
    with client_for(db, environ, hooks=hooks) as env:
        call(env.client, "PUT", "/settings", own_key(mcp=True), status=200)
        yield env


def rpc(
    env: Env, method: str, params: Any = None, *, id: Any = 1, status: int = 200, headers: dict[str, str] | None = None
) -> Any:
    message: dict[str, Any] = {"jsonrpc": "2.0", "method": method}
    if id is not None:
        message["id"] = id
    if params is not None:
        message["params"] = params
    response = env.client.post(PATH, json=message, headers=headers or {})
    assert response.status_code == status, response.text
    return response.json() if response.content else None


def initialize(env: Env, version: str) -> Any:
    params = {"protocolVersion": version, "capabilities": {}, "clientInfo": {"name": "test", "version": "1"}}
    return env.client.post(PATH, json={"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": params})


def test_initialize_answers_the_clients_version_when_it_knows_it(db: Database) -> None:
    with on(db) as env:
        for asked, answered in (
            ("2025-06-18", "2025-06-18"),
            ("2025-11-25", "2025-11-25"),
            ("2025-03-26", "2025-03-26"),
            ("2024-11-05", "2025-11-25"),
            ("2099-01-01", "2025-11-25"),
        ):
            response = initialize(env, asked)
            assert response.status_code == 200 and "mcp-session-id" not in response.headers
            result = response.json()["result"]
            assert result["protocolVersion"] == answered
            assert result["capabilities"] == {"tools": {"listChanged": False}}
            assert result["serverInfo"]["name"] == "open-scheduler" and result["instructions"] == "Test."
        assert rpc(env, "server/discover", {})["error"]["code"] == -32601  # modern clients fall back


def test_the_rest_of_json_rpc(db: Database) -> None:
    with on(db) as env:
        assert rpc(env, "notifications/initialized", id=None, status=202) is None
        response = env.client.post(PATH, json={"jsonrpc": "2.0", "id": 9, "result": {}})
        assert response.status_code == 202 and response.content == b""
        assert rpc(env, "ping") == {"jsonrpc": "2.0", "id": 1, "result": {}}
        assert rpc(env, "ping", id="a")["id"] == "a"
        assert rpc(env, "resources/list")["error"]["code"] == -32601
        assert rpc(env, "tools/call", {"name": 3})["error"]["code"] == -32602
        assert rpc(env, "tools/call", {"name": "nope", "arguments": {}})["error"]["code"] == -32602
        assert rpc(env, "tools/call", ["echo"])["error"]["code"] == -32602
        assert rpc(env, "initialize", {})["error"]["code"] == -32602
        broken = env.client.post(PATH, content=b"{not json", headers={"Content-Type": "application/json"})
        assert broken.status_code == 400 and broken.json()["error"]["code"] == -32700
        batch = env.client.post(PATH, json=[{"jsonrpc": "2.0", "id": 1, "method": "ping"}])
        assert batch.status_code == 400 and batch.json()["error"]["code"] == -32600
        old = env.client.post(PATH, json={"jsonrpc": "1.0", "id": 1, "method": "ping"})
        assert old.status_code == 400 and old.json()["error"]["code"] == -32600
        for method in ("GET", "DELETE"):
            answer = env.client.request(method, PATH)
            assert answer.status_code == 405 and answer.headers["allow"] == "POST"


def test_a_body_nested_deeper_than_python_recurses_is_a_parse_error(db: Database) -> None:
    """About 200,000 `[` (under the 1 MiB cap) raised `RecursionError`, a 500."""
    with on(db) as env:
        deep = env.client.post(PATH, content=b"[" * 200_000, headers={"Content-Type": "application/json"})
        assert deep.status_code == 400 and deep.json()["error"]["code"] == -32700


@pytest.mark.parametrize(
    "body",
    [
        b'{"jsonrpc":"2.0","id":1,"method":"\\ud800"}',
        b'{"jsonrpc":"2.0","id":"\\ud800","method":"ping"}',
        b'{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"\\ud800","arguments":{}}}',
        b'{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"echo","arguments":{"text":"\\udfff"}}}',
        b'{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"echo","arguments":{"\\ud800":1}}}',
    ],
)
def test_a_lone_surrogate_anywhere_is_an_invalid_request_never_a_500(db: Database, body: bytes) -> None:
    """JSON may escape half of a UTF-16 pair; no answer that echoes it can be written as UTF-8 (it raised
    `UnicodeEncodeError`, a 500). A whole pair is a character like any other."""
    with on(db) as env:
        response = env.client.post(PATH, content=body, headers={"Content-Type": "application/json"})
        assert response.status_code == 400, response.text
        assert response.json()["error"]["code"] == -32600 and response.json()["id"] is None
        paired = b'{"jsonrpc":"2.0","id":"\\ud83d\\ude00","method":"ping"}'
        answer = env.client.post(PATH, content=paired, headers={"Content-Type": "application/json"})
        assert answer.status_code == 200 and answer.json()["id"] == "\U0001f600"


def test_tools_are_listed_and_called_as_the_tokens_person(db: Database) -> None:
    with on(db) as env:
        assert rpc(env, "tools/list", {})["result"] == {"tools": [ECHO]}
        result = rpc(env, "tools/call", {"name": "echo", "arguments": {"text": "hi"}})["result"]
        assert result["isError"] is False
        assert result["structuredContent"] == {"said": "hi", "read_only": False, "user": "olivia"}
        assert result["content"] == [{"type": "text", "text": '{"said":"hi","read_only":false,"user":"olivia"}'}]
        read_only = rpc(env, "tools/call", {"name": "echo", "arguments": {}}, headers={"X-Credential": "bearer-ro"})
        assert read_only["result"]["structuredContent"]["read_only"] is True
        failed = rpc(env, "tools/call", {"name": "echo", "arguments": {"fail": True}})
        assert failed["error"] == {"code": -32603, "message": "Internal error"}


def refused(response: Any, code: str) -> None:
    assert response.status_code == 403, response.text
    body = response.json()
    assert body["jsonrpc"] == "2.0" and body["id"] is None
    assert body["error"]["code"] == -32001 and body["error"]["data"]["code"] == code
    assert body["error"]["message"] == body["error"]["data"]["detail"]


def test_done_when_16_mcp_is_off_until_turned_on(db: Database) -> None:
    with client_for(db) as env:
        refused(initialize(env, "2025-06-18"), "ai.mcp_off")
        call(env.client, "PUT", "/settings", own_key(), status=200)
        refused(initialize(env, "2025-06-18"), "ai.mcp_off")
        call(env.client, "PUT", "/settings", own_key(mcp=True), status=200)
        assert initialize(env, "2025-06-18").status_code == 200
    with on(db, {"OPEN_SCHEDULER_AI_FEATURES": "setup,booking"}) as env:
        refused(initialize(env, "2025-06-18"), "ai.mcp_off")  # the instance offers no MCP


class NoCredential(Hooks):
    request_credential = None  # pyright: ignore[reportAssignmentType]  # hooks without it


def test_done_when_15_a_cookie_never_reaches_the_tools(db: Database) -> None:
    with on(db) as env:
        response = env.client.post(
            PATH, json={"jsonrpc": "2.0", "id": 1, "method": "ping"}, headers={"X-Credential": "cookie"}
        )
        refused(response, "ai.mcp_bearer_only")
        anonymous = env.client.post(PATH, json={"jsonrpc": "2.0", "id": 1, "method": "ping"}, headers={"X-User": ""})
        assert anonymous.status_code == 401
    with on(db, hooks=NoCredential()) as env:
        refused(initialize(env, "2025-06-18"), "ai.mcp_bearer_only")


def test_sixty_tool_calls_a_minute_then_a_tool_error(db: Database) -> None:
    with on(db) as env:
        env.clock.at = env.clock.at.replace(second=0)
        for _ in range(60):
            assert rpc(env, "tools/call", {"name": "echo", "arguments": {}})["result"]["isError"] is False
        rpc(env, "ping")
        rpc(env, "tools/list", {})
        result = rpc(env, "tools/call", {"name": "echo", "arguments": {}})["result"]
        assert result["isError"] is True
        failure = result["structuredContent"]["error"]
        assert failure["code"] == "ai.throttled" and failure["params"] == {"retry_after": 60}
        env.clock.move(minutes=1)
        assert rpc(env, "tools/call", {"name": "echo", "arguments": {}})["result"]["isError"] is False

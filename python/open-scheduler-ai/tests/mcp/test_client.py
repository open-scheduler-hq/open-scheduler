"""The route through the reference MCP client (`mcp`, a test dependency; M9 spec §8): its default mode, which probes
`server/discover` first and falls back to the handshake, and its legacy mode."""

from collections.abc import Awaitable, Callable
from typing import Any, cast

import anyio
import httpx2
import pytest
from mcp.client.client import Client
from mcp.client.streamable_http import streamable_http_client

from open_scheduler.storage import Database
from open_scheduler_ai.mcp import routes as mcp_routes

from ..booking.world import ANNA
from ..helpers import ADMIN, Env, call, client_for, own_key
from .test_protocol import stub
from .test_tools import mcp_world

URL = "http://testserver/v1/plugins/ai/mcp"


@pytest.fixture
def echo_tools(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(mcp_routes, "tool_caller", stub)


def through_client(
    env: Env,
    mode: str,
    work: Callable[[Client], Awaitable[Any]],
    user: str = ADMIN,
    *,
    tenant: str = "acme",
    credential: str = "bearer",
) -> Any:
    async def run() -> Any:
        http = httpx2.AsyncClient(
            transport=httpx2.ASGITransport(app=env.client.app),
            headers={"Authorization": "Bearer test", "X-User": user, "X-Tenant": tenant, "X-Credential": credential},
        )
        async with http, Client(streamable_http_client(URL, http_client=http), mode=mode) as client:
            return await work(client)

    return anyio.run(run)


@pytest.mark.usefixtures("echo_tools")
@pytest.mark.parametrize("mode", ["auto", "legacy"])
def test_the_reference_client_lists_and_calls_the_tools(db: Database, mode: str) -> None:
    with client_for(db) as env:
        call(env.client, "PUT", "/settings", own_key(mcp=True), status=200)

        async def work(client: Client) -> Any:
            tools = await client.list_tools()
            result = await client.call_tool("echo", {"text": "hi"})
            return [tool.name for tool in tools.tools], result

        names, result = through_client(env, mode, work)
        assert names == ["echo"]
        assert result.is_error is False and result.structured_content == {
            "said": "hi",
            "read_only": False,
            "user": ADMIN,
        }


@pytest.mark.usefixtures("echo_tools")
@pytest.mark.parametrize("mode", ["auto", "legacy"])
def test_with_mcp_off_the_clients_error_names_the_code(db: Database, mode: str) -> None:
    with client_for(db) as env:

        async def work(client: Client) -> Any:
            return await client.list_tools()

        with pytest.raises(BaseException) as raised:
            through_client(env, mode, work)
        assert "'code': 'ai.mcp_off'" in repr(raised.value), repr(raised.value)  # the problem, in the error's data


def test_the_real_tools_through_the_reference_client(db: Database) -> None:
    with mcp_world(db) as w:
        equipment = w.workspaces["equipment"]["id"]
        scope = w.resources["equipment"]["Confocal microscope"]
        kind = w.types["equipment"]["Booking"]

        async def work(client: Client) -> Any:
            tools = (await client.list_tools()).tools
            listed = await client.call_tool("list_workspaces", {})
            free = await client.call_tool(
                "find_free_time",
                {
                    "workspace_id": equipment,
                    "resource_ids": [scope],
                    "from": "2026-12-14",
                    "to": "2026-12-19",
                    "length": "PT2H",
                    "booking_type_id": kind,
                },
            )
            slot = cast(dict[str, Any], free.structured_content)["slots"][0]
            proposed = await client.call_tool(
                "propose_booking",
                {
                    "workspace_id": equipment,
                    "booking_type": kind,
                    "resources": [{"id": scope}],
                    "start": slot["start"],
                    "end": slot["end"],
                },
            )
            return tools, listed, proposed

        tools, listed, proposed = through_client(w.env, "auto", work, ANNA)
        assert len(tools) == 10
        hints = {t.name: t.annotations for t in tools}
        assert hints["find_free_time"] is not None and hints["find_free_time"].read_only_hint is True
        assert hints["propose_booking"] is not None and hints["propose_booking"].read_only_hint is False
        assert equipment in {item["id"] for item in cast(dict[str, Any], listed.structured_content)["workspaces"]}
        assert proposed.is_error is False
        assert cast(dict[str, Any], proposed.structured_content)["check"]["ok"] is True

        async def reader(client: Client) -> Any:
            tools = (await client.list_tools()).tools
            refused = await client.call_tool(
                "propose_cancellation", {"booking_id": "00000000-0000-0000-0000-000000000001"}
            )
            return tools, refused

        tools, refused = through_client(w.env, "legacy", reader, ANNA, credential="bearer-ro")
        assert len(tools) == 8 and refused.is_error is True
        assert cast(dict[str, Any], refused.structured_content)["error"]["code"] == "ai.mcp_read_only"
        call(w.env.client, "PUT", "/settings", {"mcp": True}, status=200, headers={"X-Tenant": "globex"})

        async def workspaces(client: Client) -> Any:
            return (await client.call_tool("list_workspaces", {})).structured_content

        theirs = through_client(w.env, "auto", workspaces, ADMIN, tenant="globex")
        assert cast(dict[str, Any], theirs)["workspaces"] == []

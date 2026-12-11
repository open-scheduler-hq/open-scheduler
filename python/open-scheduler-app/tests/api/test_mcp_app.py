"""MCP in the app (M9 spec §5.2; part D plan, decisions 5 and 6): API tokens reach the route, a read-only one too
(MCP's reads are POSTs); a browser session never does, even with its CSRF token."""

from typing import Any

import pytest

from open_scheduler_ai.testing import FakeProvider

from .conftest import ORG, World, problem
from .test_instance_ai import with_ai
from .test_tokens import alice_in_acme, as_token, make_token

MCP = "/api/v1/plugins/ai/mcp"
INITIALIZE: dict[str, Any] = {
    "jsonrpc": "2.0",
    "id": 1,
    "method": "initialize",
    "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "t", "version": "1"}},
}


def test_tokens_reach_mcp_and_a_session_never_does(world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    with_ai(monkeypatch, fake=FakeProvider())
    _, acme, session = alice_in_acme(world)
    named = {ORG: str(acme)}  # a cookie write to the library names its organization
    turned = world.call("PUT", "/api/v1/plugins/ai/settings", {"mcp": True}, session=session, headers=named)
    assert turned.status_code == 200, turned.text
    refused = world.call("POST", MCP, INITIALIZE, session=session, headers=named)
    assert refused.status_code == 403, refused.text
    assert refused.json()["error"]["data"]["code"] == "ai.mcp_bearer_only"
    for read_only in (False, True):
        token = make_token(world, session, name=f"Assistant {read_only}", read_only=read_only)
        answer = as_token(world, "POST", MCP, token, INITIALIZE)
        assert answer.status_code == 200, answer.text
        assert answer.json()["result"]["protocolVersion"] == "2025-06-18"
    reader = make_token(world, session, name="Reader", read_only=True)
    problem(as_token(world, "PUT", MCP, reader, INITIALIZE), 403, "token.read_only")


def test_a_proposals_link_opens_its_workspace_in_the_organization(world: World) -> None:
    from open_scheduler_app.ai import AppAiHost
    from open_scheduler_app.hooks import INSTANCE_TENANT

    host = AppAiHost(world.state)
    base = world.state.settings.public_url
    acme = "0190e9a8-0000-7000-8000-000000000001"
    link = host.proposal_link(acme, "w-1", "p 1")
    assert link == f"{base}/o/{acme}/w/w-1?proposal=p+1"
    assert host.proposal_link(INSTANCE_TENANT, "w-1", "p-1") is None

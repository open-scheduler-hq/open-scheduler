"""Tenant isolation for every route of the plugin (CLAUDE.md §4.12): `acme` sets everything up and starts a setup;
`globex`, with an admin of its own, sees and changes nothing of it. Runs on SQLite and, when set, PostgreSQL."""

import json
import uuid
from collections.abc import Callable
from datetime import timedelta
from pathlib import Path
from typing import Any

from open_scheduler.storage import Database
from open_scheduler_ai.models import AiProposal
from open_scheduler_ai.testing import FakeProvider

from .helpers import ADMIN, ANTHROPIC_KEY, Env, call, client_for, own_key

GLOBEX = {"X-Tenant": "globex"}
Probe = Callable[[Env, str], None]
PROBES: dict[tuple[str, str], Probe] = {}


def probe(method: str, path: str) -> Callable[[Probe], Probe]:
    def register(found: Probe) -> Probe:
        PROBES[(method, path)] = found
        return found

    return register


@probe("get", "/v1/plugins/ai/status")
def _(env: Env, setup_id: str) -> None:
    assert call(env.client, "GET", "/status", status=200, headers=GLOBEX) == {
        "setup": False,
        "booking": False,
        "mcp": False,
    }


@probe("get", "/v1/plugins/ai/settings")
def _(env: Env, setup_id: str) -> None:
    found = call(env.client, "GET", "/settings", status=200, headers=GLOBEX)
    assert (found["mode"], found["provider"], found["key_set"], found["key_hint"]) == (None, None, False, None)


@probe("put", "/v1/plugins/ai/settings")
def _(env: Env, setup_id: str) -> None:
    call(env.client, "PUT", "/settings", {"setup_on": False}, status=200, headers=GLOBEX)
    mine = call(env.client, "GET", "/settings", status=200)
    assert (mine["setup_on"], mine["key_set"]) == (True, True)  # acme's untouched


@probe("post", "/v1/plugins/ai/settings/test")
def _(env: Env, setup_id: str) -> None:
    """globex has no key: its test can't use acme's."""
    response = env.client.post("/v1/plugins/ai/settings/test", headers=GLOBEX)
    assert response.status_code == 409 and response.json()["code"] == "ai.not_configured"
    assert ANTHROPIC_KEY not in response.text


@probe("get", "/v1/plugins/ai/usage")
def _(env: Env, setup_id: str) -> None:
    assert call(env.client, "GET", "/usage", status=200, headers=GLOBEX) == {"months": []}


@probe("get", "/v1/plugins/ai/models")
def _(env: Env, setup_id: str) -> None:
    assert call(env.client, "GET", "/models", status=200, headers=GLOBEX) == {"models": []}


@probe("post", "/v1/plugins/ai/setup")
def _(env: Env, setup_id: str) -> None:
    response = env.client.post("/v1/plugins/ai/setup", json={"description": "d"}, headers=GLOBEX)
    assert response.status_code == 409 and response.json()["code"] == "ai.not_configured"


@probe("get", "/v1/plugins/ai/setup/{setup_id}")
def _(env: Env, setup_id: str) -> None:
    found = call(env.client, "GET", f"/setup/{setup_id}", status=404, headers=GLOBEX)
    assert found["code"] == "ai.setup_not_found"


@probe("delete", "/v1/plugins/ai/setup/{setup_id}")
def _(env: Env, setup_id: str) -> None:
    call(env.client, "DELETE", f"/setup/{setup_id}", status=404, headers=GLOBEX)
    assert call(env.client, "GET", f"/setup/{setup_id}", status=200)["state"] == "done"


@probe("post", "/v1/plugins/ai/bookings/propose")
def _(env: Env, setup_id: str) -> None:
    """globex can't name acme's workspace: 404 before any call, even with acme's key in the same database."""
    workspace = env.client.post("/v1/workspaces", json={"name": "Acme's", "time_zone": "Europe/Berlin"}).json()["id"]
    calls = len(env.made.fake.requests)
    body = {"workspace_id": workspace, "text": "tomorrow"}
    found = call(env.client, "POST", "/bookings/propose", body, status=404, headers=GLOBEX)
    assert found["code"] == "not_found" and len(env.made.fake.requests) == calls


def acme_proposal(env: Env) -> str:
    """A proposal of acme's admin, written straight to the table (the MCP tools store them), in a workspace the admin
    sees: the list leaves out (and deletes) those of any other."""
    now = env.clock()
    made = env.client.post("/v1/workspaces", json={"name": "Acme's"})
    assert made.status_code == 201, made.text
    with env.scheduler.db.session("acme") as s, s.begin():
        row = AiProposal(
            id=uuid.uuid4(),
            tenant_id="acme",
            user_id=ADMIN,
            workspace_id=uuid.UUID(made.json()["id"]),
            kind="cancel",
            draft={"booking_id": str(uuid.uuid4()), "summary": "Acme's"},
            check=None,
            expires_at=now + timedelta(days=7),
            created_at=now,
            updated_at=now,
        )
        s.add(row)
        return str(row.id)


@probe("get", "/v1/plugins/ai/proposals")
def _(env: Env, setup_id: str) -> None:
    acme_proposal(env)
    assert call(env.client, "GET", "/proposals", status=200, headers=GLOBEX) == {"items": []}


@probe("get", "/v1/plugins/ai/proposals/{proposal_id}")
def _(env: Env, setup_id: str) -> None:
    found = call(env.client, "GET", f"/proposals/{acme_proposal(env)}", status=404, headers=GLOBEX)
    assert found["code"] == "ai.proposal_not_found"


@probe("delete", "/v1/plugins/ai/proposals/{proposal_id}")
def _(env: Env, setup_id: str) -> None:
    proposal = acme_proposal(env)
    call(env.client, "DELETE", f"/proposals/{proposal}", status=404, headers=GLOBEX)
    assert proposal in {item["id"] for item in call(env.client, "GET", "/proposals", status=200)["items"]}


@probe("post", "/v1/plugins/ai/mcp")
def _(env: Env, setup_id: str) -> None:
    """acme turned MCP on; globex didn't: its tokens get `ai.mcp_off`, whatever acme's settings."""
    call(env.client, "PUT", "/settings", own_key(mcp=True), status=200)
    response = env.client.post("/v1/plugins/ai/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "ping"}, headers=GLOBEX)
    assert response.status_code == 403 and response.json()["error"]["data"]["code"] == "ai.mcp_off"


def test_every_route_keeps_to_its_tenant(db: Database) -> None:
    lab = json.loads((Path(__file__).parents[2] / "open-scheduler/tests/templates/lab.json").read_text())
    lab.pop("bookings")
    with client_for(db, fake=FakeProvider(replies=[{"template": lab, "summary": "A lab."}])) as env:
        call(env.client, "PUT", "/settings", own_key(), status=200)
        setup_id = call(env.client, "POST", "/setup", {"description": "A lab"}, status=202)["id"]
        env.scheduler.run_due_jobs()
        assert call(env.client, "GET", f"/setup/{setup_id}", status=200)["state"] == "done"
        for check in PROBES.values():
            check(env, setup_id)


def test_every_route_has_a_probe() -> None:
    document: dict[str, Any] = json.loads((Path(__file__).parents[1] / "openapi.json").read_text())
    routes = {(method, path) for path, methods in document["paths"].items() for method in methods}
    assert routes == set(PROBES)

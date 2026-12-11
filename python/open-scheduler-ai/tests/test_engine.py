"""The engine with the AI plugin installed (M9 part A, Task 3): its settings are the plugin's to check."""

import time
from pathlib import Path

import jwt
import pytest
from fastapi.testclient import TestClient

from open_scheduler.api import create_app, scheduler_of
from open_scheduler.identity import JwtHooks, JwtSettings
from open_scheduler.server.app import checked_server
from open_scheduler.server.settings import read_settings
from open_scheduler.storage import Database
from open_scheduler_ai import AiPlugin
from open_scheduler_ai.settings import OrganizationChange, update_organization


def engine_environ(tmp_path: Path, **given: str) -> dict[str, str]:
    return {
        "OPEN_SCHEDULER_DATABASE_URL": f"sqlite:///{tmp_path / 'engine.db'}",
        "OPEN_SCHEDULER_JWT_ISSUER": "https://id.example",
        "OPEN_SCHEDULER_JWT_AUDIENCE": "open-scheduler",
        "OPEN_SCHEDULER_JWT_JWKS_URL": "https://id.example/jwks",
        **{f"OPEN_SCHEDULER_{name}": value for name, value in given.items()},
    }


def test_the_engine_doesnt_warn_of_the_plugins_names(tmp_path: Path) -> None:
    found = read_settings(engine_environ(tmp_path, AI_PROVIDER="anthropic", AI_FEATURES="booking"))
    assert found.warnings == []


def test_a_misspelt_name_keeps_the_engine_from_starting(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    environ = engine_environ(tmp_path, AI_FEATUERS="setup")
    for name, value in environ.items():
        monkeypatch.setenv(name, value)
    app, problems = checked_server(read_settings(environ).settings)
    assert app is None
    assert len(problems) == 1 and "OPEN_SCHEDULER_AI_FEATUERS isn't a setting of the AI plugin" in problems[0]


def test_a_service_tokens_person_reaches_the_mcp_route(db: Database) -> None:
    """M9 part D plan, decision 5: `JwtHooks` says a checked token is a bearer credential, so MCP answers it."""
    secret = "s" * 32
    hooks = JwtHooks(
        JwtSettings(issuer="https://id.example", audience=("open-scheduler",), secret=secret, tenant="acme")
    )
    ai = AiPlugin(environ={})
    app = create_app(db, hooks, plugins=[ai], load_entry_points=False, run_jobs=False, secret_key=b"k" * 32)
    with TestClient(app) as client:
        update_organization(scheduler_of(app), ai, "acme", OrganizationChange(mcp=True), by="setup")
        now = int(time.time())
        claims = {"iss": "https://id.example", "aud": "open-scheduler", "sub": "alice", "iat": now, "exp": now + 300}
        token = jwt.encode(claims, secret, algorithm="HS256")
        message = {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2025-06-18",
                "capabilities": {},
                "clientInfo": {"name": "t", "version": "1"},
            },
        }
        answer = client.post("/v1/plugins/ai/mcp", json=message, headers={"Authorization": f"Bearer {token}"})
        assert answer.status_code == 200, answer.text
        assert answer.json()["result"]["protocolVersion"] == "2025-06-18"
        assert client.post("/v1/plugins/ai/mcp", json=message).status_code == 401

"""The package and its plugin (M9 spec §2.1; part A plan, Task 3)."""

from importlib.metadata import entry_points

import pytest
from sqlalchemy import inspect

from open_scheduler.plugins import PluginError, Plugins
from open_scheduler.storage import Database
from open_scheduler_ai import AiPlugin, plugin
from open_scheduler_ai.models import INSTANCE_KEY, SETTING_KEY

from .helpers import call, client_for


def test_the_entry_point_loads_the_plugin() -> None:
    [found] = [point for point in entry_points(group="open_scheduler.plugins") if point.name == "ai"]
    assert found.load() is plugin


def test_its_tables_are_made(db: Database) -> None:
    names = set(inspect(db.engine).get_table_names())
    assert {"osp_ai_instance", "osp_ai_setting", "osp_ai_throttle", "osp_ai_usage"} <= names


def test_its_keys_are_sealed_columns() -> None:
    assert Plugins([AiPlugin(environ={})], load_entry_points=False).sealed_columns == (INSTANCE_KEY, SETTING_KEY)


def test_a_misspelt_variable_stops_the_start() -> None:
    with pytest.raises(PluginError) as raised:
        Plugins([AiPlugin(environ={"OPEN_SCHEDULER_AI_FEATUERS": "setup"})], load_entry_points=False)
    assert "OPEN_SCHEDULER_AI_FEATUERS isn't a setting" in str(raised.value)


def test_with_nothing_set_every_feature_is_off(db: Database) -> None:
    with client_for(db) as env:
        off = {"setup": False, "booking": False, "mcp": False}
        assert call(env.client, "GET", "/status", status=200) == off
        assert call(env.client, "GET", "/status", status=200, headers={"X-User": "bob"}) == off


def test_with_a_provider_in_the_environment_setup_and_booking_are_on(db: Database) -> None:
    environ = {
        "OPEN_SCHEDULER_AI_PROVIDER": "anthropic",
        "OPEN_SCHEDULER_AI_API_KEY": "sk-ant-" + "x" * 30,
        "OPEN_SCHEDULER_AI_MODEL": "claude-opus-5-5",
    }
    with client_for(db, environ) as env:
        assert call(env.client, "GET", "/status", status=200) == {"setup": True, "booking": True, "mcp": False}
        assert "sk-ant" not in env.client.get("/v1/plugins/ai/status").text


def test_status_needs_a_user(db: Database) -> None:
    with client_for(db) as env:
        assert env.client.get("/v1/plugins/ai/status", headers={"X-User": ""}).status_code == 401


def test_the_models_match_the_migration(db: Database) -> None:
    from open_scheduler.storage.migrate import schema_diff

    assert schema_diff(db.engine, "ai") == []


def test_the_instance_row_is_seeded(db: Database) -> None:
    from open_scheduler_ai.models import INSTANCE_ID, AiInstance

    if db.dialect_name == "postgresql":
        pytest.skip("the PostgreSQL fixture empties every table after each test")
    with db.session("acme") as s:
        assert s.get(AiInstance, INSTANCE_ID) is not None

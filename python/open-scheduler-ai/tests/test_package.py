"""The package and its plugin (M9 spec §2.1)."""

import uuid
from datetime import UTC, date, datetime, timedelta
from importlib.metadata import entry_points
from typing import cast

import pytest
from sqlalchemy import Date, Integer, String, Table, column, func, insert, inspect, select, table

from open_scheduler.plugins import PluginError, Plugins
from open_scheduler.storage import Database
from open_scheduler.storage.migrate import downgrade_plugin, migrate_histories, schema_diff
from open_scheduler_ai import AiPlugin, plugin
from open_scheduler_ai.models import INSTANCE_KEY, SETTING_KEY, AiSetup, AiUsage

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


def test_revision_0004_keeps_the_counts_and_one_running_setup_per_organization(db: Database) -> None:
    """The counts so far stay, as the instance key's; of an organization's setups queued or running, the earliest
    stays and the rest end as `ai.setup_busy`. Back down, the own key's counts go, never to the instance's view."""
    registry = Plugins([AiPlugin(environ={})], load_entry_points=False)
    usage, setup = cast("Table", AiUsage.__table__), cast("Table", AiSetup.__table__)
    counts = ("requests", "input_tokens", "output_tokens", "errors")
    before = table(  # 0003's columns
        "osp_ai_usage",
        column("tenant_id", String()),
        column("day", Date()),
        column("feature", String()),
        *(column(name, Integer()) for name in counts),
    )
    downgrade_plugin(db.engine, registry, "ai", "0003")
    try:
        day, at = date(2026, 12, 1), datetime(2026, 12, 1, 9, tzinfo=UTC)
        ids = [uuid.UUID(int=n) for n in (1, 2, 3)]
        with db.engine.begin() as connection:
            row = {"day": day, "feature": "booking", "requests": 2, "input_tokens": 9, "output_tokens": 1, "errors": 0}
            connection.execute(insert(before).values(tenant_id="acme", **row))
            for n, (tenant, state) in enumerate((("acme", "queued"), ("acme", "repairing"), ("globex", "writing"))):
                connection.execute(
                    insert(setup).values(
                        id=ids[n],
                        tenant_id=tenant,
                        user_id="u",
                        groups=[],
                        description="d",
                        locale="en",
                        samples=False,
                        state=state,
                        turn=1,
                        history=[],
                        input_tokens=0,
                        output_tokens=0,
                        created_at=at + timedelta(minutes=n),
                        updated_at=at,
                    )
                )
    finally:
        migrate_histories(db.engine, registry)
    with db.engine.connect() as connection:
        [kept] = connection.execute(select(usage)).mappings().all()
        assert (kept["tenant_id"], kept["requests"], kept["own_key"]) == ("acme", 2, False)
        states = {row.id: row.state for row in connection.execute(select(setup.c.id, setup.c.state))}
        assert states == {ids[0]: "queued", ids[1]: "failed", ids[2]: "writing"}
        [errors] = connection.execute(select(setup.c.errors).where(setup.c.id == ids[1])).scalars().all()
        assert [error["code"] for error in errors] == ["ai.setup_busy"]
    with db.engine.begin() as connection:
        connection.execute(insert(usage).values(tenant_id="acme", **row, own_key=True))
    downgrade_plugin(db.engine, registry, "ai", "0003")
    try:
        with db.engine.connect() as connection:
            assert connection.execute(select(func.sum(usage.c.requests))).scalar_one() == 2
    finally:
        migrate_histories(db.engine, registry)
    assert schema_diff(db.engine, "ai") == []


def test_the_instance_row_is_seeded(db: Database) -> None:
    from open_scheduler_ai.models import INSTANCE_ID, AiInstance

    if db.dialect_name == "postgresql":
        pytest.skip("the PostgreSQL fixture empties every table after each test")
    with db.session("acme") as s:
        assert s.get(AiInstance, INSTANCE_ID) is not None

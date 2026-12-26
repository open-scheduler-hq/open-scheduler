"""The `ics` plugin's own history (M4 spec §12): what a new revision leaves of the feeds there are."""

import uuid
from datetime import UTC, datetime

from sqlalchemy import Boolean, Column, MetaData, String, Table, Uuid, insert, inspect, select, text
from sqlalchemy.engine import Engine

from open_scheduler.plugins import Plugins
from open_scheduler.storage import migrate, schema_diff
from open_scheduler.storage.migrate import downgrade_plugin
from open_scheduler.storage.types import JSONType

from .migration_helpers import old_table

FEED = old_table(
    "osp_ics_feed",
    Column("owner", String(255)),
    Column("name", String(200)),
    *(Column(name, JSONType) for name in ("workspace_ids", "resource_ids", "booking_type_ids", "statuses")),
    *(Column(name, Boolean) for name in ("mine", "details", "include_private")),
    Column("locale", String(35)),
    main=False,
)
SECRET = Table(
    "osp_ics_secret",
    MetaData(),
    Column("hash", String(64), primary_key=True),
    Column("tenant_id", String(64)),
    Column("feed_id", Uuid),
    Column("owner", String(255)),
)


def test_for_me_is_off_for_the_feeds_there_are_and_their_addresses_stay(empty_engine: Engine) -> None:
    registry = Plugins([], load_entry_points=False)
    migrate(empty_engine, load_entry_points=False)
    downgrade_plugin(empty_engine, registry, "ics", "0001")
    id, now = uuid.uuid4(), datetime(2026, 12, 14, tzinfo=UTC)
    lists = {"workspace_ids": [], "resource_ids": [], "booking_type_ids": [], "statuses": ["confirmed"]}
    flags = {"mine": True, "details": False, "include_private": False}
    feed = {"id": id, "tenant_id": "acme", "owner": "alice", "name": "Lab", **lists, **flags, "locale": "en"}
    with empty_engine.begin() as connection:
        connection.execute(insert(FEED).values(**feed, created_at=now, updated_at=now))
        connection.execute(insert(SECRET).values(hash="a" * 64, tenant_id="acme", feed_id=id, owner="alice"))

    def stored() -> tuple[list[tuple[object, ...]], list[tuple[object, ...]]]:
        with empty_engine.connect() as connection:
            feeds = connection.execute(select(FEED.c.id, FEED.c.name, FEED.c.mine, FEED.c.updated_at))
            secrets = connection.execute(select(SECRET.c.hash, SECRET.c.feed_id))
            return [tuple(row) for row in feeds], [tuple(row) for row in secrets]

    before = stored()
    assert before == ([(id, "Lab", True, now)], [("a" * 64, id)])
    migrate(empty_engine, load_entry_points=False)
    assert schema_diff(empty_engine, plugin="ics") == []
    assert stored() == before
    with empty_engine.connect() as connection:
        assert not connection.execute(text("SELECT for_me FROM osp_ics_feed")).scalar_one()
    downgrade_plugin(empty_engine, registry, "ics", "0001")
    assert "for_me" not in {column["name"] for column in inspect(empty_engine).get_columns("osp_ics_feed")}
    assert stored() == before

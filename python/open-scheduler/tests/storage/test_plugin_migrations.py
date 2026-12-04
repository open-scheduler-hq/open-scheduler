"""A plugin's own migration history, next to the core's (M4 spec §6): each history has its version table and sees only
its own tables, in the database and in the models."""

import pytest
from alembic.script import ScriptDirectory
from sqlalchemy import inspect, text
from sqlalchemy.engine import Engine

from open_scheduler.plugins import PluginError, Plugins
from open_scheduler.storage import migrate, schema_diff
from open_scheduler.storage.migrate import VERSION_TABLE, alembic_config, downgrade_plugin, revisions

from ..plugins.notes import NOTES

CORE_HEAD = ScriptDirectory.from_config(alembic_config()).get_current_head()
NOTES_TABLES = {"osp_notes_note", "osp_notes_share"}
NOTES_VERSIONS = "osp_notes_alembic_version"
# Switched off here, so that these tests see the notes plugin's history alone; the built-ins' own tests see theirs.
BUILT_INS = tuple(active.name for active in Plugins([], load_entry_points=False).active)


def registry() -> Plugins:
    return Plugins([NOTES], load_entry_points=False, disabled=BUILT_INS)


def migrate_with_notes(engine: Engine) -> None:
    migrate(engine, plugins=[NOTES], disabled_plugins=BUILT_INS, load_entry_points=False)


def tables(engine: Engine) -> set[str]:
    return set(inspect(engine).get_table_names())


def version(engine: Engine, table: str) -> str | None:
    with engine.connect() as connection:
        return connection.execute(text(f"SELECT version_num FROM {table}")).scalar_one_or_none()


def test_migrating_creates_a_plugins_tables_in_a_history_of_its_own(empty_engine: Engine) -> None:
    migrate_with_notes(empty_engine)
    assert NOTES_TABLES | {NOTES_VERSIONS, VERSION_TABLE} <= tables(empty_engine)
    assert (version(empty_engine, VERSION_TABLE), version(empty_engine, NOTES_VERSIONS)) == (CORE_HEAD, "0001")
    before = tables(empty_engine)
    migrate_with_notes(empty_engine)
    assert tables(empty_engine) == before
    assert version(empty_engine, NOTES_VERSIONS) == "0001"


def test_each_history_sees_only_its_own_tables(empty_engine: Engine) -> None:
    migrate_with_notes(empty_engine)
    assert schema_diff(empty_engine) == []
    assert schema_diff(empty_engine, plugin="notes") == []


def test_a_plugins_drift_shows_only_in_its_own_diff(empty_engine: Engine) -> None:
    migrate_with_notes(empty_engine)
    with empty_engine.begin() as connection:
        connection.execute(text("ALTER TABLE osp_notes_note DROP COLUMN author"))
    assert schema_diff(empty_engine) == []
    assert [difference[0] for difference in schema_diff(empty_engine, plugin="notes")] == ["add_column"]


def test_the_cores_drift_shows_only_in_its_own_diff(empty_engine: Engine) -> None:
    migrate_with_notes(empty_engine)
    with empty_engine.begin() as connection:
        connection.execute(text("ALTER TABLE os_workspace DROP COLUMN description"))
    assert [difference[0] for difference in schema_diff(empty_engine)] == ["add_column"]
    assert schema_diff(empty_engine, plugin="notes") == []


def test_revisions_shows_each_history(empty_engine: Engine) -> None:
    assert revisions(empty_engine, registry()) == {"open-scheduler": (None, CORE_HEAD), "notes": (None, "0001")}
    migrate_with_notes(empty_engine)
    assert revisions(empty_engine, registry()) == {
        "open-scheduler": (CORE_HEAD, CORE_HEAD),
        "notes": ("0001", "0001"),
    }


def test_a_plugins_tables_are_dropped_and_restored(empty_engine: Engine) -> None:
    migrate_with_notes(empty_engine)
    core = {name for name in tables(empty_engine) if not name.startswith("osp_")}
    downgrade_plugin(empty_engine, registry(), "notes", "base")
    assert tables(empty_engine) == core  # its version table goes too: nothing of the plugin is left
    migrate_with_notes(empty_engine)
    assert NOTES_TABLES | {NOTES_VERSIONS} <= tables(empty_engine)
    assert schema_diff(empty_engine, plugin="notes") == []


def test_downgrading_names_an_active_plugin_with_migrations(empty_engine: Engine) -> None:
    with pytest.raises(ValueError, match="'other'"):
        downgrade_plugin(empty_engine, registry(), "other", "base")


def test_a_switched_off_plugin_is_not_migrated(empty_engine: Engine) -> None:
    migrate(empty_engine, plugins=[NOTES], disabled_plugins=("notes", *BUILT_INS), load_entry_points=False)
    assert VERSION_TABLE in tables(empty_engine)
    assert not {name for name in tables(empty_engine) if name.startswith("osp_")}


def test_a_plugin_whose_name_has_an_underscore_stops_migrating(empty_engine: Engine) -> None:
    """Its tables `osp_notes_x_…` would start like `notes`' (review I5): nothing is migrated."""

    class NotesX:
        OPEN_SCHEDULER_NAME = "notes_x"
        OPEN_SCHEDULER_REQUIRES = ">=0"

    with pytest.raises(PluginError, match=r"OPEN_SCHEDULER_NAME.*'notes_x'"):
        migrate(empty_engine, plugins=[NOTES, NotesX()], load_entry_points=False)
    assert tables(empty_engine) == set()

"""The app's tables (M7 spec §4.4; part C plan, decision 5): its own `osa_` prefix and Alembic history, next to the
library's in one database, migrated with them."""

import uuid
from datetime import UTC, datetime
from pathlib import Path

import pytest
from alembic import command
from sqlalchemy import Column, MetaData, Table, Uuid, delete, inspect, select
from sqlalchemy.exc import IntegrityError

from open_scheduler.plugins import Plugins
from open_scheduler.server import prepare_database, readiness
from open_scheduler.storage import Database
from open_scheduler.storage.migrate import migration_connection
from open_scheduler_app.storage import (
    APP_HISTORY,
    VERSION_TABLE,
    ApiTokenRow,
    Base,
    InvitationRow,
    MembershipRow,
    OneTimeCodeRow,
    OrganizationRow,
    SessionRow,
    SettingRow,
    UserRow,
    reading,
    schema_diff,
    writing,
)

from .conftest import FakeClock, WriterWatch


def plugins() -> Plugins:
    return Plugins(load_entry_points=False)


def test_the_apps_history_migrates_after_the_librarys(empty_database: Database) -> None:
    prepare_database(empty_database, plugins(), migrate=True)  # the library's only
    behind = readiness(empty_database, plugins(), extra=[APP_HISTORY])
    assert behind is not None and "app: not migrated" in behind
    prepare_database(empty_database, plugins(), migrate=True, extra=[APP_HISTORY])
    assert readiness(empty_database, plugins(), extra=[APP_HISTORY]) is None
    tables = set(inspect(empty_database.engine).get_table_names())
    ours = {table.name for table in Base.metadata.sorted_tables}
    assert ours | {VERSION_TABLE} <= tables
    assert all(name.startswith("osa_") for name in ours)
    assert schema_diff(empty_database.engine) == []
    prepare_database(empty_database, plugins(), migrate=True, extra=[APP_HISTORY])  # nothing left to do
    assert schema_diff(empty_database.engine) == []


def test_the_migration_inserts_the_rows_the_app_locks(database: Database) -> None:
    with reading(database) as s:
        rows = {row.key: row.value for row in s.scalars(select(SettingRow))}
    assert rows == {"setup": {"step": "none"}, "secret_key": None}


def user(email: str, key: str, clock: FakeClock) -> UserRow:
    return UserRow(email=email, email_key=key, display_name="Alice", created_at=clock.now())


def test_an_email_key_is_unique(database: Database, clock: FakeClock) -> None:
    with writing(database) as s:
        s.add(user("Alice@X.example", "alice@x.example", clock))
    with pytest.raises(IntegrityError), writing(database) as s:
        s.add(user("alice@x.example", "alice@x.example", clock))
    with reading(database) as s:
        found = s.scalars(select(UserRow)).all()
    assert [row.email for row in found] == ["Alice@X.example"]
    assert found[0].created_at == datetime(2026, 12, 7, 9, 0, tzinfo=UTC)  # aware on SQLite too
    assert found[0].instance_admin is False


def test_a_failed_write_leaves_nothing(database: Database, clock: FakeClock) -> None:
    with pytest.raises(RuntimeError), writing(database) as s:
        s.add(user("bob@x.example", "bob@x.example", clock))
        s.flush()
        raise RuntimeError("stop")
    with reading(database) as s:
        assert s.scalars(select(UserRow)).all() == []


# --- part D's migration (part D plan, Task 2) -------------------------------------------------------------------------


def _upgrade_app_to(database: Database, revision: str) -> None:
    with migration_connection(database.engine) as connection:  # as `prepare_database` runs them
        command.upgrade(APP_HISTORY.config(connection), revision)


def _downgrade_app_to(database: Database, revision: str) -> None:
    with migration_connection(database.engine) as connection:  # as `prepare_database` runs them
        command.downgrade(APP_HISTORY.config(connection), revision)


def test_part_ds_migration_keeps_part_cs_rows_and_goes_back(empty_database: Database) -> None:
    prepare_database(empty_database, plugins(), migrate=True)  # the library's
    _upgrade_app_to(empty_database, "osa_0001")
    now = datetime(2026, 12, 7, 12, 0, tzinfo=UTC)
    user, organization, session, code, invitation = (uuid.uuid4() for _ in range(5))
    rows = {
        "osa_user": {
            "id": user,
            "email": "a@x.example",
            "email_key": "a@x.example",
            "display_name": "A",
            "instance_admin": False,
            "created_at": now,
        },
        "osa_organization": {"id": organization, "name": "Acme", "created_at": now},
        "osa_membership": {"organization_id": organization, "user_id": user, "joined_at": now},
        "osa_session": {
            "id": session,
            "id_hash": "h" * 64,
            "user_id": user,
            "how": "password",
            "csrf_token": "c",
            "address": "",
            "user_agent": "",
            "created_at": now,
            "last_seen_at": now,
            "ends_at": now,
        },
        "osa_one_time_code": {
            "id": code,
            "kind": "verify_email",
            "code_hash": "k" * 64,
            "created_at": now,
            "ends_at": now,
        },
        "osa_invitation": {
            "id": invitation,
            "organization_id": organization,
            "email": "b@x.example",
            "email_key": "b@x.example",
            "groups": [],
            "roles": [],
            "created_at": now,
            "ends_at": now,
        },
    }
    metadata = MetaData()
    with empty_database.engine.begin() as connection:
        for name, values in rows.items():
            keys = inspect(connection).get_pk_constraint(name)["constrained_columns"]
            ids = [
                Column(key, Uuid, primary_key=key in keys)
                for key, value in values.items()
                if isinstance(value, uuid.UUID)
            ]
            table = Table(name, metadata, *ids, autoload_with=connection)
            connection.execute(table.insert().values(**values))
    _upgrade_app_to(empty_database, "head")
    assert schema_diff(empty_database.engine) == []
    with reading(empty_database) as s:
        assert s.get(SessionRow, session).reauthenticated_at == now  # type: ignore[union-attr]
        found = s.get(OrganizationRow, organization)
        assert found is not None and (found.settings, found.auto_join_domains) == ({}, [])
        assert s.get(OneTimeCodeRow, code).failures == 0  # type: ignore[union-attr]
        assert s.get(InvitationRow, invitation).owner is False  # type: ignore[union-attr]
        stored = s.get(UserRow, user)
        assert stored is not None and stored.totp_secret is None and stored.totp_enabled_at is None
    _downgrade_app_to(empty_database, "osa_0001")
    names = inspect(empty_database.engine)
    assert "osa_api_token" not in names.get_table_names() and "osa_recovery_code" not in names.get_table_names()
    assert "reauthenticated_at" not in {column["name"] for column in names.get_columns("osa_session")}


def test_a_membership_takes_its_tokens_with_it(database: Database, clock: FakeClock) -> None:
    with writing(database) as s:
        owner = user("o@x.example", "o@x.example", clock)
        s.add(owner)
        s.flush()
        organization = OrganizationRow(id=uuid.uuid4(), name="Acme", created_at=clock.now())
        s.add(organization)
        s.flush()
        s.add(MembershipRow(organization_id=organization.id, user_id=owner.id, joined_at=clock.now()))
        s.flush()
        token = ApiTokenRow(
            user_id=owner.id,
            organization_id=organization.id,
            name="ci",
            token_hash="t" * 64,
            hint="abcdefgh",
            read_only=False,
            created_at=clock.now(),
        )
        s.add(token)
    with writing(database) as s:
        s.execute(delete(MembershipRow).where(MembershipRow.user_id == owner.id))
    with reading(database) as s:
        assert s.scalars(select(ApiTokenRow)).all() == []


def test_the_watch_notes_a_write_nested_in_a_read(tmp_path: Path) -> None:
    """The guard every test runs under on SQLite (`WriterWatch`): proven on an engine of its own."""
    database = Database(f"sqlite:///{tmp_path / 'watched.db'}")
    prepare_database(database, plugins(), migrate=True, extra=[APP_HISTORY])
    watch = WriterWatch()
    watch.watch(database.engine)
    with reading(database) as s:
        s.scalars(select(SettingRow)).all()
        with writing(database) as w:
            w.scalars(select(SettingRow)).all()
    assert len(watch.violations) == 1 and "a write began" in watch.violations[0]
    watch.violations.clear()
    with writing(database) as w:
        w.scalars(select(SettingRow)).all()
        with reading(database) as s:
            s.scalars(select(SettingRow)).all()
    assert watch.violations == ["a connection was opened while this thread held a write"]
    watch.violations.clear()
    with reading(database) as s:
        s.scalars(select(SettingRow)).all()
        with reading(database) as inner:
            inner.scalars(select(SettingRow)).all()
    with writing(database) as w:
        w.scalars(select(SettingRow)).all()
    assert watch.violations == []
    database.engine.dispose()

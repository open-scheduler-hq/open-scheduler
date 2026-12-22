"""Sealed secrets in the library (M9 spec §2.5): moved from the app, same format."""

import subprocess
import sys
import threading
import uuid
from collections.abc import Iterator
from pathlib import Path

import pytest
from sqlalchemy import Column, MetaData, String, Table, Text, Uuid, delete, select

from open_scheduler.plugins import EncryptedColumn, Plugins, hookimpl
from open_scheduler.secrets import (
    ColumnRotator,
    SecretBox,
    SecretError,
    check_fingerprint,
    key_from_text,
    rotate_secrets,
)
from open_scheduler.storage import Database
from open_scheduler.storage.models import SecretKeyRow

NEW = b"n" * 32
OLD = b"o" * 32
ROW = uuid.UUID("0190f0f0-0000-7000-8000-000000000001")
TOTP = EncryptedColumn("osa_user", "totp_secret")

# Sealed by the app's SecretBox before the move (key b"k" * 32): the move must keep these opening.
LEGACY_KEY = b"k" * 32
LEGACY_FINGERPRINT = "968d6ba650d9cb3a"
LEGACY_TOTP = "v1.968d6ba650d9cb3a.NbRr_41p3YZ0E4YcEEbjWa9YJsxpyefdns5eTTEKLsX4eZ0cfhyd5mFqth8"
LEGACY_SMTP = "v1.968d6ba650d9cb3a.EuFXnmSwcx00Ym1bIR8TPMOD_KYmxDJuQxrl8pQdC1e7QEX5VQ"


def test_values_the_app_sealed_before_the_move_open() -> None:
    box = SecretBox(LEGACY_KEY)
    assert box.fingerprint == LEGACY_FINGERPRINT
    assert box.open(LEGACY_TOTP, where=TOTP, row_id=ROW) == b"JBSWY3DPEHPK3PXP"
    smtp = EncryptedColumn("osa_setting", "smtp.password")
    assert box.open(LEGACY_SMTP, where=smtp, row_id=uuid.UUID(int=0)) == b"smtp-pass"


def test_a_sealed_value_opens_only_where_it_was_sealed() -> None:
    box = SecretBox(NEW)
    sealed = box.seal(b"secret", where=TOTP, row_id=ROW)
    assert sealed.startswith(f"v1.{box.fingerprint}.")
    assert box.open(sealed, where=TOTP, row_id=ROW) == b"secret"
    for where, row in [
        (TOTP, uuid.uuid4()),
        (EncryptedColumn("osa_user", "other"), ROW),
        (EncryptedColumn("osa_other", "totp_secret"), ROW),
    ]:
        with pytest.raises(SecretError):
            box.open(sealed, where=where, row_id=row)


def test_a_text_key_binds_by_its_text() -> None:
    where = EncryptedColumn("osp_vault_secret", "value", key_column="tenant_id", key_type="text")
    box = SecretBox(NEW)
    sealed = box.seal(b"x", where=where, row_id="acme")
    assert box.open(sealed, where=where, row_id="acme") == b"x"
    with pytest.raises(SecretError):
        box.open(sealed, where=where, row_id="globex")


def test_rotation_is_needed_for_another_keys_value() -> None:
    old, both = SecretBox(OLD), SecretBox(NEW, OLD)
    sealed = old.seal(b"a", where=TOTP, row_id=ROW)
    assert both.needs_rotation(sealed)
    assert both.open(sealed, where=TOTP, row_id=ROW) == b"a"
    assert not both.needs_rotation(both.seal(b"a", where=TOTP, row_id=ROW))


def test_an_unknown_keys_value_names_its_column_and_no_key() -> None:
    sealed = SecretBox(b"x" * 32).seal(b"a", where=TOTP, row_id=ROW)
    with pytest.raises(SecretError) as raised:
        SecretBox(NEW).open(sealed, where=TOTP, row_id=ROW)
    message = str(raised.value)
    assert "osa_user.totp_secret" in message and "SECRET_KEY_OLD" in message
    assert "nnnn" not in message and "xxxx" not in message


def test_the_box_shows_no_key() -> None:
    assert "n" * 8 not in repr(SecretBox(NEW)) and "o" * 8 not in repr(SecretBox(NEW, OLD))


def test_a_key_is_its_texts_bytes_at_least_32() -> None:
    assert key_from_text("a" * 40) == b"a" * 40
    assert key_from_text("  " + "a" * 32 + "\n") == b"a" * 32
    with pytest.raises(ValueError, match="32"):
        key_from_text("short")


def test_the_library_works_without_cryptography() -> None:
    code = (
        "import sys; sys.modules['cryptography'] = None\n"
        "from open_scheduler.api.app import create_app\n"
        "from open_scheduler.api import scheduler_of\n"
        "from open_scheduler.hooks import AllowAll\n"
        "import open_scheduler.secrets as s\n"
        "app = create_app('sqlite://', AllowAll(), load_entry_points=False, run_jobs=False)\n"
        "assert scheduler_of(app).secrets is None\n"
        "try:\n"
        "    s.SecretBox(b'k' * 32)\n"
        "except s.SecretError as e:\n"
        "    assert 'open-scheduler[secrets]' in str(e), e\n"
        "else:\n"
        "    raise SystemExit('no SecretError')\n"
        "try:\n"
        "    create_app('sqlite://', AllowAll(), load_entry_points=False, run_jobs=False, secret_key=b'k' * 32)\n"
        "except s.SecretError as e:\n"
        "    assert 'open-scheduler[secrets]' in str(e), e\n"
        "else:\n"
        "    raise SystemExit('a key without cryptography was taken')\n"
    )
    done = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, check=False)
    assert done.returncode == 0, done.stderr


def test_create_app_takes_the_key() -> None:
    from open_scheduler.api import scheduler_of
    from open_scheduler.api.app import create_app
    from open_scheduler.hooks import AllowAll

    app = create_app(
        "sqlite://", AllowAll(), load_entry_points=False, run_jobs=False, secret_key=NEW, secret_key_old=OLD
    )
    store = scheduler_of(app).secrets
    assert store is not None
    assert store.fingerprint == SecretBox(NEW).fingerprint
    assert store.open(SecretBox(OLD).seal(b"a", where=TOTP, row_id=ROW), where=TOTP, row_id=ROW) == b"a"
    with pytest.raises(ValueError, match="secret_key_old"):
        create_app("sqlite://", AllowAll(), load_entry_points=False, run_jobs=False, secret_key_old=OLD)


# --- the fingerprint in the database ----------------------------------------------------------------------------------


def stored(db: Database) -> str | None:
    with db.engine.connect() as connection:
        return connection.scalar(select(SecretKeyRow.fingerprint))


def test_the_first_key_is_stored_and_the_same_accepted(db: Database) -> None:
    assert stored(db) is None
    box = SecretBox(NEW)
    assert check_fingerprint(db, box) is None
    assert stored(db) == box.fingerprint
    assert check_fingerprint(db, box) is None


def test_the_old_key_warns_and_another_is_refused(db: Database) -> None:
    check_fingerprint(db, SecretBox(OLD))
    warning = check_fingerprint(db, SecretBox(NEW, OLD), command="open-scheduler rotate-secrets")
    assert warning is not None and "open-scheduler rotate-secrets" in warning
    with pytest.raises(SecretError, match="another secret key"):
        check_fingerprint(db, SecretBox(b"x" * 32))
    assert stored(db) == SecretBox(OLD).fingerprint


def test_two_first_starts_with_two_keys_store_one(db: Database) -> None:
    boxes = [SecretBox(NEW), SecretBox(OLD)]
    barrier = threading.Barrier(2)
    results: list[str] = []

    def start(box: SecretBox) -> None:
        barrier.wait()
        try:
            check_fingerprint(db, box)
            results.append("stored")
        except SecretError:
            results.append("refused")

    threads = [threading.Thread(target=start, args=(box,)) for box in boxes]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert sorted(results) == ["refused", "stored"]


# --- rotating ---------------------------------------------------------------------------------------------------------

VAULT = Table(
    "osp_vault_secret",
    MetaData(),
    Column("tenant_id", String(64), primary_key=True),
    Column("id", Uuid, primary_key=False, unique=True),
    Column("value", Text),
)
VAULT_COLUMN = EncryptedColumn("osp_vault_secret", "value")
CORE_TABLE = Table("os_test_sealed", MetaData(), Column("id", Uuid, primary_key=True), Column("value", Text))
CORE_COLUMN = EncryptedColumn("os_test_sealed", "value")


class Vault:
    OPEN_SCHEDULER_NAME = "vault"
    OPEN_SCHEDULER_REQUIRES = ">=0.1.0.dev0,<0.2"

    @hookimpl
    def sealed_columns(self) -> list[EncryptedColumn]:
        return [VAULT_COLUMN]


@pytest.fixture
def tables(db: Database) -> Iterator[None]:
    VAULT.create(db.engine)
    CORE_TABLE.create(db.engine)
    yield
    VAULT.drop(db.engine)
    CORE_TABLE.drop(db.engine)


def vault_plugins() -> Plugins:
    return Plugins([Vault()], load_entry_points=False)


def fill(db: Database, box: SecretBox) -> dict[str, uuid.UUID]:
    ids = {"acme": uuid.uuid4(), "globex": uuid.uuid4()}
    with db.engine.begin() as connection:
        for tenant, row_id in ids.items():
            value = box.seal(tenant.encode(), where=VAULT_COLUMN, row_id=row_id)
            connection.execute(VAULT.insert().values(tenant_id=tenant, id=row_id, value=value))
        connection.execute(CORE_TABLE.insert().values(id=ROW, value=box.seal(b"core", where=CORE_COLUMN, row_id=ROW)))
        connection.execute(CORE_TABLE.insert().values(id=uuid.uuid4(), value=None))
    return ids


def test_plugins_declare_their_sealed_columns() -> None:
    assert vault_plugins().sealed_columns == (VAULT_COLUMN,)


def test_a_plugin_may_seal_only_its_own_tables() -> None:
    class Thief:
        OPEN_SCHEDULER_NAME = "thief"
        OPEN_SCHEDULER_REQUIRES = ">=0.1.0.dev0,<0.2"

        @hookimpl
        def sealed_columns(self) -> list[EncryptedColumn]:
            return [TOTP]

    with pytest.raises(Exception, match="osp_thief_"):
        Plugins([Thief()], load_entry_points=False)


def test_rotating_reseals_plugins_and_extra_columns_across_tenants(db: Database, tables: None) -> None:
    old = SecretBox(OLD)
    check_fingerprint(db, old)
    ids = fill(db, old)
    box = SecretBox(NEW, OLD)
    assert rotate_secrets(db, box, plugins=vault_plugins(), extra=[ColumnRotator(CORE_COLUMN)]) == 3
    new = SecretBox(NEW)
    with db.engine.connect() as connection:
        rows = {row.tenant_id: row.value for row in connection.execute(select(VAULT))}
        core = connection.scalar(select(CORE_TABLE.c.value).where(CORE_TABLE.c.id == ROW))
    for tenant, row_id in ids.items():
        assert new.open(rows[tenant], where=VAULT_COLUMN, row_id=row_id) == tenant.encode()
    assert core is not None and new.open(core, where=CORE_COLUMN, row_id=ROW) == b"core"
    assert stored(db) == new.fingerprint
    assert rotate_secrets(db, box, plugins=vault_plugins(), extra=[ColumnRotator(CORE_COLUMN)]) == 0


def test_rotating_changes_nothing_on_a_value_neither_key_opens(db: Database, tables: None) -> None:
    old = SecretBox(OLD)
    check_fingerprint(db, old)
    fill(db, old)
    stray = uuid.uuid4()
    with db.engine.begin() as connection:
        value = SecretBox(b"x" * 32).seal(b"b", where=VAULT_COLUMN, row_id=stray)
        connection.execute(VAULT.insert().values(tenant_id="initech", id=stray, value=value))
        before = sorted(tuple(row) for row in connection.execute(select(VAULT)))
    with pytest.raises(SecretError, match=r"osp_vault_secret\.value"):
        rotate_secrets(db, SecretBox(NEW, OLD), plugins=vault_plugins())
    with db.engine.connect() as connection:
        assert sorted(tuple(row) for row in connection.execute(select(VAULT))) == before
    assert stored(db) == old.fingerprint


def test_rotating_refuses_a_database_of_another_key(db: Database, tables: None) -> None:
    check_fingerprint(db, SecretBox(b"x" * 32))
    with pytest.raises(SecretError, match="another secret key"):
        rotate_secrets(db, SecretBox(NEW, OLD), plugins=vault_plugins())


def test_rotating_reseals_webhook_secrets_and_seals_those_kept_as_they_were(db: Database) -> None:
    """The library's own sealed values (webhook secrets) rotate with the plugins': one kept from before the key is
    sealed too, so none is left that the new key alone can't open."""
    from open_scheduler.hooks import User
    from open_scheduler.schemas import WebhookIn
    from open_scheduler.service import Scheduler
    from open_scheduler.service.webhooks import SECRET_COLUMN
    from open_scheduler.storage.models import Webhook

    old = SecretBox(OLD)
    check_fingerprint(db, old)
    scheduler = Scheduler(db, load_entry_points=False)
    with scheduler.session("acme", User(id="alice")) as s:
        kept = s.webhooks.create(WebhookIn(url="https://hooks.example.com/a"))
    scheduler.secrets = old
    with scheduler.session("globex", User(id="alice")) as s:
        sealed = s.webhooks.create(WebhookIn(url="https://hooks.example.com/b"))
    assert rotate_secrets(db, SecretBox(NEW, OLD)) == 2
    new = SecretBox(NEW)
    for tenant, made in (("acme", kept), ("globex", sealed)):
        with db.session(tenant) as session:
            value = session.scalars(select(Webhook.secret)).one()
        assert new.open(value, where=SECRET_COLUMN, row_id=made.id).decode() == made.secret
    assert rotate_secrets(db, SecretBox(NEW, OLD)) == 0


# --- the engine's variables and command -------------------------------------------------------------------------------


def engine_environ(**given: str) -> dict[str, str]:
    from open_scheduler.server.settings import PREFIX

    return {
        PREFIX + "DATABASE_URL": "sqlite:///x.db",
        PREFIX + "JWT_ISSUER": "https://issuer.example",
        PREFIX + "JWT_AUDIENCE": "open-scheduler",
        PREFIX + "JWT_SECRET": "s" * 32,
        **{PREFIX + name: text for name, text in given.items()},
    }


def test_the_engine_reads_its_keys_from_variables_and_files(tmp_path) -> None:  # type: ignore[no-untyped-def]
    from open_scheduler.server.settings import describe, read_settings

    found = read_settings(engine_environ(SECRET_KEY="a" * 32, SECRET_KEY_OLD="b" * 32))
    assert found.warnings == []
    assert (found.settings.secret_key, found.settings.secret_key_old) == ("a" * 32, "b" * 32)
    shown = dict(describe(found.settings))
    assert shown["OPEN_SCHEDULER_SECRET_KEY"] == "***" and "a" * 8 not in repr(found.settings)
    path = tmp_path / "key"
    path.write_text("c" * 40 + "\n")
    assert read_settings(engine_environ(SECRET_KEY_FILE=str(path))).settings.secret_key == "c" * 40
    assert read_settings(engine_environ()).settings.secret_key is None


@pytest.mark.parametrize(
    ("given", "problem"),
    [
        ({"SECRET_KEY": "short"}, "OPEN_SCHEDULER_SECRET_KEY: at least 32 bytes"),
        ({"SECRET_KEY_OLD": "b" * 32}, "OPEN_SCHEDULER_SECRET_KEY_OLD: give OPEN_SCHEDULER_SECRET_KEY too"),
        ({"SECRET_KEY": "a" * 32, "SECRET_KEY_OLD": "a" * 32}, "OPEN_SCHEDULER_SECRET_KEY_OLD: it is"),
    ],
)
def test_wrong_keys_are_named(given: dict[str, str], problem: str) -> None:
    from open_scheduler.server.settings import SettingsError, read_settings

    with pytest.raises(SettingsError) as raised:
        read_settings(engine_environ(**given))
    assert any(found.startswith(problem) for found in raised.value.problems), raised.value.problems


def test_the_command_rotates_with_the_variables_keys(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    from open_scheduler.cli import main

    for name in ("OPEN_SCHEDULER_PLUGINS", "OPEN_SCHEDULER_DISABLED_PLUGINS"):
        monkeypatch.delenv(name, raising=False)
    url = f"sqlite:///{tmp_path / 'os.db'}"
    assert main(["db", "upgrade", "--url", url]) == 0
    database = Database(url)
    CORE_TABLE.create(database.engine)
    check_fingerprint(database, SecretBox(OLD))
    with database.engine.begin() as connection:
        connection.execute(
            CORE_TABLE.insert().values(id=ROW, value=SecretBox(OLD).seal(b"v", where=CORE_COLUMN, row_id=ROW))
        )
    capsys.readouterr()

    from open_scheduler import cli

    def extension(commands: cli.CliCommands) -> None:
        commands.sealed(lambda: [ColumnRotator(CORE_COLUMN)])

    monkeypatch.setattr(cli, "_extensions", lambda: [("host", _commands(extension))])
    monkeypatch.setenv("OPEN_SCHEDULER_SECRET_KEY", NEW.decode())
    monkeypatch.setenv("OPEN_SCHEDULER_SECRET_KEY_OLD", OLD.decode())
    assert main(["rotate-secrets", "--url", url]) == 0
    assert "sealed 1 value with the new key" in capsys.readouterr().out
    assert stored(database) == SecretBox(NEW).fingerprint
    monkeypatch.setenv("OPEN_SCHEDULER_SECRET_KEY", ("z" * 32))
    monkeypatch.delenv("OPEN_SCHEDULER_SECRET_KEY_OLD")
    assert main(["rotate-secrets", "--url", url]) == 1
    assert "another secret key" in capsys.readouterr().err
    database.engine.dispose()


def test_the_command_rotates_only_the_tables_the_database_has(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    """An engine's database, where the app is installed too: the app's rotators name its tables, which this database
    hasn't, so nothing of theirs is sealed in it, not even what a rotator of theirs that names no table reads. It
    stopped at `no such table: osa_user`; now the library's own values rotate, and a host whose tables are there
    rotates those it has."""
    from open_scheduler import cli
    from open_scheduler.cli import main
    from open_scheduler.hooks import User
    from open_scheduler.schemas import WebhookIn
    from open_scheduler.service import Scheduler
    from open_scheduler.service.webhooks import SECRET_COLUMN
    from open_scheduler.storage.models import Webhook

    for name in ("OPEN_SCHEDULER_PLUGINS", "OPEN_SCHEDULER_DISABLED_PLUGINS"):
        monkeypatch.delenv(name, raising=False)
    url = f"sqlite:///{tmp_path / 'engine.db'}"
    assert main(["db", "upgrade", "--url", url]) == 0
    database = Database(url)
    CORE_TABLE.create(database.engine)
    check_fingerprint(database, SecretBox(OLD))
    scheduler = Scheduler(database, load_entry_points=False)
    scheduler.secrets = SecretBox(OLD)
    with scheduler.session("acme", User(id="alice")) as s:
        made = s.webhooks.create(WebhookIn(url="https://hooks.example.com/a"))
    with database.engine.begin() as connection:
        connection.execute(
            CORE_TABLE.insert().values(id=ROW, value=SecretBox(OLD).seal(b"v", where=CORE_COLUMN, row_id=ROW))
        )
    capsys.readouterr()

    class Settings:
        """As the app's sealed settings: it names no table, and reads one this database hasn't."""

        def rotate(self, connection: object, box: object) -> int:
            raise AssertionError("the database has no osa_setting")

    def app(commands: cli.CliCommands) -> None:
        commands.sealed(lambda: [ColumnRotator(TOTP), Settings()])

    def host(commands: cli.CliCommands) -> None:
        commands.sealed(lambda: [ColumnRotator(CORE_COLUMN), ColumnRotator(EncryptedColumn("os_test_gone", "value"))])

    monkeypatch.setattr(cli, "_extensions", lambda: [("app", _commands(app)), ("host", _commands(host))])
    monkeypatch.setenv("OPEN_SCHEDULER_SECRET_KEY", NEW.decode())
    monkeypatch.setenv("OPEN_SCHEDULER_SECRET_KEY_OLD", OLD.decode())
    assert main(["rotate-secrets", "--url", url]) == 0
    assert "sealed 2 values with the new key" in capsys.readouterr().out
    with database.session("acme") as session:
        value = session.scalars(select(Webhook.secret)).one()
    assert SecretBox(NEW).open(value, where=SECRET_COLUMN, row_id=made.id).decode() == made.secret
    with database.engine.connect() as connection:
        core = connection.scalar(select(CORE_TABLE.c.value).where(CORE_TABLE.c.id == ROW))
    assert core is not None and SecretBox(NEW).open(core, where=CORE_COLUMN, row_id=ROW) == b"v"
    assert stored(database) == SecretBox(NEW).fingerprint
    database.engine.dispose()


def _commands(extend):  # type: ignore[no-untyped-def]
    from open_scheduler.cli import CliCommands

    commands = CliCommands()
    extend(commands)
    return commands


def test_an_emptied_table_gets_its_row_again(db: Database) -> None:
    with db.engine.begin() as connection:
        connection.execute(delete(SecretKeyRow))
    assert check_fingerprint(db, SecretBox(NEW)) is None
    assert stored(db) == SecretBox(NEW).fingerprint
    with pytest.raises(SecretError):
        check_fingerprint(db, SecretBox(OLD))

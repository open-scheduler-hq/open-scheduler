"""The secret key and what it encrypts (M7 spec §5.7)."""

import os
import stat
import threading
import uuid
from pathlib import Path

import pytest
from sqlalchemy import Column, MetaData, Table, Text, Uuid, select, update

from open_scheduler.plugins import hookimpl
from open_scheduler.storage import Database
from open_scheduler.storage.models import SecretKeyRow
from open_scheduler_app import secrets as secrets_module
from open_scheduler_app.secrets import (
    EMAIL_MESSAGE,
    ENCRYPTED,
    OIDC_CLIENT_SECRET,
    SEALED_SETTINGS,
    EncryptedColumn,
    SecretBox,
    SecretError,
    SettingFieldRotator,
    app_rotators,
    check_fingerprint,
    load_secret_key,
    rotate_secrets,
)
from open_scheduler_app.settings import read_app_settings
from open_scheduler_app.storage import Base, EmailRow, OidcProviderRow, OneTimeCodeRow, SettingRow, reading, writing

from .conftest import FakeClock, Secrets

WHERE = EncryptedColumn("osa_user", "totp_secret")
ROW = uuid.UUID("01900000-0000-7000-8000-000000000001")
NEW = b"n" * 32
OLD = b"o" * 32


def test_a_sealed_value_opens_only_where_it_was_sealed() -> None:
    box = SecretBox(NEW)
    sealed = box.seal(b"JBSWY3DPEHPK3PXP", where=WHERE, row_id=ROW)
    assert sealed.startswith(f"v1.{box.fingerprint}.")
    assert b"JBSWY3DPEHPK3PXP".decode() not in sealed
    assert box.open(sealed, where=WHERE, row_id=ROW) == b"JBSWY3DPEHPK3PXP"
    assert box.seal(b"x", where=WHERE, row_id=ROW) != box.seal(b"x", where=WHERE, row_id=ROW)  # a fresh nonce
    with pytest.raises(SecretError):
        box.open(sealed, where=EncryptedColumn("osa_user", "other"), row_id=ROW)
    with pytest.raises(SecretError):
        box.open(sealed, where=WHERE, row_id=uuid.UUID(int=ROW.int + 1))
    tampered = sealed[:-3] + ("A" if sealed[-3] != "A" else "B") + sealed[-2:]
    with pytest.raises(SecretError):
        box.open(tampered, where=WHERE, row_id=ROW)
    for broken in ("", "v2.x.y", f"v1.{box.fingerprint}.!!!", "v1.only-two"):
        with pytest.raises(SecretError):
            box.open(broken, where=WHERE, row_id=ROW)


def test_an_old_keys_value_opens_while_rotating() -> None:
    sealed = SecretBox(OLD).seal(b"secret", where=WHERE, row_id=ROW)
    box = SecretBox(NEW, OLD)
    assert box.old_fingerprint == SecretBox(OLD).fingerprint != box.fingerprint
    assert box.open(sealed, where=WHERE, row_id=ROW) == b"secret"
    assert box.needs_rotation(sealed)
    assert not box.needs_rotation(box.seal(b"secret", where=WHERE, row_id=ROW))


def test_a_value_of_an_unknown_key_names_no_key() -> None:
    other = SecretBox(b"x" * 32)
    sealed = other.seal(b"secret", where=WHERE, row_id=ROW)
    box = SecretBox(NEW, OLD)
    with pytest.raises(SecretError) as raised:
        box.open(sealed, where=WHERE, row_id=ROW)
    message = str(raised.value)
    for fingerprint in (other.fingerprint, box.fingerprint, box.old_fingerprint or ""):
        assert fingerprint not in message
    assert "x" * 32 not in message


# --- the key itself -------------------------------------------------------------------------------------------------


def settings_in(tmp_path: Path, **values: str):
    environ = {"OPEN_SCHEDULER_DATA_DIR": str(tmp_path / "data")}
    environ |= {f"OPEN_SCHEDULER_{name}": value for name, value in values.items()}
    return read_app_settings(environ)[0]


def test_a_key_is_made_once_and_read_again(tmp_path: Path, secrets: Secrets) -> None:
    settings = settings_in(tmp_path)
    key = load_secret_key(settings, create=True)
    secrets.secret(key.decode())
    path = settings.data_dir / "secret-key"
    assert len(key) >= 32
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert stat.S_IMODE(settings.data_dir.stat().st_mode) == 0o700
    assert sorted(item.name for item in settings.data_dir.iterdir()) == ["secret-key"]  # no temporary file left
    assert load_secret_key(settings, create=True) == key
    assert load_secret_key(settings, create=False) == key


def test_without_create_a_missing_key_is_refused_by_its_absolute_path(tmp_path: Path) -> None:
    settings = settings_in(tmp_path)
    with pytest.raises(SecretError) as raised:
        load_secret_key(settings, create=False)
    assert str(settings.data_dir / "secret-key") in str(raised.value)
    assert not (tmp_path / "data").exists()


def test_a_given_key_is_used_and_no_file_made(tmp_path: Path) -> None:
    settings = settings_in(tmp_path, SECRET_KEY="g" * 40)
    assert load_secret_key(settings, create=True) == b"g" * 40
    assert not (tmp_path / "data" / "secret-key").exists()


def test_a_short_key_file_is_refused(tmp_path: Path) -> None:
    settings = settings_in(tmp_path)
    settings.data_dir.mkdir(mode=0o700)
    (settings.data_dir / "secret-key").write_text("tiny-key-0123")
    with pytest.raises(SecretError) as raised:
        load_secret_key(settings, create=True)
    assert "tiny-key-0123" not in str(raised.value)
    assert str(settings.data_dir / "secret-key") in str(raised.value)


def test_two_first_starts_end_with_one_key(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """The first process pauses between writing its key and publishing it; the second makes and publishes its own
    meanwhile. Both then use the one published key, and neither ever reads a half-written file."""
    settings = settings_in(tmp_path)
    real_link = os.link
    seen: dict[str, bytes] = {}
    calls: list[str] = []

    def paused_link(source: str | Path, target: str | Path) -> None:
        calls.append(str(source))
        if len(calls) == 1:  # the first process, paused here: the second runs from start to end
            seen["second"] = load_secret_key(settings, create=True)
        real_link(source, target)

    monkeypatch.setattr(os, "link", paused_link)  # the module calls os.link at the time of the call
    first = load_secret_key(settings, create=True)
    assert first == seen["second"] == (settings.data_dir / "secret-key").read_bytes()
    assert sorted(item.name for item in settings.data_dir.iterdir()) == ["secret-key"]
    assert len(calls) == 2 and calls[0] != calls[1]  # each wrote its own key, and one was published


# --- the fingerprint in the database ---------------------------------------------------------------------------------


def stored(database: Database) -> object:
    with database.engine.connect() as connection:
        return connection.scalar(select(SecretKeyRow.fingerprint))


def test_the_first_key_is_stored_and_the_same_accepted(database: Database) -> None:
    box = SecretBox(NEW)
    assert check_fingerprint(database, box) is None
    assert stored(database) == box.fingerprint
    assert check_fingerprint(database, box) is None


def test_the_old_key_warns_and_another_is_refused(database: Database) -> None:
    check_fingerprint(database, SecretBox(OLD))
    warning = check_fingerprint(database, SecretBox(NEW, OLD))
    assert warning is not None and "open-scheduler app rotate-secrets" in warning
    with pytest.raises(SecretError) as raised:
        check_fingerprint(database, SecretBox(b"x" * 32))
    assert "another secret key" in str(raised.value)
    assert stored(database) == SecretBox(OLD).fingerprint


def test_two_first_starts_with_two_keys_store_one(database: Database) -> None:
    boxes = [SecretBox(NEW), SecretBox(OLD)]
    barrier = threading.Barrier(2)
    results: list[str] = []

    def start(box: SecretBox) -> None:
        barrier.wait()
        try:
            check_fingerprint(database, box)
            results.append("stored")
        except SecretError:
            results.append("refused")

    threads = [threading.Thread(target=start, args=(box,)) for box in boxes]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert sorted(results) == ["refused", "stored"]
    assert stored(database) in {box.fingerprint for box in boxes}


# --- rotating --------------------------------------------------------------------------------------------------------

_TEST_TABLE = Table("osa_test_sealed", MetaData(), Column("id", Uuid, primary_key=True), Column("value", Text))
SEALED = EncryptedColumn("osa_test_sealed", "value")


@pytest.fixture
def sealed_column(database: Database, monkeypatch: pytest.MonkeyPatch):
    _TEST_TABLE.create(database.engine)
    monkeypatch.setattr(secrets_module, "ENCRYPTED", [*ENCRYPTED, SEALED])
    yield _TEST_TABLE
    _TEST_TABLE.drop(database.engine)


def values(database: Database) -> dict[uuid.UUID, str]:
    with database.engine.connect() as connection:
        return {row.id: row.value for row in connection.execute(select(_TEST_TABLE))}


def test_rotating_seals_every_value_with_the_new_key(database: Database, sealed_column: Table) -> None:
    old = SecretBox(OLD)
    check_fingerprint(database, old)
    ids = [uuid.uuid4() for _ in range(3)]
    with database.engine.begin() as connection:
        for index, row_id in enumerate(ids):
            plain = f"secret {index}".encode()
            connection.execute(
                sealed_column.insert().values(id=row_id, value=old.seal(plain, where=SEALED, row_id=row_id))
            )
        connection.execute(sealed_column.insert().values(id=uuid.uuid4(), value=None))
    box = SecretBox(NEW, OLD)
    assert rotate_secrets(database, box) == 3
    after = values(database)
    for index, row_id in enumerate(ids):
        assert not box.needs_rotation(after[row_id])
        assert SecretBox(NEW).open(after[row_id], where=SEALED, row_id=row_id) == f"secret {index}".encode()
    assert stored(database) == box.fingerprint
    assert check_fingerprint(database, SecretBox(NEW)) is None
    assert rotate_secrets(database, box) == 0


def test_rotating_stops_and_changes_nothing_on_a_value_of_an_unknown_key(
    database: Database, sealed_column: Table
) -> None:
    old = SecretBox(OLD)
    check_fingerprint(database, old)
    good, bad = uuid.uuid4(), uuid.uuid4()
    with database.engine.begin() as connection:
        connection.execute(sealed_column.insert().values(id=good, value=old.seal(b"a", where=SEALED, row_id=good)))
        stray = SecretBox(b"x" * 32).seal(b"b", where=SEALED, row_id=bad)
        connection.execute(sealed_column.insert().values(id=bad, value=stray))
    before = values(database)
    with pytest.raises(SecretError):
        rotate_secrets(database, SecretBox(NEW, OLD))
    assert values(database) == before
    assert stored(database) == old.fingerprint


def test_totp_secrets_are_sealed_columns() -> None:
    assert EncryptedColumn("osa_user", "totp_secret") in ENCRYPTED


# --- part E's secrets -------------------------------------------------------------------------------------------------


def test_part_es_sealed_columns_and_settings() -> None:
    assert EncryptedColumn("osa_oidc_provider", "client_secret") == OIDC_CLIENT_SECRET in ENCRYPTED
    assert EncryptedColumn("osa_email", "message") == EMAIL_MESSAGE in ENCRYPTED
    assert ("smtp", "password") in SEALED_SETTINGS


def test_every_app_rotator_names_the_tables_it_reads() -> None:
    """`rotate-secrets` leaves a rotator out where the database lacks one of its `tables` (an engine's database where
    the app is installed too): each of the app's names its own, so none reads a table that isn't there; the sealed
    settings' is `osa_setting`."""
    ours = {table.name for table in Base.metadata.sorted_tables}
    for rotator in app_rotators():
        named: tuple[str, ...] = getattr(rotator, "tables", ())
        assert named and set(named) <= ours, rotator
    assert SettingFieldRotator("smtp", "password").tables == ("osa_setting",)


def test_a_sealed_setting_opens_only_as_the_field_it_was_sealed_as() -> None:
    box = SecretBox(NEW)
    sealed = box.seal_setting(b"hunter2", "smtp", "password")
    assert box.open_setting(sealed, "smtp", "password") == b"hunter2"
    with pytest.raises(SecretError):
        box.open_setting(sealed, "smtp", "username")
    with pytest.raises(SecretError):
        box.open(sealed, where=EncryptedColumn("osa_setting", "smtp.password"), row_id=uuid.uuid4())


def test_rotating_reseals_provider_secrets_queued_emails_and_the_smtp_password(
    database: Database, clock: FakeClock
) -> None:
    old = SecretBox(OLD)
    check_fingerprint(database, old)
    provider_id, email_id, code_id = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    # A login record's secrets live ten minutes and aren't rotated: a rotation leaves them as they are.
    code_data = {"secrets": old.seal(b"verifier", where=EncryptedColumn("osa_one_time_code", "data"), row_id=code_id)}
    with writing(database) as s:
        s.add(
            OidcProviderRow(
                id=provider_id,
                slug="corp",
                name="Corp",
                issuer="https://idp.example",
                client_id="app",
                client_secret=old.seal(b"provider secret", where=OIDC_CLIENT_SECRET, row_id=provider_id),
                created_at=clock.now(),
                updated_at=clock.now(),
            )
        )
        s.add(
            EmailRow(
                id=email_id,
                kind="verify_email",
                message=old.seal(b"a message", where=EMAIL_MESSAGE, row_id=email_id),
                created_at=clock.now(),
            )
        )
        s.add(
            SettingRow(
                key="smtp", value={"host": "smtp.x.example", "password": old.seal_setting(b"pw", "smtp", "password")}
            )
        )
        s.add(
            OneTimeCodeRow(
                id=code_id,
                kind="oidc_login",
                code_hash="k" * 64,
                data=code_data,
                created_at=clock.now(),
                ends_at=clock.now(),
            )
        )
    box = SecretBox(NEW, OLD)
    assert rotate_secrets(database, box) == 3
    new = SecretBox(NEW)
    with reading(database) as s:
        provider, email = s.get(OidcProviderRow, provider_id), s.get(EmailRow, email_id)
        smtp, code = s.get(SettingRow, "smtp"), s.get(OneTimeCodeRow, code_id)
        assert provider is not None and email is not None and smtp is not None and code is not None
        assert provider.client_secret is not None
        assert new.open(provider.client_secret, where=OIDC_CLIENT_SECRET, row_id=provider_id) == b"provider secret"
        assert new.open(email.message, where=EMAIL_MESSAGE, row_id=email_id) == b"a message"
        stored: dict[str, str] = smtp.value or {}
        assert stored["host"] == "smtp.x.example"
        assert new.open_setting(stored["password"], "smtp", "password") == b"pw"
        assert code.data == code_data
    with pytest.raises(SecretError):
        old.open(provider.client_secret, where=OIDC_CLIENT_SECRET, row_id=provider_id)
    assert rotate_secrets(database, box) == 0


def test_a_setting_without_its_sealed_field_is_left_alone(database: Database) -> None:
    check_fingerprint(database, SecretBox(OLD))
    with writing(database) as s:
        s.add(SettingRow(key="smtp", value={"host": "smtp.x.example"}))
    assert rotate_secrets(database, SecretBox(NEW, OLD)) == 0
    with reading(database) as s:
        found = s.get(SettingRow, "smtp")
        assert found is not None and found.value == {"host": "smtp.x.example"}


def test_a_key_that_cant_be_written_is_a_secret_error(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A folder the process can't write ended in a PermissionError's traceback."""
    settings = settings_in(tmp_path)

    def refuse(*args: object, **kwargs: object) -> int:
        raise PermissionError(13, "Permission denied")

    monkeypatch.setattr("open_scheduler_app.secrets.os.open", refuse)
    with pytest.raises(SecretError) as raised:
        load_secret_key(settings, create=True)
    message = str(raised.value)
    assert str(settings.data_dir) in message and "Permission denied" in message
    assert "OPEN_SCHEDULER_SECRET_KEY" in message


# --- the move to the library (M9 spec §2.5) ---------------------------------------------------------------------------


def test_an_app_database_from_before_the_move_keeps_its_fingerprint(tmp_path: Path) -> None:
    from alembic import command

    from open_scheduler.plugins import Plugins
    from open_scheduler.server.database import prepare_database
    from open_scheduler_app.storage import APP_HISTORY

    database = Database(f"sqlite:///{tmp_path / 'app.db'}")
    prepare_database(database, Plugins(load_entry_points=False), migrate=True, extra=[APP_HISTORY])
    with database.engine.begin() as connection:  # as osa_0003 left it: the fingerprint in the app's settings
        command.downgrade(APP_HISTORY.config(connection), "osa_0003")
    with database.engine.begin() as connection:
        connection.execute(update(SecretKeyRow).values(fingerprint=None))
        connection.execute(
            update(SettingRow).where(SettingRow.key == "secret_key").values(value=SecretBox(OLD).fingerprint)
        )
    prepare_database(database, Plugins(load_entry_points=False), migrate=True, extra=[APP_HISTORY])
    assert stored(database) == SecretBox(OLD).fingerprint
    with reading(database) as s:
        assert s.get(SettingRow, "secret_key") is None
    assert check_fingerprint(database, SecretBox(OLD)) is None
    with pytest.raises(SecretError, match="another secret key"):
        check_fingerprint(database, SecretBox(NEW))
    database.engine.dispose()


class _Vault:
    OPEN_SCHEDULER_NAME = "vault"
    OPEN_SCHEDULER_REQUIRES = ">=0.1.0.dev0,<0.2"

    @hookimpl
    def sealed_columns(self) -> list[EncryptedColumn]:
        return [EncryptedColumn("osp_vault_secret", "value")]


def test_rotating_reseals_the_apps_values_with_the_plugins(database: Database, clock: FakeClock) -> None:
    from open_scheduler.plugins import Plugins

    plugins = Plugins([_Vault()], load_entry_points=False)
    secret_table = Table("osp_vault_secret", MetaData(), Column("id", Uuid, primary_key=True), Column("value", Text))
    secret_table.create(database.engine)
    old = SecretBox(OLD)
    check_fingerprint(database, old)
    row = uuid.uuid4()
    where = EncryptedColumn("osp_vault_secret", "value")
    with database.engine.begin() as connection:
        connection.execute(secret_table.insert().values(id=row, value=old.seal(b"api key", where=where, row_id=row)))
    with writing(database) as s:
        s.add(SettingRow(key="smtp", value={"password": old.seal_setting(b"pw", "smtp", "password")}))
    try:
        assert rotate_secrets(database, SecretBox(NEW, OLD), plugins=plugins) == 2
        with database.engine.connect() as connection:
            sealed = connection.scalar(select(secret_table.c.value))
        assert isinstance(sealed, str)
        assert SecretBox(NEW).open(sealed, where=where, row_id=row) == b"api key"
    finally:
        secret_table.drop(database.engine)


def test_the_librarys_command_reseals_the_apps_values(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], clock: FakeClock
) -> None:
    from open_scheduler.cli import main
    from open_scheduler.plugins import Plugins
    from open_scheduler.server.database import prepare_database
    from open_scheduler_app.storage import APP_HISTORY

    url = f"sqlite:///{tmp_path / 'app.db'}"
    database = Database(url)
    # the installed plugins too (the AI plugin), as `app migrate` does: the library's command loads them
    prepare_database(database, Plugins(), migrate=True, extra=[APP_HISTORY])
    old = SecretBox(OLD)
    check_fingerprint(database, old)
    with writing(database) as s:
        s.add(SettingRow(key="smtp", value={"password": old.seal_setting(b"pw", "smtp", "password")}))
    for name in ("OPEN_SCHEDULER_PLUGINS", "OPEN_SCHEDULER_DISABLED_PLUGINS"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("OPEN_SCHEDULER_SECRET_KEY", NEW.decode())
    monkeypatch.setenv("OPEN_SCHEDULER_SECRET_KEY_OLD", OLD.decode())
    assert main(["rotate-secrets", "--url", url]) == 0, capsys.readouterr().err
    with reading(database) as s:
        found = s.get(SettingRow, "smtp")
        assert found is not None and found.value is not None
        assert SecretBox(NEW).open_setting(found.value["password"], "smtp", "password") == b"pw"
    database.engine.dispose()

"""The secret key and what it encrypts (M7 spec §5.7; part C plan, decision 10).

The key is the setting's, or a file in the data directory that `app serve` and `app migrate` make at the first start:
written to a temporary file, then published with `os.link`, which fails if the name exists, so two first starts end
with one key and no process reads a half-written file. AES-256-GCM seals values as text,
`v1.<fingerprint>.<base64url(nonce ‖ ciphertext)>`, bound to their table, column and row. The database keeps the
key's fingerprint, so a process started with another key refuses instead of failing to open what it finds."""

import base64
import binascii
import contextlib
import os
import secrets
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Final, cast

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from sqlalchemy import TableClause, Text, Uuid, column, select, table, update
from sqlalchemy.orm import Session

from open_scheduler.server.settings import PREFIX
from open_scheduler.storage import Database

from .errors import StartError
from .settings import AppSettings
from .storage import SettingRow, writing

__all__ = [
    "EMAIL_MESSAGE",
    "ENCRYPTED",
    "KEY_FILE",
    "OIDC_CLIENT_SECRET",
    "SEALED_SETTINGS",
    "EncryptedColumn",
    "SecretBox",
    "SecretError",
    "check_fingerprint",
    "load_secret_key",
    "rotate_secrets",
]

KEY_FILE: Final = "secret-key"
_VERSION: Final = "v1"
_NONCE: Final = 12
_MIN_KEY: Final = 32
_SETTING: Final = "secret_key"


class SecretError(StartError):
    """A key that can't be used, or a sealed value that can't be opened. The message never holds a key."""


@dataclass(frozen=True)
class EncryptedColumn:
    """A column whose values are sealed; its table's primary key is `id`."""

    table: str
    column: str


OIDC_CLIENT_SECRET: Final = EncryptedColumn("osa_oidc_provider", "client_secret")
EMAIL_MESSAGE: Final = EncryptedColumn("osa_email", "message")
# Every encrypted column, which `rotate-secrets` re-seals: part D's TOTP secrets, part E's providers' client secrets and
# queued emails. A provider login's secrets in `osa_one_time_code.data` aren't here: they live ten minutes.
ENCRYPTED: list[EncryptedColumn] = [
    EncryptedColumn("osa_user", "totp_secret"),
    OIDC_CLIENT_SECRET,
    EMAIL_MESSAGE,
]
# Fields of `osa_setting` values that are sealed, as (setting, field), which `rotate-secrets` re-seals too.
SEALED_SETTINGS: list[tuple[str, str]] = [("smtp", "password")]
# The row id a sealed setting is bound to: a setting's key is its primary key, so its field names the value instead.
_SETTING_ROW: Final = uuid.UUID(int=0)


def _derive(key: bytes, info: bytes, length: int) -> bytes:
    return HKDF(algorithm=hashes.SHA256(), length=length, salt=None, info=info).derive(key)


def _fingerprint(key: bytes) -> str:
    return _derive(key, b"open-scheduler-app fingerprint", 8).hex()


class SecretBox:
    """Seals and opens values with the current key, and opens those of `old` while rotating."""

    def __init__(self, current: bytes, old: bytes | None = None) -> None:
        self.fingerprint = _fingerprint(current)
        self.old_fingerprint = _fingerprint(old) if old is not None else None
        self._ciphers = {self.fingerprint: AESGCM(_derive(current, b"open-scheduler-app aes-gcm", 32))}
        if old is not None and self.old_fingerprint is not None:
            self._ciphers.setdefault(self.old_fingerprint, AESGCM(_derive(old, b"open-scheduler-app aes-gcm", 32)))

    def __repr__(self) -> str:
        return "SecretBox(...)"

    @staticmethod
    def _associated(where: EncryptedColumn, row_id: uuid.UUID) -> bytes:
        return f"{_VERSION}|{where.table}|{where.column}|{row_id}".encode()

    def seal(self, plain: bytes, *, where: EncryptedColumn, row_id: uuid.UUID) -> str:
        nonce = secrets.token_bytes(_NONCE)
        sealed = self._ciphers[self.fingerprint].encrypt(nonce, plain, self._associated(where, row_id))
        text = base64.urlsafe_b64encode(nonce + sealed).decode().rstrip("=")
        return f"{_VERSION}.{self.fingerprint}.{text}"

    def open(self, sealed: str, *, where: EncryptedColumn, row_id: uuid.UUID) -> bytes:
        parts = sealed.split(".")
        if len(parts) != 3 or parts[0] != _VERSION:
            raise SecretError(f"a value in {where.table}.{where.column} isn't one this version sealed")
        cipher = self._ciphers.get(parts[1])
        if cipher is None:
            raise SecretError(
                f"a value in {where.table}.{where.column} was sealed with a key this process doesn't have: give the "
                f"key it was sealed with as {PREFIX}SECRET_KEY_OLD"
            )
        try:
            data = base64.urlsafe_b64decode(parts[2] + "=" * (-len(parts[2]) % 4))
            return cipher.decrypt(data[:_NONCE], data[_NONCE:], self._associated(where, row_id))
        except (binascii.Error, ValueError, InvalidTag):
            raise SecretError(
                f"a value in {where.table}.{where.column} can't be opened: it was changed, or belongs to another row"
            ) from None

    @staticmethod
    def _setting(key: str, field: str) -> EncryptedColumn:
        return EncryptedColumn("osa_setting", f"{key}.{field}")

    def seal_setting(self, plain: bytes, key: str, field: str) -> str:
        """`plain` sealed as the field `field` of the setting `key`: it opens as that field only."""
        return self.seal(plain, where=self._setting(key, field), row_id=_SETTING_ROW)

    def open_setting(self, sealed: str, key: str, field: str) -> bytes:
        return self.open(sealed, where=self._setting(key, field), row_id=_SETTING_ROW)

    def needs_rotation(self, sealed: str) -> bool:
        parts = sealed.split(".")
        return len(parts) != 3 or parts[1] != self.fingerprint


# --- the key ----------------------------------------------------------------------------------------------------------


def load_secret_key(settings: AppSettings, *, create: bool) -> bytes:
    """The secret key: the setting's, else the data directory's file. With `create` (`app serve`, `app migrate`), a
    missing file is made, and the data directory with it (mode 0700); without, a missing one is an error naming its
    absolute path, so a command run in the wrong place doesn't start a second installation."""
    if settings.secret_key is not None:
        return settings.secret_key.encode()
    path = settings.data_dir / KEY_FILE
    if not path.exists():
        if not create:
            raise SecretError(
                f"there is no secret key at {path}: run `open-scheduler app migrate` first, or check "
                f"{PREFIX}DATA_DIR, or give the key as {PREFIX}SECRET_KEY"
            )
        try:
            settings.data_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
            _publish(path)
        except OSError as error:
            raise SecretError(
                f"the secret key can't be made in {settings.data_dir}: {error.strerror or 'an error'}; give the folder "
                f"to the user the app runs as, or give the key as {PREFIX}SECRET_KEY"
            ) from None
    return _read_key(path)


def _publish(path: Path) -> None:
    """Write a new key to a temporary file and link it into place; if another process published one first, keep
    theirs."""
    key = base64.urlsafe_b64encode(secrets.token_bytes(32)).rstrip(b"=")
    temporary = path.with_name(f".{KEY_FILE}.{os.getpid()}.{secrets.token_hex(4)}")
    descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(descriptor, "wb") as file:
            file.write(key)
            file.flush()
            os.fsync(file.fileno())
        with contextlib.suppress(FileExistsError):
            os.link(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def _read_key(path: Path) -> bytes:
    try:
        key = path.read_bytes().strip()
    except OSError as error:
        raise SecretError(f"the secret key at {path} can't be read: {error.strerror or 'an error'}") from None
    if len(key) < _MIN_KEY:
        raise SecretError(
            f"the secret key at {path} is shorter than {_MIN_KEY} bytes: restore it from a backup, or give the key as "
            f"{PREFIX}SECRET_KEY"
        )
    return key


# --- the fingerprint in the database ---------------------------------------------------------------------------------


def check_fingerprint(database: Database, box: SecretBox) -> str | None:
    """Store this key's fingerprint at the first start; None when the database knows this key, a warning when it
    knows the old one (rotating); `SecretError` when it was set up with another key."""
    with writing(database) as s:
        s.execute(
            update(SettingRow)
            .where(SettingRow.key == _SETTING, SettingRow.value.is_(None))
            .values(value=box.fingerprint)
        )
        stored = s.scalar(select(SettingRow.value).where(SettingRow.key == _SETTING))
    if stored == box.fingerprint:
        return None
    if stored is not None and stored == box.old_fingerprint:
        return (
            f"the database's secrets are sealed with {PREFIX}SECRET_KEY_OLD: run `open-scheduler app rotate-secrets` "
            f"to seal them with {PREFIX}SECRET_KEY"
        )
    raise SecretError(
        f"the database was set up with another secret key: give that key as {PREFIX}SECRET_KEY (or the "
        f"{KEY_FILE} file of the data directory it was set up with); to change keys, give the old one as "
        f"{PREFIX}SECRET_KEY_OLD and run `open-scheduler app rotate-secrets`"
    )


def _table(where: EncryptedColumn) -> TableClause:
    return table(where.table, column("id", Uuid()), column(where.column, Text()))


def _rotate_setting(s: Session, box: SecretBox, key: str, field: str) -> int:
    """Re-seal the field `field` of the setting `key` when it's under another key: 1 when it changed, else 0."""
    row = s.scalar(select(SettingRow).where(SettingRow.key == key).with_for_update())
    stored: object = row.value if row is not None else None
    if row is None or not isinstance(stored, dict):
        return 0
    value = cast("dict[str, object]", stored)
    sealed = value.get(field)
    if not isinstance(sealed, str) or not box.needs_rotation(sealed):
        return 0
    row.value = {**value, field: box.seal_setting(box.open_setting(sealed, key, field), key, field)}
    s.flush()
    return 1


def rotate_secrets(database: Database, box: SecretBox) -> int:
    """Seal every encrypted value that isn't under the current key with it, in one transaction, then store the
    current key's fingerprint. Returns how many values changed; `SecretError`, changing nothing, for a value neither
    key opens or a database set up with another key."""
    changed = 0
    with writing(database) as s:
        stored = s.scalar(select(SettingRow.value).where(SettingRow.key == _SETTING).with_for_update())
        if stored not in (None, box.fingerprint, box.old_fingerprint):
            raise SecretError(
                f"the database was set up with another secret key: give it as {PREFIX}SECRET_KEY_OLD to rotate from it"
            )
        for where in ENCRYPTED:
            found = _table(where)
            value = found.c[where.column]
            for row_id, sealed in s.execute(select(found.c.id, value).where(value.is_not(None))).all():
                if not box.needs_rotation(sealed):
                    continue
                plain = box.open(sealed, where=where, row_id=row_id)
                resealed = box.seal(plain, where=where, row_id=row_id)
                s.execute(update(found).where(found.c.id == row_id).values({where.column: resealed}))
                changed += 1
        for key, field in SEALED_SETTINGS:
            changed += _rotate_setting(s, box, key, field)
        s.execute(update(SettingRow).where(SettingRow.key == _SETTING).values(value=box.fingerprint))
    return changed

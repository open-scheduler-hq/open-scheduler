"""The secret key and what it encrypts (M7 spec §5.7).

The key is the setting's, or a file in the data directory that `app serve` and `app migrate` make at the first start:
written to a temporary file, then published with `os.link`, which fails if the name exists, so two first starts end
with one key and no process reads a half-written file. AES-256-GCM seals values as text,
`v1.<fingerprint>.<base64url(nonce ‖ ciphertext)>`, bound to their table, column and row. The database keeps the
key's fingerprint, so a process started with another key refuses instead of failing to open what it finds.

The sealing itself is the library's (`open_scheduler.secrets`, M9 spec §2.5), in the same format: the app keeps its key
file, its sealed columns and settings, and its messages."""

import base64
import contextlib
import hmac
import os
import secrets
import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, ClassVar, Final, cast

from sqlalchemy import Connection, Text, column, select, table, update

from open_scheduler import secrets as library
from open_scheduler.plugins import EncryptedColumn
from open_scheduler.secrets import ColumnRotator, Rotator, SecretStore
from open_scheduler.server.settings import PREFIX
from open_scheduler.storage import Database
from open_scheduler.storage.types import JSONType

from .errors import StartError
from .settings import AppSettings

if TYPE_CHECKING:
    from open_scheduler.plugins import Plugins

__all__ = [
    "EMAIL_MESSAGE",
    "ENCRYPTED",
    "KEY_FILE",
    "OIDC_CLIENT_SECRET",
    "SEALED_SETTINGS",
    "EncryptedColumn",
    "SecretBox",
    "SecretError",
    "SettingFieldRotator",
    "app_rotators",
    "check_fingerprint",
    "load_secret_key",
    "rotate_secrets",
]

KEY_FILE: Final = "secret-key"
_MIN_KEY: Final = library.MIN_KEY
_COMMAND: Final = "open-scheduler app rotate-secrets"


class SecretError(library.SecretError, StartError):
    """A key that can't be used, or a sealed value that can't be opened. The message never holds a key."""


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


class SecretBox(library.SecretBox):
    """The library's box, with the app's sealed settings, and its errors as the app's `SecretError`."""

    def __init__(self, current: bytes, old: bytes | None = None) -> None:
        super().__init__(current, old)
        self._hash_key = hmac.digest(current, b"open-scheduler-app keyed hash", "sha256")

    def keyed_hash(self, value: str) -> str:
        """The same for the same value while the key stays, and telling the value to nobody who lacks the key: a plain
        hash of something short, such as an address, is found by trying them all."""
        return hmac.digest(self._hash_key, value.encode(), "sha256").hex()

    def open(self, sealed: str, *, where: EncryptedColumn, row_id: uuid.UUID | str) -> bytes:
        try:
            return super().open(sealed, where=where, row_id=row_id)
        except library.SecretError as error:
            raise SecretError(str(error)) from None

    @staticmethod
    def setting_column(key: str, field: str) -> EncryptedColumn:
        return EncryptedColumn("osa_setting", f"{key}.{field}")

    def seal_setting(self, plain: bytes, key: str, field: str) -> str:
        """`plain` sealed as the field `field` of the setting `key`: it opens as that field only."""
        return self.seal(plain, where=self.setting_column(key, field), row_id=_SETTING_ROW)

    def open_setting(self, sealed: str, key: str, field: str) -> bytes:
        return self.open(sealed, where=self.setting_column(key, field), row_id=_SETTING_ROW)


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
    """Store this key's fingerprint at the first start (in the library's `os_secret_key`); None when the database
    knows this key, a warning when it knows the old one (rotating); `SecretError` when it was set up with another
    key."""
    try:
        return library.check_fingerprint(database, box, command=_COMMAND)
    except library.SecretError:
        raise SecretError(
            f"the database was set up with another secret key: give that key as {PREFIX}SECRET_KEY (or the "
            f"{KEY_FILE} file of the data directory it was set up with); to change keys, give the old one as "
            f"{PREFIX}SECRET_KEY_OLD and run `{_COMMAND}`"
        ) from None


# --- rotating ---------------------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class SettingFieldRotator:
    """Re-seals the field `field` of the `osa_setting` value `key`, when it's under another key."""

    key: str
    field: str
    tables: ClassVar[tuple[str, ...]] = ("osa_setting",)  # left out where the database lacks it (`Rotator`)

    def rotate(self, connection: Connection, box: SecretStore) -> int:
        settings = table("osa_setting", column("key", Text()), column("value", JSONType))
        value: object = connection.scalar(select(settings.c.value).where(settings.c.key == self.key).with_for_update())
        if not isinstance(value, dict):
            return 0
        fields = cast("dict[str, object]", value)
        sealed = fields.get(self.field)
        if not isinstance(sealed, str) or not box.needs_rotation(sealed):
            return 0
        where = SecretBox.setting_column(self.key, self.field)
        resealed = box.seal(box.open(sealed, where=where, row_id=_SETTING_ROW), where=where, row_id=_SETTING_ROW)
        connection.execute(
            update(settings).where(settings.c.key == self.key).values(value={**fields, self.field: resealed})
        )
        return 1


def app_rotators() -> list[Rotator]:
    """What re-seals the app's own sealed values: its columns and its sealed settings' fields."""
    found: list[Rotator] = [ColumnRotator(where) for where in ENCRYPTED]
    found.extend(SettingFieldRotator(key, field) for key, field in SEALED_SETTINGS)
    return found


def rotate_secrets(
    database: Database, box: SecretBox, *, plugins: "Plugins | None" = None, extra: Sequence[Rotator] = ()
) -> int:
    """Seal every encrypted value that isn't under the current key with it: the app's and the plugins', in one
    transaction, then store the current key's fingerprint. Returns how many values changed; `SecretError`, changing
    nothing, for a value neither key opens or a database set up with another key."""
    try:
        return library.rotate_secrets(database, box, plugins=plugins, extra=[*app_rotators(), *extra])
    except SecretError:
        raise
    except library.SecretError as error:
        raise SecretError(str(error)) from None

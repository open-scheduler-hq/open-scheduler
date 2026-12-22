"""Sealed secrets (M9 spec §2.5), moved from the app (M7 spec §5.7) so that plugins can keep secrets in the engine too.

AES-256-GCM seals values as text, `v1.<fingerprint>.<base64url(nonce ‖ ciphertext)>`, bound to their table, column and
row, with a key derived by HKDF from the host's secret key. The format and the derivation labels are the app's, so what
the app sealed before the move opens unchanged. The host gives the key (`create_app(secret_key=…)`, the engine's
`OPEN_SCHEDULER_SECRET_KEY`, the app's key file); `os_secret_key` keeps its fingerprint, so a process started with
another key refuses instead of failing to open what it finds.

`cryptography` is optional (`open-scheduler[secrets]`): it is imported when a box is made, so a host without secrets
doesn't need it."""

import base64
import binascii
import secrets as random
import uuid
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any, Final, Protocol, cast

from sqlalchemy import Connection, String, Text, Uuid, column, insert, inspect, select, table, update
from sqlalchemy.exc import IntegrityError

from .plugins.declarations import EncryptedColumn
from .storage.models import SecretKeyRow

if TYPE_CHECKING:
    from .plugins import Plugins
    from .storage import Database

__all__ = [
    "MIN_KEY",
    "ColumnRotator",
    "EncryptedColumn",
    "Rotator",
    "SecretBox",
    "SecretError",
    "SecretStore",
    "check_fingerprint",
    "key_from_text",
    "rotate_secrets",
]

MIN_KEY: Final = 32
"""The fewest bytes a secret key has."""
_VERSION: Final = "v1"
_NONCE: Final = 12
_ROW: Final = 1  # os_secret_key's one row
_OLD: Final = "OPEN_SCHEDULER_SECRET_KEY_OLD"
_NEW: Final = "OPEN_SCHEDULER_SECRET_KEY"
_INSTALL: Final = "sealed secrets need the cryptography package: install open-scheduler[secrets]"


class SecretError(ValueError):
    """A key that can't be used, or a sealed value that can't be opened. The message never holds a key."""


def key_from_text(text: str) -> bytes:
    """A secret key given as text (a variable, a file): its bytes as they are, at least `MIN_KEY` of them, the app's
    rule. `ValueError` for a shorter one."""
    key = text.strip().encode()
    if len(key) < MIN_KEY:
        raise ValueError(
            f"at least {MIN_KEY} bytes; this one has {len(key)}. Generate one with: openssl rand -base64 32"
        )
    return key


def _crypto() -> Any:
    try:
        from cryptography.hazmat.primitives.ciphers import aead
    except ImportError:
        raise SecretError(_INSTALL) from None
    return aead


def _derive(key: bytes, info: bytes, length: int) -> bytes:
    try:
        from cryptography.hazmat.primitives import hashes
        from cryptography.hazmat.primitives.kdf.hkdf import HKDF
    except ImportError:
        raise SecretError(_INSTALL) from None
    return HKDF(algorithm=hashes.SHA256(), length=length, salt=None, info=info).derive(key)


def _fingerprint(key: bytes) -> str:
    return _derive(key, b"open-scheduler-app fingerprint", 8).hex()


class SecretStore(Protocol):
    """What seals and opens the host's secrets: `SecretBox`, or a host's own (a KMS, say)."""

    @property
    def fingerprint(self) -> str: ...

    @property
    def old_fingerprint(self) -> str | None: ...

    def seal(self, plain: bytes, *, where: EncryptedColumn, row_id: uuid.UUID | str) -> str: ...

    def open(self, sealed: str, *, where: EncryptedColumn, row_id: uuid.UUID | str) -> bytes: ...

    def needs_rotation(self, sealed: str) -> bool: ...


class SecretBox:
    """Seals and opens values with the current key, and opens those of `old` while rotating. `SecretError` when
    `cryptography` isn't installed."""

    def __init__(self, current: bytes, old: bytes | None = None) -> None:
        aead = _crypto()
        self.fingerprint = _fingerprint(current)
        self.old_fingerprint = _fingerprint(old) if old is not None else None
        self._ciphers: dict[str, Any] = {
            self.fingerprint: aead.AESGCM(_derive(current, b"open-scheduler-app aes-gcm", 32))
        }
        if old is not None and self.old_fingerprint is not None:
            self._ciphers.setdefault(self.old_fingerprint, aead.AESGCM(_derive(old, b"open-scheduler-app aes-gcm", 32)))

    def __repr__(self) -> str:
        return "SecretBox(...)"

    @staticmethod
    def _associated(where: EncryptedColumn, row_id: uuid.UUID | str) -> bytes:
        return f"{_VERSION}|{where.table}|{where.column}|{row_id}".encode()

    def seal(self, plain: bytes, *, where: EncryptedColumn, row_id: uuid.UUID | str) -> str:
        nonce = random.token_bytes(_NONCE)
        sealed = self._ciphers[self.fingerprint].encrypt(nonce, plain, self._associated(where, row_id))
        text = base64.urlsafe_b64encode(nonce + sealed).decode().rstrip("=")
        return f"{_VERSION}.{self.fingerprint}.{text}"

    def open(self, sealed: str, *, where: EncryptedColumn, row_id: uuid.UUID | str) -> bytes:
        from cryptography.exceptions import InvalidTag

        parts = sealed.split(".")
        if len(parts) != 3 or parts[0] != _VERSION:
            raise SecretError(f"a value in {where.table}.{where.column} isn't one this version sealed")
        cipher = self._ciphers.get(parts[1])
        if cipher is None:
            raise SecretError(
                f"a value in {where.table}.{where.column} was sealed with a key this process doesn't have: give the "
                f"key it was sealed with as {_OLD}"
            )
        try:
            data = base64.urlsafe_b64decode(parts[2] + "=" * (-len(parts[2]) % 4))
            return cipher.decrypt(data[:_NONCE], data[_NONCE:], self._associated(where, row_id))
        except (binascii.Error, ValueError, InvalidTag):
            raise SecretError(
                f"a value in {where.table}.{where.column} can't be opened: it was changed, or belongs to another row"
            ) from None

    def needs_rotation(self, sealed: str) -> bool:
        parts = sealed.split(".")
        return len(parts) != 3 or parts[1] != self.fingerprint


# --- rotating ---------------------------------------------------------------------------------------------------------


class Rotator(Protocol):
    """Re-seals one kind of sealed value under the current key, in the rotation's transaction: how many changed.

    One that has `tables`, the names of the tables it reads, is left out where the database lacks one of them: nothing
    of its kind is sealed there, as in an engine's database where the app is installed too."""

    def rotate(self, connection: Connection, box: SecretStore) -> int: ...


@dataclass(frozen=True)
class ColumnRotator:
    """Re-seals every value of a column not under the current key, across tenants."""

    where: EncryptedColumn

    @property
    def tables(self) -> tuple[str, ...]:
        return (self.where.table,)

    def rotate(self, connection: Connection, box: SecretStore) -> int:
        where = self.where
        key_type = Uuid() if where.key_type == "uuid" else String()
        found = table(where.table, column(where.key_column, key_type), column(where.column, Text()))
        key, value = found.c[where.key_column], found.c[where.column]
        changed = 0
        for row_key, sealed in connection.execute(select(key, value).where(value.is_not(None))).all():
            if not box.needs_rotation(sealed):
                continue
            plain = box.open(sealed, where=where, row_id=row_key)
            resealed = box.seal(plain, where=where, row_id=row_key)
            connection.execute(update(found).where(key == row_key).values({where.column: resealed}))
            changed += 1
        return changed


def _now() -> datetime:
    return datetime.now(UTC)


def rotate_secrets(
    database: "Database",
    box: SecretStore,
    *,
    plugins: "Plugins | None" = None,
    extra: Sequence[Rotator] = (),
    clock: Callable[[], datetime] = _now,
) -> int:
    """Seal every value that isn't under the current key with it: the library's own (webhook secrets, those kept
    unsealed too), the plugins' sealed columns and `extra` (the host's own), in one transaction, then store the current
    key's fingerprint; a rotator whose `tables` the database lacks has nothing to seal. Returns how many values
    changed; `SecretError`, changing nothing, for a value neither key opens or a database set up with another key."""
    from .service.webhooks import SecretRotator  # the service imports this module

    rotators: list[Rotator] = [SecretRotator()]
    rotators.extend(ColumnRotator(where) for where in (plugins.sealed_columns if plugins else ()))
    rotators.extend(extra)
    with database.system_write() as connection:
        stored = connection.scalar(select(SecretKeyRow.fingerprint).where(SecretKeyRow.id == _ROW).with_for_update())
        if stored not in (None, box.fingerprint, box.old_fingerprint):
            raise SecretError(f"the database was set up with another secret key: give it as {_OLD} to rotate from it")
        present = set(inspect(connection).get_table_names())
        changed = sum(
            rotator.rotate(connection, box)
            for rotator in rotators
            if present.issuperset(cast("Sequence[str]", getattr(rotator, "tables", ())))
        )
        done = connection.execute(
            update(SecretKeyRow).where(SecretKeyRow.id == _ROW).values(fingerprint=box.fingerprint, set_at=clock())
        )
        if done.rowcount == 0:
            connection.execute(insert(SecretKeyRow).values(id=_ROW, fingerprint=box.fingerprint, set_at=clock()))
    return changed


def _store_first(database: "Database", fingerprint: str) -> str | None:
    """The stored fingerprint, after storing `fingerprint` where there is none: in the seeded row, or a new one when
    a host emptied the table (two first starts store one: the second's insert fails and it reads the first's)."""
    for _ in range(2):
        try:
            with database.system_write() as connection:
                connection.execute(
                    update(SecretKeyRow)
                    .where(SecretKeyRow.id == _ROW, SecretKeyRow.fingerprint.is_(None))
                    .values(fingerprint=fingerprint, set_at=_now())
                )
                row = connection.execute(select(SecretKeyRow.fingerprint).where(SecretKeyRow.id == _ROW)).first()
                if row is not None:
                    return row.fingerprint
                connection.execute(insert(SecretKeyRow).values(id=_ROW, fingerprint=fingerprint, set_at=_now()))
                return fingerprint
        except IntegrityError:
            continue  # another start inserted it: read theirs
    raise SecretError("the secret key's fingerprint can't be stored")


def check_fingerprint(
    database: "Database", box: SecretStore, *, command: str = "open-scheduler rotate-secrets"
) -> str | None:
    """Store this key's fingerprint at the first start; None when the database knows this key, a warning naming
    `command` when it knows the old one (rotating); `SecretError` when it was set up with another key."""
    stored = _store_first(database, box.fingerprint)
    if stored == box.fingerprint:
        return None
    if stored is not None and stored == box.old_fingerprint:
        return f"the database's secrets are sealed with {_OLD}: run `{command}` to seal them with {_NEW}"
    raise SecretError(
        f"the database was set up with another secret key: give that key as {_NEW}; to change keys, give the old one "
        f"as {_OLD} and run `{command}`"
    )

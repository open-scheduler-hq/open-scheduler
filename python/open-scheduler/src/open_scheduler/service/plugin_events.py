"""Plugins' own events (M12 spec §4.7): `announce`, with which a plugin's write adds one to the log, and `Audience`,
which everything that shows events to a viewer asks whether they may hear of one.

An event of a plugin has the plugin's name as its kind, which no core kind has (`plugins.RESERVED`), so whatever isn't
a core kind is a plugin's. One whose kind no active plugin declares shows to nobody: without the plugin, nothing can
tell who may hear of it. Webhooks and other plugins' handlers have no viewer: they go by the event's `private`
(`webhook_rules.private_subject`), and get nothing either while no active plugin declares it (`await_plugin`).
"""

import json
import logging
import sqlite3
import uuid
from collections.abc import Mapping
from contextlib import suppress
from typing import Any, Final, cast

from sqlalchemy import Connection, event, text
from sqlalchemy.exc import DisconnectionError, InvalidRequestError, SQLAlchemyError
from sqlalchemy.orm import Session

from ..plugins import EventKind, Plugins
from ..schemas import EVENT_ACTIONS
from ..storage import OSSession
from ..storage.models import Event, Workspace
from ..storage.tenant import TENANT_KEY, session_tenant
from . import events, jobs
from .context import WRITE_KEY, Context, get_or_404

__all__ = ["MAX_DATA", "MAX_TEXT", "Audience", "announce", "await_plugin", "of_plugin"]

MAX_DATA: Final = 1024
"""The most bytes an event's data may take as JSON."""

MAX_TEXT: Final = 255
"""The longest text in an event's data, and its longest key: as long as a user's id may be."""

_MAX_NUMBER: Final = 2**53 - 1  # the largest whole number JavaScript reads exactly

_READ_ONLY: Final = text("SET LOCAL transaction_read_only = on")
_PROBE: Final = text("SELECT 1")  # fails in a transaction of PostgreSQL's in which a statement failed

_log = logging.getLogger(__name__)


def of_plugin(row: Event) -> bool:
    """Whether the event is a plugin's own, not the core's."""
    return row.subject_kind not in EVENT_ACTIONS


def await_plugin(plugins: Plugins, row: Event) -> None:
    """In a job that hands the event on: `Retry` for a plugin's event whose kind no active plugin of this process
    declares. Another process may have the plugin, as while an upgrade rolls over several: the job runs again on its
    schedule, and fails after its last attempt when the plugin is gone for good. Meanwhile it holds up no other job of
    its lane, which goes by when each is due."""
    if of_plugin(row) and row.type not in plugins.event_kinds:
        reason = f"no active plugin of this process declares {row.type!r}: event {row.id} waits for one that does"
        _log.warning("tenant %r: %s", row.tenant_id, reason)
        raise jobs.Retry(reason)


def announce(
    ctx: Context, name: str, workspace_id: uuid.UUID, subject_id: uuid.UUID, data: Mapping[str, Any], *, private: bool
) -> None:
    """`SchedulerSession.announce`, whose docstring has the rules."""
    s = ctx.running_write()
    if s is None:
        raise RuntimeError("announce() runs inside this session's write(), in the same thread")
    if name not in ctx.plugins.event_kinds:
        raise ValueError(f"no active plugin declares the event kind {name!r}: event_kinds() returns a plugin's own")
    for what, id in (("workspace_id", workspace_id), ("subject_id", subject_id)):
        if not isinstance(cast(object, id), uuid.UUID):
            raise TypeError(f"announce(): {what} must be a UUID, not {id!r:.100}")
    kept = _checked(f"the data of {name!r}", data)
    get_or_404(s, Workspace, workspace_id)  # the tenant's: no stream of another would ever send it
    events.announced(s, name, workspace_id, subject_id, kept, private=bool(private))


def _checked(what: str, data: object) -> dict[str, Any]:
    """An event's data as it's stored: whole numbers, booleans, None and short texts under text keys, in at most
    `MAX_DATA` bytes of JSON."""
    if not isinstance(data, Mapping):
        raise TypeError(f"{what} must be a mapping, not {type(data).__name__}")
    for key, value in cast(Mapping[object, object], data).items():
        if not isinstance(key, str):
            raise TypeError(f"{what} has the key {key!r:.100}: keys are texts")
        _check_text(f"{what}: a key", key)
        if value is None or isinstance(value, bool):
            continue
        if isinstance(value, str):
            _check_text(f"{what}: {key!r}", value)
        elif not isinstance(value, int):
            raise TypeError(
                f"{what}: {key!r} is {type(value).__name__}, but an event holds only whole numbers, booleans, None and "
                "short texts (an id as str(id)): viewers ask your routes for the rest"
            )
        elif abs(value) > _MAX_NUMBER:
            raise ValueError(f"{what}: {key!r} is a number past 2**53 - 1, which browsers can't read exactly")
    written = json.dumps(dict(cast(Mapping[str, Any], data)), ensure_ascii=False, separators=(",", ":"))
    size = len(written.encode())
    if size > MAX_DATA:
        raise ValueError(f"{what} takes {size} bytes, more than {MAX_DATA}: give ids, not content")
    return json.loads(written)  # plain values: no enums, no later change of the caller's


def _check_text(what: str, value: str) -> None:
    if len(value) > MAX_TEXT:
        raise ValueError(f"{what} is longer than {MAX_TEXT} characters: give ids, not content")
    if "\x00" in value or any("\ud800" <= character <= "\udfff" for character in value):
        raise ValueError(f"{what} holds a NUL or half a surrogate pair, which the database can't keep")


class _CheckSession:
    """The session the kinds' `sees` read on, for one look: its own, but on the look's connection. So it sees what the
    look sees, a running write's rows too, takes no second connection from the pool, and nothing a plugin does to it
    reaches the look's session: a flush that failed, `rollback()`, `commit()` and `close()` end its savepoint only.
    Each of its transactions is such a savepoint, and read-only, since one that wrote would keep SQLite's one write lock
    after its savepoint is rolled back. `finish` or `undo` follows each check.

    It holds on to the records it loaded, which a session does only as long as someone uses them: the next event of the
    same subject reads nothing."""

    def __init__(self, s: OSSession) -> None:
        self.connection = s.connection()
        self._around = self.connection.get_transaction()
        sqlite = self.connection.dialect.name == "sqlite"
        self._driver: Any = self.connection.connection.driver_connection if sqlite else None
        self._began = False  # a savepoint, since the last check ended
        self._kept: list[object] = []
        # Its savepoints end with "commit" (they wrote nothing), which mustn't expire what it loaded.
        self.session = OSSession(
            bind=self.connection,
            info={TENANT_KEY: session_tenant(s)},
            expire_on_commit=False,
            join_transaction_mode="create_savepoint",
        )
        event.listen(self.session, "after_begin", self._begin)
        event.listen(self.session, "loaded_as_persistent", self._keep)

    def _begin(self, session: Session, transaction: object, connection: Connection) -> None:
        self._began = True
        if self._driver is not None:
            self._driver.execute("PRAGMA query_only = ON")
        else:
            connection.execute(_READ_ONLY)  # until the savepoint ends: the transaction around it may write again

    def _keep(self, session: Session, loaded: object) -> None:
        self._kept.append(loaded)

    def finish(self) -> None:
        """End a check that answered. Raises for what the plugin left broken or unsaved, also if it caught the error."""
        self.session.flush()
        if self._began:
            self.session.execute(_PROBE)
        self.session.commit()
        self._check_around()

    def undo(self) -> None:
        """Undo a check that failed. Raises when that doesn't leave the look's transaction working."""
        self._check_around()
        self.session.rollback()
        self.connection.execute(_PROBE)

    def _check_around(self) -> None:
        if self._around is None or not self._around.is_active:
            raise InvalidRequestError("a check ended the transaction around it, which isn't its own")

    def reset(self) -> None:
        """After each check, however it ended: SQLite's connection takes writes again, the look's own and, back in the
        pool, everyone's. The switch is the connection's, not a transaction's, so it's set on the driver's connection,
        which is there even if the plugin gave SQLAlchemy's back."""
        if self._began and self._driver is not None:
            with suppress(sqlite3.ProgrammingError):  # closed, when it was lost
                self._driver.execute("PRAGMA query_only = OFF")
        self._began = False


class Audience:
    """Whether the user of `ctx` may hear of plugins' events, in one look at some of them: a page of the log, or the
    events a stream looks at. Each event is asked about at most once per look, and a look has a limit, so a look asks
    no more often than that. What goes wrong is logged once per kind and look."""

    def __init__(self, ctx: Context, s: OSSession) -> None:
        self._ctx = ctx
        self._s = s
        self._logged: set[str] = set()
        self._check: _CheckSession | None = None

    def hears(self, row: Event) -> bool:
        """Whether the plugin's own event `row` may be shown: its kind's `sees` says `True`. Asked whatever the host's
        hooks are, and without any: the library can't tell who a plugin's record is for."""
        kind = self._ctx.plugins.event_kinds.get(row.type)
        if kind is None or row.workspace_id is None:
            return False
        permissions = self._ctx.permissions_in(self._s, row.workspace_id)
        if self._check is None:
            self._check = _CheckSession(self._s)
        check = self._check
        try:
            # A copy of the data: a stream's feed hands the same event to every stream.
            read, user = check.session, self._ctx.user
            answer = cast(object, kind.sees(read, user, permissions, row.subject_id, dict(row.data)))
            check.finish()
        except Exception as error:
            check.reset()  # first: recovering may give the connection back to the pool
            if check.connection.invalidated:  # the database's fault, not the event's: the reader comes back to it
                if isinstance(error, SQLAlchemyError):
                    raise
                raise DisconnectionError("the connection was lost while a plugin's check read") from error
            self._log(kind, row, "raised, or left its session broken", error)
            self._recover(check)
            return False
        finally:
            check.reset()
        if not isinstance(answer, bool):
            self._log(kind, row, f"answered {answer!r:.100}, not True or False")
        return answer is True

    def _recover(self, check: _CheckSession) -> None:
        """After a check that failed, leave the look a transaction that works. Raises when the check ended a running
        write's: that mustn't go on without what it did."""
        try:
            check.undo()
        except Exception:
            if check.connection.invalidated or self._s.info.get(WRITE_KEY):
                raise
            self._s.rollback()  # a read: it begins again, and loads what it holds again
            self._check = None

    def _log(self, kind: EventKind, row: Event, what: str, error: Exception | None = None) -> None:
        if kind.name in self._logged:
            return
        self._logged.add(kind.name)
        _log.error(
            "sees of the event kind %r %s, on event %d of tenant %r: hidden, as any more of the kind it fails on now",
            kind.name,
            what,
            row.seq,
            self._ctx.tenant_id,
            exc_info=error,
        )

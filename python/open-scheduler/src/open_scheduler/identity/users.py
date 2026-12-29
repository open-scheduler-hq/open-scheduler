"""Users seen (M6 spec §2.5): a service-mode engine has no user directory and knows people only from their tokens.
`KnownUsers` remembers them in the system table `os_known_user`, so the library can name people in reads (M5 §12.5)
and read calendar feeds as their owner (M4 §12.4), through the hooks' `get_user` and `get_users`.

- A record holds the user's name and groups from the newest token seen (`issued_at`, the token's `iat`, or the time
  it was seen), and when they were last seen (`seen_at`). An older token still in use doesn't put back what a newer
  one changed.
- A process remembers what it wrote for `memory` (5 minutes) and writes again only when the name or the groups
  changed, or that time is up. A failed write is logged and never raised: it must not fail the request.
- `get` answers the user while `seen_at` is within `max_age` (90 days; None: always); their groups count for
  `groups_max_age` (24 hours) after it, as long as a token of the day could still be in use.
- `last_known_groups` answers the groups of the record whatever its age, only to count against a limit (M8 §14.9).
- After its first write of each day (UTC), a process deletes the records not seen within `max_age`, in every tenant;
  `prune()` does it on demand.

It doesn't depend on JWTs: any host may call `record` and `get` from its own hooks."""

import logging
import threading
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Final, cast

from sqlalchemy import Engine, Table, case, delete, select
from sqlalchemy.dialects import postgresql, sqlite
from sqlalchemy.engine import URL

from ..hooks import User
from ..storage import NOTE_WAIT, Database, database_busy
from ..storage.models import KnownUserRow

__all__ = ["KnownUsers"]

BATCH: Final = 500  # ids per query in get_many
MAX_NAME: Final = 255  # characters of a display name kept, as the column holds
REMEMBER_AT_MOST: Final = 10_000  # entries in a process's memory of what it wrote

_log = logging.getLogger(__name__)
_TABLE = cast(Table, KnownUserRow.__table__)  # a declarative model's table


@dataclass(frozen=True, slots=True)
class _Written:
    display_name: str
    groups: tuple[str, ...]
    issued_at: datetime
    at: datetime


def _now() -> datetime:
    return datetime.now(UTC)


class KnownUsers:
    """The users tokens showed, per tenant (M6 spec §2.5), in the library's database: a `Database`, an `Engine` or a
    URL. `clock` is the wall clock, for tests."""

    def __init__(
        self,
        db: Database | Engine | str | URL,
        *,
        max_age: timedelta | None = timedelta(days=90),
        groups_max_age: timedelta = timedelta(hours=24),
        memory: timedelta = timedelta(minutes=5),
        clock: Callable[[], datetime] = _now,
    ) -> None:
        if max_age is not None and max_age <= timedelta(0):
            raise ValueError("max_age must be positive, or None to keep users for ever")
        if groups_max_age < timedelta(0) or memory < timedelta(0):
            raise ValueError("groups_max_age and memory can't be negative")
        if max_age is not None and groups_max_age > max_age:
            raise ValueError("groups_max_age can't be longer than max_age")
        self._db = db if isinstance(db, Database) else Database(db)
        self.max_age = max_age
        self.groups_max_age = groups_max_age
        self.memory = memory
        self._clock = clock
        self._lock = threading.Lock()
        self._written: dict[tuple[str, str], _Written] = {}
        self._swept: date | None = None

    # --- recording -----------------------------------------------------------------------------------------------

    def record(self, tenant_id: str, user: User, *, issued_at: datetime | None) -> None:
        """Records `user` as seen now, with the name and groups of a token issued at `issued_at` (None: now). Logs a
        failure instead of raising it. Every request does this, reads too, so it waits a moment only: while another
        write holds SQLite's one write lock for longer, such as a large import, nothing is recorded and the user's next
        request does it."""
        if issued_at is not None and issued_at.utcoffset() is None:
            raise ValueError("issued_at must be an aware datetime")
        now = self._clock()
        issued = (issued_at or now).astimezone(UTC)
        name = user.display_name[:MAX_NAME]
        key = (tenant_id, user.id)
        with self._lock:
            written = self._written.get(key)
        if written is not None and now - written.at < self.memory:
            if issued < written.issued_at:
                return  # an older token: it changes nothing, and seen_at moved within `memory`
            if (written.display_name, written.groups) == (name, user.groups):
                return
        try:
            self._upsert(tenant_id, user.id, name, user.groups, issued, now)
        except Exception as error:
            if database_busy(error):
                _log.debug("the user %r of tenant %r isn't noted: another write holds the database", user.id, tenant_id)
            else:
                _log.warning("couldn't record the user %r of tenant %r", user.id, tenant_id, exc_info=True)
            return
        with self._lock:
            if written is None or issued >= written.issued_at:
                self._remember(key, _Written(name, user.groups, issued, now))
            else:  # the database kept the newer values; only the time moved
                self._remember(key, _Written(written.display_name, written.groups, written.issued_at, now))
            sweep = self._swept != now.astimezone(UTC).date()
            if sweep:
                self._swept = now.astimezone(UTC).date()
        if sweep and self.max_age is not None:
            try:
                self.prune(wait=NOTE_WAIT)
            except Exception as error:
                if database_busy(error):
                    with self._lock:
                        self._swept = None  # the next record tries again
                else:
                    _log.warning("couldn't prune the users not seen within %s", self.max_age, exc_info=True)

    def _upsert(
        self, tenant_id: str, user_id: str, name: str, groups: tuple[str, ...], issued: datetime, now: datetime
    ) -> None:
        dialect = postgresql if self._db.dialect_name == "postgresql" else sqlite
        statement = dialect.insert(_TABLE).values(
            tenant_id=tenant_id,
            user_id=user_id,
            display_name=name,
            groups=list(groups),
            issued_at=issued,
            seen_at=now,
        )
        newer = statement.excluded.issued_at >= _TABLE.c.issued_at
        statement = statement.on_conflict_do_update(
            index_elements=[_TABLE.c.tenant_id, _TABLE.c.user_id],
            set_={
                "seen_at": statement.excluded.seen_at,
                "display_name": case((newer, statement.excluded.display_name), else_=_TABLE.c.display_name),
                "groups": case((newer, statement.excluded.groups), else_=_TABLE.c.groups),
                "issued_at": case((newer, statement.excluded.issued_at), else_=_TABLE.c.issued_at),
            },
        )
        with self._db.system_write(wait=NOTE_WAIT) as connection:
            connection.execute(statement)

    def _remember(self, key: tuple[str, str], written: _Written) -> None:
        """Under the lock. Past `REMEMBER_AT_MOST` entries, those older than `memory` go; if that's not enough, all."""
        if key not in self._written and len(self._written) >= REMEMBER_AT_MOST:
            fresh = {k: w for k, w in self._written.items() if written.at - w.at < self.memory}
            self._written = fresh if len(fresh) < REMEMBER_AT_MOST else {}
        self._written[key] = written

    # --- reading ---------------------------------------------------------------------------------------------------

    def get(self, tenant_id: str, user_id: str) -> User | None:
        """The user as last seen, while that's within `max_age`; their groups only within `groups_max_age`."""
        return self.get_many(tenant_id, [user_id]).get(user_id)

    def get_many(self, tenant_id: str, user_ids: Iterable[str]) -> dict[str, User]:
        """The users among `user_ids` that `get` answers, by id, in one query per 500 ids."""
        wanted = list(dict.fromkeys(user_ids))
        now = self._clock()
        found: dict[str, User] = {}
        for start in range(0, len(wanted), BATCH):
            chunk = wanted[start : start + BATCH]
            query = select(_TABLE.c.user_id, _TABLE.c.display_name, _TABLE.c.groups, _TABLE.c.seen_at).where(
                _TABLE.c.tenant_id == tenant_id, _TABLE.c.user_id.in_(chunk)
            )
            if self.max_age is not None:
                query = query.where(_TABLE.c.seen_at >= now - self.max_age)
            with self._db.engine.connect() as connection:
                for user_id, name, groups, seen in connection.execute(query):
                    fresh = now - cast(datetime, seen) <= self.groups_max_age
                    kept = tuple(cast(list[str], groups)) if fresh else ()
                    found[cast(str, user_id)] = User(id=user_id, display_name=name, groups=kept)
        return found

    def last_known_groups(self, tenant_id: str, user_id: str) -> tuple[str, ...] | None:
        """The groups of the newest token seen, however old, while there is a record; None without one. For counting
        against a limit (M8 spec §14.9), never for a right: `get` answers those."""
        query = select(_TABLE.c.groups).where(_TABLE.c.tenant_id == tenant_id, _TABLE.c.user_id == user_id)
        with self._db.engine.connect() as connection:
            groups = connection.execute(query).scalar_one_or_none()
        return None if groups is None else tuple(cast(list[str], groups))

    # --- forgetting and pruning ------------------------------------------------------------------------------------

    def forget(self, tenant_id: str, user_id: str) -> bool:
        """Deletes the user's record and this process's memory of it; whether there was a record."""
        with self._lock:
            self._written.pop((tenant_id, user_id), None)
        with self._db.system_write() as connection:
            done = connection.execute(
                delete(_TABLE).where(_TABLE.c.tenant_id == tenant_id, _TABLE.c.user_id == user_id)
            )
        return done.rowcount > 0

    def prune(self, *, wait: float | None = None) -> int:
        """Deletes the records of every tenant not seen within `max_age` (none when it's None); how many. `wait`: how
        many seconds at most to wait while another write holds SQLite's one write lock (None: half a minute)."""
        if self.max_age is None:
            return 0
        with self._db.system_write(wait=wait) as connection:
            done = connection.execute(delete(_TABLE).where(_TABLE.c.seen_at < self._clock() - self.max_age))
        return done.rowcount

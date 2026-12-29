"""The app's storage: its tables, its migration history, and sessions on them. The app's tables are outside the
library's tenant filter, so these are plain SQLAlchemy sessions; `writing` takes the database's write lock first,
as the library's writes do, so two writers on SQLite never deadlock."""

import logging
from collections.abc import Callable, Generator
from contextlib import contextmanager
from typing import Final

from sqlalchemy.orm import Session

from open_scheduler.storage import NOTE_WAIT, Database, database_busy

from .history import APP_HISTORY, VERSION_TABLE, schema_diff
from .models import (
    SEED_SETTINGS,
    ApiTokenRow,
    Base,
    EmailRow,
    GroupMemberRow,
    GroupRow,
    IdentityRow,
    InvitationRow,
    MembershipRow,
    NotificationPrefRow,
    OidcProviderRow,
    OneTimeCodeRow,
    OrganizationRow,
    ProductRow,
    RecoveryCodeRow,
    SessionRow,
    SettingRow,
    ThrottleRow,
    UserRow,
)

__all__ = [
    "APP_HISTORY",
    "SEED_SETTINGS",
    "VERSION_TABLE",
    "ApiTokenRow",
    "Base",
    "EmailRow",
    "GroupMemberRow",
    "GroupRow",
    "IdentityRow",
    "InvitationRow",
    "MembershipRow",
    "NotificationPrefRow",
    "OidcProviderRow",
    "OneTimeCodeRow",
    "OrganizationRow",
    "ProductRow",
    "RecoveryCodeRow",
    "SessionRow",
    "SettingRow",
    "ThrottleRow",
    "UserRow",
    "noting",
    "open_database",
    "reading",
    "schema_diff",
    "writing",
]

_log: Final = logging.getLogger("open_scheduler_app")


def open_database(url: str) -> Database:
    """The app's handle on its database: a failed statement's error leaves out the values it was given (a password's
    hash, an email), so it can't carry them into a log."""
    return Database(url, hide_parameters=True)


@contextmanager
def writing(database: Database) -> Generator[Session]:
    """A session in a write transaction (BEGIN IMMEDIATE on SQLite, READ COMMITTED on PostgreSQL), committed when the
    block ends and rolled back if it raises. Objects stay readable after it."""
    with database.system_write() as connection, Session(bind=connection, expire_on_commit=False) as s:
        yield s
        s.flush()


def noting(database: Database, work: Callable[[Session], int]) -> int:
    """What a request writes in passing (its session was used, an ended one goes), in a write of its own; how many
    rows `work` wrote. It holds the request up for a moment at most: while another write has SQLite's one write lock for
    longer, such as a large import, nothing is written and a later request does it."""
    try:
        with database.system_write(wait=NOTE_WAIT) as connection, Session(bind=connection) as s:
            return work(s)
    except Exception as error:
        if not database_busy(error):
            raise
        _log.debug("a request's note (its session or token was used) is left out: another write holds the database")
        return 0


@contextmanager
def reading(database: Database) -> Generator[Session]:
    """A session for reads, closed (its transaction rolled back) when the block ends; what it loaded stays readable."""
    with Session(database.engine, expire_on_commit=False) as s:
        yield s

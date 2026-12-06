"""The example's own users (part C plan, decision 5): a table of the host's, `users`, in the same database as Open
Scheduler's tables, with passwords hashed by werkzeug. A real app has its own, and its own way to manage them."""

import hashlib
import hmac
from collections.abc import Collection, Sequence
from functools import cache
from typing import Any

from sqlalchemy import Boolean, Column, Engine, MetaData, Row, String, Table, insert, select, update
from werkzeug.security import check_password_hash, generate_password_hash

__all__ = ["USERS", "active_users", "add_user", "check_password", "create_tables", "session_auth", "set_password"]

metadata = MetaData()
USERS = Table(
    "users",
    metadata,
    Column("username", String(150), primary_key=True),
    Column("full_name", String(200), nullable=False, default=""),
    Column("password_hash", String(255), nullable=False),
    Column("is_admin", Boolean, nullable=False, default=False),
    Column("is_active", Boolean, nullable=False, default=True),
)


def create_tables(engine: Engine) -> None:
    """Make the `users` table, unless it is there."""
    metadata.create_all(engine)


def add_user(engine: Engine, username: str, full_name: str, password: str, *, admin: bool = False) -> None:
    with engine.begin() as connection:
        connection.execute(
            insert(USERS).values(
                username=username,
                full_name=full_name,
                password_hash=generate_password_hash(password),
                is_admin=admin,
                is_active=True,
            )
        )


def set_password(engine: Engine, username: str, password: str) -> bool:
    """A new password for `username`; False when there is no such user. It signs their sessions out."""
    with engine.begin() as connection:
        done = connection.execute(
            update(USERS).where(USERS.c.username == username).values(password_hash=generate_password_hash(password))
        )
    return done.rowcount == 1


def active_users(engine: Engine, usernames: Collection[str]) -> Sequence[Row[Any]]:
    """The active users among `usernames`, in one query."""
    if not usernames:
        return []
    with engine.connect() as connection:
        query = select(USERS).where(USERS.c.username.in_(list(usernames)), USERS.c.is_active)
        return connection.execute(query).all()


def check_password(engine: Engine, username: str, password: str) -> Row[Any] | None:
    """The active user `username` if `password` is theirs. Without such a user it takes as long, so that the time it
    takes doesn't say which names exist."""
    found = active_users(engine, [username])
    if not found:
        check_password_hash(_nobody_s_hash(), password)
        return None
    return found[0] if check_password_hash(found[0].password_hash, password) else None


def session_auth(secret_key: str | bytes, password_hash: str) -> str:
    """What a session keeps of the password it was made with: an HMAC of the password's hash under the app's secret
    key. A new password gives another one, which signs the user's other sessions out, as in Django."""
    key = secret_key.encode() if isinstance(secret_key, str) else secret_key
    return hmac.new(key, password_hash.encode(), hashlib.sha256).hexdigest()


@cache
def _nobody_s_hash() -> str:
    return generate_password_hash("a password nobody has")

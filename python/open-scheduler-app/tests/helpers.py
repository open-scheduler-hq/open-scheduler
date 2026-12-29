"""Helpers the app's tests share: users, organizations and sessions made directly, and an outbox that keeps what it
was given."""

import hashlib
import re
import secrets
import uuid
from collections.abc import Callable, Collection
from datetime import timedelta
from pathlib import Path

from sqlalchemy import insert
from starlette.testclient import TestClient

from open_scheduler.storage import Database
from open_scheduler_app.accounts import create_user, new_password
from open_scheduler_app.organizations import create_organization
from open_scheduler_app.outbox import OutgoingEmail
from open_scheduler_app.second_factor import Checked
from open_scheduler_app.sessions import SessionStarted, cookie_name, start_session
from open_scheduler_app.settings import AppSettings
from open_scheduler_app.storage import OrganizationRow, SessionRow, UserRow, writing

from .conftest import FakeClock

PASSWORD = "correct horse battery"


def make_user(
    database: Database,
    clock: FakeClock,
    email: str,
    name: str = "",
    *,
    password: str | None = PASSWORD,
    verified: bool = True,
    instance_admin: bool = False,
) -> UserRow:
    prepared = new_password(password, email) if password is not None else None
    with writing(database) as s:
        return create_user(
            s,
            email=email,
            name=name or email.split("@")[0].title(),
            password=prepared,
            email_verified=verified,
            instance_admin=instance_admin,
            clock=clock,
        )


def make_organization(database: Database, clock: FakeClock, name: str, owner: UserRow) -> OrganizationRow:
    with writing(database) as s:
        return create_organization(s, organization_id=uuid.uuid4(), name=name, owner=owner, clock=clock)


def raw_session(database: Database, clock: FakeClock, user: UserRow) -> uuid.UUID:
    """A session row as `start_session` would leave it, made without it (the tests of the code that ends them)."""
    row_id = uuid.uuid4()
    with writing(database) as s:
        s.execute(
            insert(SessionRow).values(
                id=row_id,
                id_hash=hashlib.sha256(secrets.token_bytes(16)).hexdigest(),
                user_id=user.id,
                organization_id=None,
                how="password",
                csrf_token=secrets.token_urlsafe(32),
                address="127.0.0.1",
                user_agent="test",
                created_at=clock.now(),
                last_seen_at=clock.now(),
                ends_at=clock.now() + timedelta(days=30),
                reauthenticated_at=clock.now(),
            )
        )
    return row_id


class RecordingOutbox:
    """Keeps every email it's given; `on_code` hears the code of each link (to check no log line holds one)."""

    def __init__(self, on_code: Callable[[str], object] | None = None) -> None:
        self.sent: list[OutgoingEmail] = []
        self.on_code = on_code

    def send(self, message: OutgoingEmail, *, tried_again: bool = False) -> None:
        self.sent.append(message)
        if self.on_code is not None:
            for value in message.values.values():
                for code in re.findall(r"#code=([^\s&]+)", str(value)):
                    self.on_code(code)

    def withdraw(self, kind: str, about: Collection[str], *, organization_id: uuid.UUID | None) -> None:
        self.sent = [m for m in self.sent if (m.kind, m.organization_id) != (kind, organization_id)
                     or m.about not in about]  # fmt: skip

    def last(self, kind: str) -> OutgoingEmail:
        found = [message for message in self.sent if message.kind == kind]
        assert found, f"no {kind} email among {[message.kind for message in self.sent]}"
        return found[-1]


# --- the app ----------------------------------------------------------------------------------------------------------

LOCAL = "http://localhost:8080"
SECRET_KEY = "test-secret-key-" + "k" * 24


def database_url(database: Database) -> str:
    return database.engine.url.render_as_string(hide_password=False)


def app_environ(database: Database, data_dir: Path, **values: str) -> dict[str, str]:
    """The environment of an app on `database` and localhost, with a given secret key and no worker (`values`: more
    settings, names without the prefix)."""
    return {
        "OPEN_SCHEDULER_DATA_DIR": str(data_dir),
        "OPEN_SCHEDULER_DATABASE_URL": database_url(database),
        "OPEN_SCHEDULER_SECRET_KEY": SECRET_KEY,
        "OPEN_SCHEDULER_RUN_JOBS": "false",
        **{f"OPEN_SCHEDULER_{name}": value for name, value in values.items()},
    }


SENDER = "Open Scheduler <scheduler@example.test>"


def smtp_environ(port: int, **values: str) -> dict[str, str]:
    """The SMTP settings (names without the prefix) of an app sending through the test server on `port`."""
    return {"SMTP_HOST": "127.0.0.1", "SMTP_PORT": str(port), "SMTP_FROM": SENDER, **values}


def signed_in_client(
    client: TestClient,
    database: Database,
    settings: AppSettings,
    clock: FakeClock,
    user: UserRow,
    organization: uuid.UUID | None = None,
    *,
    proof: Checked | None = None,
) -> SessionStarted:
    """Sign `user` in (as the routes do, through `start_session`, with `proof` past a second factor) and give
    `client` the cookie."""
    with writing(database) as s:
        started = start_session(
            s,
            user.id,
            how="password",
            organization_id=organization,
            address="testclient",
            user_agent="test",
            settings=settings,
            clock=clock,
            proof=proof,
        )
    assert isinstance(started, SessionStarted)
    client.cookies.set(cookie_name(settings), started.session_id)
    return started


def writes(started: SessionStarted, organization: uuid.UUID | None = None) -> dict[str, str]:
    """The headers of a write with this session: its CSRF token, and the organization it acts in."""
    headers = {"X-CSRF-Token": started.csrf_token}
    if organization is not None:
        headers["X-Open-Scheduler-Organization"] = str(organization)
    return headers

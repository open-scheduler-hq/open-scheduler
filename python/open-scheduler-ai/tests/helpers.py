"""Helpers of the AI plugin's tests: an API client with the plugin, signed in by headers, on a clock tests move."""

import threading
from collections.abc import Callable, Generator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any, Final

import pytest
from fastapi import Request
from fastapi.testclient import TestClient

import open_scheduler.storage.db as storage
from open_scheduler.api import create_app, scheduler_of
from open_scheduler.files import FileStore
from open_scheduler.hooks import AuthCheck, Credential, User
from open_scheduler.permissions import decide
from open_scheduler.service import Scheduler, jobs
from open_scheduler.storage import Database
from open_scheduler_ai import AiPlugin
from open_scheduler_ai.providers import Provider, ProviderSettings
from open_scheduler_ai.testing import FakeProvider

ADMIN: Final = "olivia"  # holds every permission, tenant.admin included
KEY: Final = b"k" * 32
START: Final = datetime(2026, 12, 10, 9, 0, tzinfo=UTC)
ANTHROPIC_KEY: Final = "sk-ant-api03-" + "A" * 30 + "wxyz"


class Hooks:
    """Tenant from `X-Tenant` (default "acme"), user from `X-User`; the admin may do anything, everyone else what
    the library's role model gives them (nothing, without a role). `denied`: actions refused to everyone, the admin
    included (a test takes a permission away)."""

    def __init__(self) -> None:
        self.denied: set[str] = set()
        self.admins: set[str] = {ADMIN}

    def get_tenant_id(self, request: Request) -> str:
        return request.headers.get("X-Tenant", "acme")

    def get_current_user(self, request: Request) -> User | None:
        user = request.headers.get("X-User")
        return User(id=user, display_name=user.title()) if user else None

    def request_credential(self, request: Request) -> Credential:
        """From `X-Credential`: `bearer` (the default: MCP's tests act as tokens), `bearer-ro` or `cookie`."""
        given = request.headers.get("X-Credential", "bearer")
        if given == "cookie":
            return Credential("cookie")
        return Credential("bearer", read_only=given == "bearer-ro")

    def authorize(self, check: AuthCheck) -> bool:
        if check.action in self.denied:
            return False
        return check.user.id in self.admins or decide(check)


class Clock:
    def __init__(self, at: datetime = START) -> None:
        self.at = at

    def __call__(self) -> datetime:
        return self.at

    def move(self, **delta: float) -> None:
        self.at += timedelta(**delta)


@dataclass
class Made:
    """The providers the plugin made, with the settings each was made for."""

    fake: FakeProvider
    settings: list[ProviderSettings]

    def factory(self, settings: ProviderSettings) -> Provider:
        self.settings.append(settings)
        return self.fake


@dataclass
class Env:
    client: TestClient
    scheduler: Scheduler
    ai: AiPlugin
    clock: Clock
    made: Made
    hooks: Hooks


@contextmanager
def client_for(
    db: Database,
    environ: Mapping[str, str] | None = None,
    *,
    secret_key: bytes | None = KEY,
    fake: FakeProvider | None = None,
    factory: Callable[[ProviderSettings], Provider] | None = None,
    plugins: Sequence[object] = (),
    files: FileStore | None = None,
    hooks: Hooks | None = None,
) -> Generator[Env]:
    made = Made(fake or FakeProvider(replies=[{"ok": True}]), [])
    ai = AiPlugin(environ=dict(environ or {}), factory=factory or made.factory)
    clock = Clock()
    hooks = hooks or Hooks()
    app = create_app(
        db,
        hooks,
        plugins=[ai, *plugins],
        load_entry_points=False,
        run_jobs=False,
        secret_key=secret_key,
        clock=clock,
        files=files,
    )
    with TestClient(app, headers={"X-User": ADMIN}) as client:
        yield Env(client, scheduler_of(app), ai, clock, made, hooks)


def call(client: TestClient, method: str, path: str, body: Any = None, *, status: int, **kwargs: Any) -> Any:
    response = client.request(method, f"/v1/plugins/ai{path}", json=body, **kwargs)
    assert response.status_code == status, response.text
    return response.json() if response.content else None


def own_key(**changes: Any) -> dict[str, Any]:
    return {"mode": "own", "provider": "anthropic", "model": "claude-opus-5-5", "key": ANTHROPIC_KEY, **changes}


def hold_for(db: Database, seconds: float, free: threading.Event | None = None) -> threading.Thread:
    """Another write that holds the database's one write lock from now on, for `seconds`, or until `free` is set if
    that comes first: a large import, say."""
    until = free or threading.Event()
    began = threading.Event()

    def write() -> None:
        with db.system_write(wait=5):
            began.set()
            until.wait(seconds)

    holder = threading.Thread(target=write)
    holder.start()
    assert began.wait(5)
    return holder


def hurry(db: Database, monkeypatch: pytest.MonkeyPatch) -> None:
    """SQLite, whose writes wait for each other a moment here, not half a minute; elsewhere the test is skipped."""
    if db.dialect_name != "sqlite":
        pytest.skip("SQLite only: PostgreSQL's writes wait for the same rows alone")
    monkeypatch.setattr(storage, "_SQLITE_BUSY_TIMEOUT_MS", 50)
    monkeypatch.setattr(jobs, "RECORD_AGAIN", timedelta(milliseconds=20))

from collections.abc import Callable, Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from starlette.requests import Request

from open_scheduler.api import create_app
from open_scheduler.files import LocalFiles
from open_scheduler.hooks import AuthCheck, User
from open_scheduler.storage import Database


@pytest.fixture(autouse=True)
def _before_the_bookings(before_the_bookings: None) -> None:
    """The process runs from 2026-12-01 (../conftest.py)."""


class HeaderHooks:
    """Test hooks: tenant from `X-Tenant` (default "acme"), user from `X-User`; actions in `deny` are refused. With
    `get_user` (`UserLookup`), as a host's of M4 has: any user, as `get_current_user` gives them, but those in
    `gone`."""

    def __init__(self) -> None:
        self.deny: set[str] = set()
        self.refuse: Callable[[AuthCheck], bool] = lambda check: False  # refuses single checks, besides `deny`
        self.checks: list[AuthCheck] = []
        self.gone: set[str] = set()  # users the host no longer knows

    def get_user(self, tenant_id: str, user_id: str) -> User | None:
        return None if user_id in self.gone else User(id=user_id, display_name=user_id.title())

    def get_tenant_id(self, request: Request) -> str:
        return request.headers.get("X-Tenant", "acme")

    def get_current_user(self, request: Request) -> User | None:
        user = request.headers.get("X-User")
        return User(id=user, display_name=user.title()) if user else None

    def authorize(self, check: AuthCheck) -> bool:
        self.checks.append(check)
        return check.action not in self.deny and not self.refuse(check)


@pytest.fixture
def hooks() -> HeaderHooks:
    return HeaderHooks()


@pytest.fixture
def client(db: Database, hooks: HeaderHooks, tmp_path: Path) -> Iterator[TestClient]:
    files = LocalFiles(tmp_path / "files")  # pictures (M8 spec §6.1), for `image` fields and the files routes
    app = create_app(db, hooks, load_entry_points=False, run_jobs=False, files=files)  # tests run jobs: run_due_jobs()
    with TestClient(app, headers={"X-User": "alice"}) as c:
        yield c

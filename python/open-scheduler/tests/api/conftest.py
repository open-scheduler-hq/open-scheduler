from collections.abc import Callable, Iterator

import pytest
from fastapi.testclient import TestClient
from starlette.requests import Request

from open_scheduler.api import create_app
from open_scheduler.hooks import AuthCheck, User
from open_scheduler.storage import Database


class HeaderHooks:
    """Test hooks: tenant from `X-Tenant` (default "acme"), user from `X-User`; actions in `deny` are refused."""

    def __init__(self) -> None:
        self.deny: set[str] = set()
        self.refuse: Callable[[AuthCheck], bool] = lambda check: False  # refuses single checks, besides `deny`
        self.checks: list[AuthCheck] = []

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
def client(db: Database, hooks: HeaderHooks) -> Iterator[TestClient]:
    app = create_app(db, hooks, load_entry_points=False, run_jobs=False)  # tests run jobs with run_due_jobs()
    with TestClient(app, headers={"X-User": "alice"}) as c:
        yield c

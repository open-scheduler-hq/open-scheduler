"""Helpers of the packs' tests: an API client on a fixed clock, applying a pack, and the
clocks and locales every pack is applied on (decision 8)."""

import re
import tempfile
import uuid
from collections.abc import Generator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from typing import Any, Final

import httpx2 as httpx
from fastapi import Request
from fastapi.testclient import TestClient

from open_scheduler.api import create_app
from open_scheduler.files import LocalFiles
from open_scheduler.hooks import AuthCheck, User
from open_scheduler.permissions import decide
from open_scheduler.storage import Database
from open_scheduler_products import plugin

OWNER: Final = "olivia"  # holds every permission, as an organization's owner does
CLOCKS: Final = (
    *(datetime(2027, 3, day, 8, tzinfo=UTC) for day in range(8, 15)),  # Monday to Sunday
    datetime(2027, 12, 31, 8, tzinfo=UTC),
    datetime(2028, 2, 29, 8, tzinfo=UTC),
)
LOCALES: Final = ("en", "de", "en-GB", "ar-EG")  # weeks from Sunday, Monday, Monday and Saturday
NOW: Final = datetime(2027, 3, 10, 8, tzinfo=UTC)  # a Wednesday

# The tests name the packs as they were first named; the templates are `products.<name>` (M10 spec §13).
PACK_IDS = {"vacation": "products.leave", "equipment": "products.equipment", "staffing": "products.planning"}


class Hooks:
    """Tenant from `X-Tenant` (default "acme"), user from `X-User`; the owner may do anything, everyone else what
    the library's role model gives them."""

    def get_tenant_id(self, request: Request) -> str:
        return request.headers.get("X-Tenant", "acme")

    def get_user(self, tenant_id: str, user_id: str) -> User | None:
        return User(id=user_id, display_name=user_id.title())

    def get_current_user(self, request: Request) -> User | None:
        user = request.headers.get("X-User")
        return User(id=user, display_name=user.title()) if user else None

    def authorize(self, check: AuthCheck) -> bool:
        return check.user.id == OWNER or decide(check)


@contextmanager
def client_at(db: Database, when: datetime = NOW, *, files: bool = True) -> Generator[TestClient]:
    """The owner's API client, on a clock fixed at `when`, with a file store in a temporary directory unless not
    `files` (the equipment's instruments have a picture field, which needs one)."""
    with tempfile.TemporaryDirectory() as directory:
        store = LocalFiles(directory) if files else None
        app = create_app(
            db, Hooks(), plugins=[plugin], load_entry_points=False, run_jobs=False, clock=lambda: when, files=store
        )
        with TestClient(app, headers={"X-User": OWNER}) as client:
            yield client


def call(client: TestClient, method: str, path: str, body: Any = None, *, status: int, **kwargs: Any) -> Any:
    response: httpx.Response = client.request(method, f"/v1{path}", json=body, **kwargs)
    assert response.status_code == status, response.text
    return response.json() if response.content else None


def apply(
    client: TestClient,
    name: str,
    *,
    locale: str = "en",
    samples: bool = True,
    parameters: dict[str, Any] | None = None,
    left_out: bool = False,
) -> dict[str, Any]:
    """Applies `products.<name>` and returns the 201 body; no sample may be left out unless `left_out`."""
    body = {"template": PACK_IDS.get(name, name), "locale": locale, "samples": samples, "parameters": parameters or {}}
    made: dict[str, Any] = call(client, "POST", "/templates/apply", body, status=201)
    if not left_out:
        offenders = [w for w in made["warnings"] if w["left_out"]]
        assert offenders == [], offenders
    return made


def bookings(client: TestClient, workspace: str, around: datetime = NOW) -> list[Any]:
    """Every booking of the workspace from 100 days before `around` to 290 days after (a window is at most 400)."""
    found: list[Any] = []
    cursor: str | None = None
    start, end = (f"{(around + timedelta(days=days)):%Y-%m-%d}T00:00:00Z" for days in (-100, 290))
    while True:
        params = {"workspace_id": workspace, "from": start, "to": end, "limit": 500}
        page = call(client, "GET", "/bookings", status=200, params={**params, **({"cursor": cursor} if cursor else {})})
        found += page["items"]
        cursor = page.get("next_cursor")
        if not cursor:
            return found


_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")


def without_ids(value: Any) -> Any:
    """`value` with each id replaced by its order of first appearance: equal documents apart from ids compare equal."""
    seen: dict[str, str] = {}

    def name(match: re.Match[str]) -> str:
        return seen.setdefault(match.group(0), f"id{len(seen)}")

    def walk(item: Any) -> Any:
        if isinstance(item, dict):
            return {walk(k): walk(v) for k, v in item.items()}
        if isinstance(item, list):
            return [walk(v) for v in item]
        if isinstance(item, str):
            return _UUID.sub(name, item)
        return item

    return walk(value)


def new_id() -> str:
    return str(uuid.uuid4())

"""The booking tests' world: the three template packs applied (no samples) in Europe/Berlin; two members, Anna and
Ben, linked to their person resources (shared by the vacation and staffing workspaces); the AI on, with the fake
provider."""

import tempfile
from collections.abc import Generator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any, Final

from open_scheduler.files import LocalFiles
from open_scheduler.storage import Database
from open_scheduler_ai.testing import FakeProvider
from open_scheduler_products import ProductsPlugin

from ..helpers import Env, call, client_for, own_key

PACK_IDS: Final = {"vacation": "products.leave", "equipment": "products.equipment", "staffing": "products.planning"}

ANNA: Final = "anna"
BEN: Final = "ben"  # linked too: a colleague's person resource, never sent for Anna
ZONE: Final = "Europe/Berlin"
AS_ANNA: Final = {"X-User": ANNA}


@dataclass
class World:
    env: Env
    workspaces: dict[str, dict[str, Any]]  # by pack: vacation, equipment, staffing
    resources: dict[str, dict[str, str]]  # by pack: name → id
    types: dict[str, dict[str, str]]  # by pack: name → id


def _api(env: Env, method: str, path: str, body: Any = None, *, status: int = 200) -> Any:
    response = env.client.request(method, path, json=body)
    assert response.status_code == status, response.text
    return response.json() if response.content else None


def apply(env: Env, pack: str) -> dict[str, Any]:
    body = {"template": PACK_IDS[pack], "parameters": {"time_zone": ZONE}, "samples": False}
    return _api(env, "POST", "/v1/templates/apply", body, status=201)["workspace"]


def names(env: Env, workspace_id: str) -> tuple[dict[str, str], dict[str, str]]:
    read = _api(env, "GET", f"/v1/workspaces/{workspace_id}/timeline?from=2026-12-10T00:00:00Z&to=2026-12-10T00:01:00Z")
    resources = {r["name"]: r["id"] for r in read["resources"]}
    types = {t["name"]: t["id"] for t in read["booking_types"]}
    return resources, types


def link(env: Env, resource_id: str, user: str) -> None:
    _api(env, "PATCH", f"/v1/resources/{resource_id}", {"user_id": user})


@contextmanager
def world(
    db: Database, replies: list[Any] | None = None, *, plugins: Sequence[object] = (), **settings: Any
) -> Generator[World]:
    fake = FakeProvider(replies=replies or [{"ok": True}])
    directory = tempfile.TemporaryDirectory()
    with (
        directory,
        client_for(db, fake=fake, plugins=[ProductsPlugin(), *plugins], files=LocalFiles(directory.name)) as env,
    ):
        call(env.client, "PUT", "/settings", own_key(**settings), status=200)
        made = {pack: apply(env, pack) for pack in ("vacation", "equipment", "staffing")}
        resources: dict[str, dict[str, str]] = {}
        types: dict[str, dict[str, str]] = {}
        for pack, workspace in made.items():
            resources[pack], types[pack] = names(env, workspace["id"])
        link(env, resources["vacation"]["Anna Schmidt"], ANNA)
        link(env, resources["vacation"]["Ben Okafor"], BEN)
        yield World(env, made, resources, types)


def user_text(request: Any) -> str:
    """The one user message's text of a recorded request."""
    [message] = request.messages
    return message.text


def facts(request: Any) -> Mapping[str, Any]:
    """The facts JSON at the start of the recorded request's user message."""
    import json

    text = user_text(request)
    return json.loads(text[: text.index("\n\n")])

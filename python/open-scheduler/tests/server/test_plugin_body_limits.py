"""Plugin routes set their own body limit (M10 spec §3.13): `PluginRoutes.body_limits` replaces the general limit
for the routes it names, and for nothing else."""

import pytest
from fastapi import APIRouter
from starlette.applications import Starlette
from starlette.routing import Route
from starlette.testclient import TestClient

from open_scheduler.hooks import AllowAll
from open_scheduler.plugins import PluginError, PluginRoutes, hookimpl
from open_scheduler.server import BodyLimit, plugin_limits
from open_scheduler.service import Scheduler
from open_scheduler.storage import Database

from .test_blocks import echo


class Big:
    OPEN_SCHEDULER_NAME = "big"
    OPEN_SCHEDULER_REQUIRES = ">=0.1.0.dev0"

    def __init__(self, limits: dict[tuple[str, str], int]) -> None:
        self.limits = limits

    @hookimpl
    def api_routes(self) -> PluginRoutes:
        return PluginRoutes(router=APIRouter(), body_limits=self.limits)


def test_a_named_route_takes_its_own_limit(db: Database) -> None:
    scheduler = Scheduler(db, AllowAll(), plugins=[Big({("POST", "/upload"): 20})], load_entry_points=False)
    paths = ("/api/v1/plugins/big/upload", "/api/v1/plugins/big/other", "/api/v1/plugins/other/upload", "/v1/resources")
    app = Starlette(routes=[Route(path, echo, methods=["POST", "PUT"]) for path in paths])
    client = TestClient(BodyLimit(app, limit=10, overrides=plugin_limits(scheduler)))
    assert client.post(paths[0], content=b"x" * 20).json()["size"] == 20
    assert client.post(paths[0] + "/", content=b"x" * 20).status_code != 413
    refused = client.post(paths[0], content=b"x" * 21)
    assert (refused.status_code, refused.json()["code"]) == (413, "request.too_large")
    assert client.put(paths[0], content=b"x" * 15).status_code == 413  # another method
    for path in paths[1:]:
        assert client.post(path, content=b"x" * 15).status_code == 413


@pytest.mark.parametrize(
    "limits",
    [
        {("POST", "/upload"): 0},
        {("post", "/upload"): 20},
        {("POST", "upload"): 20},
        {("POST", "/items/{id}"): 20},
        {("POST", "/upload"): 20 * 1024 * 1024 + 1},
    ],
)
def test_a_wrong_declaration_is_refused_at_load(db: Database, limits: dict[tuple[str, str], int]) -> None:
    with pytest.raises(PluginError, match="body_limits"):
        Scheduler(db, AllowAll(), plugins=[Big(limits)], load_entry_points=False)

"""The e2e installation's products (tests/e2e_products.py) load, and an organization adds both: the e2e specs build on
them (js/e2e/tests-app/shell.spec.ts)."""

from collections.abc import Iterator
from pathlib import Path

import pytest

from open_scheduler.storage import Database

from ..conftest import FakeClock, Secrets
from ..e2e_products import E2eShelf
from .conftest import World, make_world
from .test_products import Org


@pytest.fixture
def e2e_world(
    database: Database, clock: FakeClock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, secrets: Secrets
) -> Iterator[World]:
    with make_world(database, clock, tmp_path / "data", monkeypatch, secrets, plugins=[E2eShelf()]) as world:
        yield world


def test_both_products_are_offered_and_added(e2e_world: World) -> None:
    acme = Org(e2e_world, "Acme", "alice@x.example")
    listed = acme.listed()
    # The names are message keys, which the web translates (the plugin's texts).
    assert {product: item["name"] for product, item in listed.items()} == {
        "shelf.desk": "shelf.name",
        "shelf.board": "shelf.board.name",
        "products.leave": "products.leave.name",
        "products.equipment": "products.equipment.name",
        "products.planning": "products.planning.name",
        "products.gantt": "products.gantt.name",
    }
    assert [page["permissions"] for page in listed["shelf.desk"]["pages"]] == [[], [], ["workspace.admin"]]
    for product in listed:
        response = acme.call("POST", f"/{product}", {"answers": {}})
        assert response.status_code == 201, response.text
    assert all(item["added"] and item["workspace_id"] for item in acme.listed().values())
    module = e2e_world.call("GET", "/api/v1/plugins/shelf/ui.js")
    assert module.status_code == 200
    assert "shelf-board" in module.text

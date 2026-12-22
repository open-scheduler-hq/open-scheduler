"""Importing items into a category from a CSV file (M10 spec §6.3, §3.13): the core's resource import of the
category's type as the caller, matched by external id, into Equipment's tree; all rows or none."""

from collections.abc import Iterator
from typing import Any

import pytest

from open_scheduler.storage import Database
from open_scheduler_products.importing import BODY_LIMIT
from open_scheduler_products.plugin import ProductsPlugin

from .equipment_helpers import API, Shop, activate_equipment, codes
from .people_helpers import Place, place_at

IMPORT = f"{API}/items/import"
CSV = "external_id,name,path,capacity\nm1,Microscope 1,Lab B / Shelf 2,1\nm2,Microscope 2,Lab B,2\n"


@pytest.fixture
def place(db: Database) -> Iterator[Place]:
    with place_at(db) as found:
        yield found


@pytest.fixture
def shop(place: Place) -> Shop:
    return activate_equipment(place)


def _items(shop: Shop) -> dict[str, Any]:
    params = {"resource_type_id": shop.types["instrument"]}
    return {r["name"]: r for r in shop.call("GET", "/resources", status=200, params=params)["items"]}


def _body(shop: Shop, csv: str = CSV, **more: Any) -> dict[str, Any]:
    return {"category_id": shop.types["instrument"], "csv": csv, **more}


def test_a_dry_run_keeps_nothing_and_says_so(shop: Shop) -> None:
    before = shop.call("GET", f"/workspaces/{shop.workspace}/nodes", status=200)
    answer = shop.call("POST", IMPORT, _body(shop, dry_run=True), status=200, user="ada")
    assert answer["applied"] is False
    assert [row["outcome"] for row in answer["rows"]] == ["create", "create"]
    assert _items(shop) == {}
    assert shop.call("GET", f"/workspaces/{shop.workspace}/nodes", status=200) == before


def test_an_import_makes_the_items_in_the_tree_under_their_groups(shop: Shop) -> None:
    answer = shop.call("POST", IMPORT, _body(shop), status=200, user="ada")
    assert answer["applied"] is True
    items = _items(shop)
    assert (items["Microscope 1"]["external_id"], items["Microscope 2"]["capacity"]) == ("m1", 2)
    nodes = {n["id"]: n for n in shop.call("GET", f"/workspaces/{shop.workspace}/nodes", status=200)}

    def path(resource_id: str) -> list[str]:
        node = next(n for n in nodes.values() if n["resource_id"] == resource_id)
        names: list[str] = []
        while node["parent_id"] is not None:
            node = nodes[node["parent_id"]]
            names.insert(0, node["label"])
        return names

    assert path(items["Microscope 1"]["id"]) == ["Lab B", "Shelf 2"]
    assert path(items["Microscope 2"]["id"]) == ["Lab B"]
    again = shop.call("POST", IMPORT, _body(shop, CSV.replace("Microscope 2", "Scope 2")), status=200, user="ada")
    assert [row["outcome"] for row in again["rows"]] == ["unchanged", "update"]


def test_one_bad_row_and_nothing_is_kept(shop: Shop) -> None:
    rows = "".join(f"m{n},Microscope {n},,{'zwei' if n == 17 else 1}\n" for n in range(1, 31))
    answer = shop.call("POST", IMPORT, _body(shop, "external_id,name,path,capacity\n" + rows), status=200, user="ada")
    assert answer["applied"] is False
    assert [(r["row"], [e["column"] for e in r["errors"]]) for r in answer["rows"] if r["errors"]] == [
        (17, ["capacity"])
    ]
    assert _items(shop) == {}


def test_the_files_own_headers_are_mapped(shop: Shop) -> None:
    csv = "Nr;Bezeichnung\nm1;Mikroskop\n"
    columns = {"Nr": "external_id", "Bezeichnung": "name"}
    answer = shop.call("POST", IMPORT, _body(shop, csv, columns=columns), status=200, user="ada")
    assert answer["applied"] is True
    assert list(_items(shop)) == ["Mikroskop"]


@pytest.mark.parametrize("user", ["desk", "mia"])
def test_desk_staff_and_borrowers_cant_import(shop: Shop, user: str) -> None:
    shop.call("POST", IMPORT, _body(shop), status=403, user=user)
    assert _items(shop) == {}


def test_only_into_a_category(place: Place, shop: Shop) -> None:
    place.directory()
    person = place.call("GET", "/resource-types", status=200, params={"external_id": "products.person"})["items"][0]
    refused = shop.call("POST", IMPORT, {**_body(shop), "category_id": person["id"]}, status=404, user="ada")
    assert codes(refused) == ["products.not_a_category"]


def _ids(shop: Shop, preset: str = "instrument", *, status: int = 200, user: str = "ada") -> Any:
    return shop.call("POST", f"{API}/categories/{shop.types[preset]}/ids", status=status, user=user)


def test_every_item_without_an_id_gets_one(shop: Shop) -> None:
    kept = shop.item("Microscope", external_id="m1")
    bare = [shop.item(f"Scope {n}") for n in range(3)]
    other = shop.item("Camera", "loan")
    assert _ids(shop) == {"given": 3}
    items = {r["id"]: r["external_id"] for r in _items(shop).values()}
    assert items[kept] == "m1"
    given = [items[id] for id in bare]
    assert all(len(id) == 13 and id.startswith("eq-") and int(id[3:], 16) >= 0 for id in given)
    assert len(set(given)) == 3
    assert shop.call("GET", f"/resources/{other}", status=200)["external_id"] is None  # another category's
    assert _ids(shop) == {"given": 0}
    assert {r["id"]: r["external_id"] for r in _items(shop).values()} == items


@pytest.mark.parametrize("user", ["desk", "mia"])
def test_desk_staff_and_borrowers_cant_give_ids(shop: Shop, user: str) -> None:
    item = shop.item("Microscope")
    _ids(shop, status=403, user=user)
    assert shop.call("GET", f"/resources/{item}", status=200)["external_id"] is None


def test_ids_only_for_a_category(place: Place, shop: Shop) -> None:
    place.directory()
    person = place.call("GET", "/resource-types", status=200, params={"external_id": "products.person"})["items"][0]
    refused = shop.call("POST", f"{API}/categories/{person['id']}/ids", status=404, user="ada")
    assert codes(refused) == ["products.not_a_category"]


def test_the_body_may_be_as_large_as_peoples_import() -> None:
    assert ProductsPlugin().api_routes().body_limits[("POST", "/equipment/items/import")] == BODY_LIMIT

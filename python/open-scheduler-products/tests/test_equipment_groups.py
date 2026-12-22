"""Removing a group of Equipment's tree (M10 spec §6.3): only when nothing is under it, so no item leaves the tree by
accident; the refusal says how many entries are in it."""

from collections.abc import Iterator

import pytest

from open_scheduler.storage import Database

from .equipment_helpers import API, Shop, activate_equipment, codes
from .people_helpers import Place, place_at


@pytest.fixture
def place(db: Database) -> Iterator[Place]:
    with place_at(db) as found:
        yield found


@pytest.fixture
def shop(place: Place) -> Shop:
    return activate_equipment(place)


def _group(shop: Shop, label: str, parent: str | None = None) -> str:
    body = {"label": label, "parent_id": parent}
    return str(shop.call("POST", f"/workspaces/{shop.workspace}/nodes", body, status=201)["id"])


def _node_ids(shop: Shop) -> set[str]:
    return {n["id"] for n in shop.call("GET", f"/workspaces/{shop.workspace}/nodes", status=200)}


def test_an_empty_group_is_removed(shop: Shop) -> None:
    empty = _group(shop, "Lab B")
    shop.call("DELETE", f"{API}/groups/{empty}", status=204, user="ada")
    assert empty not in _node_ids(shop)
    shop.call("DELETE", f"{API}/groups/{empty}", status=404, user="ada")


def test_a_group_with_entries_stays_and_says_how_many(shop: Shop) -> None:
    lab = _group(shop, "Lab B")
    shelf = _group(shop, "Shelf 2", lab)
    item = shop.item("Microscope")
    body = {"parent_id": shelf}
    node = next(
        n["id"] for n in shop.call("GET", f"/workspaces/{shop.workspace}/nodes", status=200) if n["resource_id"] == item
    )
    shop.call("PATCH", f"/nodes/{node}", body, status=200, user="ada")
    refused = shop.call("DELETE", f"{API}/groups/{lab}", status=409, user="ada")
    assert codes(refused) == ["products.group_not_empty"]
    assert refused["params"] == {"entries": 2}  # the shelf and the item on it
    assert shop.call("DELETE", f"{API}/groups/{shelf}", status=409, user="ada")["params"] == {"entries": 1}
    assert {lab, shelf, node} <= _node_ids(shop)


def test_an_items_node_or_another_workspaces_is_no_group(place: Place, shop: Shop) -> None:
    item = shop.item("Microscope")
    node = next(
        n["id"] for n in shop.call("GET", f"/workspaces/{shop.workspace}/nodes", status=200) if n["resource_id"] == item
    )
    assert codes(shop.call("DELETE", f"{API}/groups/{node}", status=404, user="ada")) == ["not_found"]
    other = place.call("POST", "/workspaces", {"name": "Elsewhere"}, status=201)["id"]
    theirs = place.call("POST", f"/workspaces/{other}/nodes", {"label": "North"}, status=201)["id"]
    shop.call("DELETE", f"{API}/groups/{theirs}", status=404)  # not even a tenant admin: it isn't Equipment's
    unknown = "00000000-0000-7000-8000-000000000000"
    shop.call("DELETE", f"{API}/groups/{unknown}", status=404, user="ada")
    assert {node} <= _node_ids(shop)


@pytest.mark.parametrize("user", ["desk", "mia"])
def test_desk_staff_and_borrowers_cant_remove_a_group(shop: Shop, user: str) -> None:
    empty = _group(shop, "Lab B")
    shop.call("DELETE", f"{API}/groups/{empty}", status=403, user=user)
    assert empty in _node_ids(shop)

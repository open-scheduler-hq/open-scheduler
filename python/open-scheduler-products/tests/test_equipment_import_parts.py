"""Importing items of several categories in one write (M10 spec §6.3): each part one category's rows, a category that
isn't there made with it; every part is kept, or none when any row has an error or on a dry run."""

from collections.abc import Iterator
from typing import Any

import pytest

import open_scheduler.data_out.csv_import as csv_import
from open_scheduler.storage import Database
from open_scheduler_products.importing import BODY_LIMIT
from open_scheduler_products.plugin import ProductsPlugin

from .equipment_helpers import API, Shop, activate_equipment, codes
from .people_helpers import Place, place_at

IMPORT = f"{API}/import"
SCOPES = "external_id,name,path\nA-1,Microscope,Berlin / Lab 1\nA-2,Centrifuge,Berlin\n"
LAPTOPS = "external_id,name,path,field.serial_number\nA-3,Laptop 3,Berlin,SN 3\nA-4,Laptop 4,Hamburg,SN 4\n"
NEW = {"name": "Laptops", "preset": "loan", "language": "en"}


@pytest.fixture
def place(db: Database) -> Iterator[Place]:
    with place_at(db) as found:
        yield found


@pytest.fixture
def shop(place: Place) -> Shop:
    return activate_equipment(place)


def _body(shop: Shop, scopes: str = SCOPES, laptops: str = LAPTOPS, **more: Any) -> dict[str, Any]:
    parts = [{"category_id": shop.types["instrument"], "csv": scopes}, {"new_category": NEW, "csv": laptops}]
    return {"parts": parts, **more}


def _send(shop: Shop, body: dict[str, Any], *, status: int = 200, user: str = "ada") -> Any:
    return shop.call("POST", IMPORT, body, status=status, user=user)


def _outcomes(answer: Any) -> list[list[str]]:
    return [[row["outcome"] for row in part["rows"]] for part in answer["parts"]]


def _categories(shop: Shop) -> dict[str, Any]:
    return {c["name"]: c for c in shop.call("GET", API, status=200)["categories"]}


def _places(shop: Shop) -> dict[str, tuple[str, ...]]:
    """Each item's name with the names of the groups it is in, the top one first."""
    names = {r["id"]: r["name"] for r in shop.call("GET", "/resources", status=200, params={"limit": 1000})["items"]}
    nodes = {n["id"]: n for n in shop.call("GET", f"/workspaces/{shop.workspace}/nodes", status=200)}

    def path(node: Any) -> tuple[str, ...]:
        parent = nodes.get(node["parent_id"])
        return () if parent is None else (*path(parent), parent["label"])

    return {names[n["resource_id"]]: path(n) for n in nodes.values() if n["resource_id"] in names}


def _state(shop: Shop) -> list[Any]:
    paths = (API, "/resources", "/resource-types", f"/workspaces/{shop.workspace}/nodes")
    return [shop.call("GET", path, status=200) for path in paths]


def test_each_part_goes_into_its_category_and_a_missing_one_is_made(shop: Shop) -> None:
    answer = _send(shop, _body(shop))
    assert answer["applied"] is True
    assert _outcomes(answer) == [["create", "create"], ["create", "create"]]
    laptops = _categories(shop)["Laptops"]
    assert laptops["preset"] == "loan"
    assert [part["category_id"] for part in answer["parts"]] == [shop.types["instrument"], laptops["resource_type_id"]]
    assert _places(shop) == {
        "Microscope": ("Berlin", "Lab 1"),
        "Centrifuge": ("Berlin",),
        "Laptop 3": ("Berlin",),
        "Laptop 4": ("Hamburg",),
    }
    labels = [n["label"] for n in shop.call("GET", f"/workspaces/{shop.workspace}/nodes", status=200) if n["label"]]
    assert sorted(labels) == ["Berlin", "Hamburg", "Lab 1", "Main site"]  # each group once, over both parts
    items = shop.call("GET", "/resources", status=200, params={"resource_type_id": laptops["resource_type_id"]})
    assert {r["external_id"]: r["fields"]["serial_number"] for r in items["items"]} == {"A-3": "SN 3", "A-4": "SN 4"}


def test_the_same_items_again_change_and_are_never_doubled(shop: Shop) -> None:
    _send(shop, _body(shop))
    laptops = _categories(shop)["Laptops"]["resource_type_id"]
    again = {
        "parts": [
            {"category_id": shop.types["instrument"], "csv": SCOPES},
            {"category_id": laptops, "csv": LAPTOPS.replace("Laptop 4,Hamburg", "Laptop four,Berlin")},
        ]
    }
    assert _outcomes(_send(shop, again)) == [["unchanged", "unchanged"], ["unchanged", "update"]]
    assert _places(shop)["Laptop four"] == ("Berlin",)
    assert len(_places(shop)) == 4


def test_a_dry_run_keeps_nothing_not_even_the_category(shop: Shop) -> None:
    before = _state(shop)
    answer = _send(shop, _body(shop, dry_run=True))
    assert answer["applied"] is False
    assert _outcomes(answer) == [["create", "create"], ["create", "create"]]
    assert [part["category_id"] for part in answer["parts"]] == [shop.types["instrument"], None]
    assert _state(shop) == before


def test_one_bad_row_and_no_part_is_kept(shop: Shop) -> None:
    """The other parts are checked all the same, against the groups that are there: those the refused part made went
    with it."""
    before = _state(shop)
    scopes = "external_id,name,path,capacity\nA-1,Microscope,Berlin / Lab 1,1\nA-2,Centrifuge,Berlin,two\n"
    answer = _send(shop, _body(shop, scopes))
    assert answer["applied"] is False
    assert _outcomes(answer) == [["create", "error"], ["create", "create"]]
    assert [e["column"] for e in answer["parts"][0]["rows"][1]["errors"]] == ["capacity"]
    assert [part["category_id"] for part in answer["parts"]] == [shop.types["instrument"], None]
    assert _state(shop) == before


def test_a_new_category_needs_a_free_name(shop: Shop) -> None:
    before = _state(shop)
    body = {"parts": [{"new_category": {"name": "instruments"}, "csv": LAPTOPS}]}
    assert codes(_send(shop, body, status=409)) == ["products.category_name_taken"]
    assert _state(shop) == before


def test_only_into_a_category(place: Place, shop: Shop) -> None:
    place.directory()
    person = place.call("GET", "/resource-types", status=200, params={"external_id": "products.person"})["items"][0]
    refused = _send(shop, {"parts": [{"category_id": person["id"], "csv": SCOPES}]}, status=404)
    assert codes(refused) == ["products.not_a_category"]


@pytest.mark.parametrize("user", ["desk", "mia"])
def test_desk_staff_and_borrowers_cant_import(shop: Shop, user: str) -> None:
    before = _state(shop)
    _send(shop, _body(shop), status=403, user=user)
    assert _state(shop) == before


def test_a_part_names_one_category_and_no_two_parts_the_same(shop: Shop) -> None:
    kind = shop.types["instrument"]
    for parts in (
        [],
        [{"csv": SCOPES}],
        [{"category_id": kind, "new_category": NEW, "csv": SCOPES}],
        [{"category_id": kind, "csv": SCOPES}, {"category_id": kind, "csv": SCOPES}],
        [{"category_id": kind, "csv": SCOPES}] * 101,
    ):
        assert set(codes(_send(shop, {"parts": parts}, status=422))) == {"value.invalid"}


def test_a_parts_unreadable_file_is_named_by_its_part(shop: Shop) -> None:
    refused = _send(shop, _body(shop, laptops="external_id,name,colour\nA-3,Laptop,red\n"), status=422)
    assert [(e["code"], e["path"]) for e in refused["errors"]] == [("csv.unknown_column", ["parts", 1, "csv"])]
    refused = _send(shop, _body(shop, laptops='external_id,name\nA-3,"Laptop\n'), status=422)
    assert [(e["code"], e["path"]) for e in refused["errors"]] == [("csv.malformed", ["parts", 1, "csv"])]


def test_the_limits_count_over_all_parts(shop: Shop, monkeypatch: pytest.MonkeyPatch) -> None:
    before = _state(shop)
    monkeypatch.setattr(csv_import, "MAX_ROWS", 3)
    assert codes(_send(shop, _body(shop), status=422)) == ["csv.too_many_rows"]
    monkeypatch.setattr(csv_import, "MAX_ROWS", 4)
    monkeypatch.setattr(csv_import, "MAX_NEW_GROUPS", 2)  # Berlin and Lab 1, then Hamburg is one too many
    answer = _send(shop, _body(shop))
    assert [[e["code"] for e in row["errors"]] for part in answer["parts"] for row in part["rows"]] == [
        [],
        [],
        [],
        ["csv.too_many_groups"],
    ]
    monkeypatch.setattr(csv_import, "MAX_CHARS", len(SCOPES) + len(LAPTOPS) - 1)
    assert codes(_send(shop, _body(shop), status=422)) == ["csv.too_large"]
    assert _state(shop) == before


def test_the_body_may_be_as_large_as_one_categorys_import() -> None:
    assert ProductsPlugin().api_routes().body_limits[("POST", "/equipment/import")] == BODY_LIMIT

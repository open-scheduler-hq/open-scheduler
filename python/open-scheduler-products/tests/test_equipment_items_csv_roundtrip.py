"""A category's CSV file imported back (M10 spec §6.3, §3.13), against the real import. The web app's "Download CSV"
writes `fixtures/equipment-items-{en,de}.csv` for a fixed tree, and its import page sends each as
`fixtures/equipment-items-sent-{en,de}.csv`: `js/app-web/test/equipment-import.test.tsx` holds both to these files
byte for byte. Here the same items are made in the same places, and every row of each file sent comes back
`unchanged`. The answers the page words as sentences (a Place it can't hold, a How many below one) are the import's
own, read here."""

from collections.abc import Iterator
from pathlib import Path
from typing import Any, Final

import pytest

from open_scheduler.storage import Database

from .equipment_helpers import API, Shop, activate_equipment
from .people_helpers import Place, place_at

FIXTURES: Final = Path(__file__).parent / "fixtures"
IMPORT: Final = f"{API}/items/import"
HEADER: Final = "external_id,name,path,capacity\r\n"

# The JS test's `LOAN_TYPE`: a picture and Responsible, which no file holds, around the fields a cell can hold.
FIELDS: Final[list[dict[str, Any]]] = [
    {"key": "image", "label": "Picture", "type": "image"},
    {"key": "serial_number", "label": "Serial number", "type": "text"},
    {"key": "weight", "label": "Weight", "type": "number"},
    {
        "key": "condition",
        "label": "Condition",
        "type": "select",
        "options": [{"value": "good", "label": "Good"}, {"value": "worn", "label": "Worn"}],
    },
    {"key": "calibrated", "label": "Calibrated", "type": "date"},
    {"key": "spare", "label": "Spare", "type": "boolean"},
    {"key": "responsible", "label": "Responsible", "type": "principals"},
]


@pytest.fixture
def place(db: Database) -> Iterator[Place]:
    with place_at(db) as found:
        yield found


@pytest.fixture
def shop(place: Place) -> Shop:
    made = activate_equipment(place)
    made.call("PATCH", f"/resource-types/{made.types['loan']}", {"field_defs": FIELDS}, status=200)
    return made


def _group(shop: Shop, label: str, parent: str | None = None) -> str:
    body = {"label": label, "parent_id": parent}
    return str(shop.call("POST", f"/workspaces/{shop.workspace}/nodes", body, status=201)["id"])


def _item(shop: Shop, parent: str | None, **resource: Any) -> str:
    """A loan item, placed under `parent` (None: at the top level)."""
    made = shop.call("POST", "/resources", {"resource_type_id": shop.types["loan"], **resource}, status=201)
    body = {"resource_id": made["id"], "parent_id": parent}
    shop.call("POST", f"/workspaces/{shop.workspace}/nodes", body, status=201)
    return str(made["id"])


def _the_fixed_tree(shop: Shop) -> None:
    """The JS test's `NODES`: Main (Lab (Adapter), Laptop), I/O (Patch panel), Spare cable."""
    main = _group(shop, "Main")
    lab = _group(shop, "Lab", main)
    _item(
        shop,
        lab,
        name="Adapter, USB-C",
        external_id="eq-00000000a3",
        fields={"condition": "good", "spare": False},
    )
    _item(
        shop,
        main,
        name="Laptop",
        capacity=5,
        external_id="eq-00000000a1",
        description="With charger; spare cable",
        fields={
            "serial_number": "=SN 1",
            "weight": 1.5,
            "condition": "worn",
            "calibrated": "2026-11-30",
            "spare": True,
            "responsible": [{"kind": "user", "id": "ada"}],
        },
    )
    io = _group(shop, "I/O")
    _item(
        shop,
        io,
        name="Patch panel",
        capacity=2,
        external_id="eq-00000000a4",
        description='Rack 1\nPort "3"',
        fields={"serial_number": "PP-24", "weight": 12},
    )
    _item(shop, None, name="Spare cable", external_id="eq-a2")


def _import(shop: Shop, csv: str, *, dry_run: bool = True) -> Any:
    body = {"category_id": shop.types["loan"], "csv": csv, **({"dry_run": True} if dry_run else {})}
    return shop.call("POST", IMPORT, body, status=200, user="ada")


def _outcomes(answer: Any) -> list[str]:
    return [row["outcome"] for row in answer["rows"]]


def _path(shop: Shop, resource_id: str) -> list[str]:
    nodes = {n["id"]: n for n in shop.call("GET", f"/workspaces/{shop.workspace}/nodes", status=200)}
    node = next(n for n in nodes.values() if n["resource_id"] == resource_id)
    names: list[str] = []
    while node["parent_id"] is not None:
        node = nodes[node["parent_id"]]
        names.insert(0, node["label"])
    return names


@pytest.mark.parametrize("language", ["en", "de"])
def test_a_downloaded_file_sent_by_the_page_imports_back_unchanged(shop: Shop, language: str) -> None:
    _the_fixed_tree(shop)
    sent = (FIXTURES / f"equipment-items-sent-{language}.csv").read_bytes().decode("utf-8")
    answer = _import(shop, sent)
    assert [(row["outcome"], row["errors"]) for row in answer["rows"]] == [("unchanged", [])] * 4


@pytest.mark.parametrize("language", ["en", "de"])
def test_the_files_are_the_downloads_and_what_the_page_sends(language: str) -> None:
    """The fixtures as the JS test writes them: CRLF, no byte-order mark, the sent file headed by the import's keys."""
    downloaded = (FIXTURES / f"equipment-items-{language}.csv").read_bytes()
    sent = (FIXTURES / f"equipment-items-sent-{language}.csv").read_bytes()
    for text in (downloaded, sent):
        assert not text.startswith(b"\xef\xbb\xbf")
        assert text.endswith(b"\r\n")
        assert text.count(b"\n") - text.count(b"\r\n") == 1  # the patch panel's description, in its quotes
    assert sent.startswith(
        b"external_id,name,path,capacity,description,field.serial_number,field.weight,field.condition,"
        b"field.calibrated,field.spare\r\n"
    )


def test_an_item_in_no_place_comes_back_changed_and_goes_to_the_top_level(shop: Shop) -> None:
    loose = str(
        shop.call(
            "POST",
            "/resources",
            {"resource_type_id": shop.types["loan"], "name": "Loose", "external_id": "eq-loose"},
            status=201,
        )["id"]
    )
    csv = f"{HEADER}eq-loose,Loose,,1\r\n"
    assert _outcomes(_import(shop, csv)) == ["update"]
    assert _import(shop, csv, dry_run=False)["applied"] is True
    assert _path(shop, loose) == []
    assert _outcomes(_import(shop, csv)) == ["unchanged"]


def test_a_group_named_with_the_separator_is_split_into_two(shop: Shop) -> None:
    """Why the app refuses " / " in a group's name: the Place of its items names two groups."""
    group = _group(shop, "Lab B / Shelf 2")
    scope = _item(shop, group, name="Scope", external_id="eq-scope")
    csv = f"{HEADER}eq-scope,Scope,Lab B / Shelf 2,1\r\n"
    assert _outcomes(_import(shop, csv)) == ["update"]
    assert _import(shop, csv, dry_run=False)["applied"] is True
    assert _path(shop, scope) == ["Lab B", "Shelf 2"]


@pytest.mark.parametrize(
    ("where", "params"),
    [
        (f"Lab / {'x' * 201}", {"reason": "string_too_long", "max_length": 200}),
        ("Lab /  / Shelf", {"reason": "string_too_short", "min_length": 1}),
    ],
)
def test_a_place_with_a_name_it_cant_hold_is_refused_without_a_column(
    shop: Shop, where: str, params: dict[str, object]
) -> None:
    """The page names the Place for these: no other cell answers `value.invalid` without a column. The length it may
    have comes along, as from every other route: the message says it."""
    answer = _import(shop, f"{HEADER}eq-new,New,{where},1\r\n")
    assert answer["rows"][0]["errors"] == [{"code": "value.invalid", "column": None, "params": params}]


@pytest.mark.parametrize(("count", "outcome"), [("0", "error"), ("-1", "error"), ("2,5", "create"), ("3,0", "create")])
def test_how_many_below_one_is_refused_and_a_fraction_taken(shop: Shop, count: str, outcome: str) -> None:
    """The page refuses a fraction itself before sending, since the import takes it and the item's form wouldn't."""
    answer = _import(shop, f'{HEADER}eq-new,New,,"{count}"\r\n')
    assert _outcomes(answer) == [outcome]
    if outcome == "error":
        assert answer["rows"][0]["errors"] == [
            {"code": "value.invalid", "column": "capacity", "params": {"reason": "greater_than", "gt": 0}}
        ]


def test_an_id_of_another_categorys_item_is_refused(shop: Shop) -> None:
    shop.item("Microscope", external_id="eq-other")
    answer = _import(shop, f"{HEADER}eq-other,Microscope,,1\r\n")
    assert answer["rows"][0]["errors"] == [
        {"code": "csv.other_type", "column": "external_id", "params": {"key": "eq-other"}}
    ]


def test_a_required_field_left_empty_names_its_column(shop: Shop) -> None:
    loans = shop.types["loan"]
    defs = [{**field, "required": field["key"] == "serial_number"} for field in FIELDS]
    shop.call("PATCH", f"/resource-types/{loans}", {"field_defs": defs}, status=200)
    answer = _import(shop, "external_id,name,field.serial_number\r\neq-new,New,\r\n")
    assert answer["rows"][0]["errors"] == [{"code": "field.required", "column": "field.serial_number", "params": {}}]

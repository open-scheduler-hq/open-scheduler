"""A category's and an item's own booking rules (M10 spec §6.2, §3.7): the notice and length rules of the category's
booking type, replaced as a pair, and an item's rules limited to it, shared by items with the same bounds."""

import logging
import uuid
from collections.abc import Iterator
from typing import Any

import pytest

from open_scheduler.storage import Database
from open_scheduler.storage.models import BookingType

from .equipment_helpers import API, Shop, activate_equipment, codes
from .people_helpers import Place, place_at

QUALIFIED = {"kind": "plugin", "name": "products.qualified"}


@pytest.fixture
def place(db: Database) -> Iterator[Place]:
    with place_at(db) as found:
        yield found


@pytest.fixture
def shop(place: Place) -> Shop:
    return activate_equipment(place)


def _rules(shop: Shop, preset: str = "instrument") -> list[dict[str, Any]]:
    return shop.call("GET", f"/booking-types/{shop.booking_types[preset]}", status=200)["rules"]


def _limited(shop: Shop, kind: str, preset: str = "instrument") -> list[tuple[str | None, str | None, list[str]]]:
    return [
        (r["min"], r["max"], r["resource_ids"]) for r in _rules(shop, preset) if r["kind"] == kind and r["resource_ids"]
    ]


def _put_category(shop: Shop, body: Any, *, status: int = 200, preset: str = "instrument", user: str = "ada") -> Any:
    return shop.call("PUT", f"{API}/categories/{shop.types[preset]}/rules", body, status=status, user=user)


def _put_item(shop: Shop, item: str, body: Any, *, status: int = 200, user: str = "ada") -> Any:
    return shop.call("PUT", f"{API}/items/{item}/rules", body, status=status, user=user)


def _notice(min: str | None = None, max: str | None = None) -> dict[str, Any]:
    return {"notice": {"min": min, "max": max}, "duration": None}


# --- a category's ---------------------------------------------------------------------------------------------------


def test_a_categorys_rules_are_replaced_where_they_were(shop: Shop) -> None:
    item = shop.item("Microscope")
    path = f"/booking-types/{shop.booking_types['instrument']}"
    stored = _rules(shop)
    assert [r["kind"] for r in stored] == ["duration", "notice", "working_time", "plugin"]
    advanced = {"kind": "duration", "max": "PT3H", "resource_ids": [item]}  # an item's own, made in Advanced
    shop.call("PATCH", path, {"rules": [*stored, advanced]}, status=200)
    answer = _put_category(shop, {"notice": {"min": "PT2H"}, "duration": None})
    assert answer["id"] == shop.booking_types["instrument"]
    rules = answer["rules"]
    assert [r["kind"] for r in rules] == ["notice", "working_time", "plugin", "duration"]
    assert (rules[0]["min"], rules[0]["max"], rules[0]["resource_ids"]) == ("PT2H", None, [])
    assert rules[1:3] == stored[2:4]
    assert (rules[3]["max"], rules[3]["resource_ids"]) == ("PT3H", [item])
    again = _put_category(shop, {"notice": None, "duration": {"min": "PT30M", "max": "P1D"}})["rules"]
    assert [r["kind"] for r in again] == ["working_time", "plugin", "duration", "duration"]
    assert (again[3]["min"], again[3]["max"], again[3]["resource_ids"]) == ("PT30M", "P1D", [])
    assert _rules(shop) == again


def test_a_warning_rule_from_advanced_stays_as_it_was(shop: Shop) -> None:
    path = f"/booking-types/{shop.booking_types['instrument']}"
    stored = _rules(shop)
    warned = [{**r, "on_violation": "warn"} if r["kind"] == "duration" else r for r in stored]
    shop.call("PATCH", path, {"rules": warned}, status=200)
    (warning,) = [r for r in _rules(shop) if r["kind"] == "duration"]
    wanted = {"notice": None, "duration": {"min": "PT2H", "max": "P1D"}}
    rules = _put_category(shop, wanted)["rules"]
    added = {**warning, "min": "PT2H", "max": "P1D", "on_violation": "reject"}
    assert [r for r in rules if r["kind"] == "duration"] == [warning, added]
    assert rules[0] == warning and rules[-1] == added  # the warning where it was; the category's own, last
    assert _put_category(shop, wanted)["rules"] == rules
    removed = _put_category(shop, {"notice": None, "duration": None})["rules"]
    assert [r for r in removed if r["kind"] == "duration"] == [warning]


def test_other_rules_of_a_kind_from_advanced_are_kept(shop: Shop) -> None:
    path = f"/booking-types/{shop.booking_types['instrument']}"
    others = [r for r in _rules(shop) if r["kind"] not in ("notice", "duration")]
    own = {"kind": "notice", "min": "P1D", "max": "P60D", "on_violation": "reject", "resource_ids": []}
    soft = {"kind": "notice", "min": None, "max": "P90D", "on_violation": "warn", "resource_ids": []}
    second = {"kind": "notice", "min": None, "max": "P120D", "on_violation": "reject", "resource_ids": []}
    shop.call("PATCH", path, {"rules": [own, soft, second, *others]}, status=200)
    before = _rules(shop)
    same = {"notice": {"min": "P1D", "max": "P60D"}, "duration": None}
    assert _put_category(shop, same)["rules"] == before  # the review's probe: the warning stays
    changed = _put_category(shop, {"notice": {"min": "P2D", "max": "P60D"}, "duration": None})["rules"]
    assert changed == [{**before[0], "min": "P2D"}, *before[1:]]
    removed = _put_category(shop, {"notice": None, "duration": None})["rules"]
    assert removed == before[1:]


def test_the_qualification_check_comes_back(shop: Shop) -> None:
    path = f"/booking-types/{shop.booking_types['loan']}"
    kept = [r for r in _rules(shop, "loan") if r.get("name") != QUALIFIED["name"]]
    shop.call("PATCH", path, {"rules": kept}, status=200, user="ada")
    rules = _put_category(shop, {"notice": None, "duration": {"max": "P7D"}}, preset="loan")["rules"]
    assert [(r["kind"], r.get("name")) for r in rules] == [
        ("duration", None),
        ("working_time", None),
        ("plugin", QUALIFIED["name"]),
    ]
    assert rules[0]["max"] == "P7D"


def test_bounds_are_checked_and_nothing_changes(shop: Shop) -> None:
    before = _rules(shop)
    for body in (
        {"notice": {}, "duration": None},
        {"notice": {"min": None, "max": None}, "duration": None},
        {"notice": {"min": "P2D", "max": "P1D"}, "duration": None},
        {"notice": {"min": "soon"}, "duration": None},
        {"notice": {"min": "P1D", "upto": "P2D"}, "duration": None},
        {"notice": None},
    ):
        refused = _put_category(shop, body, status=422)
        assert set(codes(refused)) == {"value.invalid"}, body
    item = shop.item("Microscope")
    _put_item(shop, item, {"notice": None, "duration": {"min": "P3D", "max": "P1D"}}, status=422)
    assert _rules(shop) == before


@pytest.mark.parametrize("zero", ["PT0S", "P0D", "P0Y0M0W0DT0H0M0S"])
def test_a_max_of_zero_is_refused_at_it(shop: Shop, zero: str) -> None:
    before = _rules(shop)
    refused = _put_category(shop, {"notice": {"max": zero}, "duration": None}, status=422)
    assert [(e["code"], e["path"], e["params"].get("reason")) for e in refused["errors"]] == [
        ("value.invalid", ["notice", "max"], "zero")
    ]
    item = shop.item("Microscope")
    refused = _put_item(shop, item, {"notice": None, "duration": {"min": "P0D", "max": zero}}, status=422)
    assert [(e["code"], e["path"], e["params"].get("reason")) for e in refused["errors"]] == [
        ("value.invalid", ["duration", "max"], "zero")
    ]
    assert _rules(shop) == before
    _put_category(shop, {"notice": {"min": zero}, "duration": None})  # a min of zero is no limit, and allowed


# --- an item's -------------------------------------------------------------------------------------------------------


def test_items_with_the_same_bounds_share_a_rule(shop: Shop) -> None:
    items = [shop.item(f"Microscope {n}") for n in range(10)]
    for item in items:
        _put_item(shop, item, _notice("P2D"))
    assert _limited(shop, "notice") == [("P2D", None, items)]
    moved = items[3]
    answer = _put_item(shop, moved, {"notice": {"min": "P3D"}, "duration": {"max": "PT4H"}})
    rest = [i for i in items if i != moved]
    assert _limited(shop, "notice") == [("P2D", None, rest), ("P3D", None, [moved])]
    assert _limited(shop, "duration") == [(None, "PT4H", [moved])]
    assert answer["rules"] == _rules(shop)
    _put_item(shop, items[0], {"notice": {"min": "P3D"}, "duration": {"max": "PT4H"}})
    assert _limited(shop, "notice") == [("P2D", None, rest[1:]), ("P3D", None, [moved, items[0]])]
    _put_item(shop, moved, {"notice": None, "duration": None})
    _put_item(shop, items[0], {"notice": None, "duration": None})
    assert _limited(shop, "notice") == [("P2D", None, rest[1:])]
    assert _limited(shop, "duration") == []
    kinds = [r["kind"] for r in _rules(shop)]
    assert kinds == ["duration", "notice", "working_time", "plugin", "notice"]  # the category's own untouched


def test_an_items_warning_rule_from_advanced_is_left_alone(shop: Shop) -> None:
    item, other = shop.item("Microscope"), shop.item("Microscope 2")
    path = f"/booking-types/{shop.booking_types['instrument']}"
    warned = {"kind": "notice", "min": "P5D", "resource_ids": [item, other], "on_violation": "warn"}
    shop.call("PATCH", path, {"rules": [*_rules(shop), warned]}, status=200)
    _put_item(shop, item, {"notice": None, "duration": {"max": "PT4H"}})
    (kept,) = [r for r in _rules(shop) if r["kind"] == "notice" and r["resource_ids"]]
    assert (kept["min"], kept["resource_ids"], kept["on_violation"]) == ("P5D", [item, other], "warn")
    before = _rules(shop)
    refused = _put_item(shop, item, _notice("P2D"), status=409)
    assert (refused["code"], refused["params"]) == ("products.rule_in_advanced", {"kind": "notice"})
    assert _rules(shop) == before


def test_an_item_with_its_rules_unchanged_changes_nothing(shop: Shop) -> None:
    item = shop.item("Microscope")
    _put_item(shop, item, _notice("P2D"))
    before = _rules(shop)
    assert _put_item(shop, item, _notice("P2D"))["rules"] == before


def test_the_rules_are_full_at_twenty(shop: Shop) -> None:
    items = [shop.item(f"Microscope {n}") for n in range(17)]
    for n, item in enumerate(items[:16]):
        _put_item(shop, item, _notice(f"P{n + 1}D"))
    before = _rules(shop)
    assert len(before) == 20
    refused = _put_item(shop, items[16], _notice("P30D"), status=409)
    assert refused["code"] == "products.rules_full"
    assert _rules(shop) == before
    _put_item(shop, items[16], _notice("P1D"))  # joins an existing one: room enough
    assert _limited(shop, "notice")[0] == ("P1D", None, [items[0], items[16]])
    replaced = _put_category(shop, {"notice": {"min": "PT1H"}, "duration": {"max": "P1D"}})
    assert len(replaced["rules"]) == 20  # replacing the category's own pair adds nothing


def test_gone_items_leave_the_rules(shop: Shop) -> None:
    gone, other, last = shop.item("Laser"), shop.item("Scope"), shop.item("Lens")
    for item in (gone, other):
        _put_item(shop, item, _notice("P2D"))
    _put_item(shop, last, _notice("P5D"))
    shop.call("DELETE", f"/resources/{gone}", status=204, user="ada")
    _put_item(shop, other, _notice("P5D"))  # before the handler ran: the gone one goes with it
    assert _limited(shop, "notice") == [("P5D", None, [last, other])]
    shop.place.run_jobs()
    assert _limited(shop, "notice") == [("P5D", None, [last, other])]
    shop.call("DELETE", f"/resources/{last}", status=204, user="ada")
    shop.place.run_jobs()
    assert _limited(shop, "notice") == [("P5D", None, [other])]
    shop.call("DELETE", f"/resources/{other}", status=204, user="ada")
    shop.place.run_jobs()
    assert _limited(shop, "notice") == []
    assert [r["kind"] for r in _rules(shop)] == ["duration", "notice", "working_time", "plugin"]


def test_a_deleted_items_id_leaves_every_kind_of_limited_rule(shop: Shop) -> None:
    gone, kept = shop.item("Laser"), shop.item("Scope")
    path = f"/booking-types/{shop.booking_types['instrument']}"
    step = {"kind": "working_time", "scope": "entire", "on_violation": "reject", "resource_ids": [gone]}
    both = {"kind": "working_time", "scope": "some", "on_violation": "reject", "resource_ids": [kept]}
    shop.call("PATCH", path, {"rules": [*_rules(shop), step, both]}, status=200)
    shop.call("DELETE", f"/resources/{gone}", status=204, user="ada")
    shop.place.run_jobs()
    limited = [(r["kind"], r["resource_ids"]) for r in _rules(shop) if r["resource_ids"]]
    assert limited == [("working_time", [kept])]


def test_an_item_moved_to_another_category_leaves_its_old_categorys_rules(shop: Shop) -> None:
    moved, kept = shop.item("Laser"), shop.item("Scope")
    for item in (moved, kept):
        _put_item(shop, item, _notice("P2D"))
    shop.call("PATCH", f"/resources/{moved}", {"resource_type_id": shop.types["loan"]}, status=200)
    _put_item(shop, kept, _notice("P5D"))  # before the handler ran: the moved one leaves with it
    assert _limited(shop, "notice") == [("P5D", None, [kept])]


def test_the_handler_takes_a_moved_item_out_of_its_old_categorys_rules(shop: Shop) -> None:
    moved, kept = shop.item("Laser"), shop.item("Scope")
    for item in (moved, kept):
        _put_item(shop, item, _notice("P2D"))
    shop.call("PATCH", f"/resources/{moved}", {"resource_type_id": shop.types["loan"]}, status=200)
    _put_item(shop, moved, _notice("P1D"))  # its own in its new category, which it keeps
    shop.place.run_jobs()
    assert _limited(shop, "notice") == [("P2D", None, [kept])]
    assert _limited(shop, "notice", "loan") == [("P1D", None, [moved])]


def test_a_booking_type_that_cant_be_rewritten_leaves_the_others_pruned(
    shop: Shop, caplog: pytest.LogCaptureFixture
) -> None:
    gone, other = shop.item("Laser"), shop.item("Scope")
    stale = {"kind": "notice", "min": "P1D", "max": None, "on_violation": "reject", "resource_ids": [gone]}
    loan = f"/booking-types/{shop.booking_types['loan']}"
    shop.call("PATCH", loan, {"rules": [*_rules(shop, "loan"), stale]}, status=200)  # a stale id, as Advanced may
    # a limited rule of a plugin that isn't active: the instrument type can't be saved with it changed
    orphan = {"kind": "plugin", "name": "elsewhere.rule", "params": {}, "on_violation": "reject"}
    with shop.place.session() as session, session.write() as s:
        row = s.get(BookingType, uuid.UUID(shop.booking_types["instrument"]))
        assert row is not None
        row.rules = [*row.rules, {**orphan, "resource_ids": [gone, other]}]
    shop.call("DELETE", f"/resources/{gone}", status=204, user="ada")
    with caplog.at_level(logging.WARNING, logger="open_scheduler_products.equipment.limits"):
        shop.place.run_jobs()
    assert _limited(shop, "notice", "loan") == []
    kept = [r for r in _rules(shop) if r["kind"] == "plugin" and r["name"] == orphan["name"]]
    assert [r["resource_ids"] for r in kept] == [[gone, other]]  # as it was
    assert any(shop.booking_types["instrument"] in record.getMessage() for record in caplog.records)


# --- who and what -----------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("user", ["desk", "mia"])
def test_desk_staff_and_borrowers_cant_change_rules(shop: Shop, user: str) -> None:
    item = shop.item("Microscope")
    before = _rules(shop)
    _put_category(shop, _notice("P2D"), status=403, user=user)
    _put_item(shop, item, _notice("P2D"), status=403, user=user)
    assert _rules(shop) == before


def test_only_categories_and_items_have_rules(place: Place, shop: Shop) -> None:
    place.directory()
    anna = place.person("Anna")
    found = place.call("GET", "/resource-types", status=200, params={"external_id": "products.person"})["items"]
    person_type = found[0]["id"]
    shop.call("PUT", f"{API}/categories/{person_type}/rules", _notice("P2D"), status=404, user="ada")
    refused = shop.call("PUT", f"{API}/items/{anna['id']}/rules", _notice("P2D"), status=404, user="ada")
    assert refused["code"] == "products.not_an_item"

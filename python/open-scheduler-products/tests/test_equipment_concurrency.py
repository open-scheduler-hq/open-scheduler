"""Two writes of the catalogue at once (PostgreSQL; SQLite runs one write at a time): imports and the category's own
form take turns, so no category and no place is ever made twice (M10 spec §6.3), and nobody else waits for them."""

import threading
import uuid
from collections.abc import Callable, Iterator
from datetime import timedelta
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import text

import open_scheduler.data_out.csv_import as csv_import
from open_scheduler.data_out.csv_import import import_resources
from open_scheduler.errors import ValidationFailed
from open_scheduler.hooks import User
from open_scheduler.schemas import BookingIn
from open_scheduler.service.nodes import Nodes
from open_scheduler.service.quota_usage import lock_booking_quotas
from open_scheduler.service.quotas import Quotas
from open_scheduler.service.workspaces import Workspaces
from open_scheduler.storage import Database
from open_scheduler_products.equipment import catalogue_import, reminders
from open_scheduler_products.equipment.catalogue_import import (
    CatalogueImportIn,
    ItemsImportIn,
    import_catalogue,
    import_items,
)
from open_scheduler_products.equipment.categories import (
    CategoryInUse,
    category_row,
    delete_category,
    delete_item_rows,
    lock_qualifications,
)
from open_scheduler_products.equipment.product import teardown
from open_scheduler_products.equipment.reminders import remind_expiring
from open_scheduler_products.equipment.routes import CATALOGUE
from open_scheduler_products.models import QualificationRow

from .equipment_helpers import API, Shop, activate_equipment
from .helpers import NOW
from .people_helpers import place_at
from .test_planning_capacity_concurrency import holds_up

IMPORT = f"{API}/import"
ITEMS = f"{API}/items/import"


@pytest.fixture
def shop(db: Database) -> Iterator[Shop]:
    if db.dialect_name != "postgresql":
        pytest.skip("PostgreSQL only: SQLite runs one write at a time")
    with place_at(db) as place:
        yield activate_equipment(place)


def _rows(letter: str, count: int = 40) -> str:
    return "external_id,name,path\n" + "".join(
        f"{letter}-{n},Laptop {letter}{n},Berlin / Shelf {n % 3}\n" for n in range(count)
    )


def _new(name: str, csv: str) -> dict[str, Any]:
    return {"parts": [{"new_category": {"name": name}, "csv": csv}]}


def _at_once(*work: Callable[[], Any]) -> list[Any]:
    barrier = threading.Barrier(len(work))
    outcomes: list[Any] = [None] * len(work)

    def run(index: int) -> None:
        barrier.wait()
        outcomes[index] = work[index]()

    threads = [threading.Thread(target=run, args=(index,)) for index in range(len(work))]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    return outcomes


def _post(shop: Shop, path: str, body: dict[str, Any], method: str = "POST") -> Callable[[], tuple[int, Any]]:
    def run() -> tuple[int, Any]:
        answer = shop.place.client.request(
            method, f"/v1{path}", json=body, headers={"X-User": "ada", "X-Tenant": "acme"}
        )
        return answer.status_code, answer.json()

    return run


def _names(shop: Shop) -> list[str]:
    return sorted(c["name"].casefold() for c in shop.call("GET", API, status=200)["categories"])


def _groups(shop: Shop) -> list[tuple[str | None, str]]:
    nodes = shop.call("GET", f"/workspaces/{shop.workspace}/nodes", status=200)
    return sorted(((n["parent_id"] or "", n["label"]) for n in nodes if n["label"]), key=str)


def test_two_imports_at_once_make_a_category_and_its_places_once(shop: Shop) -> None:
    """The later one finds the category there, as if it had come later: its whole import is refused."""
    outcomes = _at_once(*(_post(shop, IMPORT, _new("Laptops", _rows(letter))) for letter in "AB"))
    assert sorted(status for status, _ in outcomes) == [200, 409], outcomes
    assert [body["code"] for status, body in outcomes if status == 409] == ["products.category_name_taken"]
    assert _names(shop).count("laptops") == 1
    assert len(_groups(shop)) == len(set(_groups(shop)))


def test_two_imports_at_once_into_categories_that_are_there_make_each_place_once(shop: Shop) -> None:
    several = {"parts": [{"category_id": shop.types["instrument"], "csv": _rows("A")}]}
    outcomes = _at_once(
        _post(shop, IMPORT, several),
        _post(shop, ITEMS, {"category_id": shop.types["loan"], "csv": _rows("B")}),
    )
    assert [(status, body["applied"]) for status, body in outcomes] == [(200, True), (200, True)]
    assert len(_groups(shop)) == len(set(_groups(shop)))


def test_the_same_file_twice_at_once_adds_its_items_once(shop: Shop) -> None:
    body = {"category_id": shop.types["loan"], "csv": _rows("A")}
    outcomes = _at_once(_post(shop, ITEMS, body), _post(shop, ITEMS, body))
    assert sorted({row["outcome"] for row in answer["rows"]} == {"create"} for _, answer in outcomes) == [False, True]
    assert (
        sorted(row["outcome"] for _, answer in outcomes for row in answer["rows"])
        == ["create"] * 40 + ["unchanged"] * 40
    )


def test_a_category_added_or_renamed_meanwhile_isnt_doubled(shop: Shop) -> None:
    outcomes = _at_once(
        _post(shop, IMPORT, _new("Tablets", _rows("A", 120))),
        _post(shop, f"{API}/categories", {"name": "tablets"}),
        _post(shop, f"{API}/categories/{shop.types['loan']}", {"name": "TABLETS"}, "PATCH"),
    )
    assert sorted(status for status, _ in outcomes)[1:] == [409, 409], outcomes
    assert _names(shop).count("tablets") == 1


def test_whoever_books_doesnt_wait_for_an_import(shop: Shop) -> None:
    """An import may take minutes. Its lock is the catalogue's own, not a row's: bookings and an item's changes go on
    meanwhile; a new category waits."""
    laptop = shop.item("Laptop 1", "loan")
    imported, done = threading.Event(), threading.Event()

    def importing() -> None:
        with (
            shop.place.scheduler.session("acme", User(id="ada"), plugin="products") as session,  # as its route
            session.write(),
        ):
            data = CatalogueImportIn.model_validate(_new("Cameras", _rows("A")))
            assert import_catalogue(session, data, permission=CATALOGUE).applied
            imported.set()
            done.wait(20)

    added: list[tuple[int, Any]] = []
    adding = _post(shop, f"{API}/categories", {"name": "Tablets"})
    importer = threading.Thread(target=importing)
    adder = threading.Thread(target=lambda: added.append(adding()))
    importer.start()
    try:
        assert imported.wait(10)
        adder.start()
        shop.book("loan", laptop, "2026-12-14T08:00:00Z", "2026-12-15T08:00:00Z")
        shop.call("PATCH", f"/resources/{laptop}", {"name": "Laptop one"}, status=200)
        adder.join(0.5)
        assert added == []
        assert importer.is_alive()
    finally:
        done.set()
        importer.join()
        adder.join()
    assert [status for status, _ in added] == [201]


def test_whoever_adds_a_category_doesnt_wait_for_a_check(shop: Shop, monkeypatch: pytest.MonkeyPatch) -> None:
    """A check of thousands of rows takes a minute or two and keeps nothing: categories and bookings go on meanwhile."""
    laptop = shop.item("Laptop 1", "loan")
    checked, done = threading.Event(), threading.Event()

    def slowly(*args: Any, **options: Any) -> Any:
        answer = import_resources(*args, **options)
        checked.set()
        done.wait(20)
        return answer

    monkeypatch.setattr(catalogue_import, "import_resources", slowly)
    answers: list[tuple[int, Any]] = []
    added: list[tuple[int, Any]] = []
    checking = _post(shop, IMPORT, _new("Cameras", _rows("A")) | {"dry_run": True})
    adding = _post(shop, f"{API}/categories", {"name": "Tablets"})
    checker = threading.Thread(target=lambda: answers.append(checking()))
    adder = threading.Thread(target=lambda: added.append(adding()))
    checker.start()
    try:
        assert checked.wait(10)
        shop.book("loan", laptop, "2026-12-14T08:00:00Z", "2026-12-15T08:00:00Z")
        adder.start()
        adder.join(5)
        assert [status for status, _ in added] == [201]
        assert checker.is_alive()
    finally:
        done.set()
        checker.join()
        adder.join()
    assert [(status, body["applied"]) for status, body in answers] == [(200, False)]
    assert "cameras" not in _names(shop) and "tablets" in _names(shop)


def test_a_check_beside_the_import_of_the_same_file_answers(shop: Shop) -> None:
    body = {"category_id": shop.types["loan"], "csv": _rows("A")}
    new = _new("Cameras", _rows("C"))
    outcomes = _at_once(
        _post(shop, ITEMS, body),
        _post(shop, ITEMS, body | {"dry_run": True}),
        _post(shop, IMPORT, new),
        _post(shop, IMPORT, new | {"dry_run": True}),
    )
    statuses = [status for status, _ in outcomes]
    assert statuses[:3] == [200, 200, 200], outcomes
    assert statuses[3] in (200, 409), outcomes  # 409: the category was there already
    assert _names(shop).count("cameras") == 1
    assert len(_groups(shop)) == len(set(_groups(shop)))


def test_a_check_never_costs_an_import_of_the_same_items(shop: Shop) -> None:
    """Both write the items, the check to undo them: in two orders each would wait for the other's, and PostgreSQL
    would end one of them, the import as well as the check."""
    head, *rows = _rows("A", 300).splitlines()
    other_way = "\n".join([head, *reversed(rows)]) + "\n"
    for kind in ("loan", "instrument"):
        body = {"category_id": shop.types[kind], "csv": "\n".join([head, *rows]).replace("A-", f"{kind}-") + "\n"}
        check = {**body, "csv": other_way.replace("A-", f"{kind}-"), "dry_run": True}
        outcomes = _at_once(_post(shop, ITEMS, body), _post(shop, ITEMS, check))
        assert [(status, answer.get("applied")) for status, answer in outcomes] == [(200, True), (200, False)]


def _one_after_the_other(
    shop: Shop, first: Callable[[Callable[[Any], None]], Any], second: Callable[[], Any], *, waits: bool = True
) -> Any:
    """What each of the two answered or raised. `first` stays where it calls `stay`, in its write, until the second
    waits for it, or until it's done: `waits`, which of the two it must be."""
    there, done = threading.Event(), threading.Event()
    waited: list[bool] = []
    outcomes: list[Any] = [None, None]

    def stay(s: Any) -> None:
        if not there.is_set():
            waited.append(holds_up(shop.place.scheduler.db, s, there, done))

    def run(index: int, work: Callable[[], Any]) -> None:
        try:
            outcomes[index] = work()
        except Exception as error:
            outcomes[index] = error
        finally:
            done.set()

    def coming() -> Any:
        there.wait(10)
        return second()

    threads = [threading.Thread(target=run, args=args) for args in ((0, lambda: first(stay)), (1, coming))]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(30)
    assert waited == [waits], outcomes
    return outcomes


@pytest.mark.parametrize("deleted_first", [True, False])
def test_a_category_deleted_and_a_booking_of_its_type_at_once(
    shop: Shop, monkeypatch: pytest.MonkeyPatch, deleted_first: bool
) -> None:
    """Neither waits for the other in a circle: a booking holds its type, then what the limits count, so the deletion
    takes them in that order too. Whoever comes second is told."""
    made = shop.call("POST", f"{API}/categories", {"name": "Cameras"}, status=201)
    limit = {"workspace_id": shop.workspace, "unit": "hours", "per": "user", "period": "week", "allowance": 10}
    own = [made["booking_type_id"]]
    for name, counted in (("Own", own), ("Shared", [*own, shop.booking_types["loan"]])):
        shop.call("POST", "/quotas", {**limit, "name": name, "booking_type_ids": counted}, status=201)
    shop.types["cameras"] = made["resource_type_id"]
    item = shop.item("Camera 1", "loan" if deleted_first else "cameras")  # one that is in the way of no deletion
    body = BookingIn.model_validate(
        {
            "booking_type_id": made["booking_type_id"],
            "resources": [{"resource_id": item}],
            "start": "2027-05-03T08:00:00Z",
            "end": "2027-05-03T10:00:00Z",
        }
    )

    def deleting(stay: Callable[[Any], None] | None = None) -> None:
        with shop.place.scheduler.session("acme", User(id="ada"), plugin="products") as session:  # as its route
            real = session.quotas.delete

            def gated(_: Quotas, id: uuid.UUID) -> None:
                real(id)
                with session.write() as s:
                    if stay is not None:
                        stay(s)

            monkeypatch.setattr(Quotas, "delete", gated)
            with session.write() as s:
                session.authorize(CATALOGUE)
                row = category_row(s, uuid.UUID(made["resource_type_id"]))
                with session.as_plugin():
                    delete_category(session, row)

    def booking(stay: Callable[[Any], None] | None = None) -> None:
        with shop.place.scheduler.session("acme", User(id="ada")) as session, session.write() as s:
            session.bookings.create(body)
            if stay is not None:
                stay(s)

    first, second = _one_after_the_other(shop, *((deleting, booking) if deleted_first else (booking, deleting)))
    assert first is None
    if deleted_first:
        assert isinstance(second, ValidationFailed)
        assert [issue.code for issue in second.issues] == ["reference.not_found"]
    else:
        assert isinstance(second, CategoryInUse)


@pytest.mark.parametrize("limited", [True, False], ids=["a limit counts it", "no limit"])
def test_a_category_deleted_while_a_series_of_it_moves(
    shop: Shop, monkeypatch: pytest.MonkeyPatch, limited: bool
) -> None:
    """A series that moves takes what the limits count first, and its type only with its new row. A deletion that held
    the type and waited for the limits made the move fail; the category is in use, which it can say at once."""
    made = shop.call("POST", f"{API}/categories", {"name": "Cameras"}, status=201)
    if limited:
        limit = {"workspace_id": shop.workspace, "unit": "hours", "per": "user", "period": "week", "allowance": 10}
        counted = {"name": "Own", "booking_type_ids": [made["booking_type_id"]]}
        shop.call("POST", "/quotas", {**limit, **counted}, status=201)
    shop.types["cameras"] = made["resource_type_id"]
    weekly = {
        "booking_type_id": made["booking_type_id"],
        "resources": [{"resource_id": shop.item("Camera 1", "cameras")}],
        "start": "2027-05-03T08:00:00Z",
        "end": "2027-05-03T10:00:00Z",
        "rule": "FREQ=WEEKLY;COUNT=2",
    }
    series = shop.call("POST", "/series", weekly, status=201)

    def moving(stay: Callable[[Any], None]) -> tuple[int, Any]:
        def gated(db: Database, s: Any, *args: Any) -> Any:
            quotas = lock_booking_quotas(db, s, *args)
            stay(s)
            return quotas

        monkeypatch.setattr("open_scheduler.service.series.lock_booking_quotas", gated)
        later = {"start": "2027-05-04T08:00:00Z", "end": "2027-05-04T10:00:00Z"}
        return _post(shop, f"/series/{series['id']}", later, "PATCH")()

    def deleting() -> tuple[int, Any]:
        path = f"/v1{API}/categories/{made['resource_type_id']}"
        answer = shop.place.client.delete(path, headers={"X-User": "ada", "X-Tenant": "acme"})
        return answer.status_code, answer.json()

    moved, refused = _one_after_the_other(shop, moving, deleting, waits=False)
    assert (moved[0], refused[0], refused[1]["code"]) == (200, 409, "products.category_in_use")


@pytest.mark.parametrize("gone", ["their category", "their account", "their item", "Equipment", "their tenant"])
def test_qualifications_that_go_while_they_are_reminded_of(
    shop: Shop, monkeypatch: pytest.MonkeyPatch, gone: str
) -> None:
    """The daily reminders write one qualification after another, the one that ends first before the others. A deletion
    of several of them takes them in the same order, or each would wait for a row the other has."""
    today = NOW.date()
    kinds = [shop.call("POST", f"{API}/categories", {"name": n}, status=201)["resource_type_id"] for n in ("A", "B")]
    of_one, item = gone == "their category", shop.item("Laptop 1", "loan")
    target_kind, targets = ("item", [item, item]) if gone == "their item" else ("category", kinds)
    for days, user, target in (
        (20, "mia", targets[0]),
        (10, "max", targets[0]) if of_one or gone == "their item" else (10, "mia", targets[1]),
    ):
        held = {"user_id": user, "target_kind": target_kind, "target_id": target}
        until = str(today + timedelta(days=days))
        shop.call("POST", f"{API}/qualifications", {**held, "valid_until": until}, status=201, user="ada")
    with shop.place.scheduler.db.engine.begin() as connection:  # as autovacuum does: a small table is read as it lies
        connection.execute(text("ANALYZE osp_products_qualification"))

    def reminding(stay: Callable[[Any], None]) -> None:
        real, reminded = Workspaces.remind, list[str]()

        def gated(workspaces: Workspaces, id: uuid.UUID, about: str) -> None:
            real(workspaces, id, about)
            reminded.append(about)
            if len(reminded) == 2:  # the first one's row is written, the second's isn't
                with session.write() as s:
                    stay(s)

        monkeypatch.setattr(Workspaces, "remind", gated)
        with shop.place.scheduler.session("acme", User(id="ada"), plugin="products") as session, session.write():
            session.authorize(CATALOGUE)
            with session.as_plugin():  # which the job's session is
                remind_expiring(session, uuid.UUID(shop.workspace), ZoneInfo("Europe/Berlin"))
        assert len(reminded) == 3  # both, and the summary

    def deleting() -> None:
        if of_one:
            path, headers = f"/v1{API}/categories/{kinds[0]}", {"X-User": "ada", "X-Tenant": "acme"}
            assert shop.place.client.delete(path, headers=headers).status_code == 204
        elif gone == "their account":
            shop.place.scheduler.purge_user("acme", "mia")
        elif gone == "their tenant":
            shop.place.scheduler.delete_tenant("acme")
        else:
            with shop.place.scheduler.session("acme", User(id="ada"), plugin="products") as session, session.write():
                session.authorize(CATALOGUE)
                with session.as_plugin():
                    if gone == "Equipment":
                        teardown(session, session.workspaces.get(uuid.UUID(shop.workspace)))
                    else:
                        delete_item_rows(session, uuid.UUID(item))  # as the job of a deleted item does

    assert _one_after_the_other(shop, reminding, deleting) == [None, None]
    assert _qualifications(shop) == []


def _qualifications(shop: Shop) -> list[Any]:
    """The id of each in the order they lie in the table, and until when it was reminded of."""
    with shop.place.scheduler.db.engine.begin() as connection:
        rows = connection.execute(text("SELECT id, reminded_until FROM osp_products_qualification ORDER BY ctid"))
        return [(row.id, row.reminded_until) for row in rows]


def _qualified(shop: Shop, *days: int) -> None:
    for user, until in zip(("mia", "max", "ben"), days, strict=False):
        body = {"user_id": user, "target_kind": "category", "target_id": shop.types["loan"]}
        body["valid_until"] = str(NOW.date() + timedelta(days=until))
        shop.call("POST", f"{API}/qualifications", body, status=201, user="ada")


def _remind(shop: Shop) -> None:
    with shop.place.scheduler.session("acme", User(id="ada"), plugin="products") as session, session.write():
        session.authorize(CATALOGUE)
        with session.as_plugin():
            remind_expiring(session, uuid.UUID(shop.workspace), ZoneInfo("Europe/Berlin"))


def test_a_tenants_deletion_takes_its_qualifications_by_their_ids(shop: Shop) -> None:
    """Being reminded of puts a row behind the others, so they no longer lie in the order of their ids. A deletion in
    the order they lie in would have the later id and wait for the earlier one, and an account's deletion the other
    way round."""
    _qualified(shop, 20, 10)
    _remind(shop)
    lie = [id for id, _ in _qualifications(shop)]
    ids = sorted(lie)
    assert lie != ids
    with shop.place.scheduler.db.engine.begin() as connection:  # as autovacuum does: a small table is read as it lies
        connection.execute(text("ANALYZE osp_products_qualification"))

    def by_their_ids(stay: Callable[[Any], None]) -> None:
        """What `purge_user` does in one statement, slowly."""
        with shop.place.scheduler.session("acme", User(id="ada"), plugin="products") as session, session.write() as s:
            lock_qualifications(s, QualificationRow.id == ids[0])
            stay(s)
            lock_qualifications(s, QualificationRow.id == ids[1])

    def deleting() -> None:
        shop.place.scheduler.delete_tenant("acme")

    assert _one_after_the_other(shop, by_their_ids, deleting) == [None, None]
    assert _qualifications(shop) == []


def test_only_qualifications_that_are_held_are_reminded_of(shop: Shop, monkeypatch: pytest.MonkeyPatch) -> None:
    """One that becomes due once the due ones are held is left for the next day: written now, it would be one that
    nobody holds, and could close a circle with a deletion."""
    _qualified(shop, 10, 300)
    ids = sorted(id for id, _ in _qualifications(shop))
    real = lock_qualifications

    def then_one_more(s: Any, *which: Any) -> Any:
        held = real(s, *which)
        with shop.place.scheduler.db.engine.begin() as connection:
            soon = {"until": NOW.date() + timedelta(days=5), "id": ids[1]}
            connection.execute(text("UPDATE osp_products_qualification SET valid_until = :until WHERE id = :id"), soon)
        return held

    monkeypatch.setattr(reminders, "lock_qualifications", then_one_more)
    _remind(shop)
    assert {id: until is not None for id, until in _qualifications(shop)} == {ids[0]: True, ids[1]: False}


@pytest.mark.parametrize("deleted_first", [True, False])
@pytest.mark.parametrize("path", [ITEMS, IMPORT])
def test_a_category_deleted_while_items_are_imported_into_it(shop: Shop, path: str, deleted_first: bool) -> None:
    """Whoever comes second is told: that it has items, or that there is no such category."""
    category = shop.types["loan"]
    csv = _rows("A", 3)
    part = {"category_id": category, "csv": csv}
    importing = _post(shop, path, part if path == ITEMS else {"parts": [part]})
    deleting = _post(shop, f"{API}/categories/{category}", {}, "DELETE")

    def imported(stay: Callable[[Any], None]) -> Any:
        with shop.place.scheduler.session("acme", User(id="ada"), plugin="products") as session, session.write() as s:
            if path == ITEMS:
                applied = import_items(session, ItemsImportIn.model_validate(part), permission=CATALOGUE).applied
            else:
                data = CatalogueImportIn.model_validate({"parts": [part]})
                applied = import_catalogue(session, data, permission=CATALOGUE).applied
            stay(s)
            return applied

    def deleted(stay: Callable[[Any], None]) -> None:
        with shop.place.scheduler.session("acme", User(id="ada"), plugin="products") as session, session.write() as s:
            session.authorize(CATALOGUE)
            with session.as_plugin():
                delete_category(session, category_row(s, uuid.UUID(category)))
            stay(s)

    if deleted_first:
        first, (status, answer) = _one_after_the_other(shop, deleted, importing)
        kept = shop.call("GET", API, status=200)["categories"]
        assert first is None and category not in {found["resource_type_id"] for found in kept}
        if status == 200:  # it had read the category already
            rows = answer["rows"] if path == ITEMS else answer["parts"][0]["rows"]
            assert not answer["applied"]
            assert {issue["code"] for row in rows for issue in row["errors"]} == {"reference.not_found"}
        else:
            assert (status, answer["code"]) == (404, "products.not_a_category")
    else:
        first, (status, answer) = _one_after_the_other(shop, imported, deleting)
        assert (first, status, answer["code"]) == (True, 409, "products.category_in_use")


def test_a_category_deleted_while_an_import_adds_to_it_and_makes_another(
    shop: Shop, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Making a category and deleting one both change what Maintenance may block, so they take turns: the import holds
    the category its first part added to, and would wait there for the deletion, which waits for that category."""
    parts = [{"category_id": shop.types["loan"], "csv": _rows("A", 3)}, *_new("Cameras", _rows("B", 3))["parts"]]

    def importing(stay: Callable[[Any], None]) -> Any:
        def one_part(session: Any, **options: Any) -> Any:
            answer = import_resources(session, **options)
            with session.write() as s:
                stay(s)
            return answer

        monkeypatch.setattr(catalogue_import, "import_resources", one_part)
        with shop.place.scheduler.session("acme", User(id="ada"), plugin="products") as session:
            data = CatalogueImportIn.model_validate({"parts": parts})
            return import_catalogue(session, data, permission=CATALOGUE).applied

    deleting = _post(shop, f"{API}/categories/{shop.types['loan']}", {}, "DELETE")
    applied, (status, answer) = _one_after_the_other(shop, importing, deleting)
    assert (applied, status, answer["code"]) == (True, 409, "products.category_in_use")
    assert "cameras" in _names(shop)


# --- beside writes that take no turn of the catalogue's ---------------------------------------------------------------


@pytest.fixture
def paused(monkeypatch: pytest.MonkeyPatch) -> Iterator[tuple[threading.Event, threading.Event]]:
    """The first import from now on stops before its first row, holding what it holds from its start: an event for that,
    and one that lets it go on."""
    began, go = threading.Event(), threading.Event()
    hold = csv_import._Needs.hold  # pyright: ignore[reportPrivateUsage]

    def slowly(self: Any, *given: Any) -> set[uuid.UUID]:
        gone = hold(self, *given)
        if not began.is_set():
            began.set()
            go.wait(10)
        return gone

    monkeypatch.setattr(csv_import._Needs, "hold", slowly)  # pyright: ignore[reportPrivateUsage]
    yield began, go
    go.set()


def _beside(
    paused: tuple[threading.Event, threading.Event], first: Callable[[], Any], second: Callable[[], Any]
) -> list[Any]:
    """What `first`, an import that is `paused`, and `second`, which waits for it, answered."""
    began, go = paused
    outcomes: list[Any] = [None, None]

    def run(index: int, work: Callable[[], Any]) -> None:
        outcomes[index] = work()

    threads = [threading.Thread(target=run, args=each) for each in enumerate((first, second))]
    threads[0].start()
    assert began.wait(10)
    threads[1].start()
    threads[1].join(0.5)
    waited = threads[1].is_alive()
    go.set()
    for thread in threads:
        thread.join(20)
    assert waited, outcomes
    return outcomes


@pytest.mark.parametrize("there", [True, False], ids=["changed", "new"])
@pytest.mark.parametrize("several", [True, False], ids=["parts", "items"])
def test_advanceds_import_of_the_same_items_in_another_order_takes_turns_with_equipments(
    shop: Shop, paused: tuple[threading.Event, threading.Event], there: bool, several: bool
) -> None:
    """The one under Advanced knows nothing of the catalogue: the library makes imports of one type take turns."""
    loan = shop.types["loan"]
    if there:
        for tag in ("A-1", "A-2"):
            shop.item(tag, "loan", external_id=tag)
    one, two = "A-1,Laptop 1,Berlin\n", "A-2,Laptop 2,Berlin\n"
    header = "external_id,name,path\n"
    advanced = {"resource_type_id": loan, "match": "external_id", "workspace_id": shop.workspace}
    part = {"category_id": loan, "csv": header + one + two}
    outcomes = _beside(
        paused,
        _post(shop, IMPORT, {"parts": [part]}) if several else _post(shop, ITEMS, part),
        _post(shop, "/plugins/csv/resources/import", {**advanced, "csv": header + two + one}),
    )
    assert [status for status, _ in outcomes] == [200, 200], outcomes
    ours = outcomes[0][1]["parts"][0]["rows"] if several else outcomes[0][1]["rows"]
    assert [row["outcome"] for row in ours] == ["update" if there else "create"] * 2
    assert [row["outcome"] for row in outcomes[1][1]["rows"]] == ["unchanged"] * 2


@pytest.mark.parametrize("new", [None, 0, 2], ids=["two there", "a new one first", "a new one last"])
@pytest.mark.parametrize("counted", [False, True], ids=["plain", "counted"])
def test_an_import_holds_the_items_of_all_its_categories_from_its_start(
    shop: Shop, paused: tuple[threading.Event, threading.Event], new: int | None, counted: bool
) -> None:
    """A booking of an item of each category, under a type made in Advanced, waits for the import, and the
    import never for the booking; `counted`: the type has a rule for which its bookings hold the workspace first."""
    items = {preset: shop.item(preset, preset, external_id=preset) for preset in ("loan", "instrument")}
    rule = {"kind": "concurrent", "max": 9, "scope": "workspace", "booking_type_ids": [], "on_violation": "reject"}
    both = shop.call(
        "POST",
        "/booking-types",
        {"workspace_id": shop.workspace, "name": "Both", "granularity": "minute", "rules": [rule] * counted},
        status=201,
    )
    # the category whose item has the higher id comes first: the booking takes them the other way round
    order = sorted(items, key=lambda preset: items[preset], reverse=True)
    parts: list[dict[str, Any]] = [
        {"category_id": shop.types[preset], "csv": f"external_id,name\n{preset},New name {preset}\n"}
        for preset in order
    ]
    if new is not None:
        parts.insert(new, {"new_category": {"name": "Cameras"}, "csv": _rows("C", 2)})
    booking = {
        "booking_type_id": both["id"],
        "resources": [{"resource_id": item} for item in items.values()],
        "start": "2026-12-14T08:00:00Z",
        "end": "2026-12-14T09:00:00Z",
    }
    outcomes = _beside(paused, _post(shop, IMPORT, {"parts": parts}), _post(shop, "/bookings", booking))
    assert [status for status, _ in outcomes] == [200, 201], outcomes
    assert outcomes[0][1]["applied"]


def test_an_item_added_by_hand_and_an_import_at_once_both_go_through(
    shop: Shop, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Both place a new item with a value no other item may have. An import holds the tree before such values, so the
    form does too: the other way round each would wait for what the other holds."""
    loan = shop.types["loan"]
    path = f"/resource-types/{loan}"
    defs = shop.call("GET", path, status=200)["field_defs"]
    tag = {"key": "asset_tag", "label": "Asset tag", "type": "text", "unique": True}
    shop.call("PATCH", path, {"field_defs": [*defs, tag]}, status=200)
    made, done = threading.Event(), threading.Event()
    waited: list[bool] = []
    place = Nodes.create

    def gated(self: Nodes, workspace_id: uuid.UUID, data: Any) -> Any:
        """The form's item is made and not placed yet: it stays there until the import waits for it."""
        if not made.is_set():
            with self._ctx.write() as s:  # pyright: ignore[reportPrivateUsage]
                waited.append(holds_up(shop.place.scheduler.db, s, made, done))
        return place(self, workspace_id, data)

    monkeypatch.setattr(Nodes, "create", gated)
    by_hand = {"category_id": loan, "name": "Laptop 1", "fields": {"asset_tag": "by-hand"}}
    adding = _post(shop, f"{API}/items", by_hand)
    importing = _post(
        shop, ITEMS, {"category_id": loan, "csv": "external_id,name,path,field.asset_tag\nA-2,L 2,Berlin,a-2\n"}
    )
    outcomes: dict[str, Any] = {}

    def run(name: str, work: Callable[[], tuple[int, Any]]) -> None:
        try:
            outcomes[name] = work()
        except Exception as error:  # the test's client passes a server's error on
            outcomes[name] = error

    def form() -> None:
        run("form", adding)

    def file() -> None:
        made.wait(10)
        run("import", importing)
        done.set()

    threads = [threading.Thread(target=form), threading.Thread(target=file)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(30)
    assert waited == [True] and not any(isinstance(o, Exception) for o in outcomes.values()), outcomes
    assert outcomes["form"][0] == 201 and outcomes["import"][1]["applied"], outcomes

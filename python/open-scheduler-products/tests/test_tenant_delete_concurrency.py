"""An organization's tenant deleted while something else writes in it (PostgreSQL; SQLite runs one write at a time):
the deletion takes nearly every row of the tenant, in the order of the tables, so it meets every other order. Each
test runs the real functions and stops the other write half way, until the deletion waits for it."""

import time
import uuid
from collections.abc import Callable, Iterator
from datetime import timedelta
from typing import Any

import pytest
from sqlalchemy import text

from open_scheduler.data_out.csv_import import import_resources
from open_scheduler.hooks import User
from open_scheduler.plugins import PurgeContext
from open_scheduler.schemas import BookingIn, CarryOverRunIn
from open_scheduler.service import carry_over
from open_scheduler.service.tenant_delete import library_tables
from open_scheduler.storage import Database
from open_scheduler_products.equipment import categories
from open_scheduler_products.equipment.categories import category_row, delete_category
from open_scheduler_products.equipment.routes import CATALOGUE
from open_scheduler_products.plugin import TABLES

from .equipment_helpers import API, Shop, activate_equipment
from .helpers import NOW
from .people_helpers import place_at
from .test_equipment_concurrency import _one_after_the_other  # pyright: ignore[reportPrivateUsage]

Stay = Callable[[Any], None]


@pytest.fixture
def shop(db: Database) -> Iterator[Shop]:
    if db.dialect_name != "postgresql":
        pytest.skip("PostgreSQL only: SQLite runs one write at a time")
    with place_at(db) as place:
        yield activate_equipment(place)


def _left(shop: Shop) -> dict[str, int]:
    """How many rows each table still has of the tenant."""
    tables = [*(table.name for table in library_tables()), *(model.__tablename__ for model in TABLES)]
    with shop.place.scheduler.db.engine.begin() as connection:
        counted = {
            name: connection.scalar(text(f"SELECT count(*) FROM {name} WHERE tenant_id = 'acme'")) for name in tables
        }
    return {name: count for name, count in counted.items() if count}


def _delete(shop: Shop) -> None:
    shop.place.scheduler.delete_tenant("acme")


def _account_with_rows(shop: Shop) -> None:
    """Mia has a role and a qualification: the purge takes the library's rows first, the deletion the plugin's."""
    shop.place.grant("mia", "workspace.view")
    held = {"user_id": "mia", "target_kind": "category", "target_id": shop.types["loan"]}
    until = str(NOW.date() + timedelta(days=20))
    shop.call("POST", f"{API}/qualifications", {**held, "valid_until": until}, status=201, user="ada")


def _purging(shop: Shop, monkeypatch: pytest.MonkeyPatch, stay: Stay) -> int:
    """The real purge, which stays once it has the library's rows and before it asks for the plugins'; how many role
    assignments it deleted."""
    plugins = shop.place.scheduler.plugins
    real = plugins.purge_user

    def gated(context: PurgeContext, user_id: str) -> dict[str, int]:
        context.session.flush()
        stay(context.session)
        return real(context, user_id)

    monkeypatch.setattr(plugins, "purge_user", gated)
    return shop.place.scheduler.purge_user("acme", "mia").role_assignments


def test_an_organization_deleted_while_one_of_its_accounts_is(shop: Shop, monkeypatch: pytest.MonkeyPatch) -> None:
    _account_with_rows(shop)
    outcomes = _one_after_the_other(shop, lambda stay: _purging(shop, monkeypatch, stay), lambda: _delete(shop))
    assert outcomes == [1, None]
    assert _left(shop) == {}


def test_an_account_deleted_while_its_organization_is_ends_too(shop: Shop, monkeypatch: pytest.MonkeyPatch) -> None:
    """PostgreSQL ends the one that finds the circle, a second after it began to wait. The deletion has waited longer
    here, so it's the account's: were that to raise, the app would never get to the account's other organizations."""
    _account_with_rows(shop)
    stayed: list[bool] = []

    def purging(stay: Stay) -> int:
        def longer(s: Any) -> None:
            stay(s)
            if not stayed:
                time.sleep(1.5)  # past PostgreSQL's `deadlock_timeout`, a second
            stayed.append(True)

        return _purging(shop, monkeypatch, longer)

    assert _one_after_the_other(shop, purging, lambda: _delete(shop)) == [0, None]  # the deletion had them all
    assert len(stayed) == 2
    assert _left(shop) == {}


def test_an_organization_deleted_while_a_category_is(shop: Shop, monkeypatch: pytest.MonkeyPatch) -> None:
    """The category's deletion holds its booking type, then takes its rows and qualifications."""
    made = shop.call("POST", f"{API}/categories", {"name": "Cameras"}, status=201)

    def category(stay: Stay) -> None:
        real = categories.maintenance_type
        with shop.place.scheduler.session("acme", User(id="ada"), plugin="products") as session:  # as its route

            def gated(*given: Any) -> Any:
                with session.write() as s:
                    stay(s)
                return real(*given)

            monkeypatch.setattr(categories, "maintenance_type", gated)
            with session.write() as s:
                session.authorize(CATALOGUE)
                row = category_row(s, uuid.UUID(made["resource_type_id"]))
                with session.as_plugin():
                    delete_category(session, row)

    assert _one_after_the_other(shop, category, lambda: _delete(shop)) == [None, None]
    assert _left(shop) == {}


@pytest.mark.parametrize("what", ["a booking", "an import"])
def test_an_organization_deleted_while_new_rows_come(shop: Shop, what: str) -> None:
    """The new rows aren't there yet when the deletion passes their tables, and then point at what it deletes next."""
    item = uuid.UUID(shop.item("Laptop 1", "loan"))
    body = BookingIn.model_validate(
        {
            "booking_type_id": shop.booking_types["loan"],
            "resources": [{"resource_id": item}],
            "start": "2027-05-03T08:00:00Z",
            "end": "2027-05-03T10:00:00Z",
        }
    )

    def writing(stay: Stay) -> None:
        with shop.place.scheduler.session("acme", User(id="ada")) as session, session.write() as s:
            if what == "a booking":
                session.bookings.create(body)
            else:
                rows = "external_id,name\nl-2,Laptop 2\nl-3,Laptop 3\n"
                kind = uuid.UUID(shop.types["loan"])
                import_resources(session, csv=rows, resource_type_id=kind, match="external_id")
            s.flush()
            stay(s)

    assert _one_after_the_other(shop, writing, lambda: _delete(shop)) == [None, None]
    assert _left(shop) == {}


def test_an_organization_deleted_while_a_quotas_leftover_is_carried_over(
    shop: Shop, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The carry-over holds the quota while it adds the grants, which the deletion has passed by then."""
    limit = {"workspace_id": shop.workspace, "name": "Hours", "unit": "hours", "per": "user", "period": "year"}
    counted = {"allowance": 10, "booking_type_ids": [shop.booking_types["loan"]], "carry_over": {}}
    quota = shop.call("POST", "/quotas", {**limit, **counted}, status=201)["id"]
    shop.book("loan", shop.item("Laptop 1", "loan"), "2027-05-03T08:00:00Z", "2027-05-03T10:00:00Z")

    def carrying(stay: Stay) -> int | None:
        real = carry_over._carry_batch  # pyright: ignore[reportPrivateUsage]

        def gated(ctx: Any, s: Any, *given: Any, **more: Any) -> Any:
            counts = real(ctx, s, *given, **more)
            stay(s)
            return counts

        monkeypatch.setattr(carry_over, "_carry_batch", gated)
        with shop.place.scheduler.session("acme", User(id="ada")) as session:
            # `force`: the quota is stamped by the real clock, which may be past the year before the test clock's.
            return session.quotas.carry_over(uuid.UUID(quota), CarryOverRunIn(force=True)).created

    assert _one_after_the_other(shop, carrying, lambda: _delete(shop)) == [1, None]
    assert _left(shop) == {}

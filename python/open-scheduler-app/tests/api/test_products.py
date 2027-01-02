"""The organization's products (M10 spec §2.3): the members see which products the installation offers and which the
organization added; an admin adds one (the library activates it, then the app keeps its row) and switches it off and
on. A retry after the row's write failed writes only the row."""

import logging
import uuid
from collections.abc import Iterator, Mapping
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import select

from open_scheduler.hooks import User
from open_scheduler.plugins import ProductPage
from open_scheduler.storage import Database
from open_scheduler.storage.models import Role
from open_scheduler_app import products
from open_scheduler_app.org_settings import OrganizationSettings, store_settings
from open_scheduler_app.storage import MembershipRow, OrganizationRow, ProductRow, UserRow, reading, writing
from open_scheduler_products.access import CATALOGUE, GANTT_MAKE

from ..conftest import FakeClock, Secrets
from ..product_plugin import Shelf, desk
from .conftest import World, make_world, problem

APP = "/api/app/v1"
DESK = "shelf.desk"
NOWHERE = ProductPage("home", "shelf.page.home", "grid", {"kind": "builtin", "page": "nowhere"})


@pytest.fixture
def shelf_world(
    database: Database, clock: FakeClock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, secrets: Secrets
) -> Iterator[World]:
    plugin = Shelf(desk(), desk(id="shelf.bench", pages=(NOWHERE,)))
    with make_world(database, clock, tmp_path / "data", monkeypatch, secrets, plugins=[plugin]) as world:
        yield world


class Org:
    def __init__(self, world: World, name: str, email: str) -> None:
        self.world = world
        self.admin = world.user(email, name)
        self.id = world.organization(name, self.admin)
        world.state.scheduler.bootstrap_owner(str(self.id), str(self.admin.id))

    def call(self, method: str, path: str = "", body: Any = None, *, user: UserRow | None = None) -> Any:
        who = user or self.admin
        session = self.world.sessions.get(who.id) or self.world.sign_in(who, self.id)
        return self.world.call(method, f"{APP}/products{path}", body, session=session, organization=self.id)

    def member(self, email: str) -> UserRow:
        user = self.world.user(email)
        with writing(self.world.database) as s:
            s.add(MembershipRow(organization_id=self.id, user_id=user.id, joined_at=self.world.clock.now()))
        return user

    def listed(self, user: UserRow | None = None) -> dict[str, dict[str, Any]]:
        response = self.call("GET", user=user)
        assert response.status_code == 200, response.text
        return {item["id"]: item for item in response.json()}

    def workspaces(self) -> list[Any]:
        with self.world.state.scheduler.session(str(self.id), User(id=str(self.admin.id))) as ss:
            return [w for w in ss.workspaces.list().items if w.product == DESK]


@pytest.fixture
def acme(shelf_world: World) -> Org:
    return Org(shelf_world, "Acme", "alice@x.example")


def test_an_admin_adds_a_product(acme: Org) -> None:
    assert acme.listed()[DESK] == {
        "id": DESK, "plugin": "shelf", "name": "shelf.name", "description": "shelf.description",
        "pages": [{"id": "home", "label": "shelf.page.home", "icon": "grid",
                   "delivery": {"kind": "generic", "view": "timeline"}, "permissions": []}],
        "home": "home", "added": False, "enabled": None, "workspace_id": None,
    }  # fmt: skip
    made = acme.call("POST", f"/{DESK}", {"answers": {"rows": ["East"]}})
    assert made.status_code == 201, made.text
    [workspace] = acme.workspaces()
    assert made.json() == acme.listed()[DESK]
    assert (made.json()["added"], made.json()["enabled"], made.json()["workspace_id"]) == (
        True,
        True,
        str(workspace.id),
    )
    with reading(acme.world.database) as s:
        [row] = s.scalars(select(ProductRow)).all()
    assert (row.organization_id, row.product_id, row.enabled, row.created_by) == (acme.id, DESK, True, acme.admin.id)


def test_the_wizard_comes_with_its_defaults(acme: Org) -> None:
    response = acme.call("GET", f"/{DESK}/wizard")
    assert response.status_code == 200, response.text
    assert [(q["key"], q["kind"], q["default"]) for q in response.json()] == [("rows", "list", ["North"])]
    problem(acme.call("GET", "/shelf.nothing/wizard"), 404, "product.not_found")


def by_country(basics: Mapping[str, Any]) -> dict[str, Any]:
    return {"rows": [f"{basics.get('country', '-')} {basics.get('time_zone', '-')}"]}


def test_the_wizard_and_the_product_take_the_organizations_basics(
    database: Database, clock: FakeClock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, secrets: Secrets
) -> None:
    """M10 spec §8.1: the defaults come from the basics the organization keeps, not from the request."""
    plugin = Shelf(desk(defaults=by_country))
    with make_world(database, clock, tmp_path / "data", monkeypatch, secrets, plugins=[plugin]) as world:
        acme = Org(world, "Acme", "alice@x.example")
        with writing(world.database) as s:
            row = s.get(OrganizationRow, acme.id)
            assert row is not None
            store_settings(row, OrganizationSettings(country="DE", time_zone="Europe/Berlin"))
        wizard = acme.call("GET", f"/{DESK}/wizard?country=FR")
        assert [q["default"] for q in wizard.json()] == [["DE Europe/Berlin"]]
        assert acme.call("POST", f"/{DESK}", {}).status_code == 201
        with world.state.scheduler.session(str(acme.id), User(id=str(acme.admin.id))) as ss:
            names = {resource.name for resource in ss.resources.list().items}
        assert "Desk DE Europe/Berlin" in names
        problem(acme.call("POST", f"/{DESK}", {"parameters": {"country": "FR"}}), 422, "validation_failed")


def test_the_list_keeps_the_declared_order_with_gantt_plans_last(acme: Org) -> None:
    shipped = [product for product in acme.listed() if product.startswith("products.")]
    assert shipped == ["products.equipment", "products.leave", "products.planning", "products.gantt"]


def test_a_member_sees_the_list_but_cant_add(acme: Org) -> None:
    bob = acme.member("bob@x.example")
    shipped = {"products.leave", "products.equipment", "products.planning", "products.gantt"}
    assert set(acme.listed(bob)) == {DESK, *shipped}
    assert acme.call("POST", f"/{DESK}", {}, user=bob).status_code == 403
    assert acme.call("PATCH", f"/{DESK}", {"enabled": False}, user=bob).status_code == 403
    assert acme.workspaces() == []


def older(acme: Org, *permissions: str, offered: bool) -> None:
    """Acme's owner role as before the installation knew `permissions`; `offered`: known, but taken off the role."""
    with acme.world.database.session(str(acme.id)) as s:
        owner = s.scalars(select(Role).where(Role.preset == "owner")).one()
        given = list(owner.preset_permissions or ())
        owner.permissions = [p for p in owner.permissions if p not in permissions]
        owner.preset_permissions = given if offered else [p for p in given if p not in permissions]
        s.commit()


def owners_permissions(acme: Org) -> list[str]:
    with acme.world.database.session(str(acme.id)) as s:
        return list(s.scalars(select(Role.permissions).where(Role.preset == "owner")).one())


def test_an_organization_from_before_a_product_can_add_it(acme: Org) -> None:
    """Its owner role doesn't hold the new product's permission yet, and nobody may give what they don't hold."""
    older(acme, GANTT_MAKE, CATALOGUE, offered=False)
    added = acme.call("POST", "/products.gantt", {"answers": {"first_plan": "Website launch"}})
    assert added.status_code == 201, added.text
    assert GANTT_MAKE in owners_permissions(acme)
    assert CATALOGUE not in owners_permissions(acme)  # not this product's: it waits for the admin (M4 §5.2)


def test_adding_a_product_gives_no_role_back_what_was_taken_off_it(acme: Org) -> None:
    older(acme, GANTT_MAKE, offered=True)
    problem(acme.call("POST", "/products.gantt", {}), 403, "forbidden")
    assert GANTT_MAKE not in owners_permissions(acme)


def test_adding_twice_is_409(acme: Org) -> None:
    assert acme.call("POST", f"/{DESK}", {}).status_code == 201
    problem(acme.call("POST", f"/{DESK}", {}), 409, "product.active")
    assert len(acme.workspaces()) == 1


def test_a_retry_after_the_row_failed_writes_only_the_row(acme: Org, monkeypatch: pytest.MonkeyPatch) -> None:
    keep = products.keep_row

    def broken(*args: Any, **kwargs: Any) -> None:
        monkeypatch.setattr(products, "keep_row", keep)
        raise RuntimeError("the row's write failed")

    monkeypatch.setattr(products, "keep_row", broken)
    with pytest.raises(RuntimeError, match="the row's write failed"):
        acme.call("POST", f"/{DESK}", {"answers": {"rows": ["East"]}})
    assert acme.listed()[DESK]["added"] is False
    again = acme.call("POST", f"/{DESK}", {"answers": {"rows": ["West"]}})
    assert again.status_code == 201, again.text
    [workspace] = acme.workspaces()
    assert again.json()["workspace_id"] == str(workspace.id)
    with acme.world.state.scheduler.session(str(acme.id), User(id=str(acme.admin.id))) as ss:
        assert sorted(r.name for r in ss.resources.list().items) == ["Desk A", "Desk East"]


def test_a_removed_products_row_is_kept_when_added_again(acme: Org) -> None:
    assert acme.call("POST", f"/{DESK}", {}).status_code == 201
    assert acme.call("PATCH", f"/{DESK}", {"enabled": False}).status_code == 200
    with acme.world.state.scheduler.session(str(acme.id), User(id=str(acme.admin.id))) as ss:
        ss.products.remove(DESK)
    assert acme.listed()[DESK]["workspace_id"] is None
    again = acme.call("POST", f"/{DESK}", {})
    assert again.status_code == 201, again.text
    assert (again.json()["added"], again.json()["enabled"]) == (True, False)
    assert len(acme.workspaces()) == 1


def test_switching_off_keeps_the_data(acme: Org) -> None:
    acme.call("POST", f"/{DESK}", {})
    switched = acme.call("PATCH", f"/{DESK}", {"enabled": False})
    assert switched.status_code == 200, switched.text
    assert switched.json()["enabled"] is False and acme.listed()[DESK]["enabled"] is False
    assert len(acme.workspaces()) == 1
    assert acme.call("PATCH", f"/{DESK}", {"enabled": True}).json()["enabled"] is True


def test_patch_before_adding_is_404(acme: Org) -> None:
    problem(acme.call("PATCH", f"/{DESK}", {"enabled": False}), 404, "product.not_added")
    problem(acme.call("PATCH", "/shelf.nothing", {"enabled": False}), 404, "product.not_found")


def test_a_product_naming_an_unknown_builtin_page_is_left_out(acme: Org, caplog: pytest.LogCaptureFixture) -> None:
    assert "shelf.bench" not in acme.listed()
    problem(acme.call("POST", "/shelf.bench", {}), 404, "product.not_found")
    problem(acme.call("GET", "/shelf.bench/wizard"), 404, "product.not_found")
    logged = [r.getMessage() for r in caplog.get_records("setup") if r.levelno == logging.ERROR]  # at the start
    assert any("shelf.bench" in line and "nowhere" in line for line in logged), logged


def test_answers_errors_pass_through(acme: Org) -> None:
    body = problem(acme.call("POST", f"/{DESK}", {"answers": {"rows": "East", "zzz": 1}}), 422, "validation_failed")
    assert sorted((e["code"], tuple(e["path"])) for e in body["errors"]) == [
        ("value.invalid", ("answers", "rows")),
        ("value.unknown", ("answers", "zzz")),
    ]
    assert acme.listed()[DESK]["added"] is False


def test_another_organization_adds_its_own(acme: Org) -> None:
    globex = Org(acme.world, "Globex", "bob@x.example")
    assert acme.call("POST", f"/{DESK}", {}).status_code == 201
    assert globex.listed()[DESK]["added"] is False
    assert globex.call("POST", f"/{DESK}", {}).status_code == 201
    assert acme.call("PATCH", f"/{DESK}", {"enabled": False}).status_code == 200
    assert globex.listed()[DESK]["enabled"] is True
    assert acme.listed()[DESK]["workspace_id"] != globex.listed()[DESK]["workspace_id"]


def test_deleting_the_organization_deletes_its_rows(acme: Org) -> None:
    acme.call("POST", f"/{DESK}", {})
    with writing(acme.world.database) as s:
        found = s.get(OrganizationRow, acme.id)
        assert found is not None
        s.delete(found)
    with reading(acme.world.database) as s:
        assert s.scalars(select(ProductRow)).all() == []


def test_the_routes_need_an_organization(acme: Org) -> None:
    other = uuid.uuid4()
    session = acme.world.sign_in(acme.admin, acme.id)
    response = acme.world.call("GET", f"{APP}/products", session=session, organization=other)
    assert response.status_code == 403


def test_a_member_who_cant_view_the_workspace_isnt_told_its_id(acme: Org) -> None:
    """M10 spec §2.3: the product is listed; its workspace's id only for those who may view it."""
    bob = acme.member("bob@x.example")
    assert acme.call("POST", f"/{DESK}", {}).status_code == 201
    assert acme.listed()[DESK]["workspace_id"] is not None
    assert acme.listed(bob)[DESK]["workspace_id"] is None
    assert acme.listed(bob)[DESK]["added"] is True


def test_an_admin_deletes_a_products_data(acme: Org) -> None:
    """M10 spec §2.2: a product's workspace goes only by deleting the product's data."""
    bob = acme.member("bob@x.example")
    problem(acme.call("DELETE", f"/{DESK}"), 404, "product.not_added")
    assert acme.call("POST", f"/{DESK}", {}).status_code == 201
    assert acme.call("DELETE", f"/{DESK}", user=bob).status_code == 403
    deleted = acme.call("DELETE", f"/{DESK}")
    assert deleted.status_code == 204, deleted.text
    assert acme.workspaces() == []
    assert acme.listed()[DESK]["added"] is False
    with reading(acme.world.database) as s:
        assert s.scalars(select(ProductRow)).all() == []
    assert acme.call("POST", f"/{DESK}", {}).status_code == 201  # it can be added again


def test_deleting_a_product_whose_row_is_missing_deletes_its_workspace(acme: Org) -> None:
    assert acme.call("POST", f"/{DESK}", {}).status_code == 201
    with writing(acme.world.database) as s:
        s.delete(s.get(ProductRow, (acme.id, DESK)))
    assert acme.call("DELETE", f"/{DESK}").status_code == 204
    assert acme.workspaces() == []

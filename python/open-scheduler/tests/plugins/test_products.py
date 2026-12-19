"""Products (M10 spec §2.1): plugins declare them through `products()`; the registry checks each declaration when
plugins load, and a wrong one stops startup with a `PluginError` that names the plugin, the product and the field."""

import logging
from typing import Any

import pytest

import open_scheduler.plugins.builtin as builtin
from open_scheduler.notices.builtin import NoticesPlugin
from open_scheduler.plugins import (
    DefaultRoles,
    PluginError,
    Plugins,
    Product,
    ProductPage,
    ProductRole,
    Template,
    WizardOption,
    WizardQuestion,
    hookimpl,
)

from .product_plugin import PRODUCT, TEMPLATE, Shelf


@pytest.fixture(autouse=True)
def notices(monkeypatch: pytest.MonkeyPatch) -> None:
    """The built-in notices plugin, whose kinds the product's notice texts name."""
    monkeypatch.setattr(builtin, "BUILTIN_PLUGINS", (NoticesPlugin,), raising=False)


def registry(*plugins: object) -> Plugins:
    return Plugins(plugins, load_entry_points=False)


def page(**delivery: str) -> ProductPage:
    return ProductPage("home", "shelf.page.home", "grid", delivery)


def test_a_plugins_products_are_collected() -> None:
    found = registry(Shelf())
    assert found.products == {"shelf.desk": PRODUCT}
    assert found.product_plugins == {"shelf.desk": "shelf"}


def test_a_kind_scoped_permission_is_a_roles_permission() -> None:
    role = ProductRole("planner", "shelf.role.keeper", permissions=("booking_type.manage:project",))
    assert registry(Shelf(roles=(role,), default_roles=DefaultRoles())).products["shelf.desk"].roles == (role,)


WRONG: list[tuple[dict[str, Any], str]] = [
    ({"template": "shelf.nowhere"}, "template"),
    ({"samples": "shelf.nowhere"}, "samples"),
    ({"id": "desk"}, "shelf"),
    ({"id": "other.desk"}, "shelf"),
    ({"name": "shelf.unnamed"}, "name"),
    ({"setup": "not callable"}, "setup"),
    ({"roles": (ProductRole("keeper", "shelf.role.keeper", permissions=("desk.fly",)),)}, "roles.0.permissions"),
    ({"roles": (ProductRole("keeper", "shelf.role.keeper", preset="captain"),)}, "roles.0.preset"),
    ({"roles": (ProductRole("keeper", "shelf.role.keeper"),)}, "roles.0"),
    ({"roles": (ProductRole("Keeper", "shelf.role.keeper", preset="member"),)}, "roles.0.id"),
    ({"default_roles": DefaultRoles(invited="captain")}, "default_roles.invited"),
    ({"pages": (page(kind="react", module="x"),)}, "pages.0.delivery"),
    ({"pages": (page(kind="generic", view="gantt"),)}, "pages.0.delivery"),
    ({"pages": (page(kind="element", tag="Desk"),)}, "pages.0.delivery"),
    ({"pages": (page(kind="element", tag="x-desk"),)}, "ui_module"),
    ({"pages": (page(kind="builtin"),)}, "pages.0.delivery"),
    ({"home": "nowhere"}, "home"),
    ({"wizard": (WizardQuestion("rows", "list", "shelf.q.rows"),) * 2}, "wizard.1.key"),
    ({"wizard": (WizardQuestion("size", "choice", "shelf.q.size"),)}, "wizard.0.options"),
    (
        {"wizard": (WizardQuestion("rows", "text", "shelf.q.rows", options=(WizardOption("a", "shelf.q.size"),)),)},
        "wizard.0.options",
    ),
    ({"wizard": (WizardQuestion("start_month", "month", "shelf.q.month", default=13),)}, "wizard.0.default"),
    ({"wizard": (WizardQuestion("rows", "colour", "shelf.q.rows"),)}, "wizard.0.kind"),  # pyright: ignore[reportArgumentType]
    ({"wizard": (WizardQuestion("rows", "list", "shelf.q.nowhere"),)}, "wizard.0.label"),
    ({"notice_texts": {"booking.requested": "shelf.notice.nowhere"}}, "notice_texts.booking.requested"),
]


@pytest.mark.parametrize(("changes", "field"), WRONG)
def test_a_wrong_declaration_fails_the_load(changes: dict[str, Any], field: str) -> None:
    with pytest.raises(PluginError) as failed:
        registry(Shelf(**changes))
    assert "'shelf'" in str(failed.value) and field in str(failed.value), str(failed.value)


def test_a_products_template_names_its_tenant_wide_items_by_external_id() -> None:
    """A remove keeps the tenant-wide records (calendars, resource types, resources); activating again finds them by
    their external ids rather than making them twice (M10 spec §2.3)."""

    class Unnamed(Shelf):
        @hookimpl
        def templates(self) -> list[Template]:
            items = [{k: v for k, v in item.items() if k != "external_id"} for item in TEMPLATE["resources"]]
            return [Template("shelf.desk", {**TEMPLATE, "resources": items})]

    with pytest.raises(PluginError, match=r"template: resources\.0 .*external_id"):
        registry(Unnamed())


def test_notice_texts_may_only_use_the_kinds_values() -> None:
    class Loose(Shelf):
        @hookimpl
        def messages(self) -> dict[str, dict[str, str]]:
            return {"en": {**super().messages()["en"], "shelf.notice.requested.title": "Desk {colour}"}}

    with pytest.raises(PluginError, match=r"notice_texts\.booking\.requested.*colour"):
        registry(Loose())


def test_a_notice_kind_no_plugin_declares_is_left_out(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """A host may switch the built-in notices off: the product still loads, without those texts."""
    monkeypatch.setattr(builtin, "BUILTIN_PLUGINS", (), raising=False)
    with caplog.at_level(logging.WARNING):
        found = registry(Shelf())
    assert found.products["shelf.desk"].notice_texts == {"booking.requested": "shelf.notice.requested"}
    assert found.product_notice_texts == {}
    assert "booking.requested" in caplog.text


def test_a_plugin_cant_offer_one_product_twice() -> None:
    class Double(Shelf):
        @hookimpl
        def products(self) -> list[Product]:
            return [self.product, self.product]

    with pytest.raises(PluginError, match=r"shelf\.desk"):
        registry(Double())

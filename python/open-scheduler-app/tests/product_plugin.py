"""A test plugin with products (M10 spec §2.1): `Shelf(*products)` offers them with one template, `shelf.desk`, a
workspace with one desk; `desk()` is a product of it whose `setup` makes a desk per answered row."""

import dataclasses
from collections.abc import Mapping
from typing import Any

from open_scheduler.plugins import Product, ProductPage, ProductRole, Template, WizardQuestion, hookimpl
from open_scheduler.schemas import ResourceIn, WorkspaceOut
from open_scheduler.service import SchedulerSession

TEMPLATE: dict[str, Any] = {
    "format": 1,
    "name": {"en": "Desks", "de": "Tische"},
    "workspace": {"name": "Desks"},
    "resource_types": [{"ref": "desk", "name": "Desk", "external_id": "shelf.desk_type"}],
    "resources": [{"ref": "a", "type": {"$ref": "desk"}, "name": "Desk A", "external_id": "shelf.desk_a"}],
}

MESSAGES: dict[str, dict[str, str]] = {
    "en": {
        "shelf.name": "Desks",
        "shelf.description": "Book a desk",
        "shelf.q.rows": "Rows",
        "shelf.role.keeper": "Keeper",
        "shelf.page.home": "Desks",
    },
    "de": {"shelf.name": "Tische", "shelf.description": "Einen Tisch buchen"},
}


def setup(session: SchedulerSession, workspace: WorkspaceOut, answers: Mapping[str, Any]) -> None:
    [desk] = [t for t in session.resource_types.list().items if t.external_id == "shelf.desk_type"]
    for row in answers.get("rows", []):
        session.resources.create(ResourceIn(resource_type_id=desk.id, name=f"Desk {row}"))


def desk(**changes: Any) -> Product:
    product = Product(
        id="shelf.desk",
        name="shelf.name",
        description="shelf.description",
        template="shelf.desk",
        setup=setup,
        wizard=(WizardQuestion("rows", "list", "shelf.q.rows", default=["North"]),),
        roles=(ProductRole("keeper", "shelf.role.keeper", preset="admin"),),
        pages=(ProductPage("home", "shelf.page.home", "grid", {"kind": "generic", "view": "timeline"}),),
        home="home",
    )
    return dataclasses.replace(product, **changes)


class Shelf:
    OPEN_SCHEDULER_NAME = "shelf"
    OPEN_SCHEDULER_REQUIRES = ">=0.1.0.dev0,<0.2"

    def __init__(self, *products: Product) -> None:
        self.offered = list(products) or [desk()]

    @hookimpl
    def templates(self) -> list[Template]:
        return [Template("shelf.desk", TEMPLATE)]

    @hookimpl
    def messages(self) -> dict[str, dict[str, str]]:
        return MESSAGES

    @hookimpl
    def products(self) -> list[Product]:
        return self.offered

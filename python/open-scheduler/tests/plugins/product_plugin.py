"""A product of a test plugin (M10 spec §2.1): the plugin `shelf` offers `shelf.desk`, a workspace of desks made from
its template; its wizard asks for rows (a list), an opening time, a first month and a size; `setup` makes a desk per
row. `Shelf(**changes)` replaces fields of the product, to declare it wrongly."""

import dataclasses
from collections.abc import Mapping
from typing import Any

from open_scheduler.plugins import (
    DefaultRoles,
    Product,
    ProductPage,
    ProductRole,
    Template,
    WizardOption,
    WizardQuestion,
    hookimpl,
)
from open_scheduler.schemas import ResourceIn, WorkspaceOut
from open_scheduler.service import SchedulerSession

TEMPLATE: dict[str, Any] = {
    "format": 1,
    "name": {"en": "Desks", "de": "Tische"},
    "parameters": [{"key": "seats", "label": {"en": "Seats", "de": "Plätze"}, "type": "number", "default": 2}],
    "workspace": {"name": "Desks"},
    "resource_types": [{"ref": "desk", "name": "Desk", "external_id": "shelf.desk_type"}],
    "resources": [
        {
            "ref": "a",
            "type": {"$ref": "desk"},
            "name": "Desk A",
            "external_id": "shelf.desk_a",
            "capacity": {"$param": "seats"},
        }
    ],
}

MESSAGES: dict[str, dict[str, str]] = {
    "en": {
        "shelf.name": "Desks",
        "shelf.description": "Book a desk",
        "shelf.q.rows": "Rows",
        "shelf.q.opens": "Opens at",
        "shelf.q.month": "First month",
        "shelf.q.size": "Size",
        "shelf.q.seats": "Seats",
        "shelf.size.small": "Small",
        "shelf.size.large": "Large",
        "shelf.role.keeper": "Keeper",
        "shelf.role.viewer": "Viewer",
        "shelf.page.home": "Desks",
        "shelf.notice.requested.title": "Desk request: {type}",
        "shelf.notice.requested.line.1": "Desk asked for by {actor}",
    },
    "de": {
        "shelf.name": "Tische",
        "shelf.description": "Einen Tisch buchen",
        "shelf.role.keeper": "Verwalter",
        "shelf.role.viewer": "Betrachter",
    },
}

SETUP_CALLS: list[dict[str, Any]] = []
"""The answers each `setup` call got, in order: tests empty it."""


def setup(session: SchedulerSession, workspace: WorkspaceOut, answers: Mapping[str, Any]) -> None:
    """A desk per row, of the template's desk type."""
    SETUP_CALLS.append(dict(answers))
    [desk] = [t for t in session.resource_types.list().items if t.external_id == "shelf.desk_type"]
    for row in answers.get("rows", []):
        session.resources.create(ResourceIn(resource_type_id=desk.id, name=f"Desk {row}"))
    assert workspace.product == "shelf.desk"


PRODUCT = Product(
    id="shelf.desk",
    name="shelf.name",
    description="shelf.description",
    template="shelf.desk",
    setup=setup,
    wizard=(
        WizardQuestion("rows", "list", "shelf.q.rows", default=["North"]),
        WizardQuestion("opens", "time", "shelf.q.opens", default="08:00"),
        WizardQuestion("start_month", "month", "shelf.q.month", default=1),
        WizardQuestion(
            "size",
            "choice",
            "shelf.q.size",
            default="small",
            options=(WizardOption("small", "shelf.size.small"), WizardOption("large", "shelf.size.large")),
        ),
        WizardQuestion("seats", "number", "shelf.q.seats", required=False),
    ),
    roles=(
        ProductRole("keeper", "shelf.role.keeper", preset="admin", organization_permissions=("workspace.view",)),
        ProductRole("viewer", "shelf.role.viewer", permissions=("workspace.view",)),
    ),
    default_roles=DefaultRoles(invited="viewer"),
    pages=(ProductPage("home", "shelf.page.home", "grid", {"kind": "generic", "view": "timeline"}),),
    home="home",
    notice_texts={"booking.requested": "shelf.notice.requested"},
)


class Shelf:
    """The plugin `shelf`: its template, its messages and one product, with `changes` applied to the product."""

    OPEN_SCHEDULER_NAME = "shelf"
    OPEN_SCHEDULER_REQUIRES = ">=0.1.0.dev0,<0.2"

    def __init__(self, **changes: Any) -> None:
        self.product = dataclasses.replace(PRODUCT, **changes)

    @hookimpl
    def templates(self) -> list[Template]:
        return [Template("shelf.desk", TEMPLATE)]

    @hookimpl
    def messages(self) -> dict[str, dict[str, str]]:
        return MESSAGES

    @hookimpl
    def products(self) -> list[Product]:
        return [self.product]

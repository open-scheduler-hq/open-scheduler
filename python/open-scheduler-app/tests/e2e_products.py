"""The e2e installation's products (M10 spec §2.1), loaded by `OPEN_SCHEDULER_PLUGINS=tests.e2e_products:plugin`
(js/e2e/playwright.app.config.ts): the test plugin's desks (`product_plugin.desk`), with a page for the workspace's
administrators only, and a board whose page is the plugin's own element (`e2e_products_ui.js`)."""

from collections.abc import Mapping
from pathlib import Path
from typing import Any

from open_scheduler.plugins import Product, ProductPage, Template, hookimpl
from open_scheduler.schemas import WorkspaceOut
from open_scheduler.service import SchedulerSession

from .product_plugin import MESSAGES, Shelf, desk

__all__ = ["plugin"]

BOARD: dict[str, Any] = {
    "format": 1,
    "name": {"en": "Board", "de": "Tafel"},
    "workspace": {"name": "Board"},
    "resource_types": [{"ref": "slot", "name": "Slot", "external_id": "shelf.slot_type"}],
    "resources": [{"ref": "a", "type": {"$ref": "slot"}, "name": "Slot A", "external_id": "shelf.slot_a"}],
}

TEXTS: dict[str, dict[str, str]] = {
    "en": {
        **MESSAGES["en"],
        "shelf.page.book": "Book a desk",
        "shelf.page.keep": "Keep the desks",
        "shelf.board.name": "Board",
        "shelf.board.description": "The plugin's own page",
        "shelf.page.board": "Board",
    },
    "de": MESSAGES["de"],
}


def _nothing(session: SchedulerSession, workspace: WorkspaceOut, answers: Mapping[str, Any]) -> None:
    """The board asks nothing: its template is all of it."""


def board() -> Product:
    return Product(
        id="shelf.board",
        name="shelf.board.name",
        description="shelf.board.description",
        template="shelf.board",
        setup=_nothing,
        pages=(ProductPage("home", "shelf.page.board", "grid", {"kind": "element", "tag": "shelf-board"}),),
        home="home",
    )


class E2eShelf(Shelf):
    def __init__(self) -> None:
        pages = (
            ProductPage("home", "shelf.page.home", "grid", {"kind": "generic", "view": "timeline"}),
            ProductPage("book", "shelf.page.book", "plus", {"kind": "generic", "view": "list"}),
            ProductPage(
                "keep", "shelf.page.keep", "gear", {"kind": "generic", "view": "calendar"}, ("workspace.admin",)
            ),
        )
        super().__init__(desk(pages=pages), board())

    @hookimpl
    def templates(self) -> list[Template]:
        return [*super().templates(), Template("shelf.board", BOARD)]

    @hookimpl
    def messages(self) -> dict[str, dict[str, str]]:
        return TEXTS

    @hookimpl
    def ui_module(self) -> Path:
        return Path(__file__).with_name("e2e_products_ui.js")


plugin = E2eShelf()

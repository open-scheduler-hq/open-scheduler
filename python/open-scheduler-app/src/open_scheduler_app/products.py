"""The organization's products (M10 spec §2.3): which products the installation offers, and the app's row of each the
organization added. The library activates a product; the app keeps only whether it's on.

The library can't know the app's own pages, so the app leaves out a product whose `builtin` page it doesn't ship,
with an error in the log at the start (§2.1)."""

import logging
import uuid
from datetime import datetime
from typing import Final

from sqlalchemy.orm import Session

from open_scheduler.plugins import Plugins, Product

from .state import AppState
from .storage import ProductRow

__all__ = ["BUILTIN_PAGES", "keep_row", "left_out", "log_left_out", "offered"]

BUILTIN_PAGES: Final[frozenset[str]] = frozenset(
    {
        *("leave.home", "leave.calendar", "leave.approvals", "leave.reports", "leave.settings"),
        *("equipment.home", "equipment.calendar", "equipment.bookings", "equipment.desk", "equipment.all"),
        *("equipment.catalogue", "equipment.qualifications", "equipment.reports", "equipment.settings"),
        *("planning.home", "planning.mine", "planning.projects", "planning.reports", "planning.settings"),
        *("gantt.home", "gantt.templates"),
    }
)
"""The pages the web app ships, as a product's `{"kind": "builtin", "page": …}` names them (M10 spec §5.3, §6.3,
§7.2)."""

_log: Final = logging.getLogger("open_scheduler_app")


def left_out(plugins: Plugins) -> dict[str, list[str]]:
    """The installed products naming builtin pages the app doesn't ship: those pages, by product id."""
    missing: dict[str, list[str]] = {}
    for product_id, product in plugins.products.items():
        pages = [
            str(page.delivery.get("page"))
            for page in product.pages
            if page.delivery.get("kind") == "builtin" and page.delivery.get("page") not in BUILTIN_PAGES
        ]
        if pages:
            missing[product_id] = pages
    return missing


def offered(state: AppState) -> dict[str, Product]:
    """The products the installation offers, in the plugins' order: their declarations that the app can show."""
    products = state.scheduler.plugins.products
    missing = left_out(state.scheduler.plugins)
    return {product_id: products[product_id] for product_id in products if product_id not in missing}


def log_left_out(state: AppState) -> None:
    """An error in the log for each product the app leaves out, at the start."""
    for product_id, pages in left_out(state.scheduler.plugins).items():
        plugin = state.scheduler.plugins.product_plugins[product_id]
        _log.error(
            "plugin %r: product %r names the app's pages %s, which this version doesn't ship: it isn't offered",
            plugin,
            product_id,
            ", ".join(repr(page) for page in pages),
        )


def keep_row(s: Session, organization_id: uuid.UUID, product_id: str, by: uuid.UUID, now: datetime) -> ProductRow:
    """The organization's row of the product: the one it has (kept as it is), else a new one, switched on."""
    found = s.get(ProductRow, (organization_id, product_id))
    if found is not None:
        return found
    row = ProductRow(
        organization_id=organization_id, product_id=product_id, enabled=True, created_at=now, created_by=by
    )
    s.add(row)
    s.flush()
    return row

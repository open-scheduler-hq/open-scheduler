"""The organization's products (M10 spec §2.3), for its members to see and its admins to add and switch.

- `GET /products`: every product the installation offers, and whether the organization added it.
- `GET /products/{id}/wizard`: the product's wizard, its defaults the organization's basics'.
- `POST /products/{id}`: add it: the library activates it as the caller, in one write, then the app keeps its row.
  When that row's write failed, a retry finds the product's workspace and writes only the row.
- `PATCH /products/{id}`: switch it off (its pages hide, its data stays) or on."""

import uuid
from collections.abc import Generator
from contextlib import contextmanager
from typing import Annotated

from fastapi import APIRouter, Query
from sqlalchemy import select

from open_scheduler.errors import ProductActive
from open_scheduler.plugins import Product
from open_scheduler.schemas import ProductPageOut, WizardQuestionOut
from open_scheduler.service import SchedulerSession

from .. import products
from ..errors import AppError
from ..giving import library_user
from ..state import AppState
from ..storage import ProductRow, reading, writing
from ..web.identify import Caller
from .deps import OrgAdmin, OrgMember, State, user_id
from .schemas import ProductAddIn, ProductPatchIn, ProductStateOut

__all__ = ["product_routes"]

product_routes = APIRouter(prefix="/v1/products", tags=["products"])


def _organization(caller: Caller) -> uuid.UUID:
    assert caller.organization_id is not None  # OrgMember
    return caller.organization_id


@contextmanager
def _library(state: AppState, caller: Caller) -> Generator[SchedulerSession]:
    with state.scheduler.session(str(_organization(caller)), library_user(caller)) as ss:
        yield ss


def _offered(state: AppState, product_id: str) -> Product:
    found = products.offered(state).get(product_id)
    if found is None:
        raise AppError(404, "product.not_found")
    return found


def _out(state: AppState, product: Product, row: ProductRow | None, workspace_id: uuid.UUID | None) -> ProductStateOut:
    plugin = state.scheduler.plugins.product_plugins[product.id]
    pages = [
        ProductPageOut(
            id=page.id,
            label=page.label,
            icon=page.icon,
            delivery=dict(page.delivery),
            permissions=list(page.permissions),
        )
        for page in product.pages
    ]
    return ProductStateOut(
        id=product.id,
        plugin=plugin,
        name=product.name,
        description=product.description,
        pages=pages,
        home=product.home,
        added=row is not None,
        enabled=row.enabled if row is not None else None,
        workspace_id=workspace_id,
    )


def _rows(state: AppState, organization: uuid.UUID) -> dict[str, ProductRow]:
    with reading(state.database) as s:
        rows = s.scalars(select(ProductRow).where(ProductRow.organization_id == organization))
        return {row.product_id: row for row in rows}


@product_routes.get("")
def list_products(state: State, caller: OrgMember) -> list[ProductStateOut]:
    """Every product the installation offers, by id, and the organization's: added, on, and its workspace."""
    rows = _rows(state, _organization(caller))
    with _library(state, caller) as ss:
        workspaces = ss.products.workspace_ids()
    return [
        _out(state, product, rows.get(product_id), workspaces.get(product_id))
        for product_id, product in products.offered(state).items()
    ]


@product_routes.get("/{product_id}/wizard")
def product_wizard(
    product_id: str,
    state: State,
    caller: OrgMember,
    country: Annotated[str | None, Query(max_length=2)] = None,
    time_zone: Annotated[str | None, Query(max_length=64)] = None,
) -> list[WizardQuestionOut]:
    """The product's wizard questions, their defaults those of the organization's `country` and `time_zone` where the
    product gives some. 404 `product.not_found` for a product the installation doesn't offer."""
    _offered(state, product_id)
    basics = {key: value for key, value in (("country", country), ("time_zone", time_zone)) if value is not None}
    with _library(state, caller) as ss:
        return ss.products.wizard(product_id, basics)


@product_routes.post("/{product_id}", status_code=201)
def add_product(product_id: str, body: ProductAddIn, state: State, caller: OrgAdmin) -> ProductStateOut:
    """Add the product with the wizard's answers: the library makes its workspace, roles and records. 404
    `product.not_found`; 409 `product.active` when the organization has it; the library's 422 at `answers.<key>`."""
    product = _offered(state, product_id)
    organization = _organization(caller)
    row = _rows(state, organization).get(product_id)
    with _library(state, caller) as ss:
        if row is not None and product_id in ss.products.workspace_ids():
            raise ProductActive(f"the organization has the product {product_id!r}")
        activated = ss.products.activate(product_id, body.answers, parameters=body.parameters)
    with writing(state.database) as s:
        kept = products.keep_row(s, organization, product_id, user_id(caller), state.clock.now())
    return _out(state, product, kept, activated.workspace.id)


@product_routes.patch("/{product_id}")
def patch_product(product_id: str, body: ProductPatchIn, state: State, caller: OrgAdmin) -> ProductStateOut:
    """Switch the product off (its pages hide from everyone, its data stays) or on. 404 `product.not_found`, or
    `product.not_added` before the organization added it."""
    product = _offered(state, product_id)
    organization = _organization(caller)
    with writing(state.database) as s:
        row = s.get(ProductRow, (organization, product_id))
        if row is None:
            raise AppError(404, "product.not_added")
        row.enabled = body.enabled
    with _library(state, caller) as ss:
        workspace = ss.products.workspace_ids().get(product_id)
    return _out(state, product, row, workspace)

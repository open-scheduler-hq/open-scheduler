"""Adding an item (M10 spec §6.2, §6.3): the resource of a category and its place in Equipment's tree, made together as
the caller, so that no item is left outside the tree; and its mark "qualification required"."""

import secrets
import uuid
from typing import Annotated, Any

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select

from open_scheduler.engine.fields import Issue
from open_scheduler.errors import ValidationFailed
from open_scheduler.schemas import Amount, NodeIn, ResourceIn, ResourcePatch
from open_scheduler.service import SchedulerSession
from open_scheduler.storage.models import Resource

from .categories import category_row, mark_item

__all__ = ["IdsGiven", "ItemIn", "add_item", "give_ids", "new_external_id"]


class ItemIn(BaseModel):
    """`parent_id`: a group of Equipment's tree it goes under (an item's node is 422 `value.invalid`, `not_a_group`);
    null: the top level. `capacity`: how many identical pieces, the category's default when left out. `external_id`:
    the item's key in imports, `eq-` and ten random hex digits when left out."""

    model_config = ConfigDict(extra="forbid")

    category_id: uuid.UUID
    name: Annotated[str, Field(min_length=1, max_length=200)]
    capacity: Amount | None = None
    fields: dict[str, Any] = Field(default_factory=dict[str, Any])
    description: Annotated[str, Field(max_length=10_000)] | None = None
    parent_id: uuid.UUID | None = None
    qualification_required: bool = False
    external_id: Annotated[str, Field(min_length=1, max_length=255)] | None = None


def new_external_id() -> str:
    return f"eq-{secrets.token_hex(5)}"


def add_item(session: SchedulerSession, workspace_id: uuid.UUID, body: ItemIn) -> uuid.UUID:
    """Make the item in the write that is running: the resource and its node as the caller, the mark as the plugin
    (it may put the category's `products.qualified` rule back, as the mark's own route does)."""
    session.nodes.hold([workspace_id])  # before the resource, whose unique values an import takes after the tree
    with session.read() as s:
        category = category_row(s, body.category_id)
    if body.parent_id is not None:
        parent = next((n for n in session.nodes.list(workspace_id) if n.id == body.parent_id), None)
        if parent is None:
            raise ValidationFailed([Issue("reference.not_found", ("parent_id",), {"id": str(body.parent_id)})])
        if parent.resource_id is not None:  # an item's node: items go under groups
            raise ValidationFailed([Issue("value.invalid", ("parent_id",), {"reason": "not_a_group"})])
    data = ResourceIn(
        resource_type_id=category.resource_type_id,
        name=body.name,
        fields=body.fields,
        description=body.description,
        external_id=body.external_id or new_external_id(),
    )
    if body.capacity is not None:  # left out: the category's default
        data = data.model_copy(update={"capacity": body.capacity})
    made = session.resources.create(data)
    session.nodes.create(workspace_id, NodeIn(resource_id=made.id, parent_id=body.parent_id))
    if body.qualification_required:
        with session.as_plugin():
            mark_item(session, made.id, True)
    return made.id


class IdsGiven(BaseModel):
    """How many items got an ID."""

    given: int


def give_ids(session: SchedulerSession, resource_type_id: uuid.UUID) -> IdsGiven:
    """Give each item of the category without an `external_id` one, as `POST /equipment/items` does, as the caller, in
    the write that is running; 404 `products.not_a_category`."""
    with session.read() as s:
        category = category_row(s, resource_type_id)
        bare = list(
            s.scalars(
                select(Resource.id)
                .where(Resource.resource_type_id == category.resource_type_id, Resource.external_id.is_(None))
                .order_by(Resource.id)
            )
        )
    for id in bare:
        session.resources.update(id, ResourcePatch(external_id=new_external_id()))
    return IdsGiven(given=len(bare))

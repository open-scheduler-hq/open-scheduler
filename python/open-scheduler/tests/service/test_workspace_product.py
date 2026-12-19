"""A workspace's product (M10 spec §2.2): only activation sets it, once per product and tenant; the external id
`product:<id>` is the product's, and a product's workspace is deleted only with its product."""

import uuid

import pytest

from open_scheduler.errors import InUse, ProductActive, ValidationFailed
from open_scheduler.schemas import RoleIn, WorkspaceIn, WorkspacePatch
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.service.workspaces import make_workspace

from .build import problems
from .conftest import ALICE


def made(s: SchedulerSession, product: str, name: str = "Desks") -> uuid.UUID:
    return make_workspace(s, WorkspaceIn(name=name, external_id=f"product:{product}"), product=product).id


def test_a_new_workspace_has_no_product(s: SchedulerSession) -> None:
    assert s.workspaces.create(WorkspaceIn(name="Team")).product is None


def test_the_product_is_kept_and_unique_per_tenant(s: SchedulerSession, scheduler: Scheduler) -> None:
    out = make_workspace(s, WorkspaceIn(name="Desks", external_id="product:shelf.desk"), product="shelf.desk")
    assert (out.product, out.external_id) == ("shelf.desk", "product:shelf.desk")
    assert s.workspaces.get(out.id).product == "shelf.desk"
    with pytest.raises(ProductActive) as twice:
        make_workspace(s, WorkspaceIn(name="Again"), product="shelf.desk")
    assert (twice.value.status, twice.value.code) == (409, "product.active")
    with scheduler.session("globex", ALICE) as other:
        assert made(other, "shelf.desk")  # another tenant's own


def test_neither_a_new_workspace_nor_a_patch_names_a_product() -> None:
    """A guard: the inputs have no `product` (M10 spec §2.2)."""
    for model in (WorkspaceIn, WorkspacePatch):
        with pytest.raises(ValueError, match="product"):
            model.model_validate({"name": "X", "product": "shelf.desk"})


@pytest.mark.parametrize("model", ["workspace", "role"])
def test_the_product_prefix_is_reserved(s: SchedulerSession, model: str) -> None:
    with pytest.raises(ValidationFailed) as refused:
        if model == "workspace":
            s.workspaces.create(WorkspaceIn(name="Desks", external_id="product:shelf.desk"))
        else:
            s.roles.create(RoleIn(name="Keeper", external_id="product:shelf.desk:keeper"))
    assert problems(refused.value) == [("value.invalid", ("external_id",), {"reason": "reserved"})]
    plain = s.workspaces.create(WorkspaceIn(name="Team"))
    with pytest.raises(ValidationFailed):
        s.workspaces.update(plain.id, WorkspacePatch(external_id="product:x.y"))


def test_a_products_workspace_keeps_its_external_id_and_isnt_deleted_alone(s: SchedulerSession) -> None:
    desks = made(s, "shelf.desk")
    with pytest.raises(InUse) as renamed:
        s.workspaces.update(desks, WorkspacePatch(external_id="mine"))
    assert renamed.value.code == "workspace.product"
    assert s.workspaces.update(desks, WorkspacePatch(name="Desks 2")).name == "Desks 2"
    with pytest.raises(InUse) as deleted:
        s.workspaces.delete(desks)
    assert deleted.value.code == "workspace.product"


def test_a_template_export_leaves_the_product_out(s: SchedulerSession) -> None:
    exported = s.templates.export(made(s, "shelf.desk"))
    assert "product" not in exported["workspace"]


def test_a_second_workspace_of_the_product_with_its_external_id_is_product_active(s: SchedulerSession) -> None:
    """What an activation that missed another's commit meets: 409 `product.active`, not the taken external id (which
    the template's loader would turn into a 422)."""
    made(s, "shelf.desk")
    with pytest.raises(ProductActive):
        made(s, "shelf.desk", "Again")

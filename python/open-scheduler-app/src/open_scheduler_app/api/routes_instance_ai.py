"""The instance admin's AI settings (M9 spec §2.4, §2.9, §2.10; part A plan, Task 6), like `/instance/smtp`: read by an
instance admin, written and tested by one recently confirmed. The app holds no AI table (decision 11): these call the
plugin's instance functions."""

import uuid
from typing import Annotated

from fastapi import APIRouter, Query
from sqlalchemy import select

from open_scheduler_ai.calls import models_of, try_settings
from open_scheduler_ai.providers import kinds
from open_scheduler_ai.settings import (
    InstanceChange,
    clear_instance,
    hint,
    instance_effective,
    instance_row,
    instance_view,
    update_instance,
)
from open_scheduler_ai.usage import usage_by_tenant

from ..ai import the_ai
from ..hooks import INSTANCE_TENANT
from ..state import AppState
from ..storage import OrganizationRow, reading
from .deps import InstanceAdmin, InstanceWrite, State, user_id
from .schemas import AiModelsOut, AiTestOut, InstanceAiIn, InstanceAiOut, InstanceAiUsageOut, InstanceAiUseOut

__all__ = ["instance_ai_routes"]

instance_ai_routes = APIRouter(prefix="/v1", tags=["instance"])


def _out(state: AppState) -> InstanceAiOut:
    scheduler = state.scheduler
    ai = the_ai(state)
    view = instance_view(scheduler, ai)
    row = instance_row(scheduler)
    key_set = view.key is not None or (row is not None and row.key_sealed is not None)
    return InstanceAiOut(
        provider=view.provider,  # pyright: ignore[reportArgumentType]
        model=view.model,
        base_url=view.base_url,
        key_set=key_set,
        key_hint=hint(view.key),
        allowed_base_urls=list(view.allowed_base_urls),
        features=sorted(view.features),  # pyright: ignore[reportArgumentType]
        share=view.share,
        share_choice=row.share if row is not None and row.share in ("all", "none") else None,  # pyright: ignore[reportArgumentType]
        ceiling=view.ceiling,
        throttle_booking=view.throttle["booking"],
        throttle_setup=view.throttle["setup"],
        fallback=view.fallback,
        private_networks=view.private_networks,
        from_environment=sorted(view.from_environment),
        providers=list(kinds()),
    )


@instance_ai_routes.get("/instance/ai")
def get_ai(state: State, caller: InstanceAdmin) -> InstanceAiOut:
    """The instance's AI settings as they apply; the key never."""
    return _out(state)


@instance_ai_routes.put("/instance/ai")
def put_ai(body: InstanceAiIn, state: State, caller: InstanceWrite) -> InstanceAiOut:
    """Save the instance's AI settings (422 for settings that can't work; the key sealed). The environment's values
    still win."""
    change = InstanceChange(
        provider=body.provider,
        model=body.model,
        base_url=body.base_url,
        key=body.key.get_secret_value() if body.key is not None else None,
        remove_key=body.remove_key,
        allowed_base_urls=tuple(body.allowed_base_urls),
        features=frozenset(body.features),
        share=body.share,
        keep_share="share" not in body.model_fields_set,
        ceiling=body.ceiling,
        throttle_booking=body.throttle_booking,
        throttle_setup=body.throttle_setup,
        fallback=body.fallback,
    )
    update_instance(state.scheduler, the_ai(state), change, by=str(user_id(caller)))
    return _out(state)


@instance_ai_routes.delete("/instance/ai", status_code=204)
def delete_ai(state: State, caller: InstanceWrite) -> None:
    """Forget the instance's saved AI settings and key; the environment's stay."""
    the_ai(state)
    clear_instance(state.scheduler, by=str(user_id(caller)))


@instance_ai_routes.post("/instance/ai/test")
def test_ai(state: State, caller: InstanceWrite) -> AiTestOut:
    """One small call with the instance's settings, counted as the instance's own and throttled like a setup: 409
    `ai.not_configured` without settings, the provider's problem with its message otherwise."""
    ai = the_ai(state)
    found = instance_effective(state.scheduler, ai)
    tried = try_settings(state.scheduler, ai, found, tenant_id=INSTANCE_TENANT, user_id=str(user_id(caller)))
    return AiTestOut(ok=tried.ok, model=tried.model, latency_ms=tried.latency_ms)


@instance_ai_routes.get("/instance/ai/models")
def ai_models(state: State, caller: InstanceAdmin) -> AiModelsOut:
    """The instance provider's models, at most 200; empty when it has none to list or can't list them."""
    ai = the_ai(state)
    return AiModelsOut(models=models_of(ai, instance_effective(state.scheduler, ai)))


def _organization_id(tenant: str) -> uuid.UUID | None:
    try:
        return uuid.UUID(tenant)
    except ValueError:
        return None


@instance_ai_routes.get("/instance/ai/usage")
def ai_usage(state: State, caller: InstanceAdmin, months: Annotated[int, Query(ge=1, le=24)] = 2) -> InstanceAiUsageOut:
    """Every organization's use, per month and feature: this month and the `months - 1` before."""
    the_ai(state)
    found = usage_by_tenant(state.scheduler, months)
    ids = {tenant: _organization_id(tenant) for tenant in found}
    with reading(state.database) as s:
        known = [value for value in ids.values() if value is not None]
        rows = s.execute(select(OrganizationRow.id, OrganizationRow.name).where(OrganizationRow.id.in_(known)))
        names: dict[uuid.UUID, str] = {row.id: row.name for row in rows}
    items: list[InstanceAiUseOut] = []
    for tenant, uses in found.items():
        organization = ids[tenant] if ids[tenant] in names else None  # the instance's own, or one since deleted: None
        name = names[organization] if organization is not None else None
        items += [
            InstanceAiUseOut(organization_id=organization, organization_name=name, **use.__dict__) for use in uses
        ]
    return InstanceAiUsageOut(items=items)

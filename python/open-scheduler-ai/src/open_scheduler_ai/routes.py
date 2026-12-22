"""The plugin's routes under `/v1/plugins/ai/` (M9 spec §2.9): the status for anyone signed in; the organization's
settings, the test call, the counts and the model list for its admins (`tenant.admin`)."""

from typing import Annotated, Final, Literal

from fastapi import Query
from pydantic import BaseModel, ConfigDict, Field, SecretStr

from open_scheduler.plugins import Public, Session, router

from .booking.routes import booking_routes
from .calls import models_of, try_settings
from .limits import WINDOW, check_throttle
from .mcp.routes import mcp_routes
from .models import SETTING_KEY
from .plugin import AiPlugin, ai_plugin
from .proposal_routes import proposal_routes
from .providers.base import ProviderSettings
from .settings import (
    OrganizationChange,
    check_url,
    effective,
    endpoint,
    open_key,
    organization_row,
    organization_view,
    trimmed_key,
    unprocessable,
    update_organization,
)
from .setup.routes import setup_routes
from .usage import tenant_usage

__all__ = ["Status", "signed_in"]

signed_in = router()
signed_in.include_router(setup_routes)
signed_in.include_router(booking_routes)
signed_in.include_router(proposal_routes)
signed_in.include_router(mcp_routes)
ADMIN: Final = "tenant.admin"
# Any installed provider (M9 spec §2.1: another package may add one); the settings check it against those installed.
Kind = Annotated[str, Field(min_length=1, max_length=32, pattern=r"^[a-z0-9_]+$")]
Mode = Literal["instance", "own", "off"]


class Status(BaseModel):
    """Which AI features work for the caller's organization; nothing about the key or the provider."""

    setup: bool
    booking: bool
    mcp: bool


class EffectiveOut(BaseModel):
    mode: Mode
    provider: Kind | None
    model: str | None


class InstanceOffer(BaseModel):
    """What the instance offers organizations."""

    shares: bool
    ceiling: int
    allowed_base_urls: list[str]
    features: list[str]


class OrganizationSettings(BaseModel):
    """The organization's settings; the key never, only whether one is set and, for a key of 20 characters or more,
    its last four."""

    mode: Mode | None
    provider: Kind | None
    model: str | None
    base_url: str | None
    key_set: bool
    key_hint: str | None
    setup_on: bool
    booking_on: bool
    private_types: bool
    mcp: bool
    ceiling: int | None
    effective: EffectiveOut
    instance: InstanceOffer


class OrganizationSettingsIn(BaseModel):
    """`mode` None follows the instance's sharing; `key` is write-only, left out to keep the stored one."""

    model_config = ConfigDict(extra="forbid")

    mode: Mode | None = None
    provider: Kind | None = None
    model: Annotated[str, Field(min_length=1, max_length=200)] | None = None
    base_url: Annotated[str, Field(max_length=500)] | None = None
    key: Annotated[SecretStr, Field(min_length=1, max_length=500)] | None = None
    remove_key: bool = False
    setup_on: bool = True
    booking_on: bool = True
    private_types: bool = False
    mcp: bool = False
    ceiling: Annotated[int, Field(ge=1)] | None = None


class TestIn(BaseModel):
    """Settings to try before saving them; left out, the stored ones. A key left out is the stored one when the
    provider is the stored one."""

    model_config = ConfigDict(extra="forbid")

    provider: Kind | None = None
    model: Annotated[str, Field(min_length=1, max_length=200)] | None = None
    base_url: Annotated[str, Field(max_length=500)] | None = None
    key: Annotated[SecretStr, Field(min_length=1, max_length=500)] | None = None


class TestOut(BaseModel):
    ok: bool
    model: str
    latency_ms: int


class MonthUseOut(BaseModel):
    month: str
    feature: str
    requests: int
    input_tokens: int
    output_tokens: int
    errors: int


class UsageOut(BaseModel):
    months: list[MonthUseOut]


class ModelsOut(BaseModel):
    models: list[str]


@signed_in.get("/status")
def status(session: Session, scheduler: Public) -> Status:
    """For anyone signed in: the app shows an AI control only when its feature works."""
    found = effective(scheduler, ai_plugin(scheduler.plugins), session.tenant_id)
    return Status(
        setup=found.provider is not None and "setup" in found.features,
        booking=found.provider is not None and "booking" in found.features,
        mcp=found.mcp,
    )


@signed_in.get("/settings")
def get_settings(session: Session, scheduler: Public) -> OrganizationSettings:
    session.authorize(ADMIN)
    view = organization_view(scheduler, ai_plugin(scheduler.plugins), session.tenant_id)
    return OrganizationSettings(
        mode=view.mode,
        provider=view.provider,  # type: ignore[arg-type]  # stored only after `_check_kind`
        model=view.model,
        base_url=view.base_url,
        key_set=view.key_set,
        key_hint=view.key_hint,
        setup_on=view.setup_on,
        booking_on=view.booking_on,
        private_types=view.private_types,
        mcp=view.mcp,
        ceiling=view.ceiling,
        effective=EffectiveOut(
            mode=view.effective_mode,
            provider=view.effective_provider,  # type: ignore[arg-type]
            model=view.effective_model,
        ),
        instance=InstanceOffer(
            shares=view.instance_shares,
            ceiling=view.instance_ceiling,
            allowed_base_urls=list(view.allowed_base_urls),
            features=sorted(view.features),
        ),
    )


@signed_in.put("/settings")
def put_settings(body: OrganizationSettingsIn, session: Session, scheduler: Public) -> OrganizationSettings:
    session.authorize(ADMIN)
    change = OrganizationChange(
        mode=body.mode,
        provider=body.provider,
        model=body.model,
        base_url=body.base_url,
        key=body.key.get_secret_value() if body.key is not None else None,
        remove_key=body.remove_key,
        setup_on=body.setup_on,
        booking_on=body.booking_on,
        private_types=body.private_types,
        mcp=body.mcp,
        ceiling=body.ceiling,
    )
    update_organization(scheduler, ai_plugin(scheduler.plugins), session.tenant_id, change, by=session.user.id)
    return get_settings(session, scheduler)


def _tried(ai: AiPlugin, session: Session, scheduler: Public, body: TestIn | None) -> ProviderSettings | None:
    """The settings `body` names, the stored key filling a key left out; None for the effective ones."""
    if body is None or body.provider is None:
        return None
    if body.model is None:
        raise unprocessable("the test needs a model")
    row = organization_row(scheduler, session.tenant_id)
    allowed = organization_view(scheduler, ai, session.tenant_id).allowed_base_urls
    compatible = body.provider == "openai_compatible"
    base_url = check_url(body.base_url, allowed) if compatible else None
    if compatible and base_url is None:
        raise unprocessable("an OpenAI-compatible provider needs a base URL from the instance's list")
    key = trimmed_key(body.key.get_secret_value() if body.key is not None else None)
    # The stored key fills in for its own endpoint only.
    if key is None and row is not None and endpoint(row.provider, row.base_url) == endpoint(body.provider, base_url):
        key = open_key(scheduler, row.key_sealed, where=SETTING_KEY, row_id=row.id)
    if key is None and body.provider in ("anthropic", "openai"):  # else they'd get an empty key
        raise unprocessable("the test needs the key", code="ai.key_missing")
    return ProviderSettings(kind=body.provider, model=body.model, base_url=base_url, key=key)


@signed_in.post("/settings/test")
def test_settings(session: Session, scheduler: Public, body: TestIn | None = None) -> TestOut:
    """One small call, counted and throttled as a setup; the problem carries the provider's message for the admin."""
    session.authorize(ADMIN)
    ai = ai_plugin(scheduler.plugins)
    found = effective(scheduler, ai, session.tenant_id)
    given = _tried(ai, session, scheduler, body)
    tried = try_settings(
        scheduler,
        ai,
        found,
        tenant_id=session.tenant_id,
        user_id=session.user.id,
        settings=given,
        # On the instance's key the provider's message is about the instance's account, which this admin, maybe a
        # stranger on an instance that shares, doesn't own.
        show_message=given is not None or found.mode != "instance",
    )
    return TestOut(ok=tried.ok, model=tried.model, latency_ms=tried.latency_ms)


@signed_in.get("/usage")
def get_usage(session: Session, scheduler: Public, months: Annotated[int, Query(ge=1, le=24)] = 2) -> UsageOut:
    session.authorize(ADMIN)
    found = tenant_usage(scheduler, session.tenant_id, months)
    return UsageOut(months=[MonthUseOut(**use.__dict__) for use in found])


@signed_in.get("/models")
def get_models(session: Session, scheduler: Public) -> ModelsOut:
    """The organization's own provider's models, at most 200; empty when it has none to list or can't list them. On
    the instance's key, the model it uses alone: the instance's account isn't the organization's to list. Throttled
    as the test call: 429 `ai.throttled`."""
    session.authorize(ADMIN)
    ai = ai_plugin(scheduler.plugins)
    found = effective(scheduler, ai, session.tenant_id)
    check_throttle(scheduler, session.tenant_id, session.user.id, "models", found.throttle["test"], WINDOW)
    if not found.own_key:
        return ModelsOut(models=[found.provider.model] if found.provider is not None else [])
    return ModelsOut(models=models_of(ai, found))

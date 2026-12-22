"""Where the settings come from (M9 spec §2.4): the environment, then the instance's row, field by field, then the
organization's choice. `effective` answers what a request of an organization uses; the rest reads and writes the two
levels for their admins. A key is write-only: no read returns it, only whether one is set and, for a key of 20
characters or more, its last four (spec §1.4 item 2)."""

import dataclasses
import logging
import uuid
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import UTC
from typing import Final, Literal, cast

from sqlalchemy import insert, select, update
from sqlalchemy.exc import IntegrityError

from open_scheduler.errors import Unprocessable
from open_scheduler.plugins import EncryptedColumn
from open_scheduler.secrets import SecretError
from open_scheduler.service import Scheduler

from .environment import FEATURES, check_base_url
from .models import INSTANCE_ID, INSTANCE_KEY, SETTING_KEY, AiInstance, AiSetting
from .plugin import AiPlugin
from .providers import kinds
from .providers.base import ProviderSettings

__all__ = [
    "DEFAULT_CEILING",
    "DEFAULT_THROTTLE",
    "HINT_FROM",
    "Effective",
    "InstanceChange",
    "InstanceView",
    "OrganizationChange",
    "OrganizationView",
    "check_url",
    "clear_instance",
    "effective",
    "hint",
    "instance_view",
    "keep_share",
    "open_key",
    "organization_row",
    "organization_view",
    "trimmed_key",
    "unprocessable",
    "update_instance",
    "update_organization",
]

_log = logging.getLogger(__name__)

DEFAULT_CEILING: Final = 2_000_000
"""Tokens an organization may use a day, unless the instance's admin says otherwise (spec §2.6)."""
DEFAULT_THROTTLE: Final = {"booking": 20, "setup": 5, "test": 5}
"""Requests a person may make of a feature in ten minutes (spec §2.6); the test call counts as setup does."""
HINT_FROM: Final = 20
Mode = Literal["instance", "own", "off"]
Share = Literal["all", "none"]


def hint(key: str | None) -> str | None:
    """The last four characters of a key of 20 or more; None for a shorter one, which they'd give away."""
    return key[-4:] if key is not None and len(key) >= HINT_FROM else None


# --- reading ----------------------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class InstanceView:
    """The instance's settings as they apply: each field from the environment, else the instance's row, else the
    default. `from_environment` names the fields the environment set, which the screen shows read-only."""

    provider: str | None
    model: str | None
    base_url: str | None
    key: str | None = field(repr=False)
    allowed_base_urls: tuple[str, ...]
    features: frozenset[str]
    share: Share
    ceiling: int
    throttle: dict[str, int]
    fallback: bool
    private_networks: bool
    from_environment: frozenset[str]

    @property
    def provider_settings(self) -> ProviderSettings | None:
        return _provider(self.provider, self.model, self.base_url, self.key, self.fallback)


@dataclass(frozen=True)
class Effective:
    """What an organization's requests use: `provider` None when AI is off for it. `ceiling`: its tokens a day on that
    provider: on the instance's key the instance's ceiling, or the organization's when lower; on its own key only its
    own, None without one (CLAUDE.md §5: the use of one's own key is never metered). `own_ceiling`: the
    organization's own, for a test of a key it hasn't saved yet."""

    provider: ProviderSettings | None
    mode: Mode
    features: frozenset[str]
    mcp: bool
    ceiling: int | None
    throttle: dict[str, int]
    private_types: bool
    private_networks: bool
    own_ceiling: int | None = None

    @property
    def own_key(self) -> bool:
        """Whether the provider is the organization's own: its use is the organization's, never the instance's."""
        return self.mode == "own"


# Providers whose address is their own: a base URL beside them is never used, so a key saved for them can't be sent
# elsewhere by adding one.
FIXED_ADDRESS: Final = frozenset({"anthropic", "openai"})


def endpoint(kind: str | None, base_url: str | None) -> tuple[str | None, str | None]:
    """Where a key goes: the provider, and its base URL where it has one. A stored key goes only to the endpoint it
    was saved for."""
    return kind, None if kind is None or kind in FIXED_ADDRESS else base_url


def _provider(
    kind: str | None, model: str | None, base_url: str | None, key: str | None, fallback: bool
) -> ProviderSettings | None:
    """Settings that can make a call, or None: a kind and a model; a key, except for a compatible endpoint; its base
    URL for a compatible endpoint."""
    if kind is None or not model:
        return None
    base_url = endpoint(kind, base_url)[1]
    if kind == "openai_compatible":
        if not base_url:
            return None
    elif not key:
        return None
    return ProviderSettings(kind=kind, model=model, base_url=base_url, key=key, fallback=fallback)


def open_key(scheduler: Scheduler, sealed: str | None, *, where: EncryptedColumn, row_id: uuid.UUID) -> str | None:
    """The stored key; None, logged, when there's none, the host has no secret key, or it doesn't open (a key the
    host no longer has): AI is then off, not broken."""
    if sealed is None:
        return None
    if scheduler.secrets is None:
        _log.warning("a stored AI key can't be opened: the host has no secret key")
        return None
    try:
        return scheduler.secrets.open(sealed, where=where, row_id=row_id).decode()
    except (SecretError, UnicodeDecodeError):
        _log.warning("a stored AI key (%s.%s) doesn't open with the host's secret key", where.table, where.column)
        return None


def instance_row(scheduler: Scheduler) -> AiInstance | None:
    with scheduler.system_read() as s:
        row = s.get(AiInstance, INSTANCE_ID)
        if row is not None:
            s.expunge(row)
        return row


def instance_view(scheduler: Scheduler, ai: AiPlugin) -> InstanceView:
    env = ai.environment
    row = instance_row(scheduler)
    given: set[str] = set()

    def pick(name: str, from_env: str | None, from_row: str | None) -> str | None:
        if from_env is not None:
            given.add(name)
            return from_env
        return from_row

    features = frozenset(FEATURES)
    if env.features is not None:
        given.add("features")
        features = env.features
    elif row is not None and row.features is not None:
        features = frozenset(item for item in row.features if item in FEATURES)
    allowed: tuple[str, ...] = tuple(row.allowed_base_urls or ()) if row is not None else ()
    if env.allowed_base_urls:
        given.add("allowed_base_urls")
        allowed = env.allowed_base_urls
    share = pick("share", env.share, row.share if row else None) or ai.share_default()
    throttle = dict(DEFAULT_THROTTLE)
    if row is not None and row.throttle_booking:
        throttle["booking"] = row.throttle_booking
    if row is not None and row.throttle_setup:
        throttle["setup"] = throttle["test"] = row.throttle_setup
    if env.private_networks:
        given.add("private_networks")
    key = env.api_key
    if key is not None:
        # The environment's key goes to the environment's endpoint alone: the row's provider and base URL don't count.
        given.update(("key", "provider", "base_url"))
        provider, base_url = env.provider, env.base_url
    else:
        provider = pick("provider", env.provider, row.provider if row else None)
        base_url = pick("base_url", env.base_url, row.base_url if row else None)
        if row is not None and endpoint(row.provider, row.base_url) == endpoint(provider, base_url):
            key = open_key(scheduler, row.key_sealed, where=INSTANCE_KEY, row_id=INSTANCE_ID)
    return InstanceView(
        provider=provider,
        model=pick("model", env.model, row.model if row else None),
        base_url=base_url,
        key=key,
        allowed_base_urls=allowed,
        features=features,
        share=cast(Share, share),
        ceiling=row.ceiling if row is not None and row.ceiling else DEFAULT_CEILING,
        throttle=throttle,
        fallback=bool(row and row.fallback),
        private_networks=env.private_networks,
        from_environment=frozenset(given),
    )


def organization_row(scheduler: Scheduler, tenant_id: str) -> AiSetting | None:
    with scheduler.db.session(tenant_id) as s:
        row = s.scalars(select(AiSetting)).first()
        if row is not None:
            s.expunge(row)
        return row


def _mode(row: AiSetting | None, instance: InstanceView) -> Mode:
    chosen = row.mode if row is not None and row.mode in ("instance", "own", "off") else None
    return chosen if chosen is not None else ("instance" if instance.share == "all" else "off")


def effective(scheduler: Scheduler, ai: AiPlugin, tenant_id: str) -> Effective:
    instance = instance_view(scheduler, ai)
    row = organization_row(scheduler, tenant_id)
    mode = _mode(row, instance)
    provider: ProviderSettings | None = None
    if mode == "instance" and instance.share == "all":
        provider = instance.provider_settings
    elif mode == "own" and row is not None:
        allowed = row.provider != "openai_compatible" or row.base_url in instance.allowed_base_urls
        if allowed:
            key = open_key(scheduler, row.key_sealed, where=SETTING_KEY, row_id=row.id)
            provider = _provider(row.provider, row.model, row.base_url, key, instance.fallback)
    features = set(instance.features) - {"mcp"}
    if row is not None and not row.setup_on:
        features.discard("setup")
    if row is not None and not row.booking_on:
        features.discard("booking")
    own_ceiling = row.ceiling if row is not None and row.ceiling else None
    ceiling = own_ceiling if mode == "own" else min(instance.ceiling, own_ceiling or instance.ceiling)
    return Effective(
        provider=provider,
        mode=mode,
        features=frozenset(features),
        mcp=bool(row and row.mcp) and "mcp" in instance.features,
        ceiling=ceiling,
        throttle=instance.throttle,
        private_types=bool(row and row.private_types),
        private_networks=instance.private_networks,
        own_ceiling=own_ceiling,
    )


def instance_effective(scheduler: Scheduler, ai: AiPlugin) -> Effective:
    """What the instance's own calls use (its admin's test, its model list): its settings, whatever it shares."""
    instance = instance_view(scheduler, ai)
    return Effective(
        provider=instance.provider_settings,
        mode="instance",
        features=instance.features - {"mcp"},
        mcp=False,
        ceiling=instance.ceiling,
        throttle=instance.throttle,
        private_types=False,
        private_networks=instance.private_networks,
    )


# --- the organization's level -----------------------------------------------------------------------------------------


@dataclass(frozen=True)
class OrganizationView:
    mode: Mode | None
    provider: str | None
    model: str | None
    base_url: str | None
    key_set: bool
    key_hint: str | None
    setup_on: bool
    booking_on: bool
    private_types: bool
    mcp: bool
    ceiling: int | None
    effective_provider: str | None
    effective_model: str | None
    effective_mode: Mode
    instance_shares: bool
    instance_ceiling: int
    allowed_base_urls: tuple[str, ...]
    features: frozenset[str]


def organization_view(scheduler: Scheduler, ai: AiPlugin, tenant_id: str) -> OrganizationView:
    instance = instance_view(scheduler, ai)
    row = organization_row(scheduler, tenant_id)
    found = effective(scheduler, ai, tenant_id)
    key = open_key(scheduler, row.key_sealed, where=SETTING_KEY, row_id=row.id) if row is not None else None
    return OrganizationView(
        mode=cast(Mode | None, row.mode) if row is not None else None,
        provider=row.provider if row is not None else None,
        model=row.model if row is not None else None,
        base_url=row.base_url if row is not None else None,
        key_set=row is not None and row.key_sealed is not None,
        key_hint=hint(key),
        setup_on=row.setup_on if row is not None else True,
        booking_on=row.booking_on if row is not None else True,
        private_types=row.private_types if row is not None else False,
        mcp=row.mcp if row is not None else False,
        ceiling=row.ceiling if row is not None else None,
        effective_provider=found.provider.kind if found.provider else None,
        effective_model=found.provider.model if found.provider else None,
        effective_mode=found.mode,
        instance_shares=instance.share == "all",
        instance_ceiling=instance.ceiling,
        allowed_base_urls=instance.allowed_base_urls,
        features=instance.features,
    )


@dataclass(frozen=True)
class OrganizationChange:
    """A PUT of the organization's settings; `key` None keeps the stored one (while the provider stays), and
    `remove_key` drops it."""

    mode: Mode | None = None
    provider: str | None = None
    model: str | None = None
    base_url: str | None = None
    key: str | None = field(default=None, repr=False)
    remove_key: bool = False
    setup_on: bool = True
    booking_on: bool = True
    private_types: bool = False
    mcp: bool = False
    ceiling: int | None = None


def unprocessable(detail: str, code: str = "ai.invalid", **params: object) -> Unprocessable:
    return Unprocessable(detail, code=code, params=params)


def trimmed_key(key: str | None) -> str | None:
    """A key as typed, without the spaces and line breaks a paste brings along, which the provider would refuse; 422
    `ai.key_missing` for one that is nothing else."""
    if key is None:
        return None
    if not key.strip():
        raise unprocessable("the key is empty", code="ai.key_missing")
    return key.strip()


def _check_kind(provider: str | None) -> None:
    """The installed providers: the built-in three and any another package adds (M9 spec §2.1)."""
    installed = kinds()
    if provider is not None and provider not in installed:
        raise unprocessable(f"the provider is one of {', '.join(installed)}", provider=provider)


def check_url(base_url: str | None, allowed: Iterable[str] | None) -> str | None:
    if base_url is None:
        return None
    try:
        url = check_base_url(base_url)
    except ValueError as error:
        raise unprocessable(str(error)) from None
    if allowed is not None and url not in tuple(allowed):
        raise unprocessable("the base URL isn't one the instance allows", code="ai.base_url_not_allowed")
    return url


def update_organization(
    scheduler: Scheduler, ai: AiPlugin, tenant_id: str, change: OrganizationChange, *, by: str
) -> None:
    """Stores the organization's settings; 422 for settings that can't work, `ai.no_secret_key` for a key the host
    can't seal, `ai.base_url_not_allowed` for a compatible URL off the instance's list."""
    change = dataclasses.replace(change, key=trimmed_key(change.key))
    instance = instance_view(scheduler, ai)
    _check_kind(change.provider)
    compatible = change.provider == "openai_compatible"
    base_url = check_url(change.base_url, instance.allowed_base_urls) if compatible else None
    if change.key is not None and scheduler.secrets is None:
        raise unprocessable("the host has no secret key to seal the key with", code="ai.no_secret_key")
    if change.ceiling is not None and change.ceiling < 1:
        raise unprocessable("the ceiling is a number of tokens of at least 1")
    for attempt in (1, 2):
        try:
            _store_organization(scheduler, tenant_id, change, base_url, by=by)
            return
        except IntegrityError:  # another request made the organization's first row meanwhile: update that one
            if attempt == 2:
                raise


def _store_organization(
    scheduler: Scheduler, tenant_id: str, change: OrganizationChange, base_url: str | None, *, by: str
) -> None:
    compatible = change.provider == "openai_compatible"
    with scheduler.db.session(tenant_id) as s:
        scheduler.db.begin_write(s)
        row = s.scalars(select(AiSetting)).first()
        if row is None:
            row = AiSetting(id=uuid.uuid4(), tenant_id=tenant_id)
            s.add(row)
        same_endpoint = endpoint(row.provider, row.base_url) == endpoint(change.provider, base_url)
        kept_key = row.key_sealed if same_endpoint and not change.remove_key else None
        if change.mode == "own":
            if change.provider is None or not change.model:
                raise unprocessable("your own key needs a provider and a model")
            if compatible and base_url is None:
                raise unprocessable("an OpenAI-compatible provider needs a base URL from the instance's list")
            if not compatible and change.key is None and kept_key is None:
                raise unprocessable("your own key needs the key", code="ai.key_missing")
        row.mode = change.mode
        row.provider = change.provider
        row.model = change.model or None
        row.base_url = base_url
        if change.key is not None:
            assert scheduler.secrets is not None
            row.key_sealed = scheduler.secrets.seal(change.key.encode(), where=SETTING_KEY, row_id=row.id)
        else:
            row.key_sealed = kept_key
        row.setup_on = change.setup_on
        row.booking_on = change.booking_on
        row.private_types = change.private_types
        row.mcp = change.mcp
        row.ceiling = change.ceiling
        row.updated_by = by
        s.commit()


# --- the instance's level (the app's instance admin) ------------------------------------------------------------------


@dataclass(frozen=True)
class InstanceChange:
    """A PUT of the instance's settings; `key` None keeps the stored one (while the provider stays). `share` None
    gives the choice up for the host's default; `keep_share` keeps the stored one, for a PUT that left it out."""

    provider: str | None = None
    model: str | None = None
    base_url: str | None = None
    key: str | None = field(default=None, repr=False)
    remove_key: bool = False
    allowed_base_urls: tuple[str, ...] = ()
    features: frozenset[str] = frozenset(FEATURES)
    share: Share | None = None
    keep_share: bool = False
    ceiling: int | None = None
    throttle_booking: int | None = None
    throttle_setup: int | None = None
    fallback: bool = False


def update_instance(scheduler: Scheduler, ai: AiPlugin, change: InstanceChange, *, by: str) -> None:
    """Stores the instance's settings. What the environment sets still wins when read (`instance_view`), and is kept
    as stored here: a screen leaves those fields out, which must not clear them."""
    change = dataclasses.replace(change, key=trimmed_key(change.key))
    _check_kind(change.provider)
    base_url = check_url(change.base_url, None)
    allowed = tuple(check_url(url, None) or url for url in change.allowed_base_urls)
    unknown = sorted(change.features - set(FEATURES))
    if unknown:
        raise unprocessable(f"{', '.join(unknown)} isn't a feature")
    limits = (
        ("ceiling", change.ceiling),
        ("throttle_booking", change.throttle_booking),
        ("throttle_setup", change.throttle_setup),
    )
    for name, value in limits:
        if value is not None and value < 1:
            raise unprocessable(f"{name} is at least 1")
    if change.key is not None and scheduler.secrets is None:
        raise unprocessable("the host has no secret key to seal the key with", code="ai.no_secret_key")
    kept = instance_view(scheduler, ai).from_environment & _KEPT_COLUMNS.keys()
    if change.keep_share:
        kept |= {"share"}
    for attempt in (1, 2):
        try:
            _store_instance(scheduler, change, base_url, allowed, kept, by=by)
            return
        except IntegrityError:  # the row was missing and another request made it meanwhile: update that one
            if attempt == 2:
                raise


# The fields the environment may set, and their columns: a save keeps what is stored in them while it does (`share`
# also when the save left it out).
_KEPT_COLUMNS: Final = {
    "provider": "provider",
    "model": "model",
    "base_url": "base_url",
    "key": "key_sealed",
    "allowed_base_urls": "allowed_base_urls",
    "features": "features",
    "share": "share",
}


def _store_instance(
    scheduler: Scheduler,
    change: InstanceChange,
    base_url: str | None,
    allowed: tuple[str, ...],
    kept: frozenset[str],
    *,
    by: str,
) -> None:
    now = scheduler.clock().astimezone(UTC)
    with scheduler.db.system_write() as connection:
        current = connection.execute(select(AiInstance).where(AiInstance.id == INSTANCE_ID)).mappings().first()

        def stored(column: str) -> object:
            return current[column] if current is not None else None

        provider = stored("provider") if "provider" in kept else change.provider
        base_url = cast("str | None", stored("base_url")) if "base_url" in kept else base_url
        same_endpoint = current is not None and endpoint(
            cast("str | None", current["provider"]), cast("str | None", current["base_url"])
        ) == endpoint(cast("str | None", provider), base_url)
        sealed = stored("key_sealed") if same_endpoint else None
        if change.remove_key:
            sealed = None
        if change.key is not None:
            assert scheduler.secrets is not None
            sealed = scheduler.secrets.seal(change.key.encode(), where=INSTANCE_KEY, row_id=INSTANCE_ID)
        values: dict[str, object] = {
            "provider": provider,
            "model": change.model or None,
            "base_url": base_url,
            "key_sealed": sealed,
            "allowed_base_urls": list(allowed),
            "features": sorted(change.features),
            "share": change.share,
            "ceiling": change.ceiling,
            "throttle_booking": change.throttle_booking,
            "throttle_setup": change.throttle_setup,
            "fallback": change.fallback,
            "updated_at": now,
            "updated_by": by,
        }
        for name in kept - {"provider", "base_url"}:
            values[_KEPT_COLUMNS[name]] = stored(_KEPT_COLUMNS[name])
        if current is None:
            connection.execute(insert(AiInstance).values(id=INSTANCE_ID, **values))
        else:
            connection.execute(update(AiInstance).where(AiInstance.id == INSTANCE_ID).values(**values))


def clear_instance(scheduler: Scheduler, *, by: str) -> None:
    """Forgets the instance's own settings and key (the environment's stay)."""
    now = scheduler.clock().astimezone(UTC)
    cleared = {name: None for name in _CLEARED} | {"fallback": False, "updated_at": now, "updated_by": by}
    for attempt in (1, 2):
        try:
            with scheduler.db.system_write() as connection:
                done = connection.execute(update(AiInstance).where(AiInstance.id == INSTANCE_ID).values(**cleared))
                if done.rowcount == 0:
                    connection.execute(insert(AiInstance).values(id=INSTANCE_ID, **cleared))
            return
        except IntegrityError:
            if attempt == 2:
                raise


def keep_share(scheduler: Scheduler, ai: AiPlugin, share: Share, *, by: str) -> None:
    """Saves `share` as the instance's choice when nothing chose one yet (neither a save nor the environment), so a
    later change of the host's default leaves it. The app calls it with `none` when organization creation closes
    again: organizations strangers opened meanwhile must not get the instance's key."""
    if ai.environment.share is not None:
        return
    now = scheduler.clock().astimezone(UTC)
    for attempt in (1, 2):
        try:
            with scheduler.db.system_write() as connection:
                current = connection.execute(select(AiInstance.share).where(AiInstance.id == INSTANCE_ID)).first()
                if current is None:
                    connection.execute(
                        insert(AiInstance).values(id=INSTANCE_ID, share=share, updated_at=now, updated_by=by)
                    )
                elif current.share is None:
                    connection.execute(
                        update(AiInstance)
                        .where(AiInstance.id == INSTANCE_ID)
                        .values(share=share, updated_at=now, updated_by=by)
                    )
            return
        except IntegrityError:  # the row was missing and another request made it meanwhile: look again
            if attempt == 2:
                raise


_CLEARED: Final = (
    "provider",
    "model",
    "base_url",
    "key_sealed",
    "allowed_base_urls",
    "features",
    "share",
    "ceiling",
    "throttle_booking",
    "throttle_setup",
)

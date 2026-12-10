"""Providers (M9 spec §2.2): `build_provider` makes one from its settings, through the entry point group
`open_scheduler_ai.providers` (ours: `anthropic`, `openai`, `openai_compatible`; other packages may add kinds). A
factory takes the settings and the keyword arguments `allow_private`, `environ` and `network`."""

from collections.abc import Callable, Mapping, Sequence
from importlib.metadata import entry_points
from typing import Any, Protocol

from .base import CODES, Answer, Completion, Message, Provider, ProviderError, ProviderSettings, Usage
from .transport import Network

__all__ = [
    "CODES",
    "Answer",
    "Completion",
    "Message",
    "ModelLister",
    "Network",
    "Provider",
    "ProviderError",
    "ProviderSettings",
    "Usage",
    "build_provider",
    "kinds",
    "list_models",
]

GROUP = "open_scheduler_ai.providers"


class ModelLister(Protocol):
    def list_models(self) -> list[str]: ...


def _factories() -> dict[str, Callable[..., Any]]:
    found: dict[str, Callable[..., Any]] = {}
    for point in entry_points(group=GROUP):
        found.setdefault(point.name, point.load)  # loaded only when used: an SDK that isn't installed stays unimported
    return found


def kinds() -> tuple[str, ...]:
    return tuple(sorted(_factories()))


def build_provider(
    settings: ProviderSettings,
    *,
    allow_private: bool,
    environ: Mapping[str, str],
    network: Network | None = None,
) -> Provider:
    """The provider of `settings.kind`; `ProviderError` `ai.provider_missing` when no installed package offers it, or
    its SDK isn't installed."""
    load = _factories().get(settings.kind)
    if load is None:
        raise ProviderError("ai.provider_missing", f"no installed package offers the provider {settings.kind!r}")
    try:
        factory = load()
    except ImportError:
        # The built-in providers import their SDK when made, naming their extra; this is another package's provider.
        detail = f"the package that offers the provider {settings.kind!r} doesn't load"
        raise ProviderError("ai.provider_missing", detail) from None
    provider: Provider = factory(settings, allow_private=allow_private, environ=environ, network=network)
    return provider


def list_models(
    settings: ProviderSettings,
    *,
    allow_private: bool,
    environ: Mapping[str, str],
    network: Network | None = None,
) -> list[str]:
    """The models the provider lists for the key; empty where it can't list them."""
    provider = build_provider(settings, allow_private=allow_private, environ=environ, network=network)
    lister: Callable[[], Sequence[str]] | None = getattr(provider, "list_models", None)
    return list(lister()) if lister is not None else []

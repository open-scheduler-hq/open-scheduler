"""The identity adapter (M6 spec §2): hooks that answer from a bearer JWT, and what they're built from.

`JwtSettings`, `RoleMap` and `KnownUsers` import without PyJWT, so a host can build and check settings, map groups to
permissions and remember users in its own hooks, without the `jwt` extra. What checks
tokens (the key sources, the token checks, and the hooks to come) needs it: those names import lazily and raise an
`ImportError` that names the extra. The library's core never imports this package."""

from importlib import import_module
from typing import TYPE_CHECKING, Any

from .roles import EVERYONE, RoleMap
from .settings import JwtSettings
from .users import KnownUsers

if TYPE_CHECKING:
    from .keys import (
        DiscoveredKeys,
        JwksKeys,
        KeyCandidate,
        KeyRing,
        KeysUnavailable,
        SecretKey,
        StaticKeys,
        default_fetch,
        http_problem,
    )
    from .tokens import Checked, Refusal, TokenChecker

__all__ = [
    "EVERYONE",
    "Checked",
    "DiscoveredKeys",
    "JwksKeys",
    "JwtSettings",
    "KeyCandidate",
    "KeyRing",
    "KeysUnavailable",
    "KnownUsers",
    "Refusal",
    "RoleMap",
    "SecretKey",
    "StaticKeys",
    "TokenChecker",
    "default_fetch",
    "http_problem",
]

_LAZY = {
    name: ".keys"
    for name in (
        "DiscoveredKeys",
        "JwksKeys",
        "KeyCandidate",
        "KeyRing",
        "KeysUnavailable",
        "SecretKey",
        "StaticKeys",
        "default_fetch",
        "http_problem",
    )
} | {name: ".tokens" for name in ("Checked", "Refusal", "TokenChecker")}


def __getattr__(name: str) -> Any:
    module = _LAZY.get(name)
    if module is None:
        raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
    return getattr(import_module(module, __name__), name)

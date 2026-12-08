"""A provider's discovery document (part E plan, decision 12): read when an admin saves a provider, to say at once
why it can't be used (`check_discovery`), and at sign-in through the library's `DiscoveredKeys`, kept per (slug,
issuer) with the app's fetch, clock and monotonic clock, which also holds its keys (`keys_for`, `endpoints`).

An endpoint follows the issuer's rule (https, or http on a loopback host for a local http issuer; a host; no user
info, fragment, space or control character; at most 2048 characters), and may hold a query, which RFC 6749 §3.1
allows and Azure AD B2C uses (`?p=<policy>`). A document that lists PKCE methods without `S256` isn't used."""

import json
import threading
import unicodedata
from collections.abc import Mapping
from dataclasses import dataclass
from typing import TYPE_CHECKING, Final, cast
from urllib.parse import urlsplit

from open_scheduler.identity import DiscoveredKeys
from open_scheduler.identity.keys import KeysUnavailable
from open_scheduler.identity.settings import url_problems

from ..errors import AppError, error_item
from ..mail.config import is_loopback
from .errors import OidcUnavailable
from .providers import MAX_ISSUER, Provider

if TYPE_CHECKING:
    from ..state import AppState

__all__ = ["DOCUMENT", "Discovered", "Endpoints", "check_discovery", "endpoints", "keys_for", "read_endpoints"]

DOCUMENT: Final = "/.well-known/openid-configuration"


@dataclass(frozen=True)
class Endpoints:
    """What the app uses of a discovery document. `pkce_methods` None: the document lists none (PKCE is sent anyway)."""

    authorization: str
    token: str
    userinfo: str | None
    algorithms: tuple[str, ...]
    auth_methods: tuple[str, ...]
    pkce_methods: tuple[str, ...] | None


def _local_http(issuer: str) -> bool:
    parts = urlsplit(issuer)
    return parts.scheme == "http" and parts.hostname is not None and is_loopback(parts.hostname)


def _endpoint(document: Mapping[str, object], name: str, issuer: str, *, required: bool) -> str | None:
    value = document.get(name)
    if value is None and not required:
        return None
    if not isinstance(value, str) or not value or len(value) > MAX_ISSUER:
        raise ValueError(f"{name} isn't a URL of at most {MAX_ISSUER} characters")
    if any(c.isspace() or unicodedata.category(c) == "Cc" for c in value):
        raise ValueError(f"{name} holds a space or a control character")
    try:
        parts = urlsplit(value)
        hostname = parts.hostname
        parts.port  # noqa: B018 - raises ValueError for a port that isn't one
    except ValueError:
        raise ValueError(f"{name} isn't a URL") from None
    if not hostname:
        raise ValueError(f"{name} has no host")
    if parts.scheme == "http":
        if not (_local_http(issuer) and is_loopback(hostname)):
            raise ValueError(f"{name} must be https (http only for a local http issuer, on this machine)")
    elif parts.scheme != "https":
        raise ValueError(f"{name} must be an https URL")
    if parts.username is not None or parts.password is not None:
        raise ValueError(f"{name} holds a user name or password")
    if parts.fragment or "#" in value:
        raise ValueError(f"{name} holds a fragment (#…)")
    return value


def _names(document: Mapping[str, object], name: str, default: tuple[str, ...] | None) -> tuple[str, ...] | None:
    value = document.get(name)
    if value is None:
        return default
    if not isinstance(value, list) or not value:
        raise ValueError(f"{name} isn't a non-empty list")
    found = cast(list[object], value)
    if not all(isinstance(item, str) and 0 < len(item) <= 100 for item in found):
        raise ValueError(f"{name} lists something that isn't a name")
    return tuple(cast(list[str], found))


def read_endpoints(document: Mapping[str, object], issuer: str) -> Endpoints:
    """The endpoints and lists `document` gives; ValueError saying what the app won't use."""
    authorization = _endpoint(document, "authorization_endpoint", issuer, required=True)
    token = _endpoint(document, "token_endpoint", issuer, required=True)
    assert authorization is not None and token is not None
    pkce = _names(document, "code_challenge_methods_supported", None)
    if pkce is not None and "S256" not in pkce:
        raise ValueError("code_challenge_methods_supported lists PKCE methods without S256")
    algorithms = _names(document, "id_token_signing_alg_values_supported", ("RS256",))
    methods = _names(document, "token_endpoint_auth_methods_supported", ("client_secret_basic",))
    assert algorithms is not None and methods is not None
    return Endpoints(
        authorization=authorization,
        token=token,
        userinfo=_endpoint(document, "userinfo_endpoint", issuer, required=False),
        algorithms=algorithms,
        auth_methods=methods,
        pkce_methods=pkce,
    )


def _discovery_problem(state: "AppState", issuer: str) -> str | None:
    url = issuer.rstrip("/") + DOCUMENT
    try:
        body = state.fetch(url)
    except Exception as error:  # a host's fetch may raise anything: unreachable all the same
        return f"{url} couldn't be read: {error}"
    try:
        document: object = json.loads(body)
    except (ValueError, UnicodeDecodeError):
        return f"{url} is not JSON"
    if not isinstance(document, dict):
        return f"{url} is not a JSON object"
    found = cast(dict[str, object], document)
    named = found.get("issuer")
    if named != issuer:
        return f"{url} names another issuer ({str(named)[:100]!r}): the issuer must be given exactly as it names it"
    jwks = found.get("jwks_uri")
    if not isinstance(jwks, str):
        return f"{url} has no jwks_uri"
    problems = url_problems("jwks_uri", jwks, allow_http=_local_http(issuer))
    if problems:
        return f"{url}: {problems[0]}"
    try:
        read_endpoints(found, issuer)
    except ValueError as error:
        return f"{url}: {error}"
    return None


def check_discovery(state: "AppState", issuer: str) -> None:
    """422 `oidc.discovery_failed`, its `reason` saying why, unless the issuer's discovery document can be read and
    used: reachable, JSON, naming this issuer, with a JWKS and endpoints the app uses."""
    reason = _discovery_problem(state, issuer)
    if reason is not None:
        raise AppError(
            422,
            "oidc.discovery_failed",
            params={"reason": reason},
            errors=[error_item("oidc.discovery_failed", ["body", "issuer"], reason=reason)],
        )


class Discovered:
    """The `DiscoveredKeys` of each provider, by (slug, issuer): its document and keys are fetched again only as the
    library allows (at most every 30 seconds, a JWKS kept an hour)."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._found: dict[tuple[str, str], DiscoveredKeys] = {}

    def get(self, state: "AppState", provider: Provider) -> DiscoveredKeys:
        key = (provider.slug, provider.issuer)
        with self._lock:
            found = self._found.get(key)
            if found is None:
                found = DiscoveredKeys(
                    provider.issuer,
                    allow_http=_local_http(provider.issuer),
                    clock=state.clock.now,
                    monotonic=state.monotonic,
                    fetch=state.fetch,
                )
                self._found[key] = found
            return found


def keys_for(state: "AppState", provider: Provider) -> DiscoveredKeys:
    return state.discovered.get(state, provider)


def endpoints(state: "AppState", provider: Provider) -> Endpoints:
    """The endpoints of `provider`'s document as last read; `OidcUnavailable` when it can't be read or names
    endpoints the app won't use."""
    try:
        document = keys_for(state, provider).metadata()
    except KeysUnavailable:
        raise OidcUnavailable(f"the discovery document of {provider.issuer} couldn't be read") from None
    try:
        return read_endpoints(document, provider.issuer)
    except ValueError as error:
        raise OidcUnavailable(f"the discovery document of {provider.issuer}: {error}") from None

"""`JwtHooks` (M6 spec §2): the hooks of an engine whose users come with a bearer JWT from an identity provider.

    hooks = JwtHooks(
        JwtSettings(issuer="https://login.example.com/realms/acme", audience=("open-scheduler",)),
        roles=RoleMap({"scheduler-admins": "owner", "*": "member"}),
        users=KnownUsers(database),
    )
    app = create_app(database, hooks)

- `get_current_user` checks the request's token once and keeps the answer on the request; the other hooks read it
  there. A refused token means no user (401); its reason goes into the 401's `WWW-Authenticate` (`challenge`). Keys
  that can't be had raise `KeysUnavailable`, which the API answers 503 with `Retry-After`.
- `get_tenant_id`: the settings' tenant, or the token's tenant claim.
- `authorize`: `permissions.decide()` over the check's permissions, plus the role map's when there is one, which
  `bind_scheduler` binds when `create_app` calls it.
- `credentials_expire_at`: the token's `exp` plus the leeway, when a live stream ends (§2.8).
- With `users`, every accepted token records its user, and the hooks have `get_user`, `get_users` and `forget_user`
  (calendar feeds, names in reads, `DELETE /v1/users`); without, they have none of them."""

from collections.abc import Collection, Mapping
from datetime import datetime
from typing import TYPE_CHECKING, Final

from starlette.requests import Request

from ..errors import Unauthenticated
from ..hooks import AuthCheck, User
from ..permissions import decide
from .keys import DiscoveredKeys, JwksKeys, KeyRing, SecretKey, StaticKeys
from .roles import RoleMap
from .settings import JwtSettings, secret_bytes
from .tokens import Checked, Refusal, TokenChecker
from .users import KnownUsers

if TYPE_CHECKING:
    from ..service import Scheduler

__all__ = ["REALM", "JwtHooks", "key_ring"]

REALM: Final = 'Bearer realm="open-scheduler"'
_STATE: Final = "open_scheduler_jwt"  # the request's checked token, on `request.state`
_NONE: Final = object()  # checked, and there was no token


def key_ring(settings: JwtSettings) -> KeyRing:
    """The key source the settings name (M6 spec §2.2): a JWKS URL, PEM public keys, a secret, or the issuer's
    discovery document."""
    source = settings.key_source
    if source == "jwks":
        assert settings.jwks_url is not None
        return JwksKeys(settings.jwks_url, allow_http=settings.jwks_allow_http)
    if source == "pem":
        return StaticKeys(settings.public_keys)
    if source == "secret":
        assert settings.secret is not None
        return SecretKey(secret_bytes(settings.secret))
    return DiscoveredKeys(settings.issuer, allow_http=settings.jwks_allow_http)


class JwtHooks:
    """Hooks from a bearer JWT (M6 spec §2). `roles` maps groups to permissions; `users` remembers the users seen,
    and gives the hooks the user lookups; `keys` replaces the key source the settings name (for tests, or a host's
    own)."""

    def __new__(
        cls,
        settings: JwtSettings,
        *,
        roles: RoleMap | None = None,
        users: KnownUsers | None = None,
        keys: KeyRing | None = None,
    ) -> "JwtHooks":
        # With users, an instance of the subclass that has the lookups, so `isinstance(hooks, UserLookup)` tells the
        # two apart (a protocol check looks at the methods there are).
        chosen: type[JwtHooks] = _JwtHooksWithUsers if users is not None and cls is JwtHooks else cls
        return object.__new__(chosen)

    def __init__(
        self,
        settings: JwtSettings,
        *,
        roles: RoleMap | None = None,
        users: KnownUsers | None = None,
        keys: KeyRing | None = None,
    ) -> None:
        self.settings = settings
        self.roles = roles
        self.users = users
        self.keys = key_ring(settings) if keys is None else keys
        self.checker = TokenChecker(settings, self.keys)

    def __repr__(self) -> str:
        return f"{type(self).__name__}(issuer={self.settings.issuer!r}, keys={self.settings.key_source})"

    # --- the request's token -----------------------------------------------------------------------------------------

    def _checked(self, request: Request) -> Checked | Refusal | None:
        """The request's token, checked once: kept on the request for the other hooks. `KeysUnavailable` raises
        through, and isn't kept: the next hook asks again."""
        kept: object = getattr(request.state, _STATE, None)
        if kept is _NONE:
            return None
        if isinstance(kept, Checked | Refusal):
            return kept
        found = self.checker.check(request.headers.get("authorization"))
        setattr(request.state, _STATE, _NONE if found is None else found)
        if isinstance(found, Checked) and self.users is not None:
            self.users.record(found.tenant_id, found.user, issued_at=found.issued_at)
        return found

    def get_current_user(self, request: Request) -> User | None:
        found = self._checked(request)
        return found.user if isinstance(found, Checked) else None

    def get_tenant_id(self, request: Request) -> str:
        found = self._checked(request)
        if isinstance(found, Checked):
            return found.tenant_id
        if self.settings.fixed_tenant is not None:
            return self.settings.fixed_tenant
        challenge = {"WWW-Authenticate": self.challenge(request)}
        raise Unauthenticated("no user: log in or send credentials", headers=challenge)

    def challenge(self, request: Request) -> str:
        """The 401's `WWW-Authenticate` (M6 spec §2.6): the realm, and why a token was refused."""
        found = self._checked(request)
        if isinstance(found, Refusal):
            return f'{REALM}, error="invalid_token", error_description="{found.reason}"'
        return REALM

    def credentials_expire_at(self, request: Request) -> datetime | None:
        """When the request's token stops passing: its `exp` plus the leeway (M6 spec §2.8)."""
        found = self._checked(request)
        return found.expires_at + self.settings.leeway if isinstance(found, Checked) else None

    # --- decisions ---------------------------------------------------------------------------------------------------

    def authorize(self, check: AuthCheck) -> bool:
        return decide(check) if self.roles is None else self.roles.decide(check)

    def bind_scheduler(self, scheduler: "Scheduler") -> None:
        if self.roles is not None:
            self.roles.bind_scheduler(scheduler)


class _JwtHooksWithUsers(JwtHooks):
    """`JwtHooks` with `users`: the user lookups of M4 §12.4, M5 §12.5 and M6 §2.5, from `KnownUsers`."""

    @property
    def _known(self) -> KnownUsers:
        assert self.users is not None  # chosen by __new__ for hooks with users
        return self.users

    def get_user(self, tenant_id: str, user_id: str) -> User | None:
        return self._known.get(tenant_id, user_id)

    def get_users(self, tenant_id: str, user_ids: Collection[str]) -> Mapping[str, User]:
        return self._known.get_many(tenant_id, user_ids)

    def forget_user(self, tenant_id: str, user_id: str) -> bool:
        return self._known.forget(tenant_id, user_id)

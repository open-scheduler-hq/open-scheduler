"""What the identity adapter checks tokens against (M6 spec §2.1–§2.3): `JwtSettings`, checked when made. Needs no
PyJWT: a host can build and check settings without the `jwt` extra."""

import base64
import binascii
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import timedelta
from types import MappingProxyType
from typing import Final, Literal, cast
from urllib.parse import urlsplit

__all__ = [
    "HMAC_ALGORITHMS",
    "HMAC_MIN_BYTES",
    "KEY_ALGORITHMS",
    "MAX_LEEWAY",
    "MIN_SECRET",
    "JwtSettings",
    "secret_bytes",
]

KEY_ALGORITHMS: Final = ("RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512", "EdDSA")
"""The algorithms a token may be signed with by default, with keys (a JWKS, discovery or PEM keys)."""

HMAC_ALGORITHMS: Final = ("HS256", "HS384", "HS512")
"""The algorithms a token may be signed with by default, with a shared secret."""

MIN_SECRET: Final = 32
"""The fewest bytes a secret may have: HS256's 256 bits (RFC 7518 §3.2)."""

HMAC_MIN_BYTES: Final[Mapping[str, int]] = MappingProxyType({"HS256": 32, "HS384": 48, "HS512": 64})
"""The fewest bytes of a secret each HMAC algorithm checks tokens with: its hash's size (RFC 7518 §3.2)."""

MAX_LEEWAY: Final = timedelta(minutes=5)

_BASE64 = "base64:"


def secret_bytes(secret: str) -> bytes:
    """The secret's bytes: base64 after `base64:`, else the text as UTF-8. `ValueError` for base64 that doesn't decode,
    without the secret in its text."""
    if not secret.startswith(_BASE64):
        return secret.encode("utf-8")
    try:
        return base64.b64decode(secret[len(_BASE64) :], validate=True)
    except (binascii.Error, ValueError):
        raise ValueError("secret: the text after base64: isn't base64") from None


@dataclass(frozen=True)
class JwtSettings:
    """How tokens are checked (M6 spec §2.1–§2.3). The issuer is required, and so is the audience, unless
    `any_audience=True` with `required_claims`. One key source: `jwks_url`, `public_keys` (PEM) or `secret`; with
    none of them, the issuer's OpenID discovery document names the JWKS. A `ValueError` when made lists every problem
    the settings have; the secret never appears in it, nor in `repr()`.

    - `audience`: the token's `aud` must hold one of them.
    - `required_claims`: claims the token must carry, each equal to its value or, for a list (or a space-separated
      `scope`, or Microsoft Entra's `scp`), holding it.
    - `jwks_allow_http`: an `http` JWKS (or discovery) URL, for a host that resolves to non-global addresses only.
    - `secret`: at least 32 bytes, as UTF-8 text, or base64 after `base64:`. HS384 needs 48 bytes, HS512 64.
    - `custom_keys`: the keys come from a key ring the host gives `JwtHooks(keys=...)`, with `algorithms`; no other
      key setting, and the issuer need not be a URL.
    - `algorithms`: those a token may be signed with; by default the key algorithms (RS*, PS*, ES*, EdDSA) for keys,
      the HS* the secret is long enough for with a secret. HMAC never goes with keys, nor key algorithms with a
      secret (a custom ring's keys are matched to algorithms by their kind), and `none` is never allowed.
    - `leeway`: for `exp`, `nbf` and `iat`; at most 5 minutes.
    - `user_claim`, `name_claims`, `groups_claim`: where the user's id, name and groups are.
    - `tenant`: one fixed tenant for every token; `tenant_claim`: the claim that names it. Neither: the tenant
      `default`; both: an error.
    """

    issuer: str
    audience: tuple[str, ...] = ()
    any_audience: bool = False
    required_claims: Mapping[str, str] = field(default_factory=dict[str, str])
    jwks_url: str | None = None
    jwks_allow_http: bool = False
    public_keys: tuple[str, ...] = ()
    secret: str | None = field(default=None, repr=False)
    custom_keys: bool = False
    algorithms: tuple[str, ...] | None = None
    leeway: timedelta = timedelta(seconds=30)
    user_claim: str = "sub"
    name_claims: tuple[str, ...] = ("name", "preferred_username")
    groups_claim: str = "groups"
    tenant: str | None = None
    tenant_claim: str | None = None

    def __post_init__(self) -> None:
        object.__setattr__(self, "required_claims", MappingProxyType(dict(self.required_claims)))
        for name in ("audience", "public_keys", "name_claims", "algorithms"):
            given: object = getattr(self, name)
            if isinstance(given, str):  # one value where a tuple goes: one item, not its letters
                object.__setattr__(self, name, (given,))
            elif given is not None:  # a list given for a tuple works as one
                object.__setattr__(self, name, tuple(cast(tuple[str, ...], given)))
        problems = self._problems()
        if problems:
            raise ValueError("the JWT settings are wrong:\n" + "\n".join(f"- {problem}" for problem in problems))

    @property
    def key_source(self) -> Literal["jwks", "discovery", "pem", "secret", "custom"]:
        """Where the keys come from: the one key setting given, or discovery when none is."""
        if self.custom_keys:
            return "custom"
        if self.jwks_url is not None:
            return "jwks"
        if self.public_keys:
            return "pem"
        if self.secret is not None:
            return "secret"
        return "discovery"

    @property
    def allowed_algorithms(self) -> frozenset[str]:
        """The algorithms a token may be signed with: `algorithms`, or the defaults for the key source."""
        if self.algorithms is not None:
            return frozenset(self.algorithms)
        if self.key_source == "secret" and self.secret is not None:
            length = len(secret_bytes(self.secret))
            return frozenset(a for a in HMAC_ALGORITHMS if length >= HMAC_MIN_BYTES[a])
        return frozenset(KEY_ALGORITHMS)

    @property
    def tenant_mode(self) -> Literal["fixed", "claim"]:
        """`claim` when `tenant_claim` names each token's tenant; else `fixed` (`fixed_tenant`)."""
        return "claim" if self.tenant_claim is not None else "fixed"

    @property
    def fixed_tenant(self) -> str | None:
        """Every token's tenant: `tenant`, or `default` when neither tenant setting is given; None with a claim."""
        return None if self.tenant_claim is not None else (self.tenant or "default")

    def _problems(self) -> list[str]:
        problems: list[str] = []
        if not self.issuer:
            problems.append("issuer is required: every token's iss must equal it")
        if self.audience and self.any_audience:
            problems.append("audience and any_audience=True exclude each other")
        elif not self.audience and not self.any_audience:
            problems.append("audience is required (or any_audience=True with required_claims)")
        if self.any_audience and not self.required_claims:
            problems.append("any_audience=True needs required_claims, which tell this application's tokens apart")
        given = cast(tuple[object, ...], self.audience)  # what a caller passed, which may not be what's typed
        if any(not isinstance(a, str) or not a for a in given):
            problems.append("audience: each must be a non-empty string")
        claims = cast(Mapping[object, object], self.required_claims)
        if any(not isinstance(k, str) or not k or not isinstance(v, str) for k, v in claims.items()):
            problems.append("required_claims: each must name a claim and give a string")
        sources = [n for n, v in (("jwks_url", self.jwks_url), ("public_keys", self.public_keys)) if v]
        if self.secret is not None:
            sources.append("secret")
        if self.custom_keys:
            sources.append("custom_keys")
        if len(sources) > 1:
            problems.append(f"give one key source, not {' and '.join(sources)}")
        problems.extend(self._url_problems())
        problems.extend(self._secret_problems())
        problems.extend(self._algorithm_problems())
        if self.leeway < timedelta(0) or self.leeway > MAX_LEEWAY:
            problems.append("leeway must be between 0 and 5 minutes")
        if not self.user_claim or not self.groups_claim or not all(self.name_claims):
            problems.append("user_claim, name_claims and groups_claim must name claims")
        if self.tenant is not None and self.tenant_claim is not None:
            problems.append("tenant and tenant_claim exclude each other")
        if self.tenant is not None and not 1 <= len(self.tenant) <= 64:
            problems.append("tenant must have 1 to 64 characters")
        if self.tenant_claim == "":
            problems.append("tenant_claim must name a claim")
        return problems

    def _url_problems(self) -> list[str]:
        if self.jwks_url is not None:
            return url_problems("jwks_url", self.jwks_url, allow_http=self.jwks_allow_http)
        if self.key_source == "discovery" and self.issuer:
            found = url_problems("issuer", self.issuer, allow_http=self.jwks_allow_http)
            if found:
                return [
                    f"{problem} (without a key setting, the keys come from the issuer's discovery document)"
                    for problem in found
                ]
        return []

    def _secret_problems(self) -> list[str]:
        if self.secret is None:
            return []
        try:
            secret = secret_bytes(self.secret)
        except ValueError as error:
            return [str(error)]
        if len(secret) < MIN_SECRET:
            return [f"secret must have at least {MIN_SECRET} bytes"]
        short = [a for a in self.algorithms or () if a in HMAC_MIN_BYTES and len(secret) < HMAC_MIN_BYTES[a]]
        return [f"algorithms: {a} needs a secret of at least {HMAC_MIN_BYTES[a]} bytes" for a in short]

    def _algorithm_problems(self) -> list[str]:
        if self.algorithms is None:
            return ["custom_keys=True needs algorithms: those the host's keys sign with"] if self.custom_keys else []
        problems: list[str] = []
        known = {*KEY_ALGORITHMS, *HMAC_ALGORITHMS}
        if not self.algorithms:
            problems.append("algorithms: give at least one, or leave it out for the defaults")
        unknown = [a for a in self.algorithms if a not in known]
        if unknown:
            problems.append(f"algorithms: unknown or never allowed: {', '.join(map(repr, unknown))}")
        if self.custom_keys:
            pass  # the host's ring may hold both kinds; each key is offered only to the algorithms it fits
        elif self.key_source == "secret":
            wrong = [a for a in self.algorithms if a in KEY_ALGORITHMS]
            if wrong:
                problems.append(f"algorithms: {', '.join(wrong)} need keys, not a secret")
        else:
            wrong = [a for a in self.algorithms if a in HMAC_ALGORITHMS]
            if wrong:
                problems.append(f"algorithms: {', '.join(wrong)} need a secret, not keys")
        return problems


def url_problems(name: str, url: str, *, allow_http: bool) -> list[str]:
    """What's wrong with a URL keys are fetched from: it must be https, or http with `allow_http` (whose host is
    checked when fetched)."""
    try:
        parts = urlsplit(url)
    except ValueError:
        return [f"{name} isn't a URL"]
    if parts.scheme == "https" and parts.hostname:
        return []
    if parts.scheme == "http" and parts.hostname:
        return [] if allow_http else [f"{name} must be https (jwks_allow_http allows http to a private address)"]
    return [f"{name} must be an https URL"]

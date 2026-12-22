"""OIDC providers (M7 spec §7.1): the object the API saves and the environment gives
(`OPEN_SCHEDULER_OIDC_PROVIDERS`, a JSON array of them), and the provider the app signs in with."""

import json
import unicodedata
import uuid
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Annotated, Final, Literal, Self
from urllib.parse import urlsplit

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    StrictStr,
    StringConstraints,
    ValidationError,
    model_validator,
)

from open_scheduler import env
from open_scheduler.server import SettingsError
from open_scheduler.server.settings import PREFIX

from ..domains import ascii_domain, email_domain
from ..mail.config import is_loopback

__all__ = [
    "MAX_EMAIL_DOMAINS",
    "MAX_ISSUER",
    "NULLABLE",
    "SLUG_PATTERN",
    "Provider",
    "ProviderIn",
    "ProviderPatchIn",
    "issuer_problems",
    "providers_from_environment",
]

SLUG_PATTERN: Final = r"^[a-z0-9][a-z0-9-]{0,39}$"
MAX_ISSUER: Final = 2048
MAX_EMAIL_DOMAINS: Final = 50
_VARIABLE: Final = PREFIX + "OIDC_PROVIDERS"


def _plain(text: str) -> str:
    if any(unicodedata.category(c) in ("Cc", "Cf", "Zl", "Zp") for c in text):
        raise ValueError("no control characters")
    return text


def _domain(text: str) -> str:
    domain = ascii_domain(text)
    if domain is None:
        raise ValueError("a domain name, such as example.com: no URL, address, wildcard or single label")
    return domain


def _once(domains: list[str]) -> list[str]:
    return list(dict.fromkeys(domains))


def _issuer(text: str) -> str:
    problems = issuer_problems(text)
    if problems:
        raise ValueError("; ".join(problems))
    return text


Slug = Annotated[StrictStr, StringConstraints(pattern=SLUG_PATTERN)]
Name = Annotated[StrictStr, StringConstraints(min_length=1, max_length=100), AfterValidator(_plain)]
Text255 = Annotated[StrictStr, StringConstraints(min_length=1, max_length=255), AfterValidator(_plain)]
Issuer = Annotated[StrictStr, AfterValidator(_issuer)]
Secret = Annotated[StrictStr, StringConstraints(min_length=1, max_length=1024), AfterValidator(_plain)]
# A domain as auto-join compares one (IDNA 2008, lowercase); a list of them each once, in the order given.
Domain = Annotated[StrictStr, StringConstraints(max_length=253), AfterValidator(_domain)]
Domains = Annotated[list[Domain], Field(max_length=MAX_EMAIL_DOMAINS), AfterValidator(_once)]
# RFC 6749 §3.3's scope-token: printable ASCII but space, `"` and `\`.
Scope = Annotated[StrictStr, StringConstraints(pattern=r"^[\x21\x23-\x5B\x5D-\x7E]{1,64}$")]


def issuer_problems(issuer: str) -> list[str]:
    """What's wrong with an issuer's URL: it's https, or http on a loopback host (local development); it has a host,
    no user info, query or fragment, no space or control character, and at most 2048 characters. Each endpoint of its
    discovery document passes the same rule."""
    if not issuer or len(issuer) > MAX_ISSUER:
        return [f"a URL of at most {MAX_ISSUER} characters, such as https://login.example.com"]
    if any(c.isspace() or unicodedata.category(c) == "Cc" for c in issuer):
        return ["no spaces or control characters"]
    try:
        parts = urlsplit(issuer)
        hostname = parts.hostname
        parts.port  # noqa: B018 - raises ValueError for a port that isn't one
    except ValueError:
        return ["a URL, such as https://login.example.com"]
    problems: list[str] = []
    if parts.scheme not in ("https", "http") or not hostname:
        problems.append("an https URL, such as https://login.example.com")
    elif parts.scheme == "http" and not is_loopback(hostname):
        problems.append("https: http only on this machine (localhost), for local development")
    if parts.username is not None or parts.password is not None:
        problems.append("no user name or password in the URL")
    if parts.query or "?" in issuer:
        problems.append("no query (?…)")
    if parts.fragment or "#" in issuer:
        problems.append("no fragment (#…)")
    return problems


class ProviderIn(BaseModel):
    """A provider as the API saves it and the environment gives it. `client_secret` is never shown; a public client
    (PKCE only) has none. `default_groups` are groups of `organization_id`; `sync_groups` needs a `groups_claim` and an
    `organization_id`. With an `organization_id` the provider acts only within that organization; `email_domains`,
    when given, are the only domains whose addresses it's trusted for (`identities.resolve`)."""

    model_config = ConfigDict(extra="forbid", frozen=True, hide_input_in_errors=True)

    slug: Slug
    name: Name
    issuer: Issuer
    client_id: Text255
    client_secret: Secret | None = Field(default=None, repr=False)
    scopes: list[Scope] = Field(default_factory=lambda: ["openid", "email", "profile"], min_length=1, max_length=20)
    email_verified_claim: Text255 = "email_verified"
    allow_sign_up: StrictBool = False
    link_by_email: StrictBool = False
    checks_second_factor: StrictBool = False
    enabled: StrictBool = True
    organization_id: uuid.UUID | None = None
    default_groups: list[uuid.UUID] = Field(default_factory=lambda: [], max_length=100)
    groups_claim: Text255 | None = None
    sync_groups: StrictBool = False
    email_domains: Domains = Field(default_factory=lambda: [])

    @model_validator(mode="after")
    def _together(self) -> Self:
        if "openid" not in self.scopes:
            raise ValueError("scopes must hold openid")
        if self.sync_groups and (self.groups_claim is None or self.organization_id is None):
            raise ValueError("sync_groups needs a groups_claim and an organization_id")
        if self.default_groups and self.organization_id is None:
            raise ValueError("default_groups are an organization's: give its organization_id")
        return self


class ProviderPatchIn(BaseModel):
    """A change to a saved provider: the fields given change, the others stay. `slug` and `issuer` may only be given
    as they are (identities and synced groups name them); `client_secret` null makes it a public client;
    `organization_id` and `groups_claim` null remove them. The result is checked as a whole, as `ProviderIn`."""

    model_config = ConfigDict(extra="forbid", frozen=True, hide_input_in_errors=True)

    slug: Slug | None = None
    name: Name | None = None
    issuer: Issuer | None = None
    client_id: Text255 | None = None
    client_secret: Secret | None = Field(default=None, repr=False)
    scopes: Annotated[list[Scope], Field(min_length=1, max_length=20)] | None = None
    email_verified_claim: Text255 | None = None
    allow_sign_up: StrictBool | None = None
    link_by_email: StrictBool | None = None
    checks_second_factor: StrictBool | None = None
    enabled: StrictBool | None = None
    organization_id: uuid.UUID | None = None
    default_groups: Annotated[list[uuid.UUID], Field(max_length=100)] | None = None
    groups_claim: Text255 | None = None
    sync_groups: StrictBool | None = None
    email_domains: Domains | None = None


NULLABLE: Final = frozenset({"client_secret", "organization_id", "groups_claim"})  # a PATCH's null removes these


@dataclass(frozen=True)
class Provider:
    """A provider the app signs in with: saved (`id` the row's UUID as text) or the environment's (`id`
    `env:<slug>`). A saved one whose slug the environment also has is `shadowed`: listed, never used."""

    id: str
    slug: str
    name: str
    issuer: str
    client_id: str
    client_secret: str | None = field(repr=False)
    scopes: tuple[str, ...]
    email_verified_claim: str
    allow_sign_up: bool
    link_by_email: bool
    checks_second_factor: bool
    enabled: bool
    organization_id: uuid.UUID | None
    default_groups: tuple[uuid.UUID, ...]
    groups_claim: str | None
    sync_groups: bool
    source: Literal["environment", "saved"]
    shadowed: bool = False
    has_client_secret: bool = False  # a saved one's secret is opened only to sign in (`client_secret` None till then)
    email_domains: tuple[str, ...] = ()  # the only domains whose addresses it's trusted for; none: any

    def trusts(self, email: str) -> bool:
        """Whether the provider is trusted for the address: at one of its `email_domains`, or it has none."""
        return not self.email_domains or email_domain(email) in self.email_domains

    @classmethod
    def of(cls, given: ProviderIn, *, id: str, source: Literal["environment", "saved"]) -> "Provider":
        return cls(
            id=id,
            slug=given.slug,
            name=given.name,
            issuer=given.issuer,
            client_id=given.client_id,
            client_secret=given.client_secret,
            scopes=tuple(given.scopes),
            email_verified_claim=given.email_verified_claim,
            allow_sign_up=given.allow_sign_up,
            link_by_email=given.link_by_email,
            checks_second_factor=given.checks_second_factor,
            enabled=given.enabled,
            organization_id=given.organization_id,
            default_groups=tuple(given.default_groups),
            groups_claim=given.groups_claim,
            sync_groups=given.sync_groups,
            source=source,
            has_client_secret=given.client_secret is not None,
            email_domains=tuple(given.email_domains),
        )


def _where(index: int, location: tuple[int | str, ...]) -> str:
    return f"[{index}]" + "".join(f"[{part}]" if isinstance(part, int) else f".{part}" for part in location)


def providers_from_environment(environ: Mapping[str, str]) -> tuple[Provider, ...]:
    """The environment's providers, in its order; `SettingsError` naming each wrong one by its place and field,
    never a value (a client secret may be one)."""
    try:
        text = env.secret(environ, _VARIABLE)
    except env.EnvError as error:
        raise SettingsError([str(error)]) from None
    if text is None:
        return ()
    try:
        data: object = json.loads(text)
    except ValueError as error:
        message = error.msg if isinstance(error, json.JSONDecodeError) else "not JSON"
        raise SettingsError([f"{_VARIABLE}: not JSON ({message}): give a JSON array of providers"]) from None
    if not isinstance(data, list):
        raise SettingsError([f'{_VARIABLE}: a JSON array of providers, such as [{{"slug": "corp", …}}]'])
    problems: list[str] = []
    found: list[Provider] = []
    slugs: set[str] = set()
    for index, item in enumerate(data):  # pyright: ignore[reportUnknownVariableType, reportUnknownArgumentType]
        try:
            given = ProviderIn.model_validate(item)
        except ValidationError as error:
            for wrong in error.errors(include_url=False, include_input=False, include_context=False):
                problems.append(f"{_VARIABLE}: {_where(index, wrong['loc'])}: {wrong['msg']}")
            continue
        if given.slug in slugs:
            problems.append(f"{_VARIABLE}: [{index}].slug: {given.slug!r} is given twice: each provider has its own")
            continue
        slugs.add(given.slug)
        found.append(Provider.of(given, id=f"env:{given.slug}", source="environment"))
    if problems:
        raise SettingsError(problems)
    return tuple(found)

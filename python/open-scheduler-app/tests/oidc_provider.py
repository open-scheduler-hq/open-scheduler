"""A test OpenID provider (part E plan, decision 28), answered through the app's `Fetch`, without a server: a discovery
document, a JWKS with keys made here (RSA 2048 and P-256), `approve` (the provider's sign-in page: an authorization URL
becomes the callback's query), a token endpoint that checks the code, the redirect URI, the PKCE verifier (S256) and
the client's authentication, signed ID tokens, and userinfo. Knobs change the document, the ID token's claims and
header, userinfo, or answer any URL with bytes or an exception. `Fetches` routes each URL to the provider whose issuer
it's under."""

import base64
import hashlib
import json
import secrets
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import parse_qsl, unquote_plus, urlsplit

import jwt
from cryptography.hazmat.primitives.asymmetric import ec, rsa
from jwt.algorithms import ECAlgorithm, RSAAlgorithm

from open_scheduler.identity.keys import FetchError

__all__ = ["REMOVED", "Fetches", "Grant", "IdentityProvider", "s256"]

DOCUMENT = "/.well-known/openid-configuration"
REMOVED = object()  # a knob's value: leave the member out of the document or the token
START = datetime(2026, 12, 7, 9, 0, tzinfo=UTC)  # the tests' FakeClock starts here


def s256(verifier: str) -> str:
    return base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()


def _changed(found: dict[str, object], changes: Mapping[str, object]) -> dict[str, object]:
    for name, value in changes.items():
        if value is REMOVED:
            found.pop(name, None)
        else:
            found[name] = value
    return found


@dataclass
class Grant:
    """A code `approve` gave, as the token endpoint checks it."""

    client_id: str
    redirect_uri: str
    challenge: str | None
    method: str | None
    nonce: str | None
    used: bool = False


@dataclass
class IdentityProvider:
    """One provider at `issuer`. `document_changes` replace members of the discovery document (REMOVED leaves one
    out); `answers` answer a URL with bytes, or raise the exception given."""

    issuer: str = "https://id.example.test"
    rsa_key: rsa.RSAPrivateKey = field(default_factory=lambda: rsa.generate_private_key(65537, 2048))
    ec_key: ec.EllipticCurvePrivateKey = field(default_factory=lambda: ec.generate_private_key(ec.SECP256R1()))
    rsa_kid: str = "rsa-1"
    ec_kid: str = "ec-1"
    document_changes: dict[str, object] = field(default_factory=dict[str, object])
    answers: dict[str, bytes | Exception] = field(default_factory=dict[str, bytes | Exception])
    client_id: str = "open-scheduler"
    client_secret: str | None = "client secret: 1%2"  # None: a public client, PKCE only
    clock: Callable[[], datetime] = lambda: START
    subject: str = "subject-1"
    claims: dict[str, object] = field(
        default_factory=lambda: {"email": "dave@x.example", "email_verified": True, "name": "Dave Example"}
    )
    token_changes: dict[str, object] = field(default_factory=dict[str, object])  # the ID token's claims
    header_changes: dict[str, object] = field(default_factory=dict[str, object])  # the ID token's header
    alg: str = "RS256"
    userinfo_claims: dict[str, object] | None = None  # None: the subject and `claims`
    token_error: str | None = None  # the token endpoint answers 400 with this `error`
    grants: dict[str, Grant] = field(default_factory=dict[str, Grant])
    access_tokens: set[str] = field(default_factory=set[str])
    authenticated: list[str] = field(default_factory=list[str])  # how the client authenticated, per exchange
    userinfo_reads: int = 0

    def url(self, path: str) -> str:
        return self.issuer.rstrip("/") + path

    def document(self) -> dict[str, object]:
        document: dict[str, object] = {
            "issuer": self.issuer,
            "authorization_endpoint": self.url("/authorize"),
            "token_endpoint": self.url("/token"),
            "userinfo_endpoint": self.url("/userinfo"),
            "jwks_uri": self.url("/jwks"),
            "response_types_supported": ["code"],
            "subject_types_supported": ["public"],
            "id_token_signing_alg_values_supported": ["RS256", "ES256"],
            "token_endpoint_auth_methods_supported": ["client_secret_basic", "client_secret_post"],
            "code_challenge_methods_supported": ["S256"],
        }
        for name, value in self.document_changes.items():
            if value is REMOVED:
                document.pop(name, None)
            else:
                document[name] = value
        return document

    def jwks(self) -> dict[str, object]:
        rsa_jwk: dict[str, Any] = RSAAlgorithm.to_jwk(self.rsa_key.public_key(), as_dict=True)
        ec_jwk: dict[str, Any] = ECAlgorithm.to_jwk(self.ec_key.public_key(), as_dict=True)
        return {
            "keys": [
                rsa_jwk | {"kid": self.rsa_kid, "use": "sig", "alg": "RS256"},
                ec_jwk | {"kid": self.ec_kid, "use": "sig", "alg": "ES256"},
            ]
        }

    # --- signing in ------------------------------------------------------------------------------------------------

    def approve(self, url: str, *, error: str | None = None) -> dict[str, str]:
        """The provider's sign-in page: the person signs in and it redirects back. The callback's query: `code` and
        `state`, or `error` and `state`."""
        query = dict(parse_qsl(urlsplit(url).query))
        assert url.startswith(str(self.document()["authorization_endpoint"]))
        assert query["client_id"] == self.client_id and query["response_type"] == "code", query
        if error is not None:
            return {"error": error, "state": query["state"]}
        code = secrets.token_urlsafe(16)
        self.grants[code] = Grant(
            client_id=query["client_id"],
            redirect_uri=query["redirect_uri"],
            challenge=query.get("code_challenge"),
            method=query.get("code_challenge_method"),
            nonce=query.get("nonce"),
        )
        return {"code": code, "state": query["state"]}

    def signing_key(self, alg: str) -> tuple[object, str]:
        return (self.ec_key, self.ec_kid) if alg.startswith("ES") else (self.rsa_key, self.rsa_kid)

    def id_token(self, *, nonce: str | None, key: object = None, **more: object) -> str:
        """An ID token for `subject`, signed with the provider's key for `alg` (or `key`), changed by the knobs."""
        now = self.clock()
        claims: dict[str, object] = {
            "iss": self.issuer,
            "aud": self.client_id,
            "sub": self.subject,
            "iat": int(now.timestamp()),
            "exp": int((now + timedelta(minutes=5)).timestamp()),
            "nonce": nonce,
            **self.claims,
            **more,
        }
        claims = _changed(claims, self.token_changes)
        own_key, kid = self.signing_key(self.alg)
        header = _changed({"kid": kid}, self.header_changes)
        return jwt.encode(claims, key or own_key, algorithm=self.alg, headers=header)  # pyright: ignore[reportArgumentType]

    def _refused(self, url: str, status: int, error: str) -> FetchError:
        return FetchError(f"{url}: HTTP {status}", status=status, body=json.dumps({"error": error}))

    def _client(self, url: str, form: Mapping[str, str], headers: Mapping[str, str]) -> str:
        """How the client authenticated: `basic`, `post` or `none`; 401 `invalid_client` when it didn't."""
        given = headers.get("Authorization")
        if given is not None:
            scheme, _, encoded = given.partition(" ")
            client_id, _, secret = base64.b64decode(encoded).decode().partition(":")
            if scheme == "Basic" and (unquote_plus(client_id), unquote_plus(secret)) == (
                self.client_id,
                self.client_secret,
            ):
                return "basic"
        elif "client_secret" in form:
            if (form.get("client_id"), form["client_secret"]) == (self.client_id, self.client_secret):
                return "post"
        elif self.client_secret is None and form.get("client_id") == self.client_id:
            return "none"
        raise self._refused(url, 401, "invalid_client")

    def _token(self, url: str, form: Mapping[str, str], headers: Mapping[str, str]) -> bytes:
        if self.token_error is not None:
            raise self._refused(url, 400, self.token_error)
        how = self._client(url, form, headers)
        grant = self.grants.get(form.get("code", ""))
        if form.get("grant_type") != "authorization_code" or grant is None or grant.used:
            raise self._refused(url, 400, "invalid_grant")
        grant.used = True
        if grant.redirect_uri != form.get("redirect_uri") or grant.client_id != self.client_id:
            raise self._refused(url, 400, "invalid_grant")
        verifier = form.get("code_verifier")
        if grant.challenge is not None and (
            grant.method != "S256" or verifier is None or s256(verifier) != grant.challenge
        ):
            raise self._refused(url, 400, "invalid_grant")
        self.authenticated.append(how)
        access = secrets.token_urlsafe(16)
        self.access_tokens.add(access)
        answer = {
            "access_token": access,
            "token_type": "Bearer",
            "expires_in": 300,
            "id_token": self.id_token(nonce=grant.nonce),
        }
        return json.dumps(answer).encode()

    def _userinfo(self, url: str, headers: Mapping[str, str]) -> bytes:
        self.userinfo_reads += 1
        scheme, _, token = headers.get("Authorization", "").partition(" ")
        if scheme != "Bearer" or token not in self.access_tokens:
            raise self._refused(url, 401, "invalid_token")
        found = self.userinfo_claims if self.userinfo_claims is not None else {"sub": self.subject, **self.claims}
        return json.dumps(found).encode()

    def answer(self, url: str, form: Mapping[str, str] | None, headers: Mapping[str, str]) -> bytes:
        found = self.answers.get(url)
        if isinstance(found, Exception):
            raise found
        if found is not None:
            return found
        if url == self.url(DOCUMENT):
            return json.dumps(self.document()).encode()
        if url == self.document().get("jwks_uri"):
            return json.dumps(self.jwks()).encode()
        if url == self.document().get("token_endpoint") and form is not None:
            return self._token(url, form, headers)
        if url == self.document().get("userinfo_endpoint"):
            return self._userinfo(url, headers)
        raise FetchError(f"{url}: HTTP 404", status=404, body="not found")


@dataclass
class Fetches:
    """The app's `Fetch` for any number of test providers: each URL goes to the provider whose issuer it starts with;
    one under none of them is unreachable. Every URL fetched is kept in `seen`."""

    providers: list[IdentityProvider] = field(default_factory=list[IdentityProvider])
    seen: list[str] = field(default_factory=list[str])

    def add(self, provider: IdentityProvider) -> IdentityProvider:
        self.providers.append(provider)
        return provider

    def __call__(
        self,
        url: str,
        *,
        form: Mapping[str, str] | None = None,
        headers: Mapping[str, str] | None = None,
        deadline_s: float = 10.0,
        limit: int = 1 << 20,
    ) -> bytes:
        self.seen.append(url)
        for provider in sorted(self.providers, key=lambda found: -len(found.issuer)):
            if url == provider.issuer or url.startswith(provider.issuer.rstrip("/") + "/"):
                return provider.answer(url, form, dict(headers or {}))
        raise FetchError(f"{url}: connection refused")

"""A test OpenID provider (part E plan, decision 28), answered through the app's `Fetch`, without a server: a discovery
document, a JWKS with keys made here (RSA 2048 and P-256), and knobs that change the document or answer a URL with
anything (bytes, or an exception to raise). Task 10 adds the token endpoint, which checks the PKCE verifier, and
userinfo. `Fetches` routes each URL to the provider whose issuer it's under."""

import json
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any

from cryptography.hazmat.primitives.asymmetric import ec, rsa
from jwt.algorithms import ECAlgorithm, RSAAlgorithm

from open_scheduler.identity.keys import FetchError

__all__ = ["Fetches", "IdentityProvider"]

DOCUMENT = "/.well-known/openid-configuration"
REMOVED = object()  # a knob's value: leave the member out of the document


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

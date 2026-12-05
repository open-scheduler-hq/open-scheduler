"""Any header and any claims (M6 plan, review focus 3): tokens built from raw JSON of any shape, signed with the test
key, reach the checker, which answers None, a `Checked` or a `Refusal`, and never raises."""

import base64
import json
from typing import Any

from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st
from jwt.algorithms import RSAAlgorithm

from open_scheduler.identity import JwtSettings, StaticKeys
from open_scheduler.identity.tokens import Checked, Refusal, TokenChecker

from .conftest import Keys, pem

ISSUER = "https://login.example.com"
TEXT = st.text(st.characters(exclude_categories=()), max_size=12)  # lone surrogates and control characters too
SCALARS = st.none() | st.booleans() | st.integers() | st.floats() | TEXT
JSON = st.recursive(SCALARS, lambda inner: st.lists(inner, max_size=4) | st.dictionaries(TEXT, inner, max_size=4))
NAMES = st.sampled_from(["alg", "kid", "typ", "crit", "jwk", "jku", "x5u", "x5c", "cty", "zip", "b64"])
CLAIMS = st.sampled_from(["exp", "nbf", "iat", "iss", "aud", "sub", "name", "preferred_username", "groups", "org"])
TIMES = st.integers(min_value=-(10**20), max_value=10**20) | st.floats() | st.just(2_000_000_000) | JSON

HEADERS = st.one_of(
    JSON,
    st.fixed_dictionaries({"alg": st.just("RS256")}, optional={"typ": JSON, "kid": JSON}).flatmap(
        lambda base: st.dictionaries(NAMES, JSON, max_size=3).map(lambda extra: {**extra, **base})
    ),
    st.dictionaries(NAMES, JSON, max_size=4),
)
PAYLOADS = st.one_of(
    JSON,
    st.fixed_dictionaries(
        {"iss": st.just(ISSUER) | JSON, "aud": st.just("app") | JSON, "sub": st.just("alice") | JSON, "exp": TIMES},
        optional={"iat": TIMES, "nbf": TIMES, "groups": JSON, "name": JSON, "org": JSON},
    ),
    st.dictionaries(CLAIMS, JSON, max_size=6),
)


def part(value: Any) -> str:
    return base64.urlsafe_b64encode(json.dumps(value).encode()).decode().rstrip("=")


def checkers(keys: Keys) -> list[TokenChecker]:
    static = StaticKeys([pem(keys.rsa)])
    return [
        TokenChecker(JwtSettings(issuer=ISSUER, audience=("app",), public_keys=("unused",)), static),
        TokenChecker(
            JwtSettings(
                issuer=ISSUER,
                any_audience=True,
                required_claims={"scope": "x"},
                public_keys=("unused",),
                tenant_claim="org",
                groups_claim="realm.roles",
            ),
            static,
        ),
    ]


@settings(max_examples=300, deadline=None, suppress_health_check=[HealthCheck.too_slow])
@given(header=HEADERS, payload=PAYLOADS, bare=st.booleans())
def test_any_header_and_claims_give_an_answer_and_never_raise(
    keys: Keys, header: object, payload: object, bare: bool
) -> None:
    signing = f"{part(header)}.{part(payload)}"
    signature = RSAAlgorithm(RSAAlgorithm.SHA256).sign(signing.encode(), keys.rsa)
    token = f"{signing}.{base64.urlsafe_b64encode(signature).decode().rstrip('=')}"
    for checker in checkers(keys):
        found = checker.check(token if bare else f"Bearer {token}")
        assert found is None or isinstance(found, Checked | Refusal)
        if bare:
            assert found is None


@settings(max_examples=200, deadline=None)
@given(value=st.text(st.characters(exclude_categories=()), max_size=40))
def test_any_authorization_header_gives_an_answer(keys: Keys, value: str) -> None:
    for checker in checkers(keys):
        found = checker.check(value)
        assert found is None or isinstance(found, Checked | Refusal)

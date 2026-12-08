"""The OIDC client (part E plan, decisions 14–16; Task 10): the authorization URL, the code exchange with PKCE and the
client's authentication, the ID token's checks, userinfo, and the claims the app takes. Every refusal says why (the
reason, which is logged) and never holds a token."""

import base64
import hashlib
import hmac
import http.server
import json
import threading
import time
from collections.abc import Iterator, Mapping
from dataclasses import dataclass
from datetime import datetime, timedelta
from types import SimpleNamespace
from typing import Any
from urllib.parse import parse_qs, urlsplit

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

from open_scheduler.identity import DiscoveredKeys, default_fetch
from open_scheduler.identity.keys import FETCH_EVERY, FetchError
from open_scheduler_app.oidc import client
from open_scheduler_app.oidc.client import (
    Claims,
    authorization_url,
    check_id_token,
    claims_of,
    exchange,
    fetch_userinfo,
    pkce,
)
from open_scheduler_app.oidc.discovery import Endpoints, read_endpoints
from open_scheduler_app.oidc.errors import OidcRefused, OidcUnavailable
from open_scheduler_app.oidc.providers import Provider, ProviderIn

from .oidc_provider import REMOVED, START, Fetches, IdentityProvider, s256

ISSUER = "https://id.example.test"
REDIRECT = "https://scheduler.example.test/api/app/v1/auth/oidc/corp/callback"


class Monotonic:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


@dataclass
class Setup:
    idp: IdentityProvider
    fetches: Fetches
    monotonic: Monotonic
    keys: DiscoveredKeys

    @property
    def state(self) -> Any:
        return SimpleNamespace(fetch=self.fetches)

    def provider(self, **changes: Any) -> Provider:
        given = {"slug": "corp", "name": "Corp", "issuer": ISSUER, "client_id": self.idp.client_id}
        given |= {"client_secret": self.idp.client_secret} | changes
        return Provider.of(ProviderIn.model_validate(given), id="env:corp", source="environment")

    def endpoints(self) -> Endpoints:
        return read_endpoints(self.idp.document(), ISSUER)

    def sign_in(self, provider: Provider | None = None, *, fresh: bool = False) -> tuple[str, str | None, str]:
        """Start, approve and exchange: the ID token, the access token and the nonce."""
        provider = provider or self.provider()
        verifier, challenge = pkce()
        url = authorization_url(
            provider, self.endpoints(), state="st", nonce="n-1", challenge=challenge, redirect_uri=REDIRECT, fresh=fresh
        )
        query = self.idp.approve(url)
        id_token, access = exchange(
            self.state, provider, self.endpoints(), code=query["code"], verifier=verifier, redirect_uri=REDIRECT
        )
        return id_token, access, "n-1"

    def checked(self, token: str, *, nonce: str = "n-1", now: datetime = START) -> dict[str, object]:
        return check_id_token(token, self.provider(), self.endpoints(), self.keys, nonce=nonce, now=now)


@pytest.fixture
def setup() -> Setup:
    idp = IdentityProvider(ISSUER)
    fetches = Fetches()
    fetches.add(idp)
    monotonic = Monotonic()
    keys = DiscoveredKeys(ISSUER, clock=lambda: START, monotonic=monotonic, fetch=fetches)
    return Setup(idp, fetches, monotonic, keys)


def refused(raised: pytest.ExceptionInfo[OidcRefused], code: str, reason: str, *tokens: str | None) -> None:
    assert raised.value.code == code and reason in raised.value.reason, (raised.value.code, raised.value.reason)
    for token in tokens:
        assert token is None or (token not in raised.value.reason and token not in str(raised.value))


# --- the authorization URL --------------------------------------------------------------------------------------------


def test_pkce() -> None:
    verifier, challenge = pkce()
    assert 43 <= len(verifier) <= 128 and challenge == s256(verifier) and pkce()[0] != verifier


def test_the_authorization_url(setup: Setup) -> None:
    url = authorization_url(
        setup.provider(), setup.endpoints(), state="st", nonce="nn", challenge="ch", redirect_uri=REDIRECT
    )
    parts = urlsplit(url)
    assert f"{parts.scheme}://{parts.netloc}{parts.path}" == f"{ISSUER}/authorize"
    assert parse_qs(parts.query) == {
        "response_type": ["code"],
        "client_id": ["open-scheduler"],
        "redirect_uri": [REDIRECT],
        "scope": ["openid email profile"],
        "state": ["st"],
        "nonce": ["nn"],
        "code_challenge": ["ch"],
        "code_challenge_method": ["S256"],
    }


def test_fresh_asks_to_sign_in_again(setup: Setup) -> None:
    endpoints = setup.endpoints()
    url = authorization_url(
        setup.provider(), endpoints, state="s", nonce="n", challenge="c", redirect_uri=REDIRECT, fresh=True
    )
    query = parse_qs(urlsplit(url).query)
    assert query["prompt"] == ["login"] and query["max_age"] == ["0"]


def test_an_endpoints_own_query_is_kept() -> None:
    b2c = Endpoints(
        authorization="https://b2c.example.test/authorize?p=b2c_1_signin",
        token="https://b2c.example.test/token?p=b2c_1_signin",
        userinfo=None,
        algorithms=("RS256",),
        auth_methods=("client_secret_basic",),
        pkce_methods=None,
    )
    provider = Provider.of(
        ProviderIn(slug="b2c", name="B2C", issuer="https://b2c.example.test", client_id="app"),
        id="env:b2c",
        source="environment",
    )
    url = authorization_url(provider, b2c, state="s", nonce="n", challenge="c", redirect_uri=REDIRECT)
    query = parse_qs(urlsplit(url).query)
    assert query["p"] == ["b2c_1_signin"] and query["state"] == ["s"]


# --- the exchange -----------------------------------------------------------------------------------------------------


def test_client_secret_basic_encodes_the_id_and_secret(setup: Setup) -> None:
    assert ":" in setup.idp.client_secret and "%" in setup.idp.client_secret  # pyright: ignore[reportOperatorIssue]
    id_token, access, _ = setup.sign_in()
    assert setup.idp.authenticated == ["basic"] and access is not None and id_token.count(".") == 2


def test_client_secret_post_when_the_provider_takes_only_that(setup: Setup) -> None:
    setup.idp.document_changes["token_endpoint_auth_methods_supported"] = ["client_secret_post"]
    setup.sign_in()
    assert setup.idp.authenticated == ["post"]


def test_a_public_client(setup: Setup) -> None:
    setup.idp.client_secret = None
    setup.sign_in(setup.provider(client_secret=None))
    assert setup.idp.authenticated == ["none"]


def test_a_swapped_verifier_is_refused(setup: Setup) -> None:
    provider = setup.provider()
    _, challenge = pkce()
    url = authorization_url(
        provider, setup.endpoints(), state="s", nonce="n", challenge=challenge, redirect_uri=REDIRECT
    )
    code = setup.idp.approve(url)["code"]
    other, _ = pkce()
    with pytest.raises(OidcRefused) as raised:
        exchange(setup.state, provider, setup.endpoints(), code=code, verifier=other, redirect_uri=REDIRECT)
    refused(raised, "oidc.failed", "invalid_grant", code, other)
    assert raised.value.provider_error == "invalid_grant"


def test_a_token_endpoint_error(setup: Setup) -> None:
    setup.idp.token_error = "unauthorized_client"
    with pytest.raises(OidcRefused) as raised:
        setup.sign_in()
    refused(raised, "oidc.failed", "unauthorized_client")


def test_an_unreachable_or_broken_token_endpoint_is_unavailable(setup: Setup) -> None:
    setup.idp.answers[f"{ISSUER}/token"] = FetchError("connection refused")
    with pytest.raises(OidcUnavailable):
        setup.sign_in()
    setup.idp.answers[f"{ISSUER}/token"] = b"<html>oops</html>"
    with pytest.raises(OidcUnavailable):
        setup.sign_in()


def test_an_answer_without_an_id_token(setup: Setup) -> None:
    setup.idp.answers[f"{ISSUER}/token"] = json.dumps({"access_token": "a", "token_type": "Bearer"}).encode()
    with pytest.raises(OidcRefused) as raised:
        setup.sign_in()
    refused(raised, "oidc.failed", "id_token")


class _Slow(http.server.BaseHTTPRequestHandler):
    def do_POST(self) -> None:
        if self.path == "/hang":
            time.sleep(5)
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        if self.path == "/big":
            self.wfile.write(b'{"x": "' + b"a" * (2 << 20) + b'"}')

    def log_message(self, format: str, *args: object) -> None:
        pass


@pytest.fixture
def loopback() -> Iterator[str]:
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Slow)
    server.daemon_threads = True
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{server.server_address[1]}"
    server.shutdown()
    server.server_close()


@pytest.mark.parametrize("path", ["/hang", "/big"])
def test_the_real_fetch_stops_a_slow_or_huge_token_endpoint(
    setup: Setup, loopback: str, path: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(client, "FETCH_DEADLINE", 1.0)
    endpoints = setup.endpoints()
    endpoints = Endpoints(
        authorization=endpoints.authorization,
        token=loopback + path,
        userinfo=None,
        algorithms=endpoints.algorithms,
        auth_methods=endpoints.auth_methods,
        pkce_methods=endpoints.pkce_methods,
    )
    real_fetch: Any = SimpleNamespace(fetch=default_fetch)
    began = time.monotonic()
    with pytest.raises(OidcUnavailable):
        exchange(
            real_fetch,
            setup.provider(),
            endpoints,
            code="c",
            verifier="v",
            redirect_uri=REDIRECT,
        )
    assert time.monotonic() - began < 4


# --- the ID token -----------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("alg", ["RS256", "ES256"])
def test_a_good_id_token(setup: Setup, alg: str) -> None:
    setup.idp.alg = alg
    id_token, _, nonce = setup.sign_in()
    claims = setup.checked(id_token, nonce=nonce)
    assert claims["sub"] == "subject-1" and claims["email"] == "dave@x.example"


@pytest.mark.parametrize(
    ("changes", "reason"),
    [
        ({"iss": "https://login.example.test"}, "iss"),
        ({"iss": ISSUER + "/"}, "iss"),
        ({"aud": "another-client"}, "aud"),
        ({"aud": ["open-scheduler", "another"]}, "azp"),
        ({"aud": ["open-scheduler", "another"], "azp": "another"}, "azp"),
        ({"azp": "another"}, "azp"),
        ({"exp": int((START - timedelta(minutes=2)).timestamp())}, "expired"),
        ({"iat": int((START + timedelta(minutes=2)).timestamp())}, "iat"),
        ({"nonce": "another"}, "nonce"),
        ({"sub": "s" * 300}, "sub"),
        ({"sub": ""}, "sub"),
        ({"exp": "soon"}, "exp"),
        *(({name: REMOVED}, name) for name in ("exp", "iat", "sub", "aud", "iss", "nonce")),
    ],
)
def test_an_id_token_the_app_refuses(setup: Setup, changes: dict[str, object], reason: str) -> None:
    setup.idp.token_changes.update(changes)
    token = setup.idp.id_token(nonce="n-1")
    with pytest.raises(OidcRefused) as raised:
        setup.checked(token)
    refused(raised, "oidc.failed", reason, token)


def test_within_the_leeway(setup: Setup) -> None:
    setup.idp.token_changes["exp"] = int((START - timedelta(seconds=50)).timestamp())
    setup.idp.token_changes["iat"] = int((START + timedelta(seconds=50)).timestamp())
    assert setup.checked(setup.idp.id_token(nonce="n-1"))["sub"] == "subject-1"


def test_several_audiences_with_azp(setup: Setup) -> None:
    setup.idp.token_changes.update({"aud": ["open-scheduler", "another"], "azp": "open-scheduler"})
    assert setup.checked(setup.idp.id_token(nonce="n-1"))["azp"] == "open-scheduler"


def _hand_made(header: Mapping[str, object], claims: Mapping[str, object], signature: bytes) -> str:
    def part(data: bytes) -> str:
        return base64.urlsafe_b64encode(data).rstrip(b"=").decode()

    return ".".join((part(json.dumps(header).encode()), part(json.dumps(claims).encode()), part(signature)))


def _claims(setup: Setup) -> dict[str, object]:
    return {
        "iss": ISSUER,
        "aud": "open-scheduler",
        "sub": "subject-1",
        "nonce": "n-1",
        "iat": int(START.timestamp()),
        "exp": int((START + timedelta(minutes=5)).timestamp()),
    }


def test_alg_none_and_hmac_are_refused_even_when_listed(setup: Setup) -> None:
    setup.idp.document_changes["id_token_signing_alg_values_supported"] = ["none", "HS256", "RS256"]
    unsigned = _hand_made({"alg": "none", "kid": "rsa-1"}, _claims(setup), b"")
    with pytest.raises(OidcRefused) as raised:
        setup.checked(unsigned)
    refused(raised, "oidc.failed", "alg", unsigned)
    pem = setup.idp.rsa_key.public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo
    )
    header = {"alg": "HS256", "kid": "rsa-1", "typ": "JWT"}
    signing_input = _hand_made(header, _claims(setup), b"").rsplit(".", 1)[0]
    signature = hmac.new(pem, signing_input.encode(), hashlib.sha256).digest()
    forged = signing_input + "." + base64.urlsafe_b64encode(signature).rstrip(b"=").decode()
    with pytest.raises(OidcRefused) as raised:
        setup.checked(forged)
    refused(raised, "oidc.failed", "alg", forged)


def test_an_alg_the_document_doesnt_list(setup: Setup) -> None:
    setup.idp.document_changes["id_token_signing_alg_values_supported"] = ["RS256"]
    setup.idp.alg = "ES256"
    token = setup.idp.id_token(nonce="n-1")
    with pytest.raises(OidcRefused) as raised:
        setup.checked(token)
    refused(raised, "oidc.failed", "alg", token)


def test_an_unknown_key_then_a_rotated_one(setup: Setup) -> None:
    setup.checked(setup.idp.id_token(nonce="n-1"))  # the keys fetched once
    fetched = setup.fetches.seen.count(f"{ISSUER}/jwks")
    rotated = rsa.generate_private_key(65537, 2048)
    token = setup.idp.id_token(nonce="n-1", key=rotated)  # same kid, a key the JWKS doesn't hold yet
    with pytest.raises(OidcRefused) as raised:
        setup.checked(token)
    refused(raised, "oidc.failed", "signature", token)
    setup.idp.rsa_key = rotated  # the provider publishes it
    setup.monotonic.now += FETCH_EVERY + 1
    assert setup.checked(token)["sub"] == "subject-1"
    assert setup.fetches.seen.count(f"{ISSUER}/jwks") > fetched


def test_keys_that_cant_be_read_are_unavailable(setup: Setup) -> None:
    setup.idp.answers[f"{ISSUER}/jwks"] = FetchError("refused")
    with pytest.raises(OidcUnavailable):
        setup.checked(setup.idp.id_token(nonce="n-1"))


def test_a_malformed_token(setup: Setup) -> None:
    for token in ("", "a.b", "a.b.c", "x" * 100_000, _hand_made({"alg": "RS256"}, {"sub": 1}, b"x") + ".e.f"):
        with pytest.raises(OidcRefused) as raised:
            setup.checked(token)
        assert raised.value.code == "oidc.failed"


# --- userinfo ---------------------------------------------------------------------------------------------------------


def test_userinfo_of_another_subject_is_refused(setup: Setup) -> None:
    _, access, _ = setup.sign_in()
    assert access is not None
    setup.idp.userinfo_claims = {"sub": "subject-2", "email": "eve@x.example"}
    with pytest.raises(OidcRefused) as raised:
        fetch_userinfo(setup.state, setup.endpoints(), access, "subject-1")
    refused(raised, "oidc.failed", "sub", access)


def test_userinfo_that_cant_be_read_is_unavailable(setup: Setup) -> None:
    _, access, _ = setup.sign_in()
    assert access is not None
    setup.idp.answers[f"{ISSUER}/userinfo"] = b"not json"
    with pytest.raises(OidcUnavailable):
        fetch_userinfo(setup.state, setup.endpoints(), access, "subject-1")


# --- the claims -------------------------------------------------------------------------------------------------------


def token_claims(**claims: object) -> dict[str, object]:
    return {"sub": "subject-1", **claims}


def never() -> dict[str, object]:
    raise AssertionError("userinfo read when the token had everything")


def test_everything_from_the_token(setup: Setup) -> None:
    found = claims_of(
        setup.provider(),
        token_claims(email="Dave@X.example ", email_verified=True, name="Dave", locale="de", auth_time=1_765_000_000),
        never,
    )
    assert found == Claims(
        subject="subject-1",
        email="Dave@X.example",
        email_verified=True,
        name="Dave",
        locale="de",
        groups=None,
        groups_cut=False,
        auth_time=datetime.fromtimestamp(1_765_000_000, tz=START.tzinfo),
    )


@pytest.mark.parametrize(("value", "verified"), [(True, True), ("true", True), (False, False), ("yes", False)])
def test_what_counts_as_verified(setup: Setup, value: object, verified: bool) -> None:
    found = claims_of(setup.provider(), token_claims(email="d@x.example", email_verified=value, name="D"), never)
    assert found.email_verified is verified


def test_the_email_and_its_verification_come_from_one_document(setup: Setup) -> None:
    # The token has the email but not its verification: userinfo's `email_verified` doesn't count.
    found = claims_of(
        setup.provider(),
        token_claims(email="d@x.example", name="D"),
        lambda: {"sub": "subject-1", "email": "other@x.example", "email_verified": True},
    )
    assert (found.email, found.email_verified) == ("d@x.example", False)
    # Without an email in the token, both come from userinfo.
    found = claims_of(
        setup.provider(),
        token_claims(name="D"),
        lambda: {"sub": "subject-1", "email": "u@x.example", "email_verified": "true"},
    )
    assert (found.email, found.email_verified) == ("u@x.example", True)


def test_xms_edov(setup: Setup) -> None:
    provider = setup.provider(email_verified_claim="xms_edov")
    found = claims_of(provider, token_claims(email="d@x.example", email_verified=True, xms_edov=False, name="D"), never)
    assert found.email_verified is False
    found = claims_of(provider, token_claims(email="d@x.example", xms_edov=True, name="D"), never)
    assert found.email_verified is True


def test_userinfo_failing_without_the_email_is_unavailable(setup: Setup) -> None:
    def failing() -> dict[str, object]:
        raise OidcUnavailable("userinfo is down")

    with pytest.raises(OidcUnavailable):
        claims_of(setup.provider(), token_claims(name="D"), failing)
    found = claims_of(setup.provider(), token_claims(email="d@x.example", email_verified=True), failing)
    assert found.email == "d@x.example" and found.name == "d"  # the name falls back to the email's local part


def test_a_userinfo_of_another_subject_fails_the_login(setup: Setup) -> None:
    def other() -> dict[str, object]:
        raise OidcRefused("oidc.failed", "userinfo names another sub")

    with pytest.raises(OidcRefused) as raised:
        claims_of(setup.provider(), token_claims(email="d@x.example"), other)
    assert raised.value.code == "oidc.failed"


@pytest.mark.parametrize(
    ("claims", "name"),
    [
        ({"name": "  Dave\nExample\x00 "}, "DaveExample"),
        ({"given_name": "Dave", "family_name": "Example"}, "Dave Example"),
        ({"given_name": "Dave"}, "Dave"),
        ({"preferred_username": "dave.e"}, "dave.e"),
        ({"name": "x" * 10_000}, "x" * 100),
        ({"name": 7, "preferred_username": "dave.e"}, "dave.e"),
    ],
)
def test_the_name(setup: Setup, claims: dict[str, object], name: str) -> None:
    found = claims_of(setup.provider(), token_claims(email="dave@x.example", **claims), lambda: {"sub": "subject-1"})
    assert found.name == name


def test_an_invalid_email_counts_as_none(setup: Setup) -> None:
    found = claims_of(setup.provider(), token_claims(email="not an email", email_verified=True, name="D"), never)
    assert (found.email, found.email_verified) == (None, False)


def test_a_bad_locale_is_ignored(setup: Setup) -> None:
    found = claims_of(setup.provider(), token_claims(email="d@x.example", name="D", locale="x" * 100), never)
    assert found.locale is None


GROUPS = {"groups_claim": "groups", "sync_groups": False}


def test_groups_absent_is_none_not_empty(setup: Setup) -> None:
    provider = setup.provider(**GROUPS)
    base = token_claims(email="d@x.example", name="D")
    assert claims_of(provider, base, lambda: {"sub": "subject-1"}).groups is None
    assert claims_of(provider, base | {"groups": {"a": 1}}, never).groups is None
    assert claims_of(provider, base | {"groups": []}, never).groups == ()
    assert claims_of(provider, base | {"groups": "Staff"}, never).groups == ("Staff",)
    assert claims_of(setup.provider(), base | {"groups": ["a"]}, never).groups is None  # no groups_claim


def test_groups_are_cut_and_cleaned(setup: Setup) -> None:
    provider = setup.provider(**GROUPS)
    many = [f"group {index}" for index in range(5000)]
    found = claims_of(provider, token_claims(email="d@x.example", name="D", groups=many), never)
    assert found.groups == tuple(many[:1000]) and found.groups_cut is True
    junk: list[object] = ["Staff", 7, "", "x" * 101, "bad\nname", None, " Lab ", "Staff", "lone \ud800"]
    found = claims_of(provider, token_claims(email="d@x.example", name="D", groups=junk), never)
    # Review I4: unreadable entries make the list partial (the sync adds, removes nothing); duplicates don't.
    assert found.groups == ("Staff", "Lab") and found.groups_cut is True
    found = claims_of(provider, token_claims(email="d@x.example", name="D", groups=["Staff", " Staff "]), never)
    assert found.groups == ("Staff",) and found.groups_cut is False
    found = claims_of(provider, token_claims(email="d@x.example", name="D", groups=[{"name": "Staff"}, 7]), never)
    assert found.groups is None  # nothing readable: absent, not empty
    found = claims_of(provider, token_claims(email="d@x.example", name="D", groups=[]), never)
    assert found.groups == () and found.groups_cut is False  # empty is empty


def test_userinfo_is_read_for_missing_groups_only_when_asked(setup: Setup) -> None:
    provider = setup.provider(**GROUPS)
    found = claims_of(
        provider, token_claims(email="d@x.example", name="D"), lambda: {"sub": "subject-1", "groups": ["Lab"]}
    )
    assert found.groups == ("Lab",)

    def failing() -> dict[str, object]:
        raise OidcUnavailable("down")

    found = claims_of(provider, token_claims(email="d@x.example", name="D"), failing)
    assert found.groups is None  # a failed userinfo: the groups count as absent


def test_the_whole_flow_reads_userinfo_through_the_endpoint(setup: Setup) -> None:
    setup.idp.claims = {"name": "Dave"}  # the token lacks the email
    setup.idp.userinfo_claims = {"sub": "subject-1", "email": "dave@x.example", "email_verified": True}
    id_token, access, nonce = setup.sign_in()
    checked = setup.checked(id_token, nonce=nonce)
    assert access is not None
    found = claims_of(
        setup.provider(), checked, lambda: fetch_userinfo(setup.state, setup.endpoints(), access, str(checked["sub"]))
    )
    assert (found.email, found.email_verified, found.name) == ("dave@x.example", True, "Dave")
    assert setup.idp.userinfo_reads == 1


def test_auth_time_comes_from_the_id_token_only(setup: Setup) -> None:
    """Review M5: `auth_time` decides a recent confirmation, so it's read from the signed ID token, never userinfo."""
    provider = setup.provider()
    info = {"sub": "subject-1", "email": "d@x.example", "auth_time": 1_700_000_000}
    found = claims_of(provider, token_claims(), lambda: info)
    assert found.email == "d@x.example" and found.auth_time is None
    found = claims_of(provider, token_claims(email="d@x.example", name="D", auth_time=1_700_000_000), never)
    assert found.auth_time is not None and found.auth_time.timestamp() == 1_700_000_000

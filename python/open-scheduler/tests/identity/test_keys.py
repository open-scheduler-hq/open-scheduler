"""The key sources (M6 spec §2.2): PEM keys, a secret, a JWKS with its cache and limits, and OpenID discovery. A key is
offered only to the algorithms it fits; a JWKS is fetched at the first token, kept for an hour, fetched again at most
once every 30 seconds for an unknown `kid`, a failed signature or after a failure, and given up 24 hours after its last
good fetch."""

import base64
import json
import logging
import threading
import time
from functools import partial
from typing import Any

import pytest
from cryptography.hazmat.primitives import serialization

from open_scheduler.identity import (
    DiscoveredKeys,
    FetchError,
    JwksKeys,
    KeysUnavailable,
    SecretKey,
    StaticKeys,
    default_fetch,
    http_problem,
)

from ..service.receivers import Resolver
from .conftest import Clock, Keys, Reply, Server, Tls, jwk, pem, private_jwk, sign, signed_by

KEY_ALGORITHMS = ["RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512", "EdDSA"]
HOUR = 3600.0


def ring(server: Server, clock: Clock, url: str | None = None, **given: Any) -> JwksKeys:
    options: dict[str, Any] = {"allow_http": True, "clock": clock.now, "monotonic": clock.monotonic, **given}
    return JwksKeys(url or server.base + "/certs", **options)


def fetches(server: Server, path: str = "/certs") -> int:
    return server.requests.count(path)


# --- every algorithm finds its key ----------------------------------------------------------------------------------


@pytest.mark.parametrize("alg", KEY_ALGORITHMS)
@pytest.mark.parametrize("source", ["pem", "jwks", "jwks-with-alg"])
def test_every_default_key_algorithm_finds_its_key(
    keys: Keys, server: Server, clock: Clock, alg: str, source: str
) -> None:
    signer = keys.for_algorithm(alg)
    token = sign(signer, alg, kid="k1")
    everyone = [keys.rsa, keys.p256, keys.p384, keys.p521, keys.ed25519]
    if source == "pem":
        found = StaticKeys([pem(key) for key in everyone]).candidates(None, alg)
    else:
        own = alg if source == "jwks-with-alg" else None
        server.jwks(*[jwk(key, kid="k1", alg=own) if key is signer else jwk(key, kid=f"other{n}")
                      for n, key in enumerate(everyone)])  # fmt: skip
        found = ring(server, clock).candidates("k1", alg)
    assert any(signed_by(token, candidate.key, alg) for candidate in found)


@pytest.mark.parametrize("alg", ["HS256", "HS384", "HS512"])
def test_every_default_hmac_algorithm_finds_a_secret_of_64_bytes(alg: str) -> None:
    secret = b"k" * 64
    [candidate] = SecretKey(secret).candidates(None, alg)
    assert signed_by(sign(secret, alg), candidate.key, alg)


def test_a_secret_is_offered_only_to_the_hmac_it_is_long_enough_for() -> None:
    offered = {
        n: [a for a in ("HS256", "HS384", "HS512") if SecretKey(b"k" * n).candidates(None, a)] for n in (32, 48, 64)
    }
    assert offered == {32: ["HS256"], 48: ["HS256", "HS384"], 64: ["HS256", "HS384", "HS512"]}
    assert SecretKey(b"k" * 64).candidates(None, "RS256") == []


# --- PEM keys ---------------------------------------------------------------------------------------------------------


def test_a_token_signed_by_either_of_two_pems_has_a_candidate(keys: Keys) -> None:
    static = StaticKeys([pem(keys.rsa), pem(keys.rsa_other)])
    for signer in (keys.rsa, keys.rsa_other):
        token = sign(signer, "RS256")
        assert any(signed_by(token, c.key, "RS256") for c in static.candidates(None, "RS256"))
    assert not any(signed_by(sign(keys.p256, "ES256"), c.key, "ES256") for c in static.candidates(None, "ES256"))


def test_an_rsa_key_of_1024_bits_is_refused_when_loaded(keys: Keys) -> None:
    with pytest.raises(ValueError, match="2048"):
        StaticKeys([pem(keys.rsa_1024)])


def test_what_isnt_a_public_key_is_refused_without_quoting_it(keys: Keys) -> None:
    private = keys.rsa.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
    ).decode()
    for wrong in (private, "-----BEGIN PUBLIC KEY-----\nnot a key\n-----END PUBLIC KEY-----\n", "secret-ish"):
        with pytest.raises(ValueError) as refused:
            StaticKeys([wrong])
        assert wrong.strip()[-40:] not in str(refused.value)


def test_keys_are_offered_only_to_the_algorithms_they_fit(keys: Keys) -> None:
    static = StaticKeys([pem(keys.rsa), pem(keys.p384), pem(keys.ed25519)])
    assert len(static.candidates(None, "ES384")) == 1
    assert static.candidates(None, "ES256") == []  # P-384 isn't P-256
    assert static.candidates(None, "ES512") == []
    assert len(static.candidates(None, "EdDSA")) == 1
    assert len(static.candidates(None, "PS512")) == 1  # the RSA key only
    assert static.candidates(None, "HS256") == []  # a public key is never an HMAC secret
    assert [c.key for c in static.candidates(None, "RS256")] == [c.key for c in static.candidates(None, "PS256")]


# --- a JWKS: fetching and its limits ----------------------------------------------------------------------------------


def test_the_first_token_fetches_and_the_keys_are_kept_for_an_hour(keys: Keys, server: Server, clock: Clock) -> None:
    server.jwks(jwk(keys.rsa, kid="a"))
    jwks = ring(server, clock)
    assert server.requests == []  # made: nothing fetched yet
    assert len(jwks.candidates("a", "RS256")) == 1
    clock.advance(HOUR - 1)
    jwks.candidates("a", "RS256")
    assert fetches(server) == 1
    clock.advance(1)
    jwks.candidates("a", "RS256")
    assert fetches(server) == 2


def test_an_unknown_kid_fetches_once_then_not_again_for_30_seconds(keys: Keys, server: Server, clock: Clock) -> None:
    server.jwks(jwk(keys.rsa, kid="a"))
    jwks = ring(server, clock)
    jwks.candidates("a", "RS256")
    clock.advance(30)  # fetches are at least 30 seconds apart, the first one's too
    for n in range(100):
        assert jwks.candidates(f"made-up-{n}", "RS256") == []
    assert fetches(server) == 2  # the first token's, and one for the first unknown kid
    clock.advance(29)
    jwks.candidates("made-up-again", "RS256")
    assert fetches(server) == 2
    clock.advance(1)
    jwks.candidates("made-up-again", "RS256")
    assert fetches(server) == 3


def test_after_a_failed_fetch_the_next_waits_30_seconds(keys: Keys, server: Server, clock: Clock) -> None:
    server.jwks(jwk(keys.rsa, kid="a"))
    jwks = ring(server, clock)
    jwks.candidates("a", "RS256")
    server.replies["/certs"] = Reply(500, b"down")
    clock.advance(HOUR)
    assert len(jwks.candidates("a", "RS256")) == 1  # the fetch failed: the keys there are
    clock.advance(29)
    jwks.candidates("a", "RS256")
    assert fetches(server) == 2
    clock.advance(1)
    jwks.candidates("a", "RS256")
    assert fetches(server) == 3


def test_a_reused_kid_is_fetched_again_after_its_signature_failed(keys: Keys, server: Server, clock: Clock) -> None:
    server.jwks(jwk(keys.rsa, kid="a"))
    jwks = ring(server, clock)
    old = sign(keys.rsa, "RS256", kid="a")
    assert any(signed_by(old, c.key, "RS256") for c in jwks.candidates("a", "RS256"))
    server.jwks(jwk(keys.rsa_other, kid="a"))  # the provider rotated, and kept the kid
    new = sign(keys.rsa_other, "RS256", kid="a")
    clock.advance(31)
    assert not any(signed_by(new, c.key, "RS256") for c in jwks.candidates("a", "RS256"))  # this request is refused
    jwks.note_failure("a")
    assert fetches(server) == 2
    assert any(signed_by(new, c.key, "RS256") for c in jwks.candidates("a", "RS256"))  # the next one passes
    jwks.note_failure("a")  # within 30 seconds: no fetch
    jwks.note_failure("unknown")  # a kid it doesn't hold: nothing to refetch for
    assert fetches(server) == 2


@pytest.mark.parametrize(
    ("reply", "logged"),
    [
        (Reply(500, b"down"), "500"),
        (Reply(302, b"", {"location": "https://elsewhere.example.com/certs"}), "redirect"),
        (Reply(body=b"{" + b" " * (1 << 20) + b"}"), "1 MiB"),
        (Reply(body=b"<html>"), "JSON"),
        (Reply(body=b'["keys"]'), "keys"),
        (Reply(body=b'{"keys": {}}'), "keys"),
    ],
    ids=["500", "redirect", "too-big", "not-json", "not-an-object", "keys-not-a-list"],
)
def test_a_failed_fetch_keeps_the_keys_and_is_logged(
    keys: Keys, server: Server, clock: Clock, reply: Reply, logged: str, caplog: pytest.LogCaptureFixture
) -> None:
    server.jwks(jwk(keys.rsa, kid="a"))
    jwks = ring(server, clock)
    jwks.candidates("a", "RS256")
    server.replies["/certs"] = reply
    clock.advance(HOUR)
    with caplog.at_level(logging.WARNING, "open_scheduler.identity"):
        assert len(jwks.candidates("a", "RS256")) == 1
    assert fetches(server) == 2
    assert logged in caplog.text
    assert "JWKS" in caplog.text


def test_a_fetch_that_drips_past_its_deadline_fails(server: Server) -> None:
    server.replies["/slow"] = Reply(body=b'{"keys": []}', drip=0.2)
    began = time.monotonic()
    with pytest.raises(OSError, match="deadline"):
        default_fetch(server.base + "/slow", deadline_s=0.5)
    assert time.monotonic() - began < 1.5


def test_a_fetch_reads_at_most_its_limit(server: Server) -> None:
    server.replies["/big"] = Reply(body=b"x" * 101)
    assert default_fetch(server.base + "/big", limit=101) == b"x" * 101
    with pytest.raises(OSError, match="more than"):
        default_fetch(server.base + "/big", limit=100)


@pytest.mark.parametrize(
    "headers",
    [{"Authorization": "Bearer s3cret\r\nX-Injected: 1"}, {"Authorization": "Bearer s3cret\x00"}, {"X\nY": "s3cret"}],
)
def test_a_header_with_a_line_break_or_nul_is_refused_without_its_value(headers: dict[str, str]) -> None:
    """Refused before anything is sent, and the error (which may be logged) never quotes the secret."""
    with pytest.raises(ValueError, match="line break or NUL") as refused:
        default_fetch("https://keys.invalid/token", headers=headers)
    assert "s3cret" not in str(refused.value)


def test_only_http_and_https_are_fetched(tmp_path: Any) -> None:
    secret = tmp_path / "keys.json"
    secret.write_text('{"keys": []}')
    for url in (secret.as_uri(), "ftp://example.com/keys", "data:application/json,{}"):
        with pytest.raises(OSError, match="http"):
            default_fetch(url)


def test_tls_needs_a_trusted_certificate(tls: Tls, monkeypatch: pytest.MonkeyPatch) -> None:
    tls.server.jwks()
    with pytest.raises(OSError, match="certificate"):
        default_fetch(tls.server.base + "/certs")
    monkeypatch.setenv("SSL_CERT_FILE", str(tls.ca_file))  # as an operator names a company CA
    assert json.loads(default_fetch(tls.server.base + "/certs")) == {"keys": []}


def test_keys_24_hours_past_their_last_good_fetch_are_given_up(keys: Keys, server: Server, clock: Clock) -> None:
    server.jwks(jwk(keys.rsa, kid="a"))
    jwks = ring(server, clock)
    jwks.candidates("a", "RS256")
    server.replies["/certs"] = Reply(500, b"down")
    clock.advance(24 * HOUR)
    assert len(jwks.candidates("a", "RS256")) == 1  # 24 hours exactly: still kept
    clock.advance(1)
    with pytest.raises(KeysUnavailable) as unavailable:
        jwks.candidates("a", "RS256")
    assert unavailable.value.code == "identity.keys_unavailable"
    assert unavailable.value.status == 503
    assert unavailable.value.headers == {"Retry-After": "30"}


def test_without_keys_the_answer_is_503(server: Server, clock: Clock) -> None:
    server.replies["/certs"] = Reply(500, b"down")
    jwks = ring(server, clock)
    with pytest.raises(KeysUnavailable):
        jwks.candidates("a", "RS256")
    with pytest.raises(KeysUnavailable):  # within 30 seconds: no fetch, still none
        jwks.candidates("a", "RS256")
    assert fetches(server) == 1


def test_a_cold_start_makes_one_request_that_every_thread_waits_for(keys: Keys, server: Server) -> None:
    hold = threading.Event()
    server.jwks(jwk(keys.rsa, kid="a"))
    server.replies["/certs"].hold = hold
    jwks = JwksKeys(server.base + "/certs", allow_http=True)
    found: list[int] = []
    failed: list[BaseException] = []

    def ask() -> None:
        try:
            found.append(len(jwks.candidates("a", "RS256")))
        except BaseException as error:  # reported below
            failed.append(error)

    threads = [threading.Thread(target=ask) for _ in range(20)]
    for thread in threads:
        thread.start()
    server.wait_for(1)
    time.sleep(0.2)  # the others are waiting by now
    hold.set()
    for thread in threads:
        thread.join(10)
    assert (failed, found, fetches(server)) == ([], [1] * 20, 1)


def test_with_keys_a_thread_doesnt_wait_for_a_fetch_under_way(keys: Keys, server: Server, clock: Clock) -> None:
    server.jwks(jwk(keys.rsa, kid="a"))
    jwks = ring(server, clock)
    jwks.candidates("a", "RS256")
    hold = threading.Event()
    server.replies["/certs"].hold = hold
    clock.advance(HOUR)
    refetching = threading.Thread(target=jwks.candidates, args=("a", "RS256"))
    refetching.start()
    try:
        server.wait_for(2)
        began = time.monotonic()
        assert len(jwks.candidates("a", "RS256")) == 1
        assert time.monotonic() - began < 0.5
    finally:
        hold.set()
        refetching.join(10)


# --- a JWKS: what it holds --------------------------------------------------------------------------------------------


def test_only_public_signature_keys_are_kept_one_by_one(
    keys: Keys, server: Server, clock: Clock, caplog: pytest.LogCaptureFixture
) -> None:
    good = jwk(keys.rsa, kid="good")
    secret = base64.urlsafe_b64encode(b"k" * 32).decode().rstrip("=")
    server.jwks(
        jwk(keys.rsa, kid="enc", use="enc"),
        {"kty": "oct", "kid": "oct", "k": secret},
        private_jwk(keys.rsa, kid="private"),
        {"kty": "RSA", "kid": "malformed", "n": "!!", "e": "AQAB"},
        {"kty": "RSA", "kid": "missing-e", "n": good["n"]},
        {"kty": "EC", "kid": "k1-curve", "crv": "secp256k1", "x": "AA", "y": "AA"},
        {"kty": "XYZ", "kid": "unknown"},
        "not an object",
        jwk(keys.rsa_1024, kid="short"),
        jwk(keys.rsa, kid=42),
        good,
        jwk(keys.p256, kid="sig", use="sig"),
    )
    jwks = ring(server, clock)
    with caplog.at_level(logging.INFO, "open_scheduler.identity"):
        held = {kid: len(jwks.candidates(kid, alg)) for kid, alg in [
            ("enc", "RS256"), ("oct", "HS256"), ("private", "RS256"), ("malformed", "RS256"), ("missing-e", "RS256"),
            ("k1-curve", "ES256"), ("short", "RS256"), ("good", "RS256"), ("sig", "ES256"),
        ]}  # fmt: skip
    assert held == {
        "enc": 0, "oct": 0, "private": 0, "malformed": 0, "missing-e": 0, "k1-curve": 0, "short": 0, "good": 1, "sig": 1
    }  # fmt: skip
    assert "2048" in caplog.text  # the short key is named in the log
    assert len(jwks.candidates(None, "RS256")) == 1  # the kid-less look finds the good RSA key only


def test_a_key_whose_alg_differs_from_the_tokens_is_not_offered(keys: Keys, server: Server, clock: Clock) -> None:
    server.jwks(jwk(keys.rsa, kid="a", alg="PS256"), jwk(keys.rsa, kid="b"))
    jwks = ring(server, clock)
    assert jwks.candidates("a", "RS256") == []
    assert len(jwks.candidates("a", "PS256")) == 1
    assert len(jwks.candidates("b", "RS512")) == 1  # no alg of its own: any it fits
    assert jwks.candidates("a", "ES256") == []


def test_a_kid_of_an_rsa_key_isnt_offered_to_es256(keys: Keys, server: Server, clock: Clock) -> None:
    server.jwks(jwk(keys.rsa, kid="a"))
    assert ring(server, clock).candidates("a", "ES256") == []


def test_a_token_without_kid_gets_at_most_10_candidates(keys: Keys, server: Server, clock: Clock) -> None:
    server.jwks(*[jwk(keys.rsa, kid=f"k{n}") for n in range(12)], jwk(keys.rsa_other))
    assert len(ring(server, clock).candidates(None, "RS256")) == 10


# --- http, and the hosts it may go to ---------------------------------------------------------------------------------


def test_http_is_refused_unless_allowed(keys: Keys, server: Server, clock: Clock) -> None:
    server.jwks(jwk(keys.rsa, kid="a"))
    with pytest.raises(KeysUnavailable):
        ring(server, clock, allow_http=False).candidates("a", "RS256")
    assert server.requests == []
    assert len(ring(server, clock, allow_http=True).candidates("a", "RS256")) == 1  # 127.0.0.1 is no global address


def test_http_goes_only_to_hosts_whose_addresses_are_all_non_global(monkeypatch: pytest.MonkeyPatch) -> None:
    Resolver(
        monkeypatch,
        {
            "keycloak": ["10.0.0.5"],
            "cgnat": ["100.64.0.1"],
            "public": ["93.184.215.14"],
            "sixtofour": ["2002:808:808::1"],  # 6to4 of 8.8.8.8
            "mixed": ["10.0.0.5", "93.184.215.14"],
            "nowhere": [],
        },
    )
    assert http_problem("http://keycloak:8080/certs") is None
    assert http_problem("http://cgnat/certs") is None
    for host in ("public", "sixtofour", "mixed"):
        problem = http_problem(f"http://{host}/certs")
        assert problem is not None and "global" in problem
    problem = http_problem("http://nowhere/certs")
    assert problem is not None and "resolve" in problem


# --- discovery --------------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("slash", ["", "/"])
def test_discovery_reads_the_issuers_document(keys: Keys, server: Server, clock: Clock, slash: str) -> None:
    issuer = server.base + "/realms/acme" + slash
    server.json("/realms/acme/.well-known/openid-configuration", {"issuer": issuer, "jwks_uri": server.base + "/certs"})
    server.jwks(jwk(keys.rsa, kid="a"))
    discovered = DiscoveredKeys(issuer, allow_http=True, clock=clock.now, monotonic=clock.monotonic)
    assert server.requests == []  # made: no I/O
    assert len(discovered.candidates("a", "RS256")) == 1
    assert server.requests == ["/realms/acme/.well-known/openid-configuration", "/certs"]


@pytest.mark.parametrize(
    ("document", "logged"),
    [
        ({"issuer": "https://evil.example.com", "jwks_uri": "{base}/certs"}, "issuer"),
        ({"issuer": "{issuer}", "jwks_uri": "file:///etc/passwd"}, "jwks_uri"),
        ({"issuer": "{issuer}"}, "jwks_uri"),
        ({"issuer": "{issuer}", "jwks_uri": 42}, "jwks_uri"),
        (["not", "an", "object"], "document"),
    ],
    ids=["another-issuer", "file-uri", "no-uri", "uri-not-text", "not-an-object"],
)
def test_a_document_that_cant_be_trusted_gives_no_keys(
    keys: Keys, server: Server, clock: Clock, document: Any, logged: str, caplog: pytest.LogCaptureFixture
) -> None:
    issuer = server.base + "/realms/acme"
    text = json.dumps(document).replace("{base}", server.base).replace("{issuer}", issuer)
    server.replies["/realms/acme/.well-known/openid-configuration"] = Reply(body=text.encode())
    server.jwks(jwk(keys.rsa, kid="a"))
    discovered = DiscoveredKeys(issuer, allow_http=True, clock=clock.now, monotonic=clock.monotonic)
    with caplog.at_level(logging.WARNING, "open_scheduler.identity"), pytest.raises(KeysUnavailable):
        discovered.candidates("a", "RS256")
    assert logged in caplog.text
    assert "/certs" not in server.requests


def test_an_https_issuers_http_jwks_uri_is_refused(
    keys: Keys,
    tls: Tls,
    clock: Clock,
    server: Server,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    monkeypatch.setenv("SSL_CERT_FILE", str(tls.ca_file))
    issuer = tls.server.base
    tls.server.json("/.well-known/openid-configuration", {"issuer": issuer, "jwks_uri": server.base + "/certs"})
    server.jwks(jwk(keys.rsa, kid="a"))
    discovered = DiscoveredKeys(issuer, clock=clock.now, monotonic=clock.monotonic)
    with caplog.at_level(logging.WARNING, "open_scheduler.identity"), pytest.raises(KeysUnavailable):
        discovered.candidates("a", "RS256")
    assert "jwks_uri" in caplog.text
    assert server.requests == []
    tls.server.json("/.well-known/openid-configuration", {"issuer": issuer, "jwks_uri": tls.server.base + "/certs"})
    tls.server.jwks(jwk(keys.rsa, kid="a"))
    clock.advance(30)
    assert len(discovered.candidates("a", "RS256")) == 1  # over TLS, with the operator's CA


def test_a_failed_jwks_fetch_reads_the_document_again(keys: Keys, server: Server, clock: Clock) -> None:
    issuer = server.base
    server.json("/.well-known/openid-configuration", {"issuer": issuer, "jwks_uri": server.base + "/certs"})
    server.jwks(jwk(keys.rsa, kid="a"))
    discovered = DiscoveredKeys(issuer, allow_http=True, clock=clock.now, monotonic=clock.monotonic)
    discovered.candidates("a", "RS256")
    server.json("/.well-known/openid-configuration", {"issuer": issuer, "jwks_uri": server.base + "/v2/certs"})
    server.replies["/certs"] = Reply(404, b"moved")
    server.jwks(jwk(keys.rsa_other, kid="b"), path="/v2/certs")
    clock.advance(HOUR)
    assert len(discovered.candidates("b", "RS256")) == 1
    doc = "/.well-known/openid-configuration"
    assert server.requests == [doc, "/certs", "/certs", doc, "/v2/certs"]


def test_a_fetcher_can_be_given(keys: Keys, clock: Clock) -> None:
    asked: list[str] = []

    def fetch(url: str) -> bytes:
        asked.append(url)
        return json.dumps({"keys": [jwk(keys.rsa, kid="a")]}).encode()

    jwks = JwksKeys("https://login.example.com/certs", clock=clock.now, monotonic=clock.monotonic, fetch=fetch)
    assert len(jwks.candidates("a", "RS256")) == 1
    assert asked == ["https://login.example.com/certs"]


def test_a_shorter_deadline_can_be_given(server: Server, clock: Clock) -> None:
    server.replies["/certs"] = Reply(body=b'{"keys": []}', drip=0.2)
    jwks = ring(server, clock, fetch=partial(default_fetch, deadline_s=0.3))
    began = time.monotonic()
    with pytest.raises(KeysUnavailable):
        jwks.candidates("a", "RS256")
    assert time.monotonic() - began < 1.5


# --- review fixes -----------------------------------------------------------------------------------------------------


def test_an_entry_whose_kty_isnt_text_is_skipped_and_the_rest_used(keys: Keys, clock: Clock) -> None:
    def fetch(url: str) -> bytes:
        return json.dumps({"keys": [{"kty": []}, {"kty": {"RSA": 1}}, jwk(keys.rsa, kid="a")]}).encode()

    jwks = JwksKeys("https://login.example.com/certs", clock=clock.now, monotonic=clock.monotonic, fetch=fetch)
    assert len(jwks.candidates("a", "RS256")) == 1


class Flaky:
    """A host's fetcher whose errors aren't OSErrors (an HTTP library's own), after `good` answers."""

    def __init__(self, keys: Keys, good: int) -> None:
        self.keys, self.good, self.asked = keys, good, 0

    def __call__(self, url: str) -> bytes:
        self.asked += 1
        if self.asked > self.good:
            raise RuntimeError("ConnectError: the identity provider is down")
        return json.dumps({"keys": [jwk(self.keys.rsa, kid="a")]}).encode()


def test_a_fetcher_raising_anything_counts_as_a_failed_fetch(keys: Keys, clock: Clock) -> None:
    timing: dict[str, Any] = {"clock": clock.now, "monotonic": clock.monotonic}
    kept = JwksKeys("https://login.example.com/certs", fetch=Flaky(keys, good=1), **timing)
    assert len(kept.candidates("a", "RS256")) == 1
    clock.advance(HOUR + 1)  # time to fetch again, which fails: the keys there are stay in use
    assert len(kept.candidates("a", "RS256")) == 1
    with pytest.raises(KeysUnavailable):
        JwksKeys("https://login.example.com/certs", fetch=Flaky(keys, good=0), **timing).candidates("a", "RS256")
    with pytest.raises(KeysUnavailable):
        DiscoveredKeys("https://login.example.com", fetch=Flaky(keys, good=0), **timing).candidates("a", "RS256")


def test_one_pem_text_may_hold_several_keys(keys: Keys) -> None:
    static = StaticKeys([pem(keys.rsa) + "\n" + pem(keys.p256)])
    assert len(static.candidates(None, "RS256")) == 1
    assert len(static.candidates(None, "ES256")) == 1
    with pytest.raises(ValueError, match="key 2 isn't a PEM public key"):
        StaticKeys([pem(keys.rsa) + "\n-----BEGIN PUBLIC KEY-----\nbm90IGEga2V5\n-----END PUBLIC KEY-----\n"])


def test_a_secret_never_shows_in_a_candidates_repr() -> None:
    secret = b"hunter2-" * 8
    shown = repr(SecretKey(secret).candidates(None, "HS256"))
    assert "hunter2" not in shown


# --- for the app's login (M7 part B, decisions 9 and 10) -------------------------------------------------------------


def test_metadata_is_the_whole_discovery_document(keys: Keys, server: Server, clock: Clock) -> None:
    issuer = server.base
    document = {
        "issuer": issuer,
        "jwks_uri": server.base + "/certs",
        "authorization_endpoint": server.base + "/auth",
        "token_endpoint": server.base + "/token",
    }
    server.json("/.well-known/openid-configuration", document)
    server.jwks(jwk(keys.rsa, kid="a"))
    discovered = DiscoveredKeys(issuer, allow_http=True, clock=clock.now, monotonic=clock.monotonic)
    metadata = discovered.metadata()  # read first, as none was
    assert dict(metadata) == document
    with pytest.raises(TypeError):
        metadata["token_endpoint"] = "https://evil.example.com"  # type: ignore[index]
    assert len(discovered.candidates("a", "RS256")) == 1
    assert server.requests.count("/.well-known/openid-configuration") == 1


def test_metadata_through_a_fetcher_of_the_hosts_own(clock: Clock) -> None:
    def fetch(url: str) -> bytes:
        assert url == "https://login.example.com/.well-known/openid-configuration"
        return json.dumps(
            {"issuer": "https://login.example.com", "jwks_uri": "https://login.example.com/certs"}
        ).encode()

    discovered = DiscoveredKeys("https://login.example.com", clock=clock.now, monotonic=clock.monotonic, fetch=fetch)
    assert discovered.metadata()["jwks_uri"] == "https://login.example.com/certs"


def test_metadata_that_couldnt_be_read_is_keys_unavailable(server: Server, clock: Clock) -> None:
    discovered = DiscoveredKeys(server.base, allow_http=True, clock=clock.now, monotonic=clock.monotonic)
    with pytest.raises(KeysUnavailable):
        discovered.metadata()
    server.json("/.well-known/openid-configuration", {"issuer": "https://evil.example.com", "jwks_uri": "x"})
    clock.advance(30)
    with pytest.raises(KeysUnavailable):
        discovered.metadata()  # another issuer's document is never handed out


def test_a_form_is_posted_with_its_headers(server: Server) -> None:
    server.json("/token", {"access_token": "t"})
    body = default_fetch(
        server.base + "/token",
        form={"grant_type": "authorization_code", "code": "a b&c"},
        headers={"Authorization": "Basic Y2xpZW50OnNlY3JldA=="},
    )
    assert json.loads(body) == {"access_token": "t"}
    [(path, headers, sent)] = server.posted
    assert path == "/token"
    assert headers["content-type"] == "application/x-www-form-urlencoded"
    assert headers["authorization"] == "Basic Y2xpZW50OnNlY3JldA=="
    assert sent == b"grant_type=authorization_code&code=a+b%26c"


def test_headers_go_on_a_get_too_but_never_a_content_type(server: Server) -> None:
    server.json("/userinfo", {"sub": "alice"})
    assert json.loads(default_fetch(server.base + "/userinfo", headers={"Authorization": "Bearer t"})) == {
        "sub": "alice"
    }
    assert server.posted == []
    for name in ("Content-Type", "content-type"):
        with pytest.raises(ValueError, match="Content-Type"):
            default_fetch(server.base + "/token", form={"a": "b"}, headers={name: "text/plain"})


def test_an_error_answer_keeps_its_status_and_the_start_of_its_body(server: Server) -> None:
    body = json.dumps({"error": "invalid_grant", "pad": "x" * 4096})
    server.replies["/token"] = Reply(400, body.encode())
    with pytest.raises(FetchError) as caught:
        default_fetch(server.base + "/token", form={"grant_type": "authorization_code"})
    assert caught.value.status == 400
    assert caught.value.body is not None and caught.value.body.startswith('{"error": "invalid_grant"')
    assert len(caught.value.body.encode()) <= 2048
    assert "invalid_grant" not in str(caught.value)
    assert str(caught.value) == "the answer was 400"


def test_a_body_that_isnt_utf8_is_decoded_with_replacement(server: Server) -> None:
    server.replies["/token"] = Reply(401, b"\xff\xfebad")
    with pytest.raises(FetchError) as caught:
        default_fetch(server.base + "/token", form={})
    assert caught.value.status == 401
    assert caught.value.body == "\ufffd\ufffdbad"


def test_a_failure_without_an_answer_has_no_status(clock: Clock) -> None:
    with pytest.raises(FetchError) as caught:
        default_fetch("http://127.0.0.1:9/token", form={"a": "b"}, deadline_s=1)
    assert (caught.value.status, caught.value.body) == (None, None)


def test_a_posted_form_isnt_redirected(server: Server) -> None:
    server.replies["/token"] = Reply(307, b"", headers={"Location": server.base + "/elsewhere"})
    with pytest.raises(FetchError, match="redirect") as caught:
        default_fetch(server.base + "/token", form={"a": "b"})
    assert caught.value.status == 307
    assert "/elsewhere" not in server.requests

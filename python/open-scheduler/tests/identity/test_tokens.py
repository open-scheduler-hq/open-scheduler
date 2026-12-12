"""`TokenChecker` (M6 spec §2.1, §2.3, §2.6): a bearer JWT checked against the settings and a key ring, into a
`Checked` (the user, the tenant, when it expires) or a `Refusal` with its reason; None when there's no token. Tokens
are signed with real times: PyJWT checks `exp`, `nbf` and `iat` against the real clock."""

import base64
import json
import time
from collections.abc import Sequence
from datetime import UTC, datetime
from typing import Any

import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from jwt.algorithms import RSAAlgorithm

from open_scheduler.identity import JwtSettings, KeyCandidate, SecretKey, StaticKeys, claim_value
from open_scheduler.identity.tokens import Checked, Refusal, TokenChecker

from .conftest import Keys, pem

ISSUER = "https://login.example.com/realms/acme"
AUDIENCE = "open-scheduler"
SECRET = b"s" * 32

MALFORMED = Refusal("the token is malformed")
EXPIRED = Refusal("the token has expired")
NOT_YET = Refusal("the token is not valid yet")
SIGNATURE = Refusal("the token's signature is not valid")
ISSUER_REFUSED = Refusal("the token is from another issuer")
AUDIENCE_REFUSED = Refusal("the token is for another audience")
REQUIRED = Refusal("the token lacks a required claim")
ALGORITHM = Refusal("the token's algorithm is not allowed")
NO_KEY = Refusal("the token has no key that fits")
NO_USER = Refusal("the token has no user")
NO_TENANT = Refusal("the token has no tenant")
TOO_MANY = Refusal("the token has too many groups")


def settings(**given: Any) -> JwtSettings:
    values: dict[str, Any] = {"issuer": ISSUER, "audience": (AUDIENCE,), "public_keys": ("unused",), **given}
    return JwtSettings(**values)


def claims(**given: Any) -> dict[str, Any]:
    now = int(time.time())
    found: dict[str, Any] = {"iss": ISSUER, "aud": AUDIENCE, "sub": "alice", "iat": now, "exp": now + 300, **given}
    return {name: value for name, value in found.items() if value is not ...}


def token(key: Any, alg: str = "RS256", headers: dict[str, Any] | None = None, **given: Any) -> str:
    return jwt.encode(claims(**given), key, algorithm=alg, headers=headers)


def bearer(value: str) -> str:
    return f"Bearer {value}"


class Recorded:
    """A key ring over given candidates that records the failures noted."""

    def __init__(self, *candidates: KeyCandidate) -> None:
        self.found = list(candidates)
        self.failures: list[str | None] = []

    def candidates(self, kid: str | None, alg: str) -> Sequence[KeyCandidate]:
        return [c for c in self.found if (kid is None or c.kid == kid) and (c.alg is None or c.alg == alg)]

    def note_failure(self, kid: str | None) -> None:
        self.failures.append(kid)


@pytest.fixture
def checker(keys: Keys) -> TokenChecker:
    return TokenChecker(settings(), StaticKeys([pem(keys.rsa), pem(keys.p256)]))


def part(value: object) -> str:
    data = value if isinstance(value, bytes) else json.dumps(value).encode()
    return base64.urlsafe_b64encode(data).decode().rstrip("=")


def raw(header: object, payload: object, signature: bytes = b"sig") -> str:
    return f"{part(header)}.{part(payload)}.{part(signature)}"


def signed_raw(key: Any, header: dict[str, object], payload: dict[str, object]) -> str:
    """A token PyJWT's own encode won't make (a `kid` or `iss` that isn't text, a lone surrogate), signed RS256."""
    signing = f"{part({'alg': 'RS256', 'typ': 'JWT', **header})}.{part(payload)}"
    return f"{signing}.{part(RSAAlgorithm(RSAAlgorithm.SHA256).sign(signing.encode(), key))}"


# --- the header and the token's shape ---------------------------------------------------------------------------------


def test_a_good_token_is_checked(checker: TokenChecker, keys: Keys) -> None:
    expires = int(time.time()) + 300
    found = checker.check(bearer(token(keys.rsa, exp=expires, name="Alice Liddell", groups=["staff"])))
    assert isinstance(found, Checked)
    assert (found.user.id, found.user.display_name, found.user.groups) == ("alice", "Alice Liddell", ("staff",))
    assert found.tenant_id == "default"
    assert found.expires_at == datetime.fromtimestamp(expires, UTC)
    assert found.issued_at is not None


@pytest.mark.parametrize("header", [None, "", "Basic YWxpY2U6c2VjcmV0", "Bearer", "Bearer ", "Token abc"])
def test_no_token_is_none(checker: TokenChecker, header: str | None) -> None:
    assert checker.check(header) is None


def test_the_scheme_is_matched_without_case(checker: TokenChecker, keys: Keys) -> None:
    assert isinstance(checker.check(f"bearer {token(keys.rsa)}"), Checked)
    assert isinstance(checker.check(f"BEARER {token(keys.rsa)}"), Checked)


def test_a_token_of_more_than_8_kib_is_malformed(checker: TokenChecker, keys: Keys) -> None:
    big = token(keys.rsa, padding="x" * 9000)
    assert checker.check(bearer(big)) == MALFORMED


@pytest.mark.parametrize(
    "value",
    ["abc", "a.b.c", "a.b", "!!!.@@@.###", raw("not an object", {"sub": "x"}), "a.b.c.d.e"],
    ids=["one-part", "not-base64", "two-parts", "garbage", "header-not-an-object", "jwe"],
)
def test_what_doesnt_decode_is_malformed(checker: TokenChecker, value: str) -> None:
    assert checker.check(bearer(value)) == MALFORMED


# --- algorithms -------------------------------------------------------------------------------------------------------


def test_alg_none_is_never_allowed(checker: TokenChecker) -> None:
    unsigned = jwt.encode(claims(), None, algorithm="none")  # pyright: ignore[reportArgumentType] - no key for none
    assert checker.check(bearer(unsigned)) == ALGORITHM


def test_hmac_with_keys_and_keys_with_a_secret_are_not_allowed(keys: Keys, checker: TokenChecker) -> None:
    assert checker.check(bearer(token(SECRET, "HS256"))) == ALGORITHM
    with_secret = TokenChecker(settings(public_keys=(), secret="s" * 32), SecretKey(SECRET))
    assert with_secret.check(bearer(token(keys.rsa, "RS256"))) == ALGORITHM
    assert isinstance(with_secret.check(bearer(token(SECRET, "HS256"))), Checked)


def test_alg_confusion_with_the_public_keys_pem_is_refused(keys: Keys) -> None:
    """HS256 signed with the PEM bytes of our public key, as if it were a secret: the algorithm isn't allowed with
    keys, and even where HS256 is, the PEM isn't the secret."""
    public = keys.rsa.public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo
    )
    forged = raw({"alg": "HS256", "typ": "JWT"}, claims())
    import hashlib
    import hmac

    head, body, _ = forged.split(".")
    signature = hmac.new(public, f"{head}.{body}".encode(), hashlib.sha256).digest()
    forged = f"{head}.{body}.{base64.urlsafe_b64encode(signature).decode().rstrip('=')}"
    assert TokenChecker(settings(), StaticKeys([pem(keys.rsa)])).check(bearer(forged)) == ALGORITHM
    with_secret = TokenChecker(settings(public_keys=(), secret="s" * 32), SecretKey(SECRET))
    assert with_secret.check(bearer(forged)) == SIGNATURE


@pytest.mark.parametrize("alg", [["RS256"], {"alg": "RS256"}, 256, None, ""])
def test_an_alg_that_isnt_a_name_is_malformed(checker: TokenChecker, alg: object) -> None:
    assert checker.check(bearer(raw({"alg": alg, "typ": "JWT"}, claims()))) == MALFORMED


def test_an_algorithm_left_out_of_the_settings_is_refused(keys: Keys) -> None:
    only = TokenChecker(settings(algorithms=("ES256",)), StaticKeys([pem(keys.rsa), pem(keys.p256)]))
    assert only.check(bearer(token(keys.rsa, "RS256"))) == ALGORITHM
    assert isinstance(only.check(bearer(token(keys.p256, "ES256"))), Checked)


# --- header keys and kids ---------------------------------------------------------------------------------------------


def test_crit_is_refused(checker: TokenChecker, keys: Keys) -> None:
    assert checker.check(bearer(token(keys.rsa, headers={"crit": ["exp"]}))) == MALFORMED


def test_a_key_in_the_header_is_never_used(checker: TokenChecker, keys: Keys) -> None:
    theirs = RSAAlgorithm.to_jwk(keys.rsa_other.public_key(), as_dict=True)
    for header in ({"jwk": theirs}, {"jku": "https://evil.example.com/jwks"}, {"x5u": "https://evil.example.com/c"}):
        forged = token(keys.rsa_other, headers=header)
        assert checker.check(bearer(forged)) == SIGNATURE


def test_a_kid_of_an_rsa_key_with_es256_has_no_key(keys: Keys) -> None:
    ring = Recorded(KeyCandidate(keys.rsa.public_key(), "r1", None))
    checker = TokenChecker(settings(), ring)
    assert checker.check(bearer(token(keys.p256, "ES256", headers={"kid": "r1"}))) == NO_KEY
    assert checker.check(bearer(token(keys.rsa, headers={"kid": "unknown"}))) == NO_KEY


def test_a_failed_signature_under_a_kid_is_noted(keys: Keys) -> None:
    ring = Recorded(KeyCandidate(keys.rsa.public_key(), "r1", None))
    checker = TokenChecker(settings(), ring)
    assert checker.check(bearer(token(keys.rsa_other, headers={"kid": "r1"}))) == SIGNATURE
    assert ring.failures == ["r1"]
    assert checker.check(bearer(token(keys.rsa, headers={"kid": "r1"}))) != SIGNATURE


@pytest.mark.parametrize("kid", [42, ["k1"], {"k": 1}])
def test_a_kid_that_isnt_text_is_malformed(checker: TokenChecker, keys: Keys, kid: object) -> None:
    assert checker.check(bearer(signed_raw(keys.rsa, {"kid": kid}, claims()))) == MALFORMED


def test_any_of_several_keys_may_sign(keys: Keys) -> None:
    checker = TokenChecker(settings(), StaticKeys([pem(keys.rsa_other), pem(keys.rsa)]))
    assert isinstance(checker.check(bearer(token(keys.rsa))), Checked)


# --- times ------------------------------------------------------------------------------------------------------------


def test_expiry_with_its_leeway(checker: TokenChecker, keys: Keys) -> None:
    now = int(time.time())
    assert checker.check(bearer(token(keys.rsa, iat=now - 600, exp=now - 60))) == EXPIRED
    assert isinstance(checker.check(bearer(token(keys.rsa, iat=now - 600, exp=now - 10))), Checked)  # 30 s leeway


def test_not_valid_yet(checker: TokenChecker, keys: Keys) -> None:
    now = int(time.time())
    assert checker.check(bearer(token(keys.rsa, nbf=now + 120))) == NOT_YET
    assert checker.check(bearer(token(keys.rsa, iat=now + 120))) == NOT_YET
    assert isinstance(checker.check(bearer(token(keys.rsa, nbf=now + 10, iat=now + 10))), Checked)


@pytest.mark.parametrize(
    "given",
    [
        {"exp": ...},
        {"exp": 1e30},
        {"exp": str(int(time.time()) + 300)},
        {"exp": [int(time.time()) + 300]},
        {"exp": True},
        {"iat": -1e30},
        {"iat": "yesterday"},
        {"nbf": {"at": 1}},
        {"exp": float("nan")},
    ],
    ids=["no-exp", "exp-1e30", "exp-text", "exp-list", "exp-bool", "iat-minus-1e30", "iat-text", "nbf-object", "nan"],
)
def test_times_that_arent_times_are_malformed(checker: TokenChecker, keys: Keys, given: dict[str, Any]) -> None:
    assert checker.check(bearer(token(keys.rsa, **given))) == MALFORMED


# --- issuer, audience, required claims --------------------------------------------------------------------------------


@pytest.mark.parametrize("iss", [ISSUER + "x", ISSUER[:-1], "realms/acme", "", ISSUER.upper(), ...])
def test_another_issuer_is_refused(checker: TokenChecker, keys: Keys, iss: object) -> None:
    assert checker.check(bearer(token(keys.rsa, iss=iss))) in (ISSUER_REFUSED, MALFORMED)
    if iss is not ...:
        assert checker.check(bearer(token(keys.rsa, iss=iss))) == ISSUER_REFUSED


@pytest.mark.parametrize("iss", [42, [ISSUER], {"iss": ISSUER}])
def test_an_issuer_that_isnt_text_is_malformed(checker: TokenChecker, keys: Keys, iss: object) -> None:
    assert checker.check(bearer(signed_raw(keys.rsa, {}, claims(iss=iss)))) == MALFORMED


def test_another_audience_is_refused(checker: TokenChecker, keys: Keys) -> None:
    assert checker.check(bearer(token(keys.rsa, aud="another-app"))) == AUDIENCE_REFUSED
    assert checker.check(bearer(token(keys.rsa, aud=...))) == AUDIENCE_REFUSED
    assert isinstance(checker.check(bearer(token(keys.rsa, aud=["another-app", AUDIENCE]))), Checked)


def test_any_audience_with_required_claims(keys: Keys) -> None:
    checker = TokenChecker(
        settings(audience=(), any_audience=True, required_claims={"azp": "web", "scope": "scheduler"}),
        StaticKeys([pem(keys.rsa)]),
    )
    assert isinstance(
        checker.check(bearer(token(keys.rsa, aud="anything", azp="web", scope="read scheduler"))), Checked
    )
    assert isinstance(checker.check(bearer(token(keys.rsa, aud=..., azp="web", scope="scheduler"))), Checked)
    assert checker.check(bearer(token(keys.rsa, azp="web"))) == REQUIRED
    assert checker.check(bearer(token(keys.rsa, azp="web", scope="scheduler-admin"))) == REQUIRED
    assert checker.check(bearer(token(keys.rsa, azp="web2", scope="scheduler"))) == REQUIRED
    assert checker.check(bearer(token(keys.rsa, azp="web web2", scope="scheduler"))) == REQUIRED  # only scope splits
    assert isinstance(checker.check(bearer(token(keys.rsa, azp=["web", "x"], scope=["scheduler"]))), Checked)


def test_entras_scp_is_space_separated_as_scope_is(keys: Keys) -> None:
    """Microsoft Entra puts delegated scopes in `scp`, separated by spaces like `scope`."""
    checker = TokenChecker(
        settings(audience=(), any_audience=True, required_claims={"scp": "access_as_user"}),
        StaticKeys([pem(keys.rsa)]),
    )
    assert isinstance(checker.check(bearer(token(keys.rsa, scp="access_as_user User.Read"))), Checked)
    assert isinstance(checker.check(bearer(token(keys.rsa, scp="access_as_user"))), Checked)
    assert checker.check(bearer(token(keys.rsa, scp="User.Read"))) == REQUIRED
    assert checker.check(bearer(token(keys.rsa, scp="access_as_user_admin"))) == REQUIRED


# --- the user ---------------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("sub", [..., "", "x" * 256, 42, ["alice"], "plugin:x", "open-scheduler"])
def test_no_user(checker: TokenChecker, keys: Keys, sub: object) -> None:
    assert checker.check(bearer(token(keys.rsa, sub=sub))) == NO_USER


def test_a_user_id_of_255_characters_passes(checker: TokenChecker, keys: Keys) -> None:
    found = checker.check(bearer(token(keys.rsa, sub="x" * 255)))
    assert isinstance(found, Checked) and found.user.id == "x" * 255


def test_names(checker: TokenChecker, keys: Keys) -> None:
    def name(**given: Any) -> str:
        found = checker.check(bearer(token(keys.rsa, **given)))
        assert isinstance(found, Checked)
        return found.user.display_name

    assert name(name="Alice", preferred_username="al") == "Alice"
    assert name(name="", preferred_username="al") == "al"
    assert name(name=42, preferred_username="al") == "al"
    assert name() == ""
    assert name(name="é" * 300) == "é" * 255


def test_groups(checker: TokenChecker, keys: Keys) -> None:
    def groups(value: object) -> tuple[str, ...]:
        found = checker.check(bearer(token(keys.rsa, groups=value)))
        assert isinstance(found, Checked)
        return found.user.groups

    assert groups("staff") == ("staff",)
    assert groups(["staff", 42, {"a": 1}, "g" * 256, "admins", "staff"]) == ("staff", "admins")  # in order, once
    assert groups(42) == ()
    assert groups({"staff": True}) == ()
    assert groups([]) == ()
    # Two-character names: 1001 groups of more must pass the 8 KiB cap first, which refuses them as malformed.
    names = [a + b for a in "abcdefghijklmnopqrstuvwxyz0123456789" for b in "abcdefghijklmnopqrstuvwxyz0123456789"]
    assert checker.check(bearer(token(keys.rsa, groups=names[:1001]))) == TOO_MANY
    assert len(groups(names[:1000])) == 1000


@pytest.mark.parametrize(
    "given",
    [{"sub": "ali\x00ce"}, {"sub": "ali\nce"}, {"groups": ["st\x1baff"]}, {"org": "ac\tme"}],
    ids=["nul-sub", "newline-sub", "escape-group", "tab-tenant"],
)
def test_a_control_character_in_an_id_a_group_or_a_tenant_is_malformed(keys: Keys, given: dict[str, Any]) -> None:
    checker = TokenChecker(settings(tenant_claim="org"), StaticKeys([pem(keys.rsa)]))
    values: dict[str, Any] = {"org": "acme", **given}
    assert checker.check(bearer(token(keys.rsa, **values))) == MALFORMED


@pytest.mark.parametrize("where", ["sub", "name", "groups", "iss", "other"])
def test_a_lone_surrogate_is_malformed(checker: TokenChecker, keys: Keys, where: str) -> None:
    payload = claims()
    payload[where] = ["a\ud800"] if where == "groups" else "a\ud800"
    assert checker.check(bearer(signed_raw(keys.rsa, {}, payload))) == MALFORMED


# --- claim paths ------------------------------------------------------------------------------------------------------


def test_a_dotted_claim_name_is_read_as_a_path_when_no_claim_has_that_name(keys: Keys) -> None:
    keycloak = TokenChecker(settings(groups_claim="realm_access.roles"), StaticKeys([pem(keys.rsa)]))
    found = keycloak.check(bearer(token(keys.rsa, realm_access={"roles": ["staff"]})))
    assert isinstance(found, Checked) and found.user.groups == ("staff",)
    auth0 = TokenChecker(settings(groups_claim="https://example.com/groups"), StaticKeys([pem(keys.rsa)]))
    named: dict[str, Any] = {"https://example.com/groups": ["admins"]}
    found = auth0.check(bearer(token(keys.rsa, **named)))
    assert isinstance(found, Checked) and found.user.groups == ("admins",)
    both = TokenChecker(settings(groups_claim="a.b"), StaticKeys([pem(keys.rsa)]))
    named = {"a.b": ["exact"], "a": {"b": ["nested"]}}
    found = both.check(bearer(token(keys.rsa, **named)))
    assert isinstance(found, Checked) and found.user.groups == ("exact",)
    missing = keycloak.check(bearer(token(keys.rsa, realm_access=["not", "an", "object"])))
    assert isinstance(missing, Checked) and missing.user.groups == ()


# --- the tenant -------------------------------------------------------------------------------------------------------


def test_tenants(keys: Keys) -> None:
    static = StaticKeys([pem(keys.rsa)])
    fixed = TokenChecker(settings(tenant="acme"), static).check(bearer(token(keys.rsa, org="globex")))
    assert isinstance(fixed, Checked) and fixed.tenant_id == "acme"
    claimed = TokenChecker(settings(tenant_claim="org"), static)
    found = claimed.check(bearer(token(keys.rsa, org="globex")))
    assert isinstance(found, Checked) and found.tenant_id == "globex"
    for org in (..., ["globex"], "g" * 65, "", 42):
        assert claimed.check(bearer(token(keys.rsa, org=org))) == NO_TENANT
    assert isinstance(claimed.check(bearer(token(keys.rsa, org="g" * 64))), Checked)


def test_a_control_character_in_the_name_becomes_a_space(checker: TokenChecker, keys: Keys) -> None:
    # The name is only shown: a tab or a line break in a directory's display name mustn't lock its person out.
    found = checker.check(bearer(token(keys.rsa, name="Ann\tLee\r\nJr\x7f")))
    assert isinstance(found, Checked)
    assert found.user.display_name == "Ann Lee  Jr "


# --- the verified claims (experimental) -------------------------------------------------------------------------------


def test_a_checked_token_carries_its_claims_read_only(checker: TokenChecker, keys: Keys) -> None:
    """Every claim as the provider signed it, nested ones too, and nothing a hook could change for the next one."""
    given: dict[str, Any] = {"cost_center": "R&D", "scopes": ["book"], "realm_access": {"roles": ["lead"]}}
    found = checker.check(bearer(token(keys.rsa, **given)))
    assert isinstance(found, Checked)
    assert set(found.claims) == {"iss", "aud", "sub", "iat", "exp", *given}
    assert (found.claims["cost_center"], found.claims["scopes"]) == ("R&D", ("book",))  # a list, as a tuple
    assert claim_value(found.claims, "realm_access.roles") == ("lead",)
    with pytest.raises(TypeError):
        found.claims["cost_center"] = "Sales"  # pyright: ignore[reportIndexIssue]
    with pytest.raises(TypeError):
        found.claims["realm_access"]["roles"] = ()  # pyright: ignore


def test_the_claims_stay_out_of_reprs_and_comparisons(checker: TokenChecker, keys: Keys) -> None:
    """A repr ends in logs and error trackers; a claim may hold an email address."""
    value = token(keys.rsa, email="alice@example.com", nested={"salary_band": "E7"})
    found = checker.check(bearer(value))
    assert isinstance(found, Checked)
    for text in (repr(found), repr(found.claims), str(found.claims), f"{found.claims['nested']}"):
        assert not any(secret in text for secret in ("alice@example.com", "salary_band", "E7", "email", value))
    assert value not in found.claims.values()
    with pytest.raises(TypeError):
        json.dumps(found.claims)  # no answer carries them by accident
    assert found == Checked(found.user, found.tenant_id, found.expires_at, found.issued_at)

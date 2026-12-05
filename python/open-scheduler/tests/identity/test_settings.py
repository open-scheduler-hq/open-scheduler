"""`JwtSettings` (M6 spec §2.1–§2.3): checked when made, with one `ValueError` that lists every problem and never
quotes the secret."""

import base64
from datetime import timedelta
from typing import Any

import pytest

from open_scheduler.identity import JwtSettings

ISSUER = "https://login.example.com/realms/acme"
SECRET = "s" * 32
HIDDEN = "hunter2-hunter2-hunter2-hunter2-"  # 32 bytes, and must never be quoted


def settings(**given: Any) -> JwtSettings:
    values: dict[str, Any] = {"issuer": ISSUER, "audience": ("open-scheduler",), **given}
    return JwtSettings(**values)


def problems(**given: Any) -> str:
    with pytest.raises(ValueError, match="the JWT settings are wrong") as refused:
        settings(**given)
    return str(refused.value)


def test_good_settings_pass_with_the_defaults() -> None:
    made = settings()
    assert made.key_source == "discovery"
    assert made.allowed_algorithms == {
        "RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512", "EdDSA"
    }  # fmt: skip
    assert made.leeway == timedelta(seconds=30)
    assert (made.user_claim, made.name_claims, made.groups_claim) == ("sub", ("name", "preferred_username"), "groups")


def test_the_issuer_is_required() -> None:
    assert "issuer is required" in problems(issuer="")


def test_the_audience_is_required_unless_any_audience_with_required_claims() -> None:
    assert "audience is required" in problems(audience=())
    assert "exclude each other" in problems(any_audience=True, required_claims={"azp": "web"})
    assert "needs required_claims" in problems(audience=(), any_audience=True)
    made = settings(audience=(), any_audience=True, required_claims={"azp": "scheduler-web"})
    assert dict(made.required_claims) == {"azp": "scheduler-web"}


def test_one_key_source() -> None:
    text = problems(jwks_url="https://login.example.com/jwks", secret=SECRET)
    assert "give one key source, not jwks_url and secret" in text
    assert "public_keys and secret" in problems(public_keys=("PEM",), secret=SECRET)
    assert settings(jwks_url="https://login.example.com/jwks").key_source == "jwks"
    assert settings(public_keys=("PEM",)).key_source == "pem"
    assert settings(secret=SECRET).key_source == "secret"


def test_a_secret_needs_32_bytes_and_base64_decodes_first() -> None:
    assert "at least 32 bytes" in problems(secret="s" * 31)
    assert settings(secret="s" * 32).allowed_algorithms == {"HS256"}  # HS384 and HS512 need longer secrets
    assert "at least 32 bytes" in problems(secret="base64:" + base64.b64encode(b"x" * 31).decode())
    settings(secret="base64:" + base64.b64encode(b"x" * 32).decode())
    assert "isn't base64" in problems(secret="base64:not base64!")


@pytest.mark.parametrize(
    ("given", "expected"),
    [
        ({"public_keys": ("PEM",), "algorithms": ("HS256",)}, "HS256 need a secret, not keys"),
        ({"jwks_url": "https://login.example.com/jwks", "algorithms": ("RS256", "HS512")}, "HS512 need a secret"),
        ({"algorithms": ("HS384",)}, "need a secret, not keys"),  # discovery has keys too
        ({"secret": SECRET, "algorithms": ("RS256",)}, "RS256 need keys, not a secret"),
        ({"algorithms": ("none",)}, "unknown or never allowed: 'none'"),
        ({"secret": SECRET, "algorithms": ("none", "HS256")}, "'none'"),
        ({"algorithms": ()}, "give at least one"),
        ({"algorithms": ("rs256",)}, "'rs256'"),
    ],
)
def test_algorithms_fit_the_key_source_and_none_never(given: dict[str, Any], expected: str) -> None:
    assert expected in problems(**given)


def test_the_leeway_is_at_most_five_minutes() -> None:
    assert "leeway" in problems(leeway=timedelta(minutes=5, seconds=1))
    assert "leeway" in problems(leeway=timedelta(seconds=-1))
    assert settings(leeway=timedelta(minutes=5)).leeway == timedelta(minutes=5)


def test_tenant_settings() -> None:
    assert "tenant and tenant_claim exclude each other" in problems(tenant="acme", tenant_claim="org")
    claim = settings(tenant_claim="org")
    assert (claim.tenant_mode, claim.fixed_tenant) == ("claim", None)
    fixed = settings(tenant="acme")
    assert (fixed.tenant_mode, fixed.fixed_tenant) == ("fixed", "acme")
    neither = settings()
    assert (neither.tenant_mode, neither.fixed_tenant) == ("fixed", "default")


def test_urls_must_be_https_unless_http_is_allowed() -> None:
    assert "jwks_url must be https" in problems(jwks_url="http://keycloak:8080/certs")
    assert settings(jwks_url="http://keycloak:8080/certs", jwks_allow_http=True).key_source == "jwks"
    assert "jwks_url must be an https URL" in problems(jwks_url="file:///etc/keys.json")
    assert "issuer must be https" in problems(issuer="http://keycloak:8080/realms/acme")  # discovery reads it
    settings(issuer="http://keycloak:8080/realms/acme", jwks_allow_http=True)
    settings(issuer="acme-tokens", secret=SECRET)  # with a key setting, the issuer is any string


def test_one_error_lists_every_problem() -> None:
    text = problems(issuer="", audience=(), secret="short", tenant="a", tenant_claim="b", leeway=timedelta(hours=1))
    assert [line for line in text.splitlines() if line.startswith("- ")] == [
        "- issuer is required: every token's iss must equal it",
        "- audience is required (or any_audience=True with required_claims)",
        "- secret must have at least 32 bytes",
        "- leeway must be between 0 and 5 minutes",
        "- tenant and tenant_claim exclude each other",
    ]


@pytest.mark.parametrize("secret", [HIDDEN[:-1], "base64:" + HIDDEN + "!", HIDDEN], ids=["short", "bad-base64", "good"])
def test_the_secret_never_shows(secret: str) -> None:
    try:
        made = settings(secret=secret, algorithms=("RS256",))  # always wrong: a key algorithm with a secret
    except ValueError as error:
        assert HIDDEN[:8] not in str(error)
        assert HIDDEN[:8] not in repr(error)
    else:  # pragma: no cover - the algorithm makes it fail
        pytest.fail(f"accepted: {made!r}")
    good = settings(secret=HIDDEN)
    assert HIDDEN[:8] not in repr(good)
    assert HIDDEN[:8] not in str(good)


def test_settings_are_frozen_and_keep_copies() -> None:
    claims = {"azp": "web"}
    made = settings(audience=["a", "b"], required_claims=claims)
    claims["azp"] = "changed"
    assert made.required_claims["azp"] == "web"
    assert made.audience == ("a", "b")
    with pytest.raises(AttributeError):
        made.issuer = "other"  # type: ignore[misc]
    with pytest.raises(TypeError):
        made.required_claims["azp"] = "x"  # type: ignore[index]


# --- review fixes -----------------------------------------------------------------------------------------------------


def test_a_string_where_a_tuple_goes_is_one_item_not_its_letters() -> None:
    made = settings(audience="open-scheduler", name_claims="nickname", algorithms="RS256")
    assert (made.audience, made.name_claims, made.algorithms) == (("open-scheduler",), ("nickname",), ("RS256",))
    assert settings(public_keys="-----BEGIN PUBLIC KEY-----", issuer="acme").public_keys == (
        "-----BEGIN PUBLIC KEY-----",
    )


@pytest.mark.parametrize(
    ("secret", "algorithms", "expected"),
    [
        ("s" * 32, ("HS384",), "HS384 needs a secret of at least 48 bytes"),
        ("s" * 40, ("HS512",), "HS512 needs a secret of at least 64 bytes"),
        ("s" * 48, ("HS256", "HS512"), "HS512 needs a secret of at least 64 bytes"),
    ],
)
def test_an_hmac_algorithm_the_secret_is_too_short_for_is_a_settings_problem(
    secret: str, algorithms: tuple[str, ...], expected: str
) -> None:
    assert expected in problems(secret=secret, algorithms=algorithms)


@pytest.mark.parametrize(
    ("length", "allowed"),
    [(32, {"HS256"}), (47, {"HS256"}), (48, {"HS256", "HS384"}), (64, {"HS256", "HS384", "HS512"})],
)
def test_a_secrets_default_algorithms_are_those_it_is_long_enough_for(length: int, allowed: set[str]) -> None:
    assert settings(secret="s" * length).allowed_algorithms == allowed


def test_custom_keys_come_from_the_host_and_name_their_algorithms() -> None:
    made = settings(issuer="acme", custom_keys=True, algorithms=("HS256", "RS256"))  # an issuer that isn't a URL
    assert made.key_source == "custom"
    assert made.allowed_algorithms == {"HS256", "RS256"}  # both families: the ring's keys are checked by kind
    assert "custom_keys=True needs algorithms" in problems(custom_keys=True)
    assert "give one key source, not secret and custom_keys" in problems(
        custom_keys=True, secret="s" * 32, algorithms=("HS256",)
    )

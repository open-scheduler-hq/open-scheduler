"""What the app takes from a provider's discovery document (part E plan, decision 12; Task 9): its endpoints, each under
the issuer's URL rule (https for an https issuer; a query kept, as RFC 6749 §3.1 allows, for Azure AD B2C's `?p=`),
the signing algorithms, the client authentication methods, and PKCE, which must offer S256 when it lists methods."""

from typing import Any

import pytest

from open_scheduler_app.oidc.discovery import Endpoints, read_endpoints

ISSUER = "https://id.example.test"


def document(**changes: Any) -> dict[str, Any]:
    found: dict[str, Any] = {
        "issuer": ISSUER,
        "authorization_endpoint": f"{ISSUER}/authorize",
        "token_endpoint": f"{ISSUER}/token",
        "userinfo_endpoint": f"{ISSUER}/userinfo",
        "jwks_uri": f"{ISSUER}/jwks",
    }
    for name, value in changes.items():
        if value is None:
            found.pop(name, None)
        else:
            found[name] = value
    return found


def test_the_defaults() -> None:
    assert read_endpoints(document(userinfo_endpoint=None), ISSUER) == Endpoints(
        authorization=f"{ISSUER}/authorize",
        token=f"{ISSUER}/token",
        userinfo=None,
        algorithms=("RS256",),
        auth_methods=("client_secret_basic",),
        pkce_methods=None,
    )


def test_what_the_document_lists() -> None:
    found = read_endpoints(
        document(
            id_token_signing_alg_values_supported=["ES256", "RS256"],
            token_endpoint_auth_methods_supported=["client_secret_post"],
            code_challenge_methods_supported=["plain", "S256"],
        ),
        ISSUER,
    )
    assert (found.userinfo, found.algorithms, found.auth_methods, found.pkce_methods) == (
        f"{ISSUER}/userinfo",
        ("ES256", "RS256"),
        ("client_secret_post",),
        ("plain", "S256"),
    )


def test_an_endpoints_query_is_kept() -> None:
    b2c = "https://tenant.b2clogin.example.test/tenant/oauth2/v2.0/authorize?p=b2c_1_signin"
    assert read_endpoints(document(authorization_endpoint=b2c), ISSUER).authorization == b2c


def test_http_endpoints_for_a_local_http_issuer() -> None:
    local = "http://127.0.0.1:8081/realms/dev"
    found = read_endpoints(document(authorization_endpoint=f"{local}/auth", token_endpoint=f"{local}/token"), local)
    assert found.token == f"{local}/token"


@pytest.mark.parametrize(
    ("changes", "reason"),
    [
        ({"authorization_endpoint": None}, "authorization_endpoint"),
        ({"token_endpoint": None}, "token_endpoint"),
        ({"token_endpoint": 7}, "token_endpoint"),
        ({"token_endpoint": "http://id.example.test/token"}, "token_endpoint"),  # http for an https issuer
        ({"token_endpoint": "http://127.0.0.1/token"}, "token_endpoint"),  # even on loopback
        ({"authorization_endpoint": f"{ISSUER}/authorize#x"}, "authorization_endpoint"),
        ({"userinfo_endpoint": "ftp://id.example.test/u"}, "userinfo_endpoint"),
        ({"userinfo_endpoint": "https://user:pw@id.example.test/u"}, "userinfo_endpoint"),
        ({"code_challenge_methods_supported": ["plain"]}, "S256"),
        ({"code_challenge_methods_supported": "S256"}, "code_challenge_methods_supported"),
        ({"id_token_signing_alg_values_supported": ["RS256", 5]}, "id_token_signing_alg_values_supported"),
        ({"token_endpoint_auth_methods_supported": []}, "token_endpoint_auth_methods_supported"),
    ],
)
def test_a_document_the_app_wont_use(changes: dict[str, Any], reason: str) -> None:
    with pytest.raises(ValueError, match=reason):
        read_endpoints(document(**changes), ISSUER)

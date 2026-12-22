"""OIDC providers: the object the API and the environment give, and the issuer's rule."""

import uuid

import pytest
from pydantic import ValidationError

from open_scheduler_app.oidc.providers import ProviderIn, issuer_problems

CORP = {"slug": "corp", "name": "Corp", "issuer": "https://idp.example.test", "client_id": "scheduler"}


def test_the_defaults() -> None:
    given = ProviderIn.model_validate(CORP)
    assert given.scopes == ["openid", "email", "profile"]
    assert given.email_verified_claim == "email_verified"
    assert (given.allow_sign_up, given.link_by_email, given.checks_second_factor, given.enabled) == (
        False, False, False, True
    )  # fmt: skip
    assert (given.client_secret, given.organization_id, given.default_groups) == (None, None, [])
    assert (given.groups_claim, given.sync_groups, given.email_domains) == (None, False, [])


def test_email_domains_are_stored_as_auto_join_compares_them() -> None:
    given = ProviderIn.model_validate({**CORP, "email_domains": ["Corp.Example", "straße.example", "corp.example"]})
    assert given.email_domains == ["corp.example", "xn--strae-oqa.example"]  # IDNA 2008, each once


@pytest.mark.parametrize(
    "domain", ["", "corp", "*.corp.example", "https://corp.example", "a@corp.example", " x.example"]
)
def test_a_wrong_email_domain_is_refused(domain: str) -> None:
    with pytest.raises(ValidationError):
        ProviderIn.model_validate({**CORP, "email_domains": [domain]})


def test_the_client_secret_is_never_shown() -> None:
    given = ProviderIn.model_validate({**CORP, "client_secret": "corp-client-secret"})
    assert given.client_secret == "corp-client-secret"
    assert "corp-client-secret" not in repr(given) and "corp-client-secret" not in str(given)


@pytest.mark.parametrize("slug", ["corp", "c", "a-b-9", "0" + "a" * 39])
def test_a_slug(slug: str) -> None:
    assert ProviderIn.model_validate({**CORP, "slug": slug}).slug == slug


@pytest.mark.parametrize("slug", ["", "Corp", "-corp", "co rp", "corp_x", "a" * 41, "córp"])
def test_a_wrong_slug(slug: str) -> None:
    with pytest.raises(ValidationError):
        ProviderIn.model_validate({**CORP, "slug": slug})


@pytest.mark.parametrize(
    "changed",
    [
        {"name": ""},
        {"name": "a\nb"},
        {"client_id": ""},
        {"client_id": "a\tb"},
        {"scopes": ["email"]},  # no openid
        {"scopes": ["openid", "a b"]},
        {"scopes": ["openid", ""]},
        {"scopes": "openid"},
        {"email_verified_claim": ""},
        {"groups_claim": ""},
        {"sync_groups": True},  # without a groups claim and an organization
        {"sync_groups": True, "groups_claim": "groups"},  # without an organization
        {"default_groups": [str(uuid.uuid4())]},  # groups of no organization
        {"issuer": "http://idp.example.test"},
        {"unknown": 1},
        {"allow_sign_up": "yes"},
    ],
)
def test_a_wrong_field_is_refused(changed: dict[str, object]) -> None:
    with pytest.raises(ValidationError):
        ProviderIn.model_validate({**CORP, **changed})


def test_group_sync_needs_a_claim_and_an_organization() -> None:
    organization = uuid.uuid4()
    given = ProviderIn.model_validate(
        {**CORP, "sync_groups": True, "groups_claim": "realm_access.roles", "organization_id": str(organization)}
    )
    assert (given.sync_groups, given.groups_claim, given.organization_id) == (True, "realm_access.roles", organization)


@pytest.mark.parametrize(
    "issuer",
    [
        "https://idp.example.test",
        "https://idp.example.test/",
        "https://login.microsoftonline.com/0000/v2.0",
        "https://idp.example.test:8443/realms/x",
        "http://localhost:9000/realms/lab",
        "http://127.0.0.1:9000",
        "http://[::1]:9000",
    ],
)
def test_an_issuer(issuer: str) -> None:
    assert issuer_problems(issuer) == []


@pytest.mark.parametrize(
    "issuer",
    [
        "",
        "idp.example.test",
        "http://idp.example.test",  # http off a loopback host
        "ftp://idp.example.test",
        "https://idp.example.test/?tenant=a",
        "https://idp.example.test/#x",
        "https://user:pass@idp.example.test",
        "https://",
        "https://idp.example.test/a b",
        "https://idp.example.test/\n",
        "https://idp.example.test/" + "a" * 2048,
    ],
)
def test_a_wrong_issuer(issuer: str) -> None:
    assert issuer_problems(issuer) != []

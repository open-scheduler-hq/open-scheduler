"""The support servers of the app's end-to-end tests (part F plan, decision 18), on free ports in this process."""

import base64
import hashlib
import http.client
import json
import secrets
import smtplib
import time
from collections.abc import Iterator
from email.message import EmailMessage
from urllib.parse import parse_qsl, urlencode, urlsplit

import jwt
import pytest

from open_scheduler.identity.keys import default_fetch
from open_scheduler_app.oidc.discovery import read_endpoints

from .e2e_servers import Servers, running

REDIRECT = "http://127.0.0.1:8080/api/app/v1/auth/oidc/test-id/callback"


@pytest.fixture
def servers() -> Iterator[Servers]:
    with running(0, 0) as found:
        yield found


def _call(servers: Servers, method: str, path: str, body: object = None, headers: dict[str, str] | None = None):
    connection = http.client.HTTPConnection("127.0.0.1", servers.http_port, timeout=5)
    data = None if body is None else (body if isinstance(body, bytes) else json.dumps(body).encode())
    connection.request(method, path, body=data, headers=headers or {})
    response = connection.getresponse()
    return response.status, dict(response.getheaders()), response.read()


def _authorize(servers: Servers, verifier: str, nonce: str = "n-1") -> dict[str, str]:
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    query = urlencode(
        {
            "client_id": "open-scheduler",
            "response_type": "code",
            "redirect_uri": REDIRECT,
            "state": "s-1",
            "nonce": nonce,
            "scope": "openid email profile",
            "code_challenge": challenge,
            "code_challenge_method": "S256",
        }
    )
    status, headers, _ = _call(servers, "GET", f"/idp/authorize?{query}")
    assert status == 302
    location = headers["Location"]
    assert location.startswith(REDIRECT + "?")
    return dict(parse_qsl(urlsplit(location).query))


def _id_token(servers: Servers) -> dict[str, object]:
    verifier = secrets.token_urlsafe(32)
    code = _authorize(servers, verifier)["code"]
    form = urlencode(
        {
            "grant_type": "authorization_code",
            "code": code,
            "redirect_uri": REDIRECT,
            "code_verifier": verifier,
            "client_id": "open-scheduler",
            "client_secret": servers.provider.client_secret or "",
        }
    ).encode()
    status, _, body = _call(servers, "POST", "/idp/token", form, {"Content-Type": "application/x-www-form-urlencoded"})
    assert status == 200, body
    token = json.loads(body)["id_token"]
    _, _, keys = _call(servers, "GET", "/idp/jwks")
    found = jwt.PyJWKSet.from_dict(json.loads(keys))
    kid = jwt.get_unverified_header(token)["kid"]
    key = next(item for item in found.keys if item.key_id == kid)
    return jwt.decode(token, key.key, algorithms=["RS256", "ES256"], audience="open-scheduler")


def test_the_provider_is_at_localhost_under_idp(servers: Servers) -> None:
    status, _, body = _call(servers, "GET", "/idp/.well-known/openid-configuration")
    assert status == 200
    document = json.loads(body)
    assert document["issuer"] == f"http://localhost:{servers.http_port}/idp"
    assert servers.issuer == document["issuer"]
    assert servers.http_host == "127.0.0.1"  # the loopback only


def test_it_approves_at_once_or_denies(servers: Servers) -> None:
    answer = _authorize(servers, secrets.token_urlsafe(32))
    assert answer["state"] == "s-1" and answer["code"]
    _call(servers, "POST", "/control/identity", {"subject": "x", "email": "x@x.example", "deny": True})
    query = urlencode({"client_id": "open-scheduler", "response_type": "code", "redirect_uri": REDIRECT, "state": "s"})
    status, headers, _ = _call(servers, "GET", f"/idp/authorize?{query}")
    assert status == 302
    assert dict(parse_qsl(urlsplit(headers["Location"]).query)) == {"error": "access_denied", "state": "s"}


def test_its_id_tokens_are_signed_with_its_keys_and_last_by_the_real_clock(servers: Servers) -> None:
    claims = _id_token(servers)
    assert claims["iss"] == servers.issuer
    assert int(str(claims["exp"])) > time.time()


def test_the_person_is_whoever_the_control_set(servers: Servers) -> None:
    status, _, _ = _call(
        servers,
        "POST",
        "/control/identity",
        {"subject": "carol", "email": "carol@x.example", "name": "Carol", "email_verified": True},
    )
    assert status == 204
    claims = _id_token(servers)
    assert (claims["sub"], claims["email"], claims["name"]) == ("carol", "carol@x.example", "Carol")


def test_it_keeps_the_mail_it_receives_until_emptied(servers: Servers) -> None:
    message = EmailMessage()
    message["From"] = "scheduler@x.example"
    message["To"] = "bob@x.example"
    message["Subject"] = "You’re invited"
    message.set_content("Open https://app.example/invitation#code=abc to join.")
    message.add_alternative("<p>Open the link</p>", subtype="html")
    with smtplib.SMTP("127.0.0.1", servers.smtp_port, timeout=5) as client:
        client.send_message(message)
    status, _, body = _call(servers, "GET", "/control/mail")
    assert status == 200
    [found] = json.loads(body)
    assert found["to"] == "bob@x.example"
    assert found["subject"] == "You’re invited"
    assert "invitation#code=abc" in found["text"]
    assert _call(servers, "DELETE", "/control/mail")[0] == 204
    assert json.loads(_call(servers, "GET", "/control/mail")[2]) == []


def test_it_says_when_it_is_ready(servers: Servers) -> None:
    assert _call(servers, "GET", "/control/ready")[0] == 200


def test_the_apps_discovery_reads_it(servers: Servers, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("NO_PROXY", "localhost,127.0.0.1")
    document = json.loads(default_fetch(servers.issuer + "/.well-known/openid-configuration"))
    endpoints = read_endpoints(document, servers.issuer)
    assert endpoints.token == f"{servers.issuer}/token"
    keys = json.loads(default_fetch(f"{servers.issuer}/jwks"))
    assert {key["kid"] for key in keys["keys"]} == {"rsa-1", "ec-1"}


def test_its_ai_stub_answers_the_ai_plugins_own_provider(servers: Servers) -> None:
    """M9 part A, Task 7: an OpenAI-compatible endpoint under `/llm/v1` that lists `stub-model` and answers every
    completion with the JSON its schema asks for, here the test call's `{"ok": true}`."""
    from open_scheduler_ai.calls import TEST_REQUEST
    from open_scheduler_ai.providers import ProviderSettings, build_provider, list_models

    settings = ProviderSettings(
        kind="openai_compatible", model="stub-model", base_url=f"http://127.0.0.1:{servers.http_port}/llm/v1"
    )
    assert list_models(settings, allow_private=True, environ={}) == ["stub-model"]
    answer = build_provider(settings, allow_private=True, environ={}).complete(TEST_REQUEST)
    assert answer.data == {"ok": True} and answer.usage.input_tokens > 0
    status, _, body = _call(servers, "GET", "/control/llm")
    assert status == 200 and json.loads(body)["requests"] == 1


def test_its_ai_stub_answers_a_queue_whose_last_answer_repeats(servers: Servers) -> None:
    """M9 part B, Task 7: `POST /control/llm` with `{"answers": [...]}` sets the answers in turn, the last one repeating
    (a setup's repairs); any other object is the one answer, as before."""
    from open_scheduler_ai.providers import Completion, Message, ProviderSettings, build_provider

    settings = ProviderSettings(
        kind="openai_compatible", model="stub-model", base_url=f"http://127.0.0.1:{servers.http_port}/llm/v1"
    )
    provider = build_provider(settings, allow_private=True, environ={})
    ask = Completion(system="Answer with a JSON object.", messages=[Message("user", "A lab")], schema=None)
    queue = json.dumps({"answers": [{"turn": 1}, {"turn": 2}]}).encode()
    assert _call(servers, "POST", "/control/llm", queue, {"Content-Type": "application/json"})[0] == 204
    assert [provider.complete(ask).data for _ in range(3)] == [{"turn": 1}, {"turn": 2}, {"turn": 2}]
    one = json.dumps({"ok": True}).encode()
    assert _call(servers, "POST", "/control/llm", one, {"Content-Type": "application/json"})[0] == 204
    assert [provider.complete(ask).data for _ in range(2)] == [{"ok": True}, {"ok": True}]

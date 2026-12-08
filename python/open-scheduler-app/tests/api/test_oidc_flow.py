"""Signing in through a provider (M7 spec §7.2; part E plan, decisions 17, 18, 23 and 25; Task 11): the start's login
record and cookie, the callback's checks, and signing in a known identity, with its second factor or the provider's.
Every refusal lands on `/sign-in?oidc_error=<code>` with no session, the login cookie cleared."""

import json
import logging
import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path
from typing import Any, cast
from urllib.parse import parse_qs, urlsplit

import pytest
from sqlalchemy import select

from open_scheduler.identity.keys import FetchError
from open_scheduler.storage import Database
from open_scheduler_app.oidc import flow
from open_scheduler_app.oidc.providers import ProviderIn
from open_scheduler_app.oidc.registry import create_provider, delete_provider
from open_scheduler_app.org_settings import OrganizationSettings, store_settings
from open_scheduler_app.storage import (
    IdentityRow,
    OidcProviderRow,
    OneTimeCodeRow,
    OrganizationRow,
    SessionRow,
    UserRow,
    reading,
    writing,
)

from ..conftest import FakeClock, Secrets
from ..helpers import LOCAL
from ..oidc_provider import Fetches, IdentityProvider
from .conftest import World, make_world

APP = "/api/app/v1"
ISSUER = "https://id.example.test"
SECRET = "client secret: 1%2"
NEXT = "/o/somewhere/bookings?view=week"


def env_provider() -> dict[str, Any]:
    return {"slug": "corp", "name": "Corp", "issuer": ISSUER, "client_id": "open-scheduler", "client_secret": SECRET}


@dataclass
class Flow:
    world: World
    idp: IdentityProvider
    fetches: Fetches

    def start(self, slug: str = "corp", next_path: str = NEXT, *, base: str = LOCAL) -> Any:
        response = self.world.client.get(
            f"{base}{APP}/auth/oidc/{slug}/start", params={"next": next_path}, follow_redirects=False
        )
        assert response.status_code == 302, response.text
        return response

    def approve(self, started: Any, **options: Any) -> dict[str, str]:
        # The code and the state travel in a URL, as OAuth has them (and an access log may hold them): both work
        # once, and the code needs the verifier the app keeps sealed.
        return self.idp.approve(started.headers["location"], **options)

    def callback(self, query: dict[str, str], slug: str = "corp") -> Any:
        response = self.world.client.get(f"{APP}/auth/oidc/{slug}/callback", params=query, follow_redirects=False)
        assert response.status_code == 302, response.text
        return response

    def sign_in(self, slug: str = "corp", next_path: str = NEXT) -> Any:
        started = self.start(slug, next_path)
        return self.callback(self.approve(started), slug)

    def session_user(self) -> str | None:
        response = self.world.client.get(f"{APP}/session")
        return response.json()["user"]["id"] if response.status_code == 200 else None


def landed(response: Any, code: str, **more: str) -> dict[str, list[str]]:
    """The callback landed on the sign-in screen with `oidc_error=code`, the login cookie cleared."""
    location = urlsplit(response.headers["location"])
    assert f"{location.scheme}://{location.netloc}{location.path}" == f"{LOCAL}/sign-in", location
    query = parse_qs(location.query)
    assert query["oidc_error"] == [code], query
    for name, value in more.items():
        assert query.get(name) == [value], query
    cleared = [header for header in response.headers.get_list("set-cookie") if header.startswith("os_oidc=")]
    assert cleared and ("Max-Age=0" in cleared[0] or "expires=" in cleared[0].lower()), cleared
    return query


def known(world: World, email: str = "dave@x.example", subject: str = "subject-1", **options: Any) -> UserRow:
    user = world.user(email, "Dave", **options)
    now = world.clock.now()
    with writing(world.database) as s:
        s.add(IdentityRow(id=uuid.uuid4(), user_id=user.id, provider="corp", issuer=ISSUER, subject=subject,
                          email=None, created_at=now, last_used_at=now))  # fmt: skip
    return user


def flow_world(
    database: Database,
    clock: FakeClock,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    secrets: Secrets,
    *,
    providers: list[dict[str, Any]] | None = None,
    **values: Any,
) -> Any:
    secrets.secret(SECRET)
    fetches = Fetches()
    idp = fetches.add(IdentityProvider(ISSUER, clock=clock.now))
    given = json.dumps(providers if providers is not None else [env_provider()])
    made = make_world(database, clock, tmp_path / "data", monkeypatch, secrets, fetch=fetches, OIDC_PROVIDERS=given,
                      **values)  # fmt: skip
    return made, idp, fetches


@pytest.fixture
def oidc(
    database: Database, clock: FakeClock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, secrets: Secrets
) -> Iterator[Flow]:
    made, idp, fetches = flow_world(database, clock, tmp_path, monkeypatch, secrets)
    with made as world:
        yield Flow(world, idp, fetches)


# --- signing in -------------------------------------------------------------------------------------------------------


def test_a_known_identity_signs_in_and_lands_on_next(oidc: Flow) -> None:
    dave = known(oidc.world)
    started = oidc.start()
    location = urlsplit(started.headers["location"])
    assert f"{location.scheme}://{location.netloc}{location.path}" == f"{ISSUER}/authorize"
    query = parse_qs(location.query)
    assert query["redirect_uri"] == [f"{LOCAL}/api/app/v1/auth/oidc/corp/callback"]
    response = oidc.callback(oidc.approve(started))
    assert response.headers["location"] == f"{LOCAL}{NEXT}"
    assert oidc.session_user() == str(dave.id)
    with reading(oidc.world.database) as s:
        session = s.scalars(select(SessionRow).where(SessionRow.user_id == dave.id)).one()
        assert session.how == "oidc:corp" and session.second_factor_by_provider is False
        identity = s.scalars(select(IdentityRow)).one()
        assert identity.email == "dave@x.example"  # the provider's, as last seen
        assert s.get(UserRow, dave.id).last_sign_in_how == "oidc:corp"  # type: ignore[union-attr]


def test_the_login_cookie_over_http(oidc: Flow) -> None:
    [cookie] = [h for h in oidc.start().headers.get_list("set-cookie") if h.startswith("os_oidc=")]
    flags = {part.strip().split("=")[0].lower() for part in cookie.split(";")[1:]}
    assert {"httponly", "max-age", "path"} <= flags and "secure" not in flags
    assert "Max-Age=600" in cookie and "Path=/" in cookie and "samesite=lax" in cookie.lower()


def test_the_login_cookie_over_https(
    database: Database, clock: FakeClock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, secrets: Secrets
) -> None:
    public = "https://scheduler.example.test"
    made, idp, fetches = flow_world(database, clock, tmp_path, monkeypatch, secrets, PUBLIC_URL=public)
    with made as world:
        started = Flow(world, idp, fetches).start(base=public)
        [cookie] = [h for h in started.headers.get_list("set-cookie") if h.startswith("__Host-os_oidc=")]
        assert "Secure" in cookie and "HttpOnly" in cookie and "Path=/" in cookie and "Domain" not in cookie
        assert parse_qs(urlsplit(started.headers["location"]).query)["redirect_uri"] == [
            f"{public}/api/app/v1/auth/oidc/corp/callback"
        ]


def test_a_start_at_another_host_goes_to_the_public_one_first(oidc: Flow) -> None:
    response = oidc.world.client.get(
        f"http://127.0.0.1:8080{APP}/auth/oidc/corp/start", params={"next": NEXT}, follow_redirects=False
    )
    assert response.status_code == 302
    assert response.headers["location"].startswith(f"{LOCAL}{APP}/auth/oidc/corp/start?")
    assert not any(h.startswith("os_oidc=") for h in response.headers.get_list("set-cookie"))


def test_next_must_be_a_path_of_the_app(oidc: Flow) -> None:
    known(oidc.world)
    response = oidc.sign_in(next_path="https://evil.example.test/")
    assert response.headers["location"] == f"{LOCAL}/"


def test_with_a_second_factor_the_code_finishes_it(oidc: Flow) -> None:
    dave = known(oidc.world)
    oidc.world.totp_for(dave)
    oidc.world.client.cookies.clear()
    response = oidc.sign_in()
    location = urlsplit(response.headers["location"])
    assert location.path == "/sign-in/second-factor" and parse_qs(location.query)["next"] == [NEXT]
    assert oidc.session_user() is None
    code = oidc.world.next_code(dave)
    finished = oidc.world.client.post(f"{APP}/auth/login/second-factor", json={"code": code})
    assert finished.status_code == 200, finished.text
    assert oidc.session_user() == str(dave.id)
    with reading(oidc.world.database) as s:
        assert s.scalars(select(SessionRow.how).where(SessionRow.user_id == dave.id)).all()[-1] == "oidc:corp"


def test_a_provider_that_checks_the_second_factor(
    database: Database, clock: FakeClock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, secrets: Secrets
) -> None:
    given = [env_provider() | {"checks_second_factor": True}]
    made, idp, fetches = flow_world(database, clock, tmp_path, monkeypatch, secrets, providers=given)
    with made as world:
        oidc = Flow(world, idp, fetches)
        dave = known(world)
        acme = world.organization("Acme", dave)
        with writing(world.database) as s:
            organization = s.get(OrganizationRow, acme)
            assert organization is not None
            store_settings(organization, OrganizationSettings(require_2fa="everyone"))
        response = oidc.sign_in()
        assert response.headers["location"] == f"{LOCAL}{NEXT}"
        with reading(world.database) as s:
            assert s.scalars(select(SessionRow.second_factor_by_provider)).one() is True
        # The organization asks everyone for a second factor: the provider's counts; a password's session doesn't.
        reached = world.client.get("/api/v1/workspaces", headers={"X-Organization": str(acme)})
        assert reached.status_code == 200, reached.text
        world.client.cookies.clear()
        world.sign_in(dave)
        refused = world.client.get("/api/v1/workspaces", headers={"X-Organization": str(acme)})
        assert refused.status_code == 403 and refused.json()["code"] == "second_factor.setup_required"


# --- refusals ---------------------------------------------------------------------------------------------------------


def no_session(oidc: Flow) -> None:
    assert oidc.session_user() is None
    with reading(oidc.world.database) as s:
        assert s.scalars(select(SessionRow)).all() == []


def test_a_bad_state(oidc: Flow) -> None:
    known(oidc.world)
    query = oidc.approve(oidc.start()) | {"state": "not-the-state"}
    landed(oidc.callback(query), "oidc.failed")
    no_session(oidc)


def test_a_replayed_callback(oidc: Flow) -> None:
    known(oidc.world)
    started = oidc.start()
    cookie = oidc.world.client.cookies["os_oidc"]
    query = oidc.approve(started)
    oidc.callback(query)
    oidc.world.client.cookies.clear()
    oidc.world.client.cookies.set("os_oidc", cookie)
    landed(oidc.callback(query), "oidc.expired")


def test_another_providers_callback(
    database: Database, clock: FakeClock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, secrets: Secrets
) -> None:
    given = [env_provider(), env_provider() | {"slug": "other"}]
    made, idp, fetches = flow_world(database, clock, tmp_path, monkeypatch, secrets, providers=given)
    with made as world:
        oidc = Flow(world, idp, fetches)
        known(world)
        landed(oidc.callback(oidc.approve(oidc.start()), slug="other"), "oidc.failed")
        no_session(oidc)


def test_the_providers_error_is_shown_as_a_code(oidc: Flow) -> None:
    started = oidc.start()
    landed(
        oidc.callback(oidc.approve(started, error="access_denied")),
        "oidc.provider_error",
        provider_error="access_denied",
    )
    started = oidc.start()
    query = landed(oidc.callback(oidc.approve(started, error="<b>bad</b>")), "oidc.provider_error")
    assert "provider_error" not in query
    no_session(oidc)


def test_no_cookie_or_an_ended_one(oidc: Flow) -> None:
    known(oidc.world)
    query = oidc.approve(oidc.start())
    oidc.world.client.cookies.clear()
    landed(oidc.callback(query), "oidc.expired")
    query = oidc.approve(oidc.start())
    oidc.world.clock.advance(timedelta(minutes=11))
    landed(oidc.callback(query), "oidc.expired")
    no_session(oidc)


def test_a_record_that_cant_be_opened(oidc: Flow) -> None:
    known(oidc.world)
    query = oidc.approve(oidc.start())
    with writing(oidc.world.database) as s:  # as if sealed under a key rotated away since
        row = s.scalars(select(OneTimeCodeRow).where(OneTimeCodeRow.kind == "oidc_login")).one()
        row.data = {**cast("dict[str, Any]", row.data), "secrets": "v1.AAAA.BBBB"}
    landed(oidc.callback(query), "oidc.expired")
    no_session(oidc)


def test_a_disabled_account(oidc: Flow) -> None:
    dave = known(oidc.world)
    with writing(oidc.world.database) as s:
        found = s.get(UserRow, dave.id)
        assert found is not None
        found.disabled_at = oidc.world.clock.now()
    landed(oidc.sign_in(), "user.disabled")
    no_session(oidc)


def test_two_starts_the_older_callback_is_expired(oidc: Flow) -> None:
    dave = known(oidc.world)
    first = oidc.approve(oidc.start())
    second = oidc.approve(oidc.start())  # the cookie now names the second
    refused = oidc.callback(first)
    assert parse_qs(urlsplit(refused.headers["location"]).query)["oidc_error"] == ["oidc.expired"]
    assert not any(h.startswith("os_oidc=") for h in refused.headers.get_list("set-cookie"))  # the second runs on
    oidc.callback(second)
    assert oidc.session_user() == str(dave.id)


def saved_world(
    database: Database, clock: FakeClock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, secrets: Secrets
) -> Any:
    return flow_world(database, clock, tmp_path, monkeypatch, secrets, providers=[])


def save(world: World, **changes: Any) -> None:
    given = ProviderIn.model_validate(env_provider() | changes)
    with writing(world.database) as s:
        create_provider(s, world.state, given, clock=world.clock)


@pytest.mark.parametrize("change", ["disabled", "deleted", "re-pointed"])
def test_a_provider_changed_mid_login(
    database: Database,
    clock: FakeClock,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    secrets: Secrets,
    change: str,
) -> None:
    made, idp, fetches = saved_world(database, clock, tmp_path, monkeypatch, secrets)
    with made as world:
        oidc = Flow(world, idp, fetches)
        save(world)
        known(world)
        query = oidc.approve(oidc.start())
        with writing(world.database) as s:
            row = s.scalars(select(OidcProviderRow)).one()
            if change == "disabled":
                row.enabled = False
            else:
                delete_provider(s, world.state, str(row.id))
        if change == "re-pointed":
            fetches.add(IdentityProvider("https://login.example.test", clock=clock.now))
            save(world, issuer="https://login.example.test")
        landed(oidc.callback(query), "oidc.unavailable")
        no_session(oidc)


def test_a_token_endpoint_that_is_down(oidc: Flow) -> None:
    known(oidc.world)
    query = oidc.approve(oidc.start())
    oidc.idp.answers[f"{ISSUER}/token"] = FetchError("timed out")
    landed(oidc.callback(query), "oidc.unavailable")
    no_session(oidc)


def test_an_unknown_provider_at_the_start(oidc: Flow) -> None:
    response = oidc.world.client.get(f"{APP}/auth/oidc/nobody/start", follow_redirects=False)
    assert response.status_code == 302
    assert parse_qs(urlsplit(response.headers["location"]).query)["oidc_error"] == ["oidc.unavailable"]


def test_anything_unexpected_is_failed(
    oidc: Flow, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    known(oidc.world)

    def broken(*args: object, **kwargs: object) -> None:
        raise RuntimeError("boom")

    monkeypatch.setattr(flow, "resolve", broken)
    caplog.set_level(logging.ERROR)
    landed(oidc.sign_in(), "oidc.failed")
    no_session(oidc)
    assert any("boom" in (record.exc_text or "") or record.exc_info for record in caplog.records)


def test_the_starts_are_throttled_per_address(
    database: Database, clock: FakeClock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, secrets: Secrets
) -> None:
    made, idp, fetches = flow_world(database, clock, tmp_path, monkeypatch, secrets, THROTTLE_OIDC="2/10m")
    with made as world:
        oidc = Flow(world, idp, fetches)
        oidc.start()
        oidc.start()
        response = world.client.get(f"{APP}/auth/oidc/corp/start", follow_redirects=False)
        assert response.status_code == 302
        assert parse_qs(urlsplit(response.headers["location"]).query)["oidc_error"] == ["throttle.wait"]


def test_a_refusal_logs_its_reason_without_a_token(oidc: Flow, caplog: pytest.LogCaptureFixture) -> None:
    known(oidc.world)
    oidc.idp.token_changes["aud"] = "another-client"
    caplog.set_level(logging.INFO)
    landed(oidc.sign_in(), "oidc.failed")
    assert any("aud" in record.getMessage() for record in caplog.records)

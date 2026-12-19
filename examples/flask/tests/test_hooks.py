"""Flask's session signs people in to Open Scheduler's API too (M6 spec §6): the hooks open the session cookie with the
app's own session interface and read the example's `users` table; admins are owners, everyone else a member."""

import time
from datetime import timedelta
from pathlib import Path

import pytest
from flask import Flask
from flask.testing import FlaskClient
from open_scheduler.hooks import User

from scheduler_app import create_app
from scheduler_app.hooks import ADMINS, TENANT_ID, FlaskHooks
from scheduler_app.users import add_user, set_password
from tests.conftest import SECRET_KEY
from tests.support import change_user, csrf_of, remove_user, sign_in


def users(app: Flask):
    return app.extensions["example_users"]


def raw(app: Flask) -> FlaskClient:
    """A client without a cookie jar, so that a request carries exactly the `Cookie` header it is given."""
    return app.test_client(use_cookies=False)


def hooks_of(app: Flask) -> FlaskHooks:
    found = app.extensions["example_hooks"]
    assert isinstance(found, FlaskHooks)
    return found


def test_signed_out_the_api_answers_401(client: FlaskClient) -> None:
    assert client.get("/scheduler/v1/me").status_code == 401


def test_signed_in_with_the_app_s_login_the_api_knows_the_user(client: FlaskClient) -> None:
    sign_in(client, "bob", "bob-password")
    answer = client.get("/scheduler/v1/me")
    assert answer.status_code == 200, answer.text
    assert answer.json == {
        "user": {"id": "bob", "display_name": "Bob Member", "groups": []},
        "tenant_admin": False,
        "permissions": None,
    }


def test_an_admin_is_the_tenant_s_owner(client: FlaskClient) -> None:
    sign_in(client, "alice", "alice-password")
    me = client.get("/scheduler/v1/me").json
    assert me == {
        "user": {"id": "alice", "display_name": "Alice Admin", "groups": [ADMINS]},
        "tenant_admin": True,
        "permissions": None,
    }
    assert client.post("/scheduler/v1/workspaces", json={"name": "Rooms"}).status_code == 201


def test_a_plain_user_may_not_make_a_workspace(client: FlaskClient) -> None:
    sign_in(client, "bob", "bob-password")
    assert client.post("/scheduler/v1/workspaces", json={"name": "Rooms"}).status_code == 403


@pytest.mark.parametrize(("debug", "secure"), [(False, True), (True, False)])
def test_the_session_cookie_is_http_only_and_lax_and_secure_unless_debug(
    database_url: str, elements_dir: object, debug: bool, secure: bool
) -> None:
    app = create_app(database_url, secret_key=SECRET_KEY, run_jobs=False, debug=debug)
    answer = sign_in(app.test_client(), "bob", "bob-password")
    cookie = next(value for value in answer.headers.getlist("Set-Cookie") if value.startswith("session="))
    flags = {part.strip().lower() for part in cookie.split(";")[1:]}
    assert {"httponly", "samesite=lax"} <= flags
    assert ("secure" in flags) is secure


def test_a_changed_password_signs_the_old_session_out(app: Flask, client: FlaskClient) -> None:
    sign_in(client, "bob", "bob-password")
    assert client.get("/scheduler/v1/me").status_code == 200
    set_password(users(app), "bob", "a-new-password")
    assert client.get("/scheduler/v1/me").status_code == 401
    assert client.get("/", follow_redirects=False).status_code == 302  # the page signs it out too


@pytest.mark.parametrize("change", ["deactivated", "deleted"])
def test_a_deactivated_or_deleted_user_is_signed_out(app: Flask, client: FlaskClient, change: str) -> None:
    sign_in(client, "bob", "bob-password")
    if change == "deactivated":
        change_user(users(app), "bob", is_active=False)
    else:
        remove_user(users(app), "bob")
    assert client.get("/scheduler/v1/me").status_code == 401


def test_an_admin_no_more_is_a_member_at_the_next_request(app: Flask, client: FlaskClient) -> None:
    sign_in(client, "alice", "alice-password")
    assert client.post("/scheduler/v1/workspaces", json={"name": "Rooms"}).status_code == 201
    change_user(users(app), "alice", is_admin=False)
    assert client.get("/scheduler/v1/me").json["user"]["groups"] == []
    assert client.post("/scheduler/v1/workspaces", json={"name": "Desks"}).status_code == 403


@pytest.mark.parametrize(
    "cookie",
    ["session=", "session=x", "session=e30.e30.e30", "session=../../etc/passwd", "session=a; session=b"],
)
def test_a_cookie_that_names_no_session_is_401_not_500(app: Flask, cookie: str) -> None:
    assert raw(app).get("/scheduler/v1/me", headers={"Cookie": cookie}).status_code == 401


def test_a_tampered_or_foreign_session_is_401(app: Flask, client: FlaskClient, database_url: str) -> None:
    other = create_app(database_url, secret_key="another-app-s-secret-key", run_jobs=False, debug=True).test_client()
    sign_in(other, "alice", "alice-password")
    foreign = other.get_cookie("session")
    assert foreign is not None
    assert raw(app).get("/scheduler/v1/me", headers={"Cookie": f"session={foreign.value}"}).status_code == 401
    sign_in(client, "bob", "bob-password")
    own = client.get_cookie("session")
    assert own is not None
    assert raw(app).get("/scheduler/v1/me", headers={"Cookie": f"session={own.value}"}).status_code == 200
    payload, stamp, signature = own.value.rsplit(".", 2)
    tampered = f"{payload}.{stamp}.{signature[:5]}{'B' if signature[5] == 'A' else 'A'}{signature[6:]}"
    assert raw(app).get("/scheduler/v1/me", headers={"Cookie": f"session={tampered}"}).status_code == 401


def test_the_lookups_read_the_example_s_active_users(app: Flask) -> None:
    hooks = hooks_of(app)
    add_user(users(app), "carol", "", "carol-password")
    assert hooks.get_user(TENANT_ID, "alice") == User(id="alice", display_name="Alice Admin", groups=(ADMINS,))
    assert hooks.get_user(TENANT_ID, "bob") == User(id="bob", display_name="Bob Member")
    assert hooks.get_user(TENANT_ID, "carol") == User(id="carol", display_name="carol")
    assert hooks.get_user(TENANT_ID, "nobody") is None
    assert hooks.get_user("another-tenant", "alice") is None
    change_user(users(app), "bob", is_active=False)
    assert hooks.get_users(TENANT_ID, ["alice", "bob", "nobody"]) == {
        "alice": User(id="alice", display_name="Alice Admin", groups=(ADMINS,))
    }
    assert hooks.get_users("another-tenant", ["alice"]) == {}


def test_a_wrong_password_signs_nobody_in(client: FlaskClient) -> None:
    token = csrf_of(client.get("/login").text)
    answer = client.post("/login", data={"username": "bob", "password": "wrong", "csrf": token})
    assert answer.status_code == 200
    assert "didn't match" in answer.text
    assert client.get("/scheduler/v1/me").status_code == 401


@pytest.mark.parametrize("path", ["/login", "/logout"])
def test_the_forms_refuse_a_post_without_their_csrf_token(client: FlaskClient, path: str) -> None:
    client.get("/login")
    answer = client.post(path, data={"username": "bob", "password": "bob-password", "csrf": "forged"})
    assert answer.status_code == 400
    assert client.get("/scheduler/v1/me").status_code == 401


def test_signing_out_ends_the_api_s_session_too(client: FlaskClient) -> None:
    sign_in(client, "bob", "bob-password")
    token = csrf_of(client.get("/").text)
    answer = client.post("/logout", data={"csrf": token})
    assert answer.status_code == 302
    assert client.get("/scheduler/v1/me").status_code == 401


@pytest.mark.parametrize(
    "target",
    [
        "https://elsewhere.example.com/",
        "//elsewhere.example.com/",
        "javascript:x",
        "/%09/elsewhere.example.com",  # a tab, which browsers and werkzeug drop: `//elsewhere...`
        "/%0a/elsewhere.example.com",
        "/%0d/elsewhere.example.com",
        "/%5Celsewhere.example.com",  # a backslash, which browsers read as a slash
        "%5C%5Celsewhere.example.com",
        "/%E2%80%8B/elsewhere.example.com",
        "///elsewhere.example.com",
    ],
)
def test_the_login_goes_back_only_to_a_page_of_its_own(client: FlaskClient, target: str) -> None:
    token = csrf_of(client.get("/login").text)
    answer = client.post(f"/login?next={target}", data={"username": "bob", "password": "bob-password", "csrf": token})
    assert answer.status_code == 302
    assert answer.headers["Location"] == "/"


@pytest.mark.parametrize("target", ["/", "/?view=week", "/outer/page#top"])
def test_the_login_goes_back_to_the_page_it_came_from(client: FlaskClient, target: str) -> None:
    token = csrf_of(client.get("/login").text)
    answer = client.post(
        "/login", query_string={"next": target}, data={"username": "bob", "password": "bob-password", "csrf": token}
    )
    assert answer.status_code == 302
    assert answer.headers["Location"] == target


def test_an_expired_session_is_401(app: Flask, client: FlaskClient) -> None:
    sign_in(client, "bob", "bob-password")
    app.permanent_session_lifetime = timedelta(seconds=1)  # Flask checks a session cookie's age against it
    time.sleep(2.1)
    assert client.get("/scheduler/v1/me").status_code == 401


@pytest.mark.parametrize("order", ["valid first", "bogus first"])
def test_two_session_cookies_are_never_500(app: Flask, client: FlaskClient, order: str) -> None:
    sign_in(client, "bob", "bob-password")
    own = client.get_cookie("session")
    assert own is not None
    pair = [f"session={own.value}", "session=bogus"]
    cookie = "; ".join(pair if order == "valid first" else reversed(pair))
    answer = raw(app).get("/scheduler/v1/me", headers={"Cookie": cookie})
    assert answer.status_code in (200, 401)
    if answer.status_code == 200:
        assert answer.json["user"]["id"] == "bob"


def test_after_the_secret_key_changes_a_session_made_with_the_old_one_stays_signed_in(
    database_url: str, elements_dir: Path
) -> None:
    old = create_app(database_url, secret_key=SECRET_KEY, elements_dir=elements_dir, run_jobs=False, debug=True)
    client = old.test_client()
    sign_in(client, "bob", "bob-password")
    cookie = client.get_cookie("session")
    assert cookie is not None
    new = create_app(database_url, secret_key="a-new-secret-key", elements_dir=elements_dir, run_jobs=False, debug=True)
    header = {"Cookie": f"session={cookie.value}"}
    assert raw(new).get("/scheduler/v1/me", headers=header).status_code == 401
    new.config["SECRET_KEY_FALLBACKS"] = [SECRET_KEY]
    assert raw(new).get("/scheduler/v1/me", headers=header).status_code == 200


def test_without_a_key_one_is_made_once_in_the_instance_folder(tmp_path: Path) -> None:
    from scheduler_app import _instance_key

    folder = tmp_path / "instance"
    first = _instance_key(Flask("one", instance_path=str(folder)))
    again = _instance_key(Flask("two", instance_path=str(folder)))
    assert len(first) >= 50
    assert again == first
    assert (folder / "secret_key").stat().st_mode & 0o777 == 0o600
    assert [path.name for path in folder.iterdir()] == ["secret_key"]  # no draft left behind

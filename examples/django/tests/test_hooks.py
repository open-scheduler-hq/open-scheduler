"""Django's login signs people in to Open Scheduler's API too (M6 spec §5): the hooks read Django's session cookie and
Django's users; Django superusers are owners, everyone else a member (M6 part C plan, decision 4)."""

import pytest
from django.contrib.auth.models import Group
from django.contrib.auth.models import User as DjangoUser
from open_scheduler.hooks import User
from pytest_django import DjangoAssertNumQueries, Settings
from starlette.testclient import TestClient

from scheduler_site.hooks import SUPERUSERS, TENANT_ID, DjangoHooks
from tests.support import ORIGIN, body, sign_in


def test_signed_out_the_api_answers_401(client: TestClient) -> None:
    assert client.get("/scheduler/v1/me").status_code == 401


def test_signed_in_with_django_s_login_the_api_knows_the_user(client: TestClient, bob: DjangoUser) -> None:
    sign_in(client, "bob", "bob-password")
    answer = client.get("/scheduler/v1/me")
    assert answer.status_code == 200, answer.text
    assert body(answer) == {
        "user": {"id": "bob", "display_name": "Bob Member", "groups": []},
        "tenant_admin": False,
    }


def test_a_superuser_is_the_tenant_s_owner(client: TestClient, alice: DjangoUser) -> None:
    sign_in(client, "alice", "alice-password")
    me = body(client.get("/scheduler/v1/me"))
    assert me["user"] == {"id": "alice", "display_name": "Alice Admin", "groups": [SUPERUSERS]}
    assert me["tenant_admin"] is True
    assert client.post("/scheduler/v1/workspaces", json={"name": "Rooms"}).status_code == 201


def test_a_plain_user_may_not_make_a_workspace(client: TestClient, bob: DjangoUser) -> None:
    sign_in(client, "bob", "bob-password")
    answer = client.post("/scheduler/v1/workspaces", json={"name": "Rooms"})
    assert answer.status_code == 403, answer.text


def test_the_session_cookie_is_secure_http_only_and_lax(client: TestClient, bob: DjangoUser) -> None:
    page = client.get("/accounts/login/")
    token = client.cookies["csrftoken"]
    answer = client.post(
        "/accounts/login/",
        data={"username": "bob", "password": "bob-password", "csrfmiddlewaretoken": token},
        headers={"Referer": f"{ORIGIN}/accounts/login/"},
        follow_redirects=False,
    )
    assert page.status_code == 200
    assert answer.status_code == 302
    session = next(cookie for cookie in answer.headers.get_list("set-cookie") if cookie.startswith("sessionid="))
    flags = {part.strip().lower() for part in session.split(";")[1:]}
    assert {"secure", "httponly", "samesite=lax"} <= flags


def test_a_changed_password_signs_the_old_session_out(client: TestClient, bob: DjangoUser) -> None:
    sign_in(client, "bob", "bob-password")
    assert client.get("/scheduler/v1/me").status_code == 200
    bob.set_password("a-new-password")
    bob.save()
    assert client.get("/scheduler/v1/me").status_code == 401


@pytest.mark.parametrize("change", ["deactivated", "deleted"])
def test_a_deactivated_or_deleted_user_is_signed_out(client: TestClient, bob: DjangoUser, change: str) -> None:
    sign_in(client, "bob", "bob-password")
    if change == "deactivated":
        bob.is_active = False
        bob.save()
    else:
        bob.delete()
    assert client.get("/scheduler/v1/me").status_code == 401


def test_a_superuser_no_more_is_a_member_at_the_next_request(client: TestClient, alice: DjangoUser) -> None:
    sign_in(client, "alice", "alice-password")
    assert client.post("/scheduler/v1/workspaces", json={"name": "Rooms"}).status_code == 201
    alice.is_superuser = False
    alice.save()
    assert body(client.get("/scheduler/v1/me"))["user"]["groups"] == []
    assert client.post("/scheduler/v1/workspaces", json={"name": "Desks"}).status_code == 403


def test_a_django_group_named_like_the_superusers_gives_nothing(client: TestClient, bob: DjangoUser) -> None:
    bob.groups.add(Group.objects.create(name=SUPERUSERS), Group.objects.create(name="lab"))
    sign_in(client, "bob", "bob-password")
    assert body(client.get("/scheduler/v1/me"))["user"]["groups"] == ["lab"]
    assert client.post("/scheduler/v1/workspaces", json={"name": "Rooms"}).status_code == 403


@pytest.mark.parametrize(
    "cookie",
    [
        "sessionid=",
        "sessionid=x",
        "sessionid=" + "a" * 32,
        "sessionid=../../etc/passwd",
        'sessionid="\\x00"',
        "sessionid=garbage; sessionid=more-garbage",
    ],
)
def test_a_cookie_that_names_no_session_is_401_not_500(client: TestClient, cookie: str) -> None:
    answer = client.get("/scheduler/v1/me", headers={"Cookie": cookie})
    assert answer.status_code == 401, answer.text


def test_a_tampered_session_is_401(client: TestClient, bob: DjangoUser) -> None:
    sign_in(client, "bob", "bob-password")
    key = client.cookies["sessionid"]
    client.cookies.clear()
    tampered = key[:-1] + ("a" if key[-1] != "a" else "b")  # always another key: a fixed letter is the last 1 in 36
    assert client.get("/scheduler/v1/me", headers={"Cookie": f"sessionid={tampered}"}).status_code == 401
    assert client.get("/scheduler/v1/me", headers={"Cookie": f"sessionid={key}"}).status_code == 200


def test_the_lookups_read_django_s_active_users(alice: DjangoUser, bob: DjangoUser) -> None:
    bob.groups.add(Group.objects.create(name="lab"), Group.objects.create(name=SUPERUSERS))
    hooks = DjangoHooks()
    assert hooks.get_user(TENANT_ID, "alice") == User(id="alice", display_name="Alice Admin", groups=(SUPERUSERS,))
    assert hooks.get_user(TENANT_ID, "bob") == User(id="bob", display_name="Bob Member", groups=("lab",))
    assert hooks.get_user(TENANT_ID, "nobody") is None
    assert hooks.get_user("another-tenant", "alice") is None
    bob.is_active = False
    bob.save()
    assert hooks.get_user(TENANT_ID, "bob") is None
    assert hooks.get_users(TENANT_ID, ["alice", "bob", "nobody"]) == {
        "alice": User(id="alice", display_name="Alice Admin", groups=(SUPERUSERS,))
    }
    assert hooks.get_users("another-tenant", ["alice"]) == {}


def test_without_a_full_name_the_username_shows(django_user_model: type[DjangoUser], transactional_db: None) -> None:
    django_user_model.objects.create_user("carol", password="carol-password")
    assert DjangoHooks().get_user(TENANT_ID, "carol") == User(id="carol", display_name="carol")


def test_many_users_take_a_fixed_number_of_queries(
    django_user_model: type[DjangoUser], transactional_db: None, django_assert_max_num_queries: DjangoAssertNumQueries
) -> None:
    lab = Group.objects.create(name="lab")
    for n in range(20):
        django_user_model.objects.create_user(f"user{n}", password="password").groups.add(lab)
    with django_assert_max_num_queries(2):  # the users, then their groups
        found = DjangoHooks().get_users(TENANT_ID, [f"user{n}" for n in range(25)])
    assert len(found) == 20
    assert all(user.groups == ("lab",) for user in found.values())


def test_after_the_secret_key_changes_a_session_made_with_the_old_one_stays_signed_in(
    client: TestClient, bob: DjangoUser, settings: Settings
) -> None:
    """With the old key in `SECRET_KEY_FALLBACKS`, Django gives such a session a new key; a hook can't send the
    browser that cookie, so the hooks keep the key, and the next page Django serves renews it."""
    sign_in(client, "bob", "bob-password")
    old = settings.SECRET_KEY
    settings.SECRET_KEY, settings.SECRET_KEY_FALLBACKS = "a-new-secret-key-" + "x" * 40, [old]
    assert client.get("/scheduler/v1/me").status_code == 200
    assert client.get("/scheduler/v1/me").status_code == 200

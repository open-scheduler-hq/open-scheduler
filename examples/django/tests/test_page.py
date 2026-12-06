"""The page at `/` (M6 spec §5; part C plan, decision 9): behind Django's `login_required`, it shows who is signed in
and puts `<os-timeline>` and `<os-booking-form>` on the first workspace."""

import json
import re

from django.contrib.auth.models import User as DjangoUser
from starlette.testclient import TestClient

from tests.support import ORIGIN, sign_in


def config_of(page: str) -> dict[str, str]:
    found = re.search(r'<script id="scheduler-config" type="application/json">(.*?)</script>', page, re.S)
    assert found is not None, page
    return json.loads(found[1])


def test_signed_out_the_page_sends_you_to_django_s_login(client: TestClient) -> None:
    answer = client.get("/", follow_redirects=False)
    assert answer.status_code == 302
    assert answer.headers["location"] == "/accounts/login/?next=/"


def test_signed_in_the_page_holds_the_timeline_and_the_booking_form(client: TestClient, bob: DjangoUser) -> None:
    sign_in(client, "bob", "bob-password")
    page = client.get("/")
    assert page.status_code == 200
    assert "document.createElement('os-timeline')" in page.text
    assert "document.createElement('os-booking-form')" in page.text
    assert '<script type="module" src="/elements/os-elements.js"></script>' in page.text
    assert "Bob Member" in page.text
    assert config_of(page.text) == {"apiBase": "/scheduler", "loginUrl": "/accounts/login/?next=/"}
    assert "location.assign(loginUrl)" in page.text  # a 401 from the API goes to the login, once


def test_the_page_signs_out_with_a_post_django_checks(client: TestClient, bob: DjangoUser) -> None:
    sign_in(client, "bob", "bob-password")
    page = client.get("/").text
    assert re.search(
        r'<form method="post" action="/accounts/logout/">\s*<input type="hidden" name="csrfmiddlewaretoken"', page
    )
    token = client.cookies["csrftoken"]
    answer = client.post(
        "/accounts/logout/",
        data={"csrfmiddlewaretoken": token},
        headers={"Referer": f"{ORIGIN}/"},
        follow_redirects=False,
    )
    assert answer.status_code == 302
    assert client.get("/scheduler/v1/me").status_code == 401


def test_under_an_outer_root_path_the_page_s_addresses_follow_it(client: TestClient, bob: DjangoUser) -> None:
    sign_in(client, "bob", "bob-password")
    with TestClient(client.app, base_url=ORIGIN, root_path="/outer", cookies=client.cookies) as outer:
        text = outer.get("/outer/").text
    assert config_of(text) == {"apiBase": "/outer/scheduler", "loginUrl": "/outer/accounts/login/?next=/outer/"}
    assert 'src="/outer/elements/os-elements.js"' in text

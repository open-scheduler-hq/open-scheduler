"""The page at `/` (M6 spec §6; part C plan, decision 9): behind the example's login, it shows who is signed in and
puts `<os-timeline>` and `<os-booking-form>` on the first workspace."""

import json
import re

from flask.testing import FlaskClient

from tests.support import sign_in


def config_of(page: str) -> dict[str, str]:
    found = re.search(r'<script id="scheduler-config" type="application/json">(.*?)</script>', page, re.S)
    assert found is not None, page
    return json.loads(found[1])


def test_signed_out_the_page_sends_you_to_the_login(client: FlaskClient) -> None:
    answer = client.get("/", follow_redirects=False)
    assert answer.status_code == 302
    assert answer.headers["Location"] == "/login?next=/"


def test_signed_in_the_page_holds_the_timeline_and_the_booking_form(client: FlaskClient) -> None:
    sign_in(client, "bob", "bob-password")
    page = client.get("/")
    assert page.status_code == 200
    assert "document.createElement('os-timeline')" in page.text
    assert "document.createElement('os-booking-form')" in page.text
    assert '<script type="module" src="/elements/os-elements.js"></script>' in page.text
    assert "Bob Member" in page.text
    assert config_of(page.text) == {"apiBase": "/scheduler", "loginUrl": "/login?next=/"}
    assert "location.assign(loginUrl)" in page.text  # a 401 from the API goes to the login, once


def test_under_a_script_root_the_page_s_addresses_follow_it(client: FlaskClient) -> None:
    sign_in(client, "bob", "bob-password")
    text = client.get("/", environ_overrides={"SCRIPT_NAME": "/outer"}).text
    assert config_of(text) == {"apiBase": "/outer/scheduler", "loginUrl": "/outer/login?next=/outer/"}
    assert 'src="/outer/elements/os-elements.js"' in text

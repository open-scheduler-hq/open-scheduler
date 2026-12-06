"""Helpers the tests share."""

import re
from typing import Any

from starlette.testclient import TestClient

ORIGIN = "https://testserver"  # the cookies are Secure, as in production: the tests sign in over https


def sign_in(client: TestClient, username: str, password: str) -> None:
    """Through Django's own login page, as a browser does: its form's CSRF token, and a `Referer` (Django checks it
    over https)."""
    page = client.get("/accounts/login/")
    assert page.status_code == 200, page.text
    found = re.search(r'name="csrfmiddlewaretoken" value="([^"]+)"', page.text)
    assert found is not None
    answer = client.post(
        "/accounts/login/",
        data={"username": username, "password": password, "csrfmiddlewaretoken": found[1]},
        headers={"Referer": f"{ORIGIN}/accounts/login/"},
        follow_redirects=False,
    )
    assert answer.status_code == 302, answer.text


def body(answer: Any) -> Any:
    return answer.json()

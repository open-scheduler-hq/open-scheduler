"""Helpers the tests share."""

import re
from typing import Any

from flask.testing import FlaskClient
from sqlalchemy import Engine, delete, update
from werkzeug.test import TestResponse

from scheduler_app.users import USERS


def csrf_of(page: str) -> str:
    found = re.search(r'name="csrf" value="([^"]+)"', page)
    assert found is not None, page
    return found[1]


def sign_in(client: FlaskClient, username: str, password: str) -> TestResponse:
    """Through the example's own login page, as a browser does: its form's CSRF token."""
    token = csrf_of(client.get("/login").text)
    answer = client.post("/login", data={"username": username, "password": password, "csrf": token})
    assert answer.status_code == 302, answer.text
    return answer


def change_user(engine: Engine, username: str, **values: Any) -> None:
    with engine.begin() as connection:
        connection.execute(update(USERS).where(USERS.c.username == username).values(**values))


def remove_user(engine: Engine, username: str) -> None:
    with engine.begin() as connection:
        connection.execute(delete(USERS).where(USERS.c.username == username))

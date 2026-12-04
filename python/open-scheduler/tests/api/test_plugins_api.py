"""`GET /v1/plugins` with what part B adds (M4 spec §2.4, §9.2): each plugin's field types and rule kinds, and its
messages in the asked locale, falling back key by key to English, so a UI translates a plugin's codes without loading
any of its code."""

from collections.abc import Iterator
from typing import Any

import pytest
from fastapi.testclient import TestClient

from open_scheduler.api import create_app
from open_scheduler.storage import Database

from ..plugins.kinds import KINDS
from .build import call, problem
from .conftest import HeaderHooks

ENGLISH = {"kinds.code.invalid": "A code like {pattern}", "kinds.weekdays.outside": "Only on {days}"}
GERMAN = {"kinds.code.invalid": "Ein Code wie {pattern}", "kinds.weekdays.outside": "Only on {days}"}


@pytest.fixture
def alice(db: Database, hooks: HeaderHooks) -> Iterator[TestClient]:
    app = create_app(db, hooks, plugins=[KINDS], load_entry_points=False, run_jobs=False)
    with TestClient(app, headers={"X-User": "alice"}) as client:
        yield client


def kinds_entry(client: TestClient, **params: str) -> dict[str, Any]:
    listed = call(client, "GET", "/plugins", status=200, params=params)
    [entry] = [plugin for plugin in listed if plugin["name"] == "kinds"]
    return entry


def test_plugins_lists_field_types_rule_kinds_and_messages(alice: TestClient) -> None:
    entry = kinds_entry(alice)
    assert entry["field_types"] == ["kinds.code"]
    assert entry["rule_kinds"] == ["kinds.weekdays"]
    assert entry["messages"] == ENGLISH


@pytest.mark.parametrize("locale", ["de", "de-AT", "DE", "de-ch-1996"])
def test_plugins_messages_follow_the_locale(alice: TestClient, locale: str) -> None:
    assert kinds_entry(alice, locale=locale)["messages"] == GERMAN


@pytest.mark.parametrize("locale", ["en", "xx", "fr-CA"])
def test_plugins_messages_fall_back_to_english(alice: TestClient, locale: str) -> None:
    assert kinds_entry(alice, locale=locale)["messages"] == ENGLISH


@pytest.mark.parametrize("locale", ["d" * 40, "", "d", "de_AT", "1x", "de-", "de-toolongsubtag"])
def test_plugins_refuses_a_locale_that_isnt_one(alice: TestClient, locale: str) -> None:
    problem(alice.get("/v1/plugins", params={"locale": locale}), 422, "validation_failed")

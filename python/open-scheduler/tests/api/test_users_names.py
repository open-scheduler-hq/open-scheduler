"""Names of people for UIs (M5 spec §12.5): `users` in the timeline read, from the host's `get_user`, for the
creators and the people booked for of the bookings the read lists, and nobody else."""

import logging

import pytest
from fastapi.testclient import TestClient

from open_scheduler.hooks import User
from open_scheduler.schemas import UserOut
from open_scheduler.service.users import name_users

from .build import at, book, call, create, lab
from .conftest import HeaderHooks

WINDOW = {"from": at(0), "to": at(23)}


def names(client: TestClient, workspace: str) -> list[dict[str, str]]:
    return call(client, "GET", f"/workspaces/{workspace}/timeline", status=200, params=WINDOW)["users"]


def test_the_timeline_names_the_creators_and_the_people_booked_for(client: TestClient) -> None:
    room = lab(client)
    book(client, room, at(9), at(10))
    book(client, room, at(11), at(12), booked_for="bob")
    assert names(client, room.workspace) == [
        {"id": "alice", "display_name": "Alice"},
        {"id": "bob", "display_name": "Bob"},
    ]


def test_private_blocks_and_other_workspaces_bookings_name_nobody(client: TestClient, hooks: HeaderHooks) -> None:
    room = lab(client, capacity=100, on_conflict="warn")
    hidden = book(client, room, at(9), at(10), booked_for="zed")
    carols = {"booking_type_id": room.booking_type, "start": at(11), "end": at(12)}
    call(
        client,
        "POST",
        "/bookings",
        {**carols, "resources": [{"resource_id": room.resource}]},
        status=201,
        headers={"X-User": "carol"},
    )
    office = create(client, "/workspaces", {"name": "Office"})
    create(client, f"/workspaces/{office['id']}/nodes", {"resource_id": room.resource})
    away = create(client, "/booking-types", {"workspace_id": office["id"], "name": "Away", "blocks": "everywhere"})
    elsewhere = {
        "booking_type_id": away["id"],
        "start": at(13),
        "end": at(14),
        "booked_for": "dave",
        "resources": [{"resource_id": room.resource, "amount": 10}],
    }
    create(client, "/bookings", elsewhere)
    hooks.refuse = lambda check: check.action == "booking.view" and str(getattr(check.target, "id", "")) == hidden["id"]
    view = call(client, "GET", f"/workspaces/{room.workspace}/timeline", status=200, params=WINDOW)
    assert [b["booked_for"] for b in view["others"]] == ["dave"]  # shown in detail, but not named
    assert len(view["private_bookings"]) == 1
    assert view["users"] == [{"id": "carol", "display_name": "Carol"}]


def test_people_the_host_no_longer_knows_are_left_out(client: TestClient, hooks: HeaderHooks) -> None:
    room = lab(client)
    book(client, room, at(9), at(10), booked_for="bob")
    hooks.gone = {"bob"}
    assert names(client, room.workspace) == [{"id": "alice", "display_name": "Alice"}]


def test_the_host_is_asked_once_per_person_per_read(
    client: TestClient, hooks: HeaderHooks, monkeypatch: pytest.MonkeyPatch
) -> None:
    room = lab(client)
    for hour in (9, 10, 11):
        book(client, room, at(hour), at(hour + 1), booked_for="bob")
    asked: list[str] = []
    original = hooks.get_user

    def counting(tenant_id: str, user_id: str) -> User | None:
        asked.append(user_id)
        return original(tenant_id, user_id)

    monkeypatch.setattr(hooks, "get_user", counting)
    names(client, room.workspace)
    assert sorted(asked) == ["alice", "bob"]


def test_a_hook_that_fails_for_one_person_leaves_them_out(
    client: TestClient, hooks: HeaderHooks, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    room = lab(client)
    book(client, room, at(9), at(10), booked_for="bob")
    original = hooks.get_user

    def failing(tenant_id: str, user_id: str) -> User | None:
        if user_id == "bob":
            raise RuntimeError("the directory is down")
        return original(tenant_id, user_id)

    monkeypatch.setattr(hooks, "get_user", failing)
    with caplog.at_level(logging.ERROR):
        assert names(client, room.workspace) == [{"id": "alice", "display_name": "Alice"}]
    assert "bob" in caplog.text


def test_the_library_s_own_ids_are_never_asked_about_and_without_get_user_nobody_is_named() -> None:
    asked: list[str] = []

    class Lookup:
        def get_user(self, tenant_id: str, user_id: str) -> User | None:
            asked.append(user_id)
            return User(id=user_id, display_name=user_id.upper())

    ids = ["open-scheduler", "plugin:demo", None, "bob", "bob", "amy"]
    assert name_users(Lookup(), "acme", ids) == [
        UserOut(id="amy", display_name="AMY"),
        UserOut(id="bob", display_name="BOB"),
    ]
    assert sorted(asked) == ["amy", "bob"]
    assert name_users(object(), "acme", ["bob"]) == []  # hooks without get_user

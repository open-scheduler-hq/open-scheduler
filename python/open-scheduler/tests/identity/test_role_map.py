"""`RoleMap` (M6 spec §2.4): permissions from the user's groups by configuration, tenant-wide, without role
assignments. `create_app` binds it to the scheduler's role model, with the plugins' permissions, before it serves; a
wrong map fails there. Every kind of decision counts the mapped permissions, as a host's `authorize` that answers
`role_map.decide(check)`, with the test plugin `notes` (its `notes.add` is in the `member` preset)."""

import logging
from datetime import timedelta
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.requests import Request

from open_scheduler.api import create_app, scheduler_of
from open_scheduler.hooks import AuthCheck, User
from open_scheduler.identity import RoleMap
from open_scheduler.permissions import PERMISSIONS, PRESETS
from open_scheduler.service import Scheduler
from open_scheduler.storage import Database

from ..api.build import at, book, booking_body, call, create, lab, problem
from ..api.test_stream_api import frames
from ..plugins.notes import NOTES

MAP = {"admins": "owner", "staff": "viewer"}
MEMBER = frozenset({*PRESETS["member"], "notes.add"})


class MappedHooks:
    """A host whose roles live in its own system: the user from `X-User`, their groups from `X-Groups` (comma
    separated), every decision from its `RoleMap`, which it binds when `create_app` binds it."""

    def __init__(self, role_map: RoleMap) -> None:
        self.role_map = role_map

    def get_tenant_id(self, request: Request) -> str:
        return "acme"

    def get_current_user(self, request: Request) -> User | None:
        user = request.headers.get("X-User")
        groups = tuple(group for group in request.headers.get("X-Groups", "").split(",") if group)
        return User(id=user, display_name=user.title(), groups=groups) if user else None

    def authorize(self, check: AuthCheck) -> bool:
        return self.role_map.decide(check)

    def bind_scheduler(self, scheduler: Scheduler) -> None:
        self.role_map.bind_scheduler(scheduler)


def mapped_app(db: Database, mapping: Any = MAP, *, plugins: bool = True) -> FastAPI:
    hooks = MappedHooks(RoleMap(mapping))
    return create_app(db, hooks, plugins=[NOTES] if plugins else [], load_entry_points=False, run_jobs=False)


def signed_in(app: FastAPI, user: str, *groups: str) -> TestClient:
    headers = {"X-User": user} | ({"X-Groups": ",".join(groups)} if groups else {})
    return TestClient(app, headers=headers)


# --- binding ----------------------------------------------------------------------------------------------------------


def test_a_map_naming_a_plugins_permission_binds(db: Database) -> None:
    role_map = RoleMap({"notetakers": ["workspace.view", "notes.add"], "*": "viewer"})
    assert not role_map.bound
    create_app(db, MappedHooks(role_map), plugins=[NOTES], load_entry_points=False, run_jobs=False)
    assert role_map.bound
    assert role_map.permissions_for(User(id="ann", groups=("notetakers",))) == {"workspace.view", "notes.add"}
    assert role_map.permissions_for(User(id="bob")) == {"workspace.view"}


@pytest.mark.parametrize(
    ("mapping", "expected"),
    [
        (
            {"x": "superuser"},
            "'x': unknown preset 'superuser' (the presets: viewer, member, planner, approver, admin, owner)",
        ),
        ({"x": ["workspace.view", "notes.nope"]}, "'x': unknown permission 'notes.nope'"),
        ({"x": 42}, "'x': 42 is neither a preset's name nor a list of permissions"),
        ({"x": ["workspace.view", 42]}, "'x': 42 is neither a preset's name nor a list of permissions"),
        ({"": "viewer"}, "'': a group must be a non-empty string"),
        ({7: "viewer"}, "7: a group must be a non-empty string"),
    ],
    ids=["preset", "permission", "number", "number-in-list", "empty-group", "number-group"],
)
def test_a_wrong_map_fails_create_app(db: Database, mapping: Any, expected: str) -> None:
    with pytest.raises(ValueError, match="the role map is wrong") as refused:
        mapped_app(db, mapping)
    assert f"- {expected}" in str(refused.value).splitlines()


def test_every_problem_is_listed_at_once(db: Database) -> None:
    with pytest.raises(ValueError) as refused:
        mapped_app(db, {"a": "superuser", "b": ["nope"], "c": 3.5})
    assert len([line for line in str(refused.value).splitlines() if line.startswith("- ")]) == 3


def test_a_map_may_name_kind_scoped_permissions(db: Database) -> None:
    """M10 spec §3.6: `booking_type.manage:<kind>` binds and maps; a kind that isn't one is a binding error."""
    role_map = RoleMap({"planners": ["workspace.view", "booking_type.manage:course"]})
    create_app(db, MappedHooks(role_map), plugins=[NOTES], load_entry_points=False, run_jobs=False)
    expected = {"workspace.view", "booking_type.manage:course"}
    assert role_map.permissions_for(User(id="ann", groups=("planners",))) == expected
    with pytest.raises(ValueError, match=r"unknown permission 'booking_type\.manage:Bad'"):
        mapped_app(db, {"x": ["booking_type.manage:Bad"]})


def test_a_plugins_permission_is_unknown_without_the_plugin(db: Database) -> None:
    with pytest.raises(ValueError, match=r"unknown permission 'notes\.add'"):
        mapped_app(db, {"x": ["notes.add"]}, plugins=False)


def test_the_map_is_copied() -> None:
    given: dict[str, Any] = {"x": ["workspace.view"]}
    role_map = RoleMap(given)
    given["x"].append("tenant.admin")
    given["y"] = "owner"
    assert dict(role_map.mapping) == {"x": ("workspace.view",)}


def test_an_unbound_map_refuses_every_decision_and_says_so_once(caplog: pytest.LogCaptureFixture) -> None:
    role_map = RoleMap({"*": "owner"})
    check = AuthCheck(tenant_id="acme", user=User(id="ann"), action="tenant.admin", target=None)
    with caplog.at_level(logging.WARNING, "open_scheduler.identity"):
        assert role_map.decide(check) is False
        assert role_map.decide(check) is False
    warnings = [r for r in caplog.records if r.name.startswith("open_scheduler.identity")]
    assert len(warnings) == 1
    assert "bind_scheduler" in warnings[0].getMessage()
    with pytest.raises(RuntimeError, match="bind_scheduler"):
        role_map.permissions_for(User(id="ann"))


# --- the union --------------------------------------------------------------------------------------------------------


def test_a_users_permissions_are_the_union_of_their_groups_and_the_star(db: Database) -> None:
    role_map = RoleMap({"a": "viewer", "b": ["booking.approve"], "*": "member", "unused": "owner"})
    create_app(db, MappedHooks(role_map), plugins=[NOTES], load_entry_points=False, run_jobs=False)
    assert role_map.permissions_for(User(id="ann", groups=("a", "b", "other"))) == MEMBER | {"booking.approve"}
    assert role_map.permissions_for(User(id="bob")) == MEMBER


def test_owner_and_member_hold_the_plugins_permission(db: Database) -> None:
    role_map = RoleMap({"admins": "owner", "staff": "member"})
    create_app(db, MappedHooks(role_map), plugins=[NOTES], load_entry_points=False, run_jobs=False)
    assert role_map.permissions_for(User(id="ann", groups=("admins",))) == {*PERMISSIONS, "notes.add"}
    assert role_map.permissions_for(User(id="bob", groups=("staff",))) == MEMBER
    assert role_map.permissions_for(User(id="cy", groups=("nobody",))) == frozenset()


def test_permissions_add_to_the_checks_own(db: Database) -> None:
    role_map = RoleMap({"staff": "viewer"})
    create_app(db, MappedHooks(role_map), plugins=[NOTES], load_entry_points=False, run_jobs=False)
    assigned = AuthCheck(
        tenant_id="acme",
        user=User(id="ann", groups=("staff",)),
        action="workspace.admin",
        target=None,
        permissions=frozenset({"workspace.admin"}),
    )
    assert role_map.decide(assigned) is True  # its assignments still count
    assert (
        role_map.decide(AuthCheck(tenant_id="acme", user=User(id="bob"), action="workspace.view", target=None)) is False
    )


# --- every kind of decision, for users with mapped permissions only ---------------------------------------------------


def test_a_mapped_owner_may_do_everything(db: Database) -> None:
    app = mapped_app(db)
    ann = signed_in(app, "ann", "admins")
    assert call(ann, "GET", "/me", status=200)["tenant_admin"] is True
    room = lab(ann)  # a workspace, a resource type, a resource and a booking type
    page = call(ann, "GET", "/workspaces?include=actions", status=200)
    assert page["actions"] == {room.workspace: ["book", "book_others", "approve", "override", "admin"]}
    view = call(ann, "GET", f"/workspaces/{room.workspace}/timeline", status=200, params={"from": at(0), "to": at(23)})
    assert "book" in view["actions"]
    booking = book(ann, room, at(9), at(10))
    moved = call(ann, "PATCH", f"/bookings/{booking['id']}", {"start": at(11), "end": at(12)}, status=200)
    assert (moved["start"], moved["end"]) == (at(11), at(12))
    presets = call(ann, "POST", "/roles/presets", status=200)
    viewer = next(role for role in presets if role["preset"] == "viewer")
    create(ann, "/role-assignments", {"role_id": viewer["id"], "principal": {"kind": "user", "id": "bob"}})
    note = call(ann, "POST", f"/plugins/notes/bookings/{booking['id']}/notes", {"text": "bring slides"}, status=201)
    assert note["text"] == "bring slides"
    scheduler_of(app).hub.max_age = timedelta(milliseconds=200)
    stream = ann.get(f"/v1/workspaces/{room.workspace}/stream")
    assert stream.status_code == 200
    assert frames(stream) == [{"event": "restart", "data": '{"reason":"max_age"}'}]


def test_a_mapped_viewer_reads_but_doesnt_book(db: Database) -> None:
    app = mapped_app(db)
    room = lab(signed_in(app, "ann", "admins"))
    vic = signed_in(app, "vic", "staff")
    assert call(vic, "GET", "/me", status=200)["tenant_admin"] is False
    view = call(vic, "GET", f"/workspaces/{room.workspace}/timeline", status=200, params={"from": at(0), "to": at(23)})
    assert view["actions"] == []
    problem(vic.post("/v1/bookings", json=booking_body(room, at(9), at(10))), 403, "forbidden")
    problem(vic.post("/v1/workspaces", json={"name": "Mine"}), 403, "forbidden")
    nobody = signed_in(app, "nora")
    problem(
        nobody.get(f"/v1/workspaces/{room.workspace}/timeline", params={"from": at(0), "to": at(23)}), 403, "forbidden"
    )


def test_mapped_permissions_arent_assignments(db: Database) -> None:
    app = mapped_app(db)
    ann = signed_in(app, "ann", "admins")
    owner = next(role for role in call(ann, "POST", "/roles/presets", status=200) if role["preset"] == "owner")
    roots = create(ann, "/role-assignments", {"role_id": owner["id"], "principal": {"kind": "user", "id": "root"}})
    problem(ann.delete(f"/v1/role-assignments/{roots['id']}"), 409, "role_assignment.last_admin")
    listed = call(ann, "GET", "/role-assignments", status=200)["items"]
    assert [assignment["id"] for assignment in listed] == [roots["id"]]

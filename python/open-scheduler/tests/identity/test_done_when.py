"""M6 part A's done-when (M6 spec §9, items 1–4), through a FastAPI host that mounts `create_app` with `JwtHooks` under
`/scheduler`, signed by the test key pair:

1. a good token reads `GET /v1/me`; a refused one gets 401 with `WWW-Authenticate` naming `invalid_token` and why;
2. the role map: the admin group's token sets up an empty tenant; another group's token views but can't book;
3. users seen: Bob's token once, and reads name him in one lookup; his feed reads as him; forgetting him stops it
   until his next request; a day later his groups no longer count for it;
4. a stream ends when the token stops passing (its `exp` plus the leeway)."""

import time
from collections.abc import Collection, Mapping
from dataclasses import dataclass
from datetime import timedelta
from typing import Any

import jwt
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from open_scheduler.api import create_app, scheduler_of
from open_scheduler.data_out.ics_plugin import IcsPlugin
from open_scheduler.hooks import User
from open_scheduler.identity import JwtHooks, JwtSettings, KnownUsers, RoleMap
from open_scheduler.storage import Database

from ..api.build import at, book, booking_body, call, create, lab, problem
from ..api.test_stream_api import frames
from .conftest import Clock, Keys, pem

ISSUER = "https://login.example.com/realms/acme"
AUDIENCE = "open-scheduler"
ROLES = {"scheduler-admins": "owner", "staff": "member", "guests": "viewer"}


class Counted(KnownUsers):
    """`KnownUsers` that counts the batch lookups."""

    def __init__(self, db: Database, clock: Clock) -> None:
        super().__init__(db, clock=clock.now)
        self.batches = 0

    def get_many(self, tenant_id: str, user_ids: Collection[str]) -> dict[str, User]:  # type: ignore[override]
        self.batches += 1
        return super().get_many(tenant_id, user_ids)


@dataclass
class Engine:
    host: FastAPI
    api: FastAPI
    users: Counted
    keys: Keys

    def token(self, sub: str, *groups: str, signer: Any = None, alg: str = "RS256", **given: Any) -> str:
        now = int(time.time())
        claims: dict[str, Any] = {
            "iss": ISSUER,
            "aud": AUDIENCE,
            "sub": sub,
            "name": sub.title(),
            "groups": list(groups),
            "iat": now,
            "exp": now + 300,
            **given,
        }
        key = None if alg == "none" else self.keys.rsa if signer is None else signer
        return jwt.encode(claims, key, algorithm=alg)  # pyright: ignore[reportArgumentType] - no key for none

    def client(self, sub: str, *groups: str, **given: Any) -> TestClient:
        """Signed in as `sub`, through the host, with paths relative to the mount."""
        headers = {"Authorization": f"Bearer {self.token(sub, *groups, **given)}"}
        return TestClient(self.host, base_url="http://testserver/scheduler/", headers=headers)


@pytest.fixture
def engine(db: Database, keys: Keys, clock: Clock) -> Engine:
    users = Counted(db, clock)
    hooks = JwtHooks(
        JwtSettings(issuer=ISSUER, audience=(AUDIENCE,), public_keys=(pem(keys.rsa),)),
        roles=RoleMap(ROLES),
        users=users,
    )
    api = create_app(db, hooks, plugins=[IcsPlugin()], load_entry_points=False, run_jobs=False)
    host = FastAPI()
    host.mount("/scheduler", api)
    return Engine(host, api, users, keys)


def anonymous(engine: Engine) -> TestClient:
    return TestClient(engine.host, base_url="http://testserver/scheduler/")


# --- 1. tokens --------------------------------------------------------------------------------------------------------


def test_done_when_1_a_good_token_reads_and_a_refused_one_says_why(engine: Engine, keys: Keys) -> None:
    me = call(engine.client("alice", "staff"), "GET", "/me", status=200)
    assert me["user"] == {"id": "alice", "display_name": "Alice", "groups": ["staff"]}
    now = int(time.time())
    refused: Mapping[str, str] = {
        engine.token("alice", iat=now - 900, exp=now - 600): "the token has expired",
        engine.token("alice", signer=keys.rsa_other): "the token's signature is not valid",
        engine.token("alice", iss="https://login.example.com/realms/other"): "the token is from another issuer",
        engine.token("alice", aud="another-app"): "the token is for another audience",
        engine.token("alice", alg="none"): "the token's algorithm is not allowed",
    }
    for value, reason in refused.items():
        answer = anonymous(engine).get("/v1/me", headers={"Authorization": f"Bearer {value}"})
        assert answer.status_code == 401, reason
        assert answer.headers["WWW-Authenticate"] == (
            f'Bearer realm="open-scheduler", error="invalid_token", error_description="{reason}"'
        )
    plain = anonymous(engine).get("/v1/me")
    assert (plain.status_code, plain.headers["WWW-Authenticate"]) == (401, 'Bearer realm="open-scheduler"')


# --- 2. the role map --------------------------------------------------------------------------------------------------


def test_done_when_2_the_admin_group_sets_up_an_empty_tenant_and_a_guest_only_views(engine: Engine) -> None:
    admin = engine.client("ann", "scheduler-admins")
    assert call(admin, "GET", "/me", status=200)["tenant_admin"] is True
    room = lab(admin)  # no role assignment anywhere: the map alone
    guest = engine.client("gus", "guests")
    window = {"from": at(0), "to": at(23)}
    assert call(guest, "GET", f"/workspaces/{room.workspace}/timeline", status=200, params=window)["actions"] == []
    problem(guest.post("/v1/bookings", json=booking_body(room, at(9), at(10))), 403, "forbidden")
    assert call(guest, "GET", "/me", status=200)["tenant_admin"] is False


# --- 3. users seen ----------------------------------------------------------------------------------------------------


def test_done_when_3_users_seen_name_people_and_keep_feeds_reading_as_them(engine: Engine, clock: Clock) -> None:
    admin = engine.client("ann", "scheduler-admins")
    room = lab(admin)
    bob = engine.client("bob", "staff")
    mine = book(bob, room, at(9), at(10))  # Bob's token, once
    engine.users.batches = 0
    page = call(
        admin,
        "GET",
        "/bookings",
        status=200,
        params={"workspace_id": room.workspace, "from": at(0), "to": at(23), "include": "users"},
    )
    assert {user["id"]: user["display_name"] for user in page["users"]}["bob"] == "Bob"
    assert engine.users.batches == 1  # the page's people in one lookup
    feed = create(bob, "/plugins/ics/feeds", {"name": "Lab", "mine": True})
    calendar = TestClient(engine.host).get(feed["url"])  # a calendar app: nobody signed in
    assert calendar.status_code == 200
    assert f"UID:{mine['id']}@open-scheduler" in calendar.text
    assert admin.delete("/v1/users", params={"id": "bob"}).status_code == 204
    problem(TestClient(engine.host).get(feed["url"]), 404, "not_found")
    call(bob, "GET", "/me", status=200)  # Bob's next request records him again
    problem(TestClient(engine.host).get(feed["url"]), 404, "not_found")  # purged with him (M7 spec §3.6): gone
    again = create(bob, "/plugins/ics/feeds", {"name": "Lab", "mine": True})
    assert TestClient(engine.host).get(again["url"]).status_code == 200
    clock.advance(24 * 3600 + 1)  # his groups no longer count, and the map gives a user without them nothing
    stale = TestClient(engine.host).get(again["url"])
    assert stale.status_code == 200
    assert f"UID:{mine['id']}@open-scheduler" not in stale.text


# --- 4. streams and tokens --------------------------------------------------------------------------------------------


def test_done_when_4_a_stream_ends_when_the_token_stops_passing(engine: Engine) -> None:
    room = lab(engine.client("ann", "scheduler-admins"))
    scheduler_of(engine.api).hub.max_age = timedelta(seconds=30)
    now = int(time.time())
    expires = now - 25  # expired, but inside the 30-second leeway for 4 to 5 seconds more: room for a slow machine
    viewer = engine.client("vic", "staff", iat=now - 60, exp=expires)
    response = viewer.get(f"/v1/workspaces/{room.workspace}/stream")
    assert response.status_code == 200
    assert frames(response) == [{"event": "restart", "data": '{"reason":"max_age"}'}]
    ended = time.time()  # at the token's last moment (exp plus the leeway), not the hub's 30 seconds
    assert expires + 30 - 0.5 < ended < expires + 30 + 3.0

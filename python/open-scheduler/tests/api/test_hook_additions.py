"""The optional host methods of M6 (spec §2.7): a 401's challenge, binding to the scheduler, a batch of users; problems
with headers; and names looked up only after a read has closed its connection (review of the M6 part A plan, I11)."""

import logging
from collections.abc import Collection, Mapping

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from starlette.requests import Request

from open_scheduler.api import create_app, scheduler_of
from open_scheduler.errors import ServiceUnavailable
from open_scheduler.hooks import User
from open_scheduler.service import Scheduler
from open_scheduler.storage import Database

from ..plugins.notes import NOTES
from .build import at, book, call, lab, problem
from .conftest import HeaderHooks

WINDOW = {"from": at(0), "to": at(23)}


def app_with(db: Database, hooks: object, **options: object) -> TestClient:
    app = create_app(db, hooks, load_entry_points=False, run_jobs=False, **options)  # type: ignore[arg-type]
    return TestClient(app, headers={"X-User": "alice"})


# --- the 401's challenge ----------------------------------------------------------------------------------------------


class Challenging(HeaderHooks):
    def __init__(self, answer: object) -> None:
        super().__init__()
        self.answer = answer
        self.asked = 0

    def challenge(self, request: Request) -> str | None:
        self.asked += 1
        if isinstance(self.answer, Exception):
            raise self.answer
        return self.answer  # type: ignore[return-value]


def test_both_401s_carry_the_hosts_challenge(db: Database) -> None:
    client = app_with(db, Challenging('Bearer realm="open-scheduler"'))
    nobody = client.get("/v1/me", headers={"X-User": ""})
    problem(nobody, 401, "unauthenticated")
    assert nobody.headers["WWW-Authenticate"] == 'Bearer realm="open-scheduler"'
    reserved = client.get("/v1/me", headers={"X-User": "plugin:notes"})
    problem(reserved, 401, "unauthenticated")
    assert reserved.headers["WWW-Authenticate"] == 'Bearer realm="open-scheduler"'


def test_without_challenge_or_with_none_a_401_has_no_header(db: Database) -> None:
    for hooks in (HeaderHooks(), Challenging(None)):
        answer = app_with(db, hooks).get("/v1/me", headers={"X-User": ""})
        problem(answer, 401, "unauthenticated")
        assert "WWW-Authenticate" not in answer.headers


@pytest.mark.parametrize(
    "answer",
    ['Bearer realm="x"\r\nSet-Cookie: a=b', 'Bearer realm="x"\nX: y', 'Bearer realm="Zürich ☃"', 42],
    ids=["crlf", "lf", "not-latin-1", "not-text"],
)
def test_a_challenge_that_cant_be_a_header_is_logged_and_left_out(
    db: Database, answer: object, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.ERROR):
        refused = app_with(db, Challenging(answer)).get("/v1/me", headers={"X-User": ""})
    problem(refused, 401, "unauthenticated")
    assert "WWW-Authenticate" not in refused.headers
    assert "challenge" in caplog.text


def test_a_failing_challenge_is_logged_and_the_401_stays(db: Database, caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.ERROR):
        refused = app_with(db, Challenging(RuntimeError("broken"))).get("/v1/me", headers={"X-User": ""})
    problem(refused, 401, "unauthenticated")
    assert "WWW-Authenticate" not in refused.headers
    assert "challenge" in caplog.text


def test_a_signed_in_request_asks_no_challenge(db: Database) -> None:
    hooks = Challenging('Bearer realm="x"')
    call(app_with(db, hooks), "GET", "/me", status=200)
    assert hooks.asked == 0


# --- problems with headers --------------------------------------------------------------------------------------------


class Unavailable(HeaderHooks):
    def get_current_user(self, request: Request) -> User | None:
        raise ServiceUnavailable("the keys can't be read", headers={"Retry-After": "30"})


def test_a_scheduler_error_with_headers_answers_with_them(db: Database) -> None:
    answer = app_with(db, Unavailable()).get("/v1/me")
    body = problem(answer, 503, "service_unavailable")
    assert body["title"] == "Service Unavailable"
    assert answer.headers["Retry-After"] == "30"


# --- binding to the scheduler -----------------------------------------------------------------------------------------


class Binding(HeaderHooks):
    def __init__(self) -> None:
        super().__init__()
        self.bound: list[Scheduler] = []
        self.permissions: tuple[str, ...] = ()

    def bind_scheduler(self, scheduler: Scheduler) -> None:
        self.bound.append(scheduler)
        self.permissions = scheduler.plugins.role_model.permissions


def test_create_app_binds_the_hooks_once_with_the_plugins_loaded(db: Database) -> None:
    hooks = Binding()
    app = create_app(db, hooks, plugins=[NOTES], load_entry_points=False, run_jobs=False)
    assert len(hooks.bound) == 1
    assert "notes.add" in hooks.permissions  # the plugins' permissions are known by then
    assert hooks.bound[0] is scheduler_of(app)


def test_a_binding_that_fails_fails_create_app(db: Database) -> None:
    class Failing(HeaderHooks):
        def bind_scheduler(self, scheduler: Scheduler) -> None:
            raise ValueError("unknown preset 'ownr' in the role map")

    with pytest.raises(ValueError, match="ownr"):
        create_app(db, Failing(), load_entry_points=False, run_jobs=False)


def test_a_method_named_bind_is_not_taken_for_the_hook(db: Database) -> None:
    class Socketish(HeaderHooks):
        def bind(self, address: object) -> None:
            raise AssertionError("not ours to call")

    app_with(db, Socketish())


# --- a batch of users -------------------------------------------------------------------------------------------------


class Batch(HeaderHooks):
    """`get_users` as well as `get_user`: one call per read."""

    def __init__(self) -> None:
        super().__init__()
        self.batches: list[list[str]] = []
        self.singles: list[str] = []
        self.extra: Mapping[str, User] = {}
        self.fail = False

    def get_user(self, tenant_id: str, user_id: str) -> User | None:
        self.singles.append(user_id)
        return super().get_user(tenant_id, user_id)

    def get_users(self, tenant_id: str, user_ids: Collection[str]) -> Mapping[str, User]:
        self.batches.append(sorted(user_ids))
        if self.fail:
            raise RuntimeError("the directory is down")
        found = {id: User(id=id, display_name=id.title()) for id in user_ids if id not in self.gone}
        return {**found, **self.extra}


def names(client: TestClient, workspace: str) -> list[dict[str, str]]:
    return call(client, "GET", f"/workspaces/{workspace}/timeline", status=200, params=WINDOW)["users"]


def test_a_read_naming_three_people_asks_one_batch_with_exactly_them(db: Database) -> None:
    hooks = Batch()
    client = app_with(db, hooks)
    room = lab(client)
    book(client, room, at(9), at(10), booked_for="bob")
    book(client, room, at(11), at(12), booked_for="carol")
    book(client, room, at(13), at(14), booked_for="bob")
    hooks.batches.clear()
    assert [u["id"] for u in names(client, room.workspace)] == ["alice", "bob", "carol"]
    assert hooks.batches == [["alice", "bob", "carol"]]
    assert hooks.singles == []
    listed = call(
        client, "GET", "/bookings", status=200, params={"workspace_id": room.workspace, **WINDOW, "include": "users"}
    )
    assert [u["id"] for u in listed["users"]] == ["alice", "bob", "carol"]
    assert hooks.batches == [["alice", "bob", "carol"]] * 2


def test_a_read_naming_nobody_asks_no_batch(db: Database) -> None:
    hooks = Batch()
    client = app_with(db, hooks)
    room = lab(client)
    assert names(client, room.workspace) == []
    assert hooks.batches == []


def test_a_batch_answer_beyond_what_was_asked_is_ignored_and_logged(
    db: Database, caplog: pytest.LogCaptureFixture
) -> None:
    hooks = Batch()
    client = app_with(db, hooks)
    room = lab(client)
    book(client, room, at(9), at(10), booked_for="bob")
    hooks.extra = {
        "mallory": User(id="mallory", display_name="Mallory"),  # not asked about
        "bob": User(id="eve", display_name="Eve"),  # under another's key
    }
    with caplog.at_level(logging.ERROR):
        assert names(client, room.workspace) == [{"id": "alice", "display_name": "Alice"}]
    assert "get_users" in caplog.text


def test_a_failing_batch_names_nobody_and_the_read_answers(db: Database, caplog: pytest.LogCaptureFixture) -> None:
    hooks = Batch()
    client = app_with(db, hooks)
    room = lab(client)
    book(client, room, at(9), at(10), booked_for="bob")
    hooks.fail = True
    with caplog.at_level(logging.ERROR):
        assert names(client, room.workspace) == []
    assert "get_users" in caplog.text


def test_get_users_without_get_user_is_not_used(db: Database) -> None:
    class OnlyBatch:
        def __init__(self) -> None:
            self.asked = 0

        def get_tenant_id(self, request: Request) -> str:
            return "acme"

        def get_current_user(self, request: Request) -> User | None:
            return User(id=request.headers.get("X-User", "alice"))

        def authorize(self, check: object) -> bool:
            return True

        def get_users(self, tenant_id: str, user_ids: Collection[str]) -> Mapping[str, User]:
            self.asked += 1
            return {}

    hooks = OnlyBatch()
    client = app_with(db, hooks)
    room = lab(client)
    book(client, room, at(9), at(10))
    assert names(client, room.workspace) == []
    assert hooks.asked == 0


def test_a_batch_of_more_than_500_people_is_asked_in_parts(db: Database) -> None:
    from open_scheduler.service.users import name_users

    hooks = Batch()
    ids = [f"user-{n:04}" for n in range(1200)]
    named = name_users(hooks, "acme", ids)
    assert len(named) == 1200
    assert [len(batch) for batch in hooks.batches] == [500, 500, 200]


# --- names after the read ---------------------------------------------------------------------------------------------


@pytest.fixture
def one_connection(db: Database) -> Database:
    """The test's database through a pool of one connection that gives up after a second."""
    return Database(create_engine(db.engine.url, pool_size=1, max_overflow=0, pool_timeout=1))


class Directory(HeaderHooks):
    """A host whose user lookup reads its own table, on the scheduler's engine."""

    def __init__(self, database: Database, *, batch: bool) -> None:
        super().__init__()
        self.database = database
        if batch:
            self.get_users = self._get_users  # type: ignore[method-assign]

    def get_user(self, tenant_id: str, user_id: str) -> User | None:
        with self.database.engine.connect() as connection:
            connection.execute(text("SELECT 1"))
        return User(id=user_id, display_name=user_id.title())

    def _get_users(self, tenant_id: str, user_ids: Collection[str]) -> Mapping[str, User]:
        with self.database.engine.connect() as connection:
            connection.execute(text("SELECT 1"))
        return {id: User(id=id, display_name=id.title()) for id in user_ids}


@pytest.mark.parametrize("batch", [False, True], ids=["get_user", "get_users"])
def test_names_are_looked_up_after_the_read_has_given_its_connection_back(
    db: Database, one_connection: Database, batch: bool
) -> None:
    hooks = Directory(one_connection, batch=batch)
    seeding = app_with(db, HeaderHooks())
    room = lab(seeding)
    book(seeding, room, at(9), at(10), booked_for="bob")
    client = app_with(one_connection, hooks)
    assert [u["id"] for u in names(client, room.workspace)] == ["alice", "bob"]
    listed = call(
        client, "GET", "/bookings", status=200, params={"workspace_id": room.workspace, **WINDOW, "include": "users"}
    )
    assert [u["id"] for u in listed["users"]] == ["alice", "bob"]
    one_connection.engine.dispose()

"""Plugins' routes (M4 spec §3), through the test plugin `notes`: signed in like the core's, or public without a user,
a tenant or a hook; under `/v1/plugins/<name>/`, tagged and named in the document; checked at startup."""

import uuid
from collections.abc import Callable, Iterator
from typing import Annotated, Any, cast

import pytest
from fastapi import APIRouter, Depends, FastAPI, WebSocket
from fastapi.testclient import TestClient
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import PlainTextResponse

from open_scheduler.api import create_app
from open_scheduler.api.routing import SchedulerRoute, make_router
from open_scheduler.hooks import AuthCheck, BookingFacts, Credential, CredentialHook, User
from open_scheduler.permissions import decide
from open_scheduler.plugins import (
    RAW_BODY,
    Action,
    Permission,
    PluginError,
    PluginRoutes,
    Session,
    credential_of,
    hookimpl,
    public_router,
    router,
)
from open_scheduler.schemas import ResourcePatch
from open_scheduler.storage import Database

from ..plugins.notes import NOTES
from ..plugins.notes.rules import may_add
from .build import PROBLEM_JSON, at, book, call, create, lab, problem
from .conftest import HeaderHooks

NOTES_PATH = "/v1/plugins/notes"


def app_with(db: Database, hooks: object, *plugins: object, **options: Any) -> FastAPI:
    return create_app(db, hooks, plugins=list(plugins), load_entry_points=False, run_jobs=False, **options)  # pyright: ignore[reportArgumentType]


@pytest.fixture
def notes_app(db: Database, hooks: HeaderHooks) -> FastAPI:
    return app_with(db, hooks, NOTES)


@pytest.fixture
def alice(notes_app: FastAPI) -> Iterator[TestClient]:
    with TestClient(notes_app, headers={"X-User": "alice"}) as client:
        yield client


@pytest.fixture
def globex(notes_app: FastAPI) -> Iterator[TestClient]:
    with TestClient(notes_app, headers={"X-User": "bob", "X-Tenant": "globex"}) as client:
        yield client


def a_booking(client: TestClient) -> str:
    return book(client, lab(client), at(9), at(10))["id"]


def notes_call(client: TestClient, method: str, path: str, body: Any = None, *, status: int) -> Any:
    return call(client, method, f"/plugins/notes{path}", body, status=status)


# --- the routes work ---------------------------------------------------------------------------------------------


def test_notes_are_added_listed_and_shared(alice: TestClient) -> None:
    booking = a_booking(alice)
    note = notes_call(alice, "POST", f"/bookings/{booking}/notes", {"text": "bring gloves"}, status=201)
    assert (note["booking_id"], note["author"], note["text"]) == (booking, "alice", "bring gloves")
    assert notes_call(alice, "GET", f"/bookings/{booking}/notes", status=200) == [note]
    token = notes_call(alice, "POST", f"/notes/{note['id']}/share", status=201)["token"]
    with TestClient(alice.app) as anyone:  # no user
        assert anyone.get(f"{NOTES_PATH}/shared/{token}").json() == {"text": "bring gloves"}


def test_the_signed_in_routes_need_a_user_of_the_host(alice: TestClient) -> None:
    booking = a_booking(alice)
    for user in ("", "plugin:notes", "open-scheduler"):
        response = alice.get(f"{NOTES_PATH}/bookings/{booking}/notes", headers={"X-User": user})
        problem(response, 401, "unauthenticated")


def test_a_body_that_is_not_json_is_415(alice: TestClient) -> None:
    booking = a_booking(alice)
    response = alice.post(f"{NOTES_PATH}/bookings/{booking}/notes", data={"text": "a form"})
    problem(response, 415, "unsupported_media_type")


def test_errors_are_problems(alice: TestClient) -> None:
    unknown = "01a23ea5-8910-71ec-b972-7af0ba5d3cd5"
    problem(alice.get(f"{NOTES_PATH}/bookings/{unknown}/notes"), 404, "not_found")
    problem(alice.post(f"{NOTES_PATH}/notes/{unknown}/share"), 404, "not_found")
    problem(alice.get(f"{NOTES_PATH}/shared/no-such-token"), 404, "not_found")
    problem(alice.post(f"{NOTES_PATH}/bookings/{a_booking(alice)}/notes", json={"text": ""}), 422, "validation_failed")


def test_a_user_who_may_not_see_the_booking_gets_403(alice: TestClient, hooks: HeaderHooks) -> None:
    booking = a_booking(alice)
    hooks.deny = {"booking.view"}
    problem(alice.get(f"{NOTES_PATH}/bookings/{booking}/notes"), 403, "forbidden")
    problem(alice.post(f"{NOTES_PATH}/bookings/{booking}/notes", json={"text": "x"}), 403, "forbidden")


def test_adding_asks_the_plugins_action_about_the_booking(alice: TestClient, hooks: HeaderHooks) -> None:
    place = lab(alice)
    booking = book(alice, place, at(9), at(10))["id"]
    hooks.checks.clear()
    notes_call(alice, "POST", f"/bookings/{booking}/notes", {"text": "x"}, status=201)
    [check] = [c for c in hooks.checks if c.action == "notes.add"]
    assert (str(check.workspace_id), str(getattr(check.target, "id", None))) == (place.workspace, booking)
    assert (check.booking, check.plugin_rule) == (BookingFacts(own=True, involved=True), may_add)  # booked for alice
    hooks.deny = {"notes.add"}
    problem(alice.post(f"{NOTES_PATH}/bookings/{booking}/notes", json={"text": "y"}), 403, "forbidden")


class Decided(HeaderHooks):
    """Alice may do anything; everyone else gets what `decide()` answers from their role assignments."""

    def authorize(self, check: AuthCheck) -> bool:
        self.checks.append(check)
        return check.user.id == "alice" or decide(check)


def test_a_viewer_reads_notes_but_may_not_add_one_and_a_member_may(db: Database) -> None:
    """With a host that uses `decide()`, the notes rule answers `notes.add` (M4 spec §5.3): the member preset holds
    the permission, the viewer preset doesn't."""
    with TestClient(app_with(db, Decided(), NOTES), headers={"X-User": "alice"}) as alice:
        presets = {role["preset"]: role["id"] for role in call(alice, "POST", "/roles/presets", status=200)}
        place = lab(alice)
        booking = book(alice, place, at(9), at(10))["id"]
        for user, preset in (("vera", "viewer"), ("mia", "member")):
            principal = {"kind": "user", "id": user}
            create(
                alice,
                "/role-assignments",
                {"role_id": presets[preset], "principal": principal, "workspace_id": place.workspace},
            )
        note = notes_call(alice, "POST", f"/bookings/{booking}/notes", {"text": "from alice"}, status=201)
        vera = {"X-User": "vera"}
        assert alice.get(f"{NOTES_PATH}/bookings/{booking}/notes", headers=vera).json() == [note]
        refused = alice.post(f"{NOTES_PATH}/bookings/{booking}/notes", json={"text": "from vera"}, headers=vera)
        problem(refused, 403, "forbidden")
        added = alice.post(
            f"{NOTES_PATH}/bookings/{booking}/notes", json={"text": "from mia"}, headers={"X-User": "mia"}
        )
        assert (added.status_code, added.json()["author"]) == (201, "mia")


# --- tenants -------------------------------------------------------------------------------------------------------


def test_another_tenant_never_reaches_a_tenants_notes(alice: TestClient, globex: TestClient) -> None:
    """The isolation checks of the notes routes: acme's ids are unknown to globex, and acme's notes don't change."""
    booking = a_booking(alice)
    note = notes_call(alice, "POST", f"/bookings/{booking}/notes", {"text": "acme only"}, status=201)
    problem(globex.get(f"{NOTES_PATH}/bookings/{booking}/notes"), 404, "not_found")
    problem(globex.post(f"{NOTES_PATH}/bookings/{booking}/notes", json={"text": "globex"}), 404, "not_found")
    problem(globex.post(f"{NOTES_PATH}/notes/{note['id']}/share"), 404, "not_found")
    own = a_booking(globex)
    assert notes_call(globex, "GET", f"/bookings/{own}/notes", status=200) == []
    assert notes_call(alice, "GET", f"/bookings/{booking}/notes", status=200) == [note]


# --- the public routes --------------------------------------------------------------------------------------------


class CountingHooks(HeaderHooks):
    def __init__(self) -> None:
        super().__init__()
        self.calls = 0

    def get_tenant_id(self, request: Request) -> str:
        self.calls += 1
        return super().get_tenant_id(request)

    def get_current_user(self, request: Request) -> User | None:
        self.calls += 1
        return super().get_current_user(request)

    def authorize(self, check: AuthCheck) -> bool:
        self.calls += 1
        return super().authorize(check)


def test_a_public_route_answers_without_a_user_and_asks_no_hook(db: Database) -> None:
    hooks = CountingHooks()
    with TestClient(app_with(db, hooks, NOTES), headers={"X-User": "alice"}) as alice:
        note = notes_call(alice, "POST", f"/bookings/{a_booking(alice)}/notes", {"text": "public"}, status=201)
        token = notes_call(alice, "POST", f"/notes/{note['id']}/share", status=201)["token"]
        with TestClient(alice.app) as anyone:
            hooks.calls = 0
            assert anyone.get(f"{NOTES_PATH}/shared/{token}").json() == {"text": "public"}
            assert hooks.calls == 0


# --- what stops startup -------------------------------------------------------------------------------------------


def serving(routes: PluginRoutes, name: str = "bad") -> object:
    """A plugin named `name` that serves `routes`."""

    class Serving:
        OPEN_SCHEDULER_NAME = name
        OPEN_SCHEDULER_REQUIRES = ">=0"

        @hookimpl
        def api_routes(self) -> PluginRoutes:
            return routes

    return Serving()


def _endpoint() -> dict[str, str]:
    return {}


def plain() -> PluginRoutes:
    unchecked = APIRouter()
    unchecked.get("/open")(_endpoint)
    return PluginRoutes(router=unchecked)


def websocket() -> PluginRoutes:
    routes = router()

    @routes.websocket("/socket")
    async def socket(ws: WebSocket) -> None: ...

    return PluginRoutes(router=routes)


def nested() -> PluginRoutes:
    unchecked = APIRouter()
    unchecked.get("/inner")(_endpoint)
    routes = router()
    routes.get("/outer")(_endpoint)
    routes.include_router(unchecked, prefix="/nested")
    return PluginRoutes(router=routes)


def signed_in_as_public() -> PluginRoutes:
    routes = APIRouter(route_class=SchedulerRoute)
    routes.get("/feed")(_endpoint)
    return PluginRoutes(public=routes)


def starlette_route() -> PluginRoutes:
    routes = public_router()

    async def text(request: Request) -> PlainTextResponse:
        return PlainTextResponse("hi")

    routes.add_route("/text", text)
    return PluginRoutes(public=routes)


def mounted() -> PluginRoutes:
    routes = public_router()
    routes.mount("/app", Starlette())
    return PluginRoutes(public=routes)


def public_with_session() -> PluginRoutes:
    routes = public_router()

    def mine(session: Session) -> dict[str, str]:
        return {"user": session.user.id}

    routes.get("/mine")(mine)
    return PluginRoutes(public=routes)


def _user_of(session: Session) -> str:
    return session.user.id


def public_with_session_inside() -> PluginRoutes:
    routes = public_router()

    def indirect(user: Annotated[str, Depends(_user_of)]) -> dict[str, str]:
        return {"user": user}

    routes.get("/indirect")(indirect)
    return PluginRoutes(public=routes)


def foreign_id() -> PluginRoutes:
    routes = router()
    routes.get("/things", operation_id="list_things")(_endpoint)
    return PluginRoutes(router=routes)


REFUSED: dict[str, tuple[Callable[[], PluginRoutes], str]] = {
    "a route of a plain router": (plain, r"plugin 'bad'.*GET /open.*router\(\)"),
    "a WebSocket route": (websocket, r"plugin 'bad'.*/socket.*WebSocket"),
    "a router included unchecked": (nested, r"plugin 'bad'.*GET /nested/inner.*router\(\)"),
    "a signed-in route among the public ones": (signed_in_as_public, r"plugin 'bad'.*GET /feed.*public_router\(\)"),
    "a Starlette route": (starlette_route, r"plugin 'bad'.*/text"),
    "a mounted app": (mounted, r"plugin 'bad'.*/app is a mount"),
    "a public route that takes Session": (public_with_session, r"plugin 'bad'.*GET /mine.*Session"),
    "a public route whose dependency takes Session": (
        public_with_session_inside,
        r"plugin 'bad'.*GET /indirect.*Session",
    ),
    "an operation id of another namespace": (foreign_id, r"plugin 'bad'.*'list_things'.*bad_"),
}


@pytest.mark.parametrize("case", sorted(REFUSED))
def test_routes_that_would_skip_the_checks_stop_startup(db: Database, hooks: HeaderHooks, case: str) -> None:
    routes, message = REFUSED[case]
    with pytest.raises(PluginError, match=message):
        app_with(db, hooks, serving(routes()))


def test_an_operation_id_in_the_plugins_namespace_is_kept(db: Database, hooks: HeaderHooks) -> None:
    routes = router()
    routes.get("/things", operation_id="bad_things")(_endpoint)
    document = app_with(db, hooks, serving(PluginRoutes(router=routes))).openapi()
    assert document["paths"]["/v1/plugins/bad/things"]["get"]["operationId"] == "bad_things"


# --- the document and the list ------------------------------------------------------------------------------------


def test_the_document_tags_and_names_the_routes_by_their_plugin(notes_app: FastAPI) -> None:
    paths = notes_app.openapi()["paths"]
    operations = {
        (method, path): operation
        for path, item in paths.items()
        for method, operation in item.items()
        if path.startswith(NOTES_PATH)
    }
    assert {(method, path, op["operationId"]) for (method, path), op in operations.items()} == {
        ("get", f"{NOTES_PATH}/bookings/{{booking_id}}/notes", "notes_list_notes"),
        ("post", f"{NOTES_PATH}/bookings/{{booking_id}}/notes", "notes_add_note"),
        ("post", f"{NOTES_PATH}/notes/{{note_id}}/share", "notes_share_note"),
        ("get", f"{NOTES_PATH}/shared/{{token}}", "notes_read_shared"),
    }
    assert all(op["tags"] == ["plugin:notes"] for op in operations.values())


def test_the_document_gives_a_plugin_s_errors_as_problems(notes_app: FastAPI) -> None:
    """Plugins' routes answer errors as problems (M4 spec §3), and the document says so, as for the core's routes."""
    document = notes_app.openapi()
    signed_in = document["paths"][f"{NOTES_PATH}/bookings/{{booking_id}}/notes"]["get"]["responses"]
    problem_content = {PROBLEM_JSON: {"schema": {"$ref": "#/components/schemas/Problem"}}}
    assert {status: signed_in[status]["content"] for status in ("401", "403", "404", "422")} == dict.fromkeys(
        ("401", "403", "404", "422"), problem_content
    )
    public = document["paths"][f"{NOTES_PATH}/shared/{{token}}"]["get"]["responses"]
    assert ({"403", "404", "422"} <= public.keys(), "401" in public) == (True, False)  # nobody signs in there
    assert "HTTPValidationError" not in document["components"]["schemas"]


def test_a_switched_off_plugin_serves_nothing_and_is_not_listed(db: Database, hooks: HeaderHooks) -> None:
    with TestClient(app_with(db, hooks, NOTES, disabled_plugins=("notes",)), headers={"X-User": "alice"}) as alice:
        booking = a_booking(alice)
        problem(alice.get(f"{NOTES_PATH}/bookings/{booking}/notes"), 404, "not_found")
        assert "notes" not in {p["name"] for p in call(alice, "GET", "/plugins", status=200)}


def test_the_active_plugins_are_listed_for_any_signed_in_user(alice: TestClient, hooks: HeaderHooks) -> None:
    hooks.deny = {"tenant.admin", "workspace.view"}
    listed = call(alice, "GET", "/plugins", status=200)
    assert [p for p in listed if not p["builtin"]] == [
        {
            "name": "notes",
            "version": None,
            "builtin": False,
            "routes": True,
            "permissions": ["notes.add"],
            "field_types": [],
            "rule_kinds": [],
            "field_types_without_settings": [],
            "rule_kinds_without_settings": [],
            "templates": [],  # M4 spec §13.4: the ids of its pack's templates
            "messages": {},
            "notice_kinds": [],  # M7 spec §2.2
            "channels": [],  # M7 spec §2.6
            "ui": None,  # M7 spec §3.1
        }
    ]
    problem(alice.get("/v1/plugins", headers={"X-User": ""}), 401, "unauthenticated")


def test_a_plugin_without_routes_lists_none(db: Database, hooks: HeaderHooks) -> None:
    with TestClient(app_with(db, hooks, serving(PluginRoutes(), "quiet")), headers={"X-User": "alice"}) as alice:
        [quiet] = [p for p in call(alice, "GET", "/plugins", status=200) if p["name"] == "quiet"]
        assert (quiet["name"], quiet["routes"]) == ("quiet", False)


def test_the_core_answers_before_a_plugin(db: Database, hooks: HeaderHooks) -> None:
    """A plugin can't shadow the core's routes: they're all under `/v1/plugins/<name>/`."""
    routes = router()
    routes.get("/workspaces")(_endpoint)
    with TestClient(app_with(db, hooks, serving(PluginRoutes(router=routes))), headers={"X-User": "alice"}) as alice:
        create(alice, "/workspaces", {"name": "Lab"})
        assert len(call(alice, "GET", "/workspaces", status=200)["items"]) == 1
        assert call(alice, "GET", "/plugins/bad/workspaces", status=200) == {}


# --- the caller's credential (M9 spec §5.2) ---------------------------------------------------------------------------


class CredentialHooks(HeaderHooks):
    """`HeaderHooks` with `request_credential`: from `X-Credential` (`bearer`, `bearer-ro`, `cookie`), or raising for
    `broken`."""

    def request_credential(self, request: Request) -> Credential:
        given = request.headers.get("X-Credential", "other")
        if given == "broken":
            raise RuntimeError("the host's bug")
        if given == "bearer-ro":
            return Credential("bearer", read_only=True)
        return Credential(cast(Any, given))


def credential_app(db: Database, hooks: object) -> FastAPI:
    routes = router()

    @routes.get("/credential")
    def credential(request: Request, s: Session) -> dict[str, Any]:  # pyright: ignore[reportUnusedFunction]
        found = credential_of(request)
        return {"found": None if found is None else {"kind": found.kind, "read_only": found.read_only}}

    return app_with(db, hooks, serving(PluginRoutes(router=routes), "creds"))


def test_a_plugin_route_reads_the_callers_credential(db: Database, caplog: pytest.LogCaptureFixture) -> None:
    assert isinstance(CredentialHooks(), CredentialHook)
    with TestClient(credential_app(db, CredentialHooks()), headers={"X-User": "alice"}) as alice:

        def found(credential: str) -> Any:
            return call(alice, "GET", "/plugins/creds/credential", status=200, headers={"X-Credential": credential})

        assert found("bearer") == {"found": {"kind": "bearer", "read_only": False}}
        assert found("bearer-ro") == {"found": {"kind": "bearer", "read_only": True}}
        assert found("cookie") == {"found": {"kind": "cookie", "read_only": False}}
        assert found("broken") == {"found": None}  # the host's bug: logged, and taken as no answer
    assert "request_credential" in caplog.text


def test_hooks_without_request_credential_give_none(db: Database, hooks: HeaderHooks) -> None:
    assert not isinstance(hooks, CredentialHook)
    with TestClient(credential_app(db, hooks), headers={"X-User": "alice"}) as alice:
        assert call(alice, "GET", "/plugins/creds/credential", status=200) == {"found": None}


def test_raw_body_comes_from_the_plugin_api() -> None:
    from open_scheduler.api.routing import RAW_BODY as CORE

    assert RAW_BODY == CORE


# --- a plugin's route writes as the plugin (M10 spec §3.3) -----------------------------------------------------------


class Tagging:
    """The plugin `keeper`: the action `keeper.tag`, and a route that renames a resource as the plugin."""

    OPEN_SCHEDULER_NAME = "keeper"
    OPEN_SCHEDULER_REQUIRES = ">=0"

    @hookimpl
    def permissions(self) -> list[Permission]:
        return [Permission("keeper.tag")]

    @hookimpl
    def actions(self) -> list[Action]:
        return [Action("keeper.tag", lambda check: True)]

    @hookimpl
    def api_routes(self) -> PluginRoutes:
        tagging = router()

        @tagging.post("/tag/{resource_id}")
        def tag(resource_id: uuid.UUID, session: Session) -> dict[str, str]:  # pyright: ignore[reportUnusedFunction]
            return _tag(session, resource_id)

        return PluginRoutes(router=tagging)


def _tag(session: Session, resource_id: uuid.UUID) -> dict[str, str]:
    with session.write():
        session.authorize("keeper.tag")
        with session.as_plugin():
            session.resources.update(resource_id, ResourcePatch(name="Tagged"))
    return {}


def a_resource(client: TestClient) -> str:
    kind = create(client, "/resource-types", {"name": "Device"})
    return str(create(client, "/resources", {"resource_type_id": kind["id"], "name": "R"})["id"])


def test_a_plugin_route_writes_as_the_plugin(db: Database, hooks: HeaderHooks) -> None:
    with TestClient(app_with(db, hooks, Tagging()), headers={"X-User": "mia"}) as mia:
        res = a_resource(mia)
        hooks.deny.add("resource.write")
        problem(mia.patch(f"/v1/resources/{res}", json={"name": "Mine"}), 403, "forbidden")
        assert mia.post(f"/v1/plugins/keeper/tag/{res}").status_code == 200
        assert call(mia, "GET", f"/resources/{res}", status=200)["name"] == "Tagged"
        events = call(mia, "GET", "/events?after=0", status=200)["items"]
        assert [(e["type"], e["actor"], e["via"]) for e in events if e["subject_id"] == res][-1] == (
            "resource.updated",
            "mia",
            "keeper",
        )


def test_a_core_style_route_serves_no_plugin(db: Database, hooks: HeaderHooks) -> None:
    """Its session serves no plugin, so `as_plugin()` raises: 500, and the server gets the error to log."""
    app = app_with(db, hooks, Tagging())
    core_style = make_router("test")

    @core_style.post("/test-tag/{resource_id}")
    def tag(resource_id: uuid.UUID, session: Session) -> dict[str, str]:  # pyright: ignore[reportUnusedFunction]
        return _tag(session, resource_id)

    app.include_router(core_style, prefix="/v1")
    with TestClient(app, headers={"X-User": "mia"}, raise_server_exceptions=False) as mia:
        res = a_resource(mia)
        problem(mia.post(f"/v1/test-tag/{res}"), 500, "internal_error")
        assert call(mia, "GET", f"/resources/{res}", status=200)["name"] == "R"
    with TestClient(app, headers={"X-User": "mia"}) as raising, pytest.raises(RuntimeError, match="plugin's route"):
        raising.post(f"/v1/test-tag/{res}")

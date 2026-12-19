"""Conventions every endpoint shares (spec §5.1, §5.6): 401 first, 415, problems, validation items, mounting."""

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from open_scheduler.api import create_app
from open_scheduler.storage import Database

from .build import PROBLEM_JSON, at, call, create, error_items, lab, problem
from .conftest import HeaderHooks


def test_no_user_is_401(client: TestClient) -> None:
    response = client.get("/v1/workspaces", headers={"X-User": ""})
    body = problem(response, 401, "unauthenticated")
    assert body["title"] == "Unauthorized"
    assert isinstance(body["detail"], str)
    assert body["params"] == {}


def test_401_comes_before_the_shape_check_and_the_media_type(client: TestClient) -> None:
    problem(client.post("/v1/bookings", json={"bogus": 1}, headers={"X-User": ""}), 401, "unauthenticated")
    problem(client.post("/v1/bookings", content=b"{not json", headers={"X-User": ""}), 401, "unauthenticated")
    response = client.post("/v1/workspaces", content=b"name=x", headers={"X-User": "", "Content-Type": "text/plain"})
    problem(response, 401, "unauthenticated")


def test_a_body_that_is_not_json_is_415(client: TestClient) -> None:
    form = client.post("/v1/workspaces", data={"name": "Lab"})
    problem(form, 415, "unsupported_media_type")
    plain = client.post("/v1/workspaces", content=b'{"name": "Lab"}', headers={"Content-Type": "text/plain"})
    problem(plain, 415, "unsupported_media_type")
    missing = client.patch("/v1/workspaces/00000000-0000-7000-8000-000000000000", content=b'{"name": "Lab"}')
    problem(missing, 415, "unsupported_media_type")


def test_json_with_a_charset_is_accepted(client: TestClient) -> None:
    response = client.post(
        "/v1/workspaces", content=b'{"name": "Lab"}', headers={"Content-Type": "application/json; charset=utf-8"}
    )
    assert response.status_code == 201, response.text


def test_unknown_property_and_wrong_types_are_value_invalid(client: TestClient) -> None:
    response = client.post("/v1/workspaces", json={"name": "", "bogus": 1})
    assert sorted(error_items(response)) == [("value.invalid", ["bogus"]), ("value.invalid", ["name"])]
    items = {tuple(item["path"]): item for item in response.json()["errors"]}
    assert items[("name",)]["params"]["reason"] == "string_too_short"
    assert items[("name",)]["params"]["min_length"] == 1


def test_missing_body_and_malformed_json_are_422(client: TestClient) -> None:
    assert error_items(client.post("/v1/workspaces", json=None)) == [("value.invalid", [])]
    response = client.post("/v1/workspaces", content=b"{not json", headers={"Content-Type": "application/json"})
    assert error_items(response) == [("value.invalid", [])]


def test_problem_items_have_code_path_params_and_overridable(client: TestClient) -> None:
    room = lab(client)
    response = client.post(
        "/v1/bookings",
        json={
            "booking_type_id": room.booking_type,
            "start": "2026-12-14T09:00:00",
            "end": at(10),
            "resources": [{"resource_id": room.resource, "amount": 0.00001}],
        },
    )
    assert sorted(error_items(response)) == [
        ("time.missing_offset", ["start"]),
        ("value.invalid", ["resources", 0, "amount"]),
    ]
    assert all(set(item) == {"code", "path", "params", "overridable"} for item in response.json()["errors"])


def test_unknown_route_and_method_are_problems(client: TestClient) -> None:
    problem(client.get("/v1/nothing-here"), 404, "not_found")
    problem(client.put("/v1/workspaces", json={}), 405, "method_not_allowed")


def test_the_api_serves_no_pages_or_schema_of_its_own(client: TestClient) -> None:
    """No `/docs` or `/redoc` (they load scripts from a CDN) and no `/openapi.json`: the host decides what it serves,
    and `app.openapi()` still gives the document."""
    for path in ("/docs", "/docs/oauth2-redirect", "/redoc", "/openapi.json"):
        problem(client.get(path), 404, "not_found")
    app = client.app
    assert isinstance(app, FastAPI)
    assert "/v1/bookings" in app.openapi()["paths"]


def test_path_ids_must_be_uuids(client: TestClient) -> None:
    assert error_items(client.get("/v1/workspaces/not-a-uuid")) == [("value.invalid", ["workspace_id"])]


def test_the_api_mounts_under_a_host_path(db: Database, hooks: HeaderHooks) -> None:
    host = FastAPI()
    host.mount("/scheduler", create_app(db, hooks, load_entry_points=False, run_jobs=False))
    with TestClient(host, headers={"X-User": "alice"}) as c:
        response = c.post("/scheduler/v1/workspaces", json={"name": "Lab"})
        assert response.status_code == 201, response.text
        assert c.get(f"/scheduler/v1/workspaces/{response.json()['id']}").json()["name"] == "Lab"


def test_hooks_receive_the_user_and_tenant(client: TestClient, hooks: HeaderHooks) -> None:
    create(client, "/workspaces", {"name": "Lab"})
    check = hooks.checks[-1]
    assert (check.tenant_id, check.user.id, check.action, check.target) == ("acme", "alice", "tenant.admin", None)
    create(client, "/resource-types", {"name": "Device"})
    check = hooks.checks[-1]
    assert (check.action, type(check.target).__name__) == ("resource_type.write", "Write")  # M10 spec §3.1
    call(client, "GET", "/workspaces", status=200, headers={"X-Tenant": "globex"})
    assert call(client, "GET", "/workspaces", status=200, headers={"X-Tenant": "globex"})["items"] == []


def test_errors_are_documented_as_problems_in_openapi(client: TestClient) -> None:
    app = client.app
    assert isinstance(app, FastAPI)
    spec = app.openapi()
    operation = spec["paths"]["/v1/bookings"]["post"]
    assert operation["operationId"] == "create_booking"
    for status in ("401", "403", "409", "415", "422"):
        content = operation["responses"][status]["content"]
        assert content[PROBLEM_JSON]["schema"] == {"$ref": "#/components/schemas/Problem"}
    assert "HTTPValidationError" not in spec["components"]["schemas"]


def test_every_signed_in_route_documents_the_503_of_keys_that_cant_be_fetched(client: TestClient) -> None:
    """With `JwtHooks` (service mode), any route that reads the caller can answer 503 `identity.keys_unavailable`."""
    app = client.app
    assert isinstance(app, FastAPI)
    operations = [op for item in app.openapi()["paths"].values() for op in item.values() if "401" in op["responses"]]
    assert operations
    assert [op["operationId"] for op in operations if "503" not in op["responses"]] == []
    assert "identity.keys_unavailable" in operations[0]["responses"]["503"]["description"]


def test_status_phrases_are_rfc_9110s_on_every_python(client: TestClient) -> None:
    """Python 3.13 renamed the phrases of 413, 414, 416 and 422. Titles and openapi.json use RFC 9110's names on every
    Python, so they don't change with the Python version the server runs on."""
    body = problem(client.post("/v1/workspaces", json={}), 422, "validation_failed")
    assert body["title"] == "Unprocessable Content"
    app = client.app
    assert isinstance(app, FastAPI)
    responses = app.openapi()["paths"]["/v1/bookings"]["post"]["responses"]
    assert responses["422"]["description"] == "Unprocessable Content"


def test_an_http_error_without_a_code_of_its_own_is_named_after_its_rfc_9110_phrase(client: TestClient) -> None:
    app = client.app
    assert isinstance(app, FastAPI)

    @app.get("/v1/too-large")
    def too_large() -> None:  # pyright: ignore[reportUnusedFunction]
        raise HTTPException(status_code=413)

    body = problem(client.get("/v1/too-large"), 413, "content_too_large")
    assert body["title"] == "Content Too Large"


def test_every_schema_has_one_name(client: TestClient) -> None:
    """A model used in requests and responses alike (e.g. a calendar's exceptions) must document the same JSON both
    ways; otherwise Pydantic splits it into `-Input` and `-Output` schemas, and the TypeScript names with them."""
    app = client.app
    assert isinstance(app, FastAPI)
    split = [name for name in app.openapi()["components"]["schemas"] if name.endswith(("-Input", "-Output"))]
    assert split == []


def test_the_utilization_step_has_a_name_of_its_own(client: TestClient) -> None:
    """Service-mode hosts generate classes from the schema names: a bare `Step` would collide with their own, and
    renaming it after a release breaks their code."""
    app = client.app
    assert isinstance(app, FastAPI)
    schemas = app.openapi()["components"]["schemas"]
    assert "UtilizationStep" in schemas
    assert "Step" not in schemas


def test_an_unexpected_error_is_a_500_problem(db: Database, hooks: HeaderHooks) -> None:
    """Service-mode clients (Java, .NET) parse `application/problem+json`; an unhandled error must not answer
    Starlette's plain-text "Internal Server Error"."""
    app = create_app(db, hooks, load_entry_points=False, run_jobs=False)

    @app.get("/v1/broken")
    def broken() -> None:  # pyright: ignore[reportUnusedFunction]
        raise RuntimeError("a bug")

    with TestClient(app, headers={"X-User": "alice"}, raise_server_exceptions=False) as c:
        response = c.get("/v1/broken")
    body = problem(response, 500, "internal_error")
    assert body["title"] == "Internal Server Error"
    assert "a bug" not in response.text  # the exception's text may hold anything; it goes to the log only

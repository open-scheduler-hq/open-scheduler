"""`POST /v1/plugins/csv/resources/import` (M10 spec §3.13)."""

from typing import Any

from fastapi.testclient import TestClient

from ..api.build import call, create, error_items, problem
from .conftest import HeaderHooks

ROUTE = "/v1/plugins/csv/resources/import"


def body(kind: str, csv: str, **extra: Any) -> dict[str, Any]:
    return {"csv": csv, "resource_type_id": kind, "match": "external_id", **extra}


def test_an_import_creates_its_rows_and_a_dry_run_previews(client: TestClient) -> None:
    kind = create(client, "/resource-types", {"name": "Member"})["id"]
    preview = client.post(ROUTE, json=body(kind, "external_id,name\nx1,Ann\n", dry_run=True))
    assert preview.status_code == 200, preview.text
    assert preview.json()["applied"] is False and preview.json()["rows"][0]["outcome"] == "create"
    assert call(client, "GET", "/resources", status=200)["items"] == []
    done = client.post(ROUTE, json=body(kind, "external_id,name\nx1,Ann\n")).json()
    assert done["applied"] is True
    assert [r["name"] for r in call(client, "GET", "/resources", status=200)["items"]] == ["Ann"]


def test_a_row_error_answers_200_with_the_errors(client: TestClient) -> None:
    kind = create(client, "/resource-types", {"name": "Member"})["id"]
    answer = client.post(ROUTE, json=body(kind, "external_id,name\n,Ann\n")).json()
    assert answer == {
        "applied": False,
        "rows": [
            {
                "row": 1,
                "outcome": "error",
                "resource_id": None,
                "errors": [{"code": "csv.missing_key", "column": "external_id", "params": {}}],
            }
        ],
    }


def test_a_file_too_long_or_unreadable_is_422(client: TestClient) -> None:
    kind = create(client, "/resource-types", {"name": "Member"})["id"]
    assert client.post(ROUTE, json=body(kind, "x" * 5_000_001)).status_code == 422
    assert error_items(client.post(ROUTE, json=body(kind, 'external_id,name\n"x,A\n'))) == [("csv.malformed", ["csv"])]


def test_an_unknown_type_is_404(client: TestClient) -> None:
    problem(client.post(ROUTE, json=body("00000000-0000-0000-0000-000000000001", "name\nA\n")), 404, "not_found")


def test_it_needs_resource_write(client: TestClient, hooks: HeaderHooks) -> None:
    kind = create(client, "/resource-types", {"name": "Member"})["id"]
    hooks.deny = {"resource.write"}
    answer = client.post(ROUTE, json=body(kind, "external_id,name\nx1,Ann\n")).json()
    assert answer["rows"][0]["errors"] == [{"code": "forbidden", "column": None, "params": {}}]

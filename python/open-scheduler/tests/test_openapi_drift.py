"""The committed `openapi.json` must match the code (spec §5.7). Fix a failure with `just gen-client`."""

from collections import Counter
from pathlib import Path

from open_scheduler.api import openapi_document, render_openapi

COMMITTED = Path(__file__).resolve().parents[3] / "openapi.json"


def test_the_committed_openapi_file_matches_the_code() -> None:
    assert COMMITTED.exists(), "openapi.json is missing: run `just gen-client`"
    assert COMMITTED.read_text(encoding="utf-8") == render_openapi(), (
        "openapi.json is out of date: run `just gen-client`"
    )


def test_each_operation_has_a_name_of_its_own() -> None:
    """Two with one name break the TypeScript client, whose types are keyed by it."""
    paths = openapi_document()["paths"]
    names = [operation["operationId"] for path in paths.values() for operation in path.values()]
    assert [name for name, count in Counter(names).items() if count > 1] == []

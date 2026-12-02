"""The committed `openapi.json` must match the code (spec §5.7). Fix a failure with `just gen-client`."""

from pathlib import Path

from open_scheduler.api import render_openapi

COMMITTED = Path(__file__).resolve().parents[3] / "openapi.json"


def test_the_committed_openapi_file_matches_the_code() -> None:
    assert COMMITTED.exists(), "openapi.json is missing: run `just gen-client`"
    assert COMMITTED.read_text(encoding="utf-8") == render_openapi(), (
        "openapi.json is out of date: run `just gen-client`"
    )

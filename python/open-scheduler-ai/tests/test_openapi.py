"""The committed `openapi.json` is the code's (part A plan decision 15): `just gen-client` writes it."""

from pathlib import Path

from open_scheduler_ai.openapi import openapi_document, render_openapi

COMMITTED = Path(__file__).resolve().parents[1] / "openapi.json"


def test_the_committed_document_is_current() -> None:
    assert COMMITTED.read_text(encoding="utf-8") == render_openapi(), "run `just gen-client`"


def test_it_holds_the_plugins_routes_and_no_key_field_to_read() -> None:
    document = openapi_document()
    assert set(document["paths"]) == {
        "/v1/plugins/ai/status",
        "/v1/plugins/ai/settings",
        "/v1/plugins/ai/settings/test",
        "/v1/plugins/ai/usage",
        "/v1/plugins/ai/models",
        "/v1/plugins/ai/setup",
        "/v1/plugins/ai/setup/{setup_id}",
        "/v1/plugins/ai/bookings/propose",
        "/v1/plugins/ai/proposals",
        "/v1/plugins/ai/proposals/{proposal_id}",
        "/v1/plugins/ai/mcp",
    }
    assert "key" not in document["components"]["schemas"]["OrganizationSettings"]["properties"]
    assert "key" in document["components"]["schemas"]["OrganizationSettingsIn"]["properties"]

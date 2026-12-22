"""The response headers (M7 spec §5.6)."""

from pathlib import Path

import pytest
from starlette.testclient import TestClient

from open_scheduler.storage import Database
from open_scheduler_app.settings import read_app_settings
from open_scheduler_app.web import CONTENT_SECURITY_POLICY

from ..conftest import FakeClock
from .test_identify import small_app

CSP = (
    "default-src 'self'; script-src 'self'; "
    "style-src 'self' 'sha256-9gFv7K11EhulO6cMT3slV1QM7pzIAh4EtMaoK/cPvtU=' "
    "'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU='; style-src-attr 'unsafe-inline'; "
    "font-src 'self' data:; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; "
    "form-action 'self'"
)


def client(database: Database, clock: FakeClock, tmp_path: Path, public_url: str | None) -> TestClient:
    environ = {"OPEN_SCHEDULER_DATA_DIR": str(tmp_path)}
    if public_url:
        environ |= {"OPEN_SCHEDULER_PUBLIC_URL": public_url, "OPEN_SCHEDULER_HOST": "0.0.0.0"}
    settings = read_app_settings(environ)[0]
    return TestClient(small_app(settings, database, clock), base_url=settings.public_url)


@pytest.mark.parametrize("path", ["/elsewhere", "/healthz", "/api/app/v1/echo", "/api/v1/plugins/notes/ui.js", "/nope"])
def test_every_answer_carries_the_security_headers(
    database: Database, clock: FakeClock, tmp_path: Path, path: str
) -> None:
    response = client(database, clock, tmp_path, None).get(path)
    assert CONTENT_SECURITY_POLICY == CSP
    assert response.headers["content-security-policy"] == CSP
    assert response.headers["x-content-type-options"] == "nosniff"
    assert response.headers["referrer-policy"] == "same-origin"
    assert "camera=()" in response.headers["permissions-policy"]
    assert "strict-transport-security" not in response.headers
    # No other site's window keeps a handle on the app's, embeds it, or reads its answers as a no-cors load
    assert response.headers["cross-origin-opener-policy"] == "same-origin"
    assert response.headers["cross-origin-resource-policy"] == "same-origin"
    assert response.headers["x-frame-options"] == "DENY"


def test_hsts_only_over_https(database: Database, clock: FakeClock, tmp_path: Path) -> None:
    response = client(database, clock, tmp_path, "https://scheduler.example.test").get("/elsewhere")
    assert response.headers["strict-transport-security"] == "max-age=31536000"


def test_api_answers_are_not_stored(database: Database, clock: FakeClock, tmp_path: Path) -> None:
    http = client(database, clock, tmp_path, None)
    assert http.get("/api/app/v1/echo").headers["cache-control"] == "no-store"
    refused = http.post("/api/app/v1/echo")  # a refusal by Identify, before any route
    assert refused.status_code == 403 and refused.headers["cache-control"] == "no-store"
    assert http.get("/api/v1/plugins/notes/ui.js").headers["cache-control"] == "public, max-age=300"
    assert "cache-control" not in http.get("/elsewhere").headers

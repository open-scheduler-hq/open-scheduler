"""`safe_next` and `landing` (part E plan, Task 1): `next` is a path of the app (spec §6.1), and redirects carry
`PUBLIC_URL`."""

import json
from pathlib import Path

import pytest

from open_scheduler_app.paths import landing, safe_next


@pytest.mark.parametrize(
    ("given", "expected"),
    [
        (None, "/"),
        ("", "/"),
        ("/", "/"),
        ("/a?b=1#c", "/a?b=1#c"),
        ("/settings/identities", "/settings/identities"),
        ("/%2F%2Fevil", "/%2F%2Fevil"),  # one path: the browser doesn't decode it into //
        ("//evil.example", "/"),
        ("/\\evil.example", "/"),
        ("/a\\b", "/"),
        ("/\t/evil.example", "/"),  # browsers drop tabs: it would become //evil.example
        ("/a\nb", "/"),
        ("/a\x00b", "/"),
        ("/a b", "/"),
        ("/a b", "/"),
        ("https://evil.example", "/"),
        ("javascript:alert(1)", "/"),
        ("evil", "/"),
        ("/" + "a" * 1999, "/" + "a" * 1999),
        ("/" + "a" * 2000, "/"),
    ],
)
def test_safe_next(given: str | None, expected: str) -> None:
    assert safe_next(given) == expected


# The cases the web app's `safeNext` is tested against too (part F plan, Review Focus 1): one table, so the two rules
# can't drift apart.
SHARED = Path(__file__).resolve().parents[3] / "js" / "app-web" / "test" / "next-cases.json"


@pytest.mark.parametrize(("given", "expected"), json.loads(SHARED.read_text(encoding="utf-8")))
def test_safe_next_agrees_with_the_web_apps_table(given: str | None, expected: str) -> None:
    assert safe_next(given) == expected


def test_landing_puts_the_public_url_before_the_path() -> None:
    assert landing("https://app.example", "/sign-in") == "https://app.example/sign-in"


def test_landing_merges_the_query_before_the_fragment() -> None:
    assert landing("https://app.example", "/x?a=1#f", oidc_error="oidc.failed") == (
        "https://app.example/x?a=1&oidc_error=oidc.failed#f"
    )


def test_landing_replaces_a_value_of_the_same_name() -> None:
    assert landing("http://localhost:8000", "/sign-in?oidc_error=old", oidc_error="oidc.expired") == (
        "http://localhost:8000/sign-in?oidc_error=oidc.expired"
    )


def test_landing_checks_the_path() -> None:
    assert landing("https://app.example", "//evil.example") == "https://app.example/"

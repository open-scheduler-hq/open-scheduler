"""Why a delivery got no answer, as a code beside the log's text (M3 spec §7.5): the code and its values come back from
the text, each code has a text in the UI's languages, and a text from elsewhere has no code."""

import json
from pathlib import Path

import pytest

from open_scheduler.service.webhook_errors import code_of, text_of

I18N = Path(__file__).resolve().parents[4] / "js" / "core" / "src" / "i18n"

FAILURES = [
    ("webhook.unresolved", {}, "the host name doesn't resolve"),
    ("webhook.not_public", {}, "the host has an address that isn't public"),
    ("webhook.redirect", {}, "redirects aren't followed"),
    ("webhook.timeout", {"seconds": 15}, "no answer within 15 seconds"),
    ("webhook.timeout", {"seconds": 0.5}, "no answer within 0.5 seconds"),
    ("webhook.no_answer", {}, "the receiver closed the connection without answering"),
    (
        "webhook.certificate",
        {"reason": "Hostname mismatch, certificate is not valid for 'a.example'."},
        "the certificate was refused: Hostname mismatch, certificate is not valid for 'a.example'.",
    ),
    ("webhook.tls", {"reason": "WRONG_VERSION_NUMBER"}, "TLS failed: WRONG_VERSION_NUMBER"),
    ("webhook.refused", {}, "the connection was refused"),
    ("webhook.not_http", {}, "the answer isn't HTTP"),
    ("webhook.connection", {"reason": "No route to host"}, "the connection failed: No route to host"),
    ("webhook.connection", {"reason": "{seconds}\n(50%)"}, "the connection failed: {seconds}\n(50%)"),
]


@pytest.mark.parametrize(("code", "values", "text"), FAILURES)
def test_a_failure_has_a_text_and_the_code_it_came_from(code: str, values: dict[str, object], text: str) -> None:
    seconds, reason = values.get("seconds"), values.get("reason")
    assert isinstance(seconds, int | float | None) and isinstance(reason, str | None)
    assert text_of(code, seconds=seconds, reason=reason) == text
    assert code_of(text) == (code, values)


NOWHERE = [
    None,
    "",
    "timeout",
    "the connection was refused twice",
    "no answer within . seconds",
    "no answer within 1e999 seconds",
]


@pytest.mark.parametrize("text", NOWHERE)
def test_a_text_from_nowhere_here_has_no_code(text: str | None) -> None:
    assert code_of(text) == (None, {})


@pytest.mark.parametrize("language", ["en", "de"])
def test_each_code_has_a_text_in_the_ui(language: str) -> None:
    messages = json.loads((I18N / f"{language}.json").read_text(encoding="utf-8"))
    for code, values, _ in FAILURES:
        assert all(f"{{{name}" in messages[code] for name in values), code

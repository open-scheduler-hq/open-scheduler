"""Rendering every email in both languages, and its headers."""

import json
import re
from email.message import EmailMessage
from importlib import resources
from pathlib import Path

import pytest

import open_scheduler_app
from open_scheduler_app.mail.render import (
    Rendered,
    build,
    clean_header_text,
    envelope_address,
    render,
    required_texts,
)
from open_scheduler_app.outbox import KINDS, OutgoingEmail

LINK = "https://app.example.test/verify-email#code=abc123"
VALUES: dict[str, dict[str, str]] = {
    "verify_email": {"link": LINK},
    "reset_password": {"link": LINK},
    "invitation": {"link": LINK, "organization": "Acme Labs", "invited_by": "Alice Example"},
    "change_email": {"link": LINK},
    "change_email_taken": {"link": LINK},
    "email_changed": {"link": LINK},
    "second_factor_removed": {"link": LINK},
    "second_factor_locked": {"link": LINK},
    "sign_up_existing": {"link": LINK},
    "password_changed": {"link": LINK},
    "identity_linked": {"link": LINK, "provider": "Corp SSO", "identity": "alice@corp.example"},
    "smtp_test": {},
    "notice": {
        "title": "Dana booked Leave for you",
        "lines": "What: Leave\nWhen: 1 Dec 2026",
        "link": "https://app.example.test/o/1/bookings/2",
        "settings_link": "https://app.example.test/o/1/settings/notifications",
        "organization": "Acme Labs",
    },
    "visitor": {
        "title": "Booking approved: Blue room",
        "lines": "At: Acme Labs\nComment: Key at the desk",
        "action": "Open my booking",
        "link": "https://app.example.test/visit#visit=abc123",
    },
}


def rendered(kind: str, locale: str | None) -> Rendered:
    message = OutgoingEmail(kind, "alice@example.test", VALUES[kind], locale)  # type: ignore[arg-type]
    return render(message, instance_name="Acme Scheduler", fallback_locale=None)


def test_every_kind_has_sample_values() -> None:
    assert set(VALUES) == set(KINDS)


@pytest.mark.parametrize("locale", ["en", "de"])
@pytest.mark.parametrize("kind", KINDS)
def test_every_kind_renders_in_both_languages(kind: str, locale: str) -> None:
    found = rendered(kind, locale)
    assert found.subject and found.text and found.html
    for part in (found.subject, found.text, found.html):
        assert "{" not in part and "}" not in part, part
    for name, value in VALUES[kind].items():
        if name == "title":
            assert found.subject == value
        for line in value.split("\n"):
            assert line in found.text, (name, line)
            assert line in found.html, (name, line)
    if "link" in VALUES[kind]:
        assert f'href="{VALUES[kind]["link"]}"' in found.html
    assert "Acme Scheduler" in found.text and "Acme Scheduler" in found.html
    assert found.html.lstrip().startswith("<!DOCTYPE html>") and f'lang="{locale}"' in found.html


def test_a_visitors_email_without_a_link_has_no_button() -> None:
    values = {name: text for name, text in VALUES["visitor"].items() if name not in ("action", "link")}
    found = render(OutgoingEmail("visitor", "a@example.test", values), instance_name="X", fallback_locale=None)
    assert "Key at the desk" in found.text
    assert "href=" not in found.html and "http" not in found.text


def test_the_language_is_the_recipients_else_the_fallback_else_english() -> None:
    english = rendered("verify_email", None).subject
    german = rendered("verify_email", "de").subject
    assert english != german
    assert rendered("verify_email", "de-AT").subject == german
    assert rendered("verify_email", "fr").subject == english
    message = OutgoingEmail("verify_email", "a@example.test", VALUES["verify_email"])
    assert render(message, instance_name="X", fallback_locale="de").subject == german
    assert render(message, instance_name="X", fallback_locale=None).subject == english


def test_german_is_utf_8() -> None:
    text = rendered("verify_email", "de").text + rendered("invitation", "de").text
    assert re.search("[äöüßÄÖÜ]", text)
    message = build(
        rendered("verify_email", "de"),
        to="alice@example.test",
        to_name=None,
        sender="s@example.test",
        local_hostname="app.example.test",
    )
    body = message.get_body(("plain",))
    assert body is not None and body.get_content_charset() == "utf-8"
    assert re.search("[äöüßÄÖÜ]", body.get_content())


def test_html_escapes_what_people_typed() -> None:
    values = {**VALUES["invitation"], "invited_by": "<script>alert(1)</script>", "organization": 'A & "B"'}
    found = render(OutgoingEmail("invitation", "a@example.test", values), instance_name="<b>", fallback_locale=None)
    assert "<script>" not in found.html and "&lt;script&gt;" in found.html
    assert "<b>" not in found.html and "A &amp; &#34;B&#34;" in found.html
    assert "<script>alert(1)</script>" in found.text  # the text part is shown as text


def test_a_value_is_filled_in_once_not_read_as_a_placeholder() -> None:
    values = {**VALUES["invitation"], "invited_by": "{link}"}
    found = render(OutgoingEmail("invitation", "a@example.test", values), instance_name="X", fallback_locale=None)
    assert "{link}" in found.text


def test_a_missing_value_is_an_error_naming_it() -> None:
    with pytest.raises(ValueError, match="organization"):
        values = {"link": LINK, "invited_by": "Alice"}
        render(OutgoingEmail("invitation", "a@example.test", values), instance_name="X", fallback_locale=None)


def test_every_kind_the_app_queues_is_known_and_has_every_text() -> None:
    """A test reads the package's sources for `OutgoingEmail("…"`: each kind queued is in `KINDS`, and each kind in
    `KINDS` has every text it needs in both message files."""
    root = Path(open_scheduler_app.__file__).parent
    queued = {
        match
        for path in root.rglob("*.py")
        for match in re.findall(r'OutgoingEmail\(\s*"([a-z_]+)"', path.read_text(encoding="utf-8"))
    }
    assert queued and queued <= set(KINDS), queued - set(KINDS)
    folder = resources.files("open_scheduler_app.mail").joinpath("messages")
    for locale in ("en", "de"):
        texts: dict[str, str] = json.loads(folder.joinpath(f"{locale}.json").read_text(encoding="utf-8"))
        for kind in KINDS:
            for key in required_texts(kind):
                assert texts.get(key), (locale, key)
        assert set(texts) == set(json.loads(folder.joinpath("en.json").read_text(encoding="utf-8")))


# --- headers ----------------------------------------------------------------------------------------------------------


def built(to: str = "alice@example.test", to_name: str | None = "Alice", subject: str = "Hello") -> EmailMessage:
    return build(
        Rendered(subject=subject, text="Hi", html="<p>Hi</p>"),
        to=to,
        to_name=to_name,
        sender="Scheduler <scheduler@example.test>",
        local_hostname="app.example.test",
        headers={"List-Unsubscribe": "<https://app.example.test/o/1/settings/notifications>"},
    )


def test_the_headers() -> None:
    message = built()
    assert message["From"] == "Scheduler <scheduler@example.test>"
    assert message["To"] == "Alice <alice@example.test>"
    assert message["Subject"] == "Hello"
    assert message["Auto-Submitted"] == "auto-generated"
    assert message["List-Unsubscribe"] == "<https://app.example.test/o/1/settings/notifications>"
    assert message["Date"] and re.fullmatch(r"<[^@>]+@app\.example\.test>", message["Message-ID"])
    assert message.get_content_type() == "multipart/alternative"
    assert [part.get_content_type() for part in message.iter_parts()] == ["text/plain", "text/html"]
    assert b"\r\n" in message.as_bytes()


def test_a_name_cant_add_a_header() -> None:
    message = built(to_name="Eve\r\nBcc: x@example.test")
    data = message.as_bytes()
    assert len(message.get_all("To") or []) == 1 and message["Bcc"] is None
    assert b"\r\nBcc:" not in data and b"\nBcc:" not in data


def test_a_long_subject_is_cut() -> None:
    message = built(subject="x" * 10_000)
    assert len(str(message["Subject"])) == 200


def test_an_international_domain_is_encoded() -> None:
    message = built(to="user@müller.example", to_name=None)
    assert b"\r\nTo: <user@xn--mller-kva.example>\r\n" in message.as_bytes()


def test_an_emoji_name_is_one_encoded_word() -> None:
    data = built(to_name="Eve 🦄").as_bytes()
    line = next(line for line in data.split(b"\r\n") if line.startswith(b"To:"))
    assert line.count(b"=?utf-8?") == 1 and line.endswith(b"<alice@example.test>")


def test_envelope_addresses() -> None:
    assert envelope_address("user@müller.example") == ("user@xn--mller-kva.example", False)
    assert envelope_address("jürgen@example.com") == ("jürgen@example.com", True)
    assert envelope_address("a@example.com") == ("a@example.com", False)
    assert envelope_address("me@fußball.de") == ("me@xn--fuball-cta.de", False)  # IDNA 2008: never fussball.de
    assert envelope_address("admin@localhost") == ("admin@localhost", False)
    with pytest.raises(ValueError):
        envelope_address("no-at-sign")


def test_a_non_ascii_local_part_is_sent_as_utf_8() -> None:
    message = built(to="jürgen@example.com", to_name=None)
    assert "jürgen@example.com".encode() in message.as_bytes()


@pytest.mark.parametrize(
    ("given", "expected"),
    [
        ("plain", "plain"),
        ("a\r\nb", "a  b"),
        ("a\x00b\x1fc\x7fd\x85e", "a b c d e"),
        ("a b c", "a b c"),
        ("x" * 300, "x" * 200),
    ],
)
def test_clean_header_text(given: str, expected: str) -> None:
    assert clean_header_text(given) == expected

"""TOTP and recovery codes (M7 spec §5.3; part D plan, decisions 3 and 4): ours, against RFC 4226's and RFC 6238's
test vectors, with Hypothesis for the window and replay."""

import re
from datetime import UTC, datetime, timedelta

import pytest
from hypothesis import given
from hypothesis import strategies as st

from open_scheduler_app.totp import (
    RECOVERY_CODES,
    SECRET_BYTES,
    base32,
    code_at,
    hotp,
    matching_step,
    new_recovery_codes,
    new_secret,
    otpauth_uri,
    qr_svg,
    recovery_digest,
    step_at,
)

RFC = b"12345678901234567890"


def at(seconds: int) -> datetime:
    return datetime.fromtimestamp(seconds, tz=UTC)


def test_rfc_4226_hotp_values() -> None:
    expected = ["755224", "287082", "359152", "969429", "338314", "254676", "287922", "162583", "399871", "520489"]
    assert [hotp(RFC, counter) for counter in range(10)] == expected


@pytest.mark.parametrize(
    ("seconds", "code"),
    [
        (59, "94287082"),
        (1111111109, "07081804"),
        (1111111111, "14050471"),
        (1234567890, "89005924"),
        (2000000000, "69279037"),
        (20000000000, "65353130"),
    ],
)
def test_rfc_6238_sha1_values(seconds: int, code: str) -> None:
    assert hotp(RFC, step_at(at(seconds)), digits=8) == code


def test_the_step_before_and_after_match_two_away_dont() -> None:
    now = at(1_700_000_000)
    step = step_at(now)
    for offset in (-1, 0, 1):
        assert matching_step(RFC, code_at(RFC, step + offset), now=now, after=None) == step + offset
    for offset in (-2, 2):
        code = code_at(RFC, step + offset)
        if code not in {code_at(RFC, step + near) for near in (-1, 0, 1)}:
            assert matching_step(RFC, code, now=now, after=None) is None


def test_a_used_step_and_those_before_it_match_no_more() -> None:
    now = at(1_700_000_000)
    step = step_at(now)
    assert matching_step(RFC, code_at(RFC, step), now=now, after=step) is None
    assert matching_step(RFC, code_at(RFC, step - 1), now=now, after=step) is None
    assert matching_step(RFC, code_at(RFC, step + 1), now=now, after=step) == step + 1


def test_a_code_may_have_spaces() -> None:
    now = at(1_700_000_000)
    code = code_at(RFC, step_at(now))
    assert matching_step(RFC, f" {code[:3]} {code[3:]} ", now=now, after=None) == step_at(now)


@pytest.mark.parametrize("code", ["12345", "1234567", "12a456", "١٢٣٤٥٦", "", "      ", "+12345", "12345\n"])
def test_anything_but_six_ascii_digits_matches_nothing(code: str) -> None:
    assert matching_step(RFC, code, now=at(1_700_000_000), after=None) is None


@given(secret=st.binary(min_size=SECRET_BYTES, max_size=SECRET_BYTES), seconds=st.integers(0, 2**34))
def test_the_current_code_matches_once(secret: bytes, seconds: int) -> None:
    now = at(seconds)
    step = step_at(now)
    assert matching_step(secret, code_at(secret, step), now=now, after=None) is not None
    assert matching_step(secret, code_at(secret, step), now=now, after=step + 1) is None
    assert matching_step(secret, code_at(secret, step), now=now + timedelta(seconds=30), after=None) is not None


def test_secrets_are_160_bits() -> None:
    first, second = new_secret(), new_secret()
    assert len(first) == SECRET_BYTES == 20 and first != second
    assert re.fullmatch(r"[A-Z2-7]{32}", base32(first))


def test_the_uri_names_the_issuer_and_account() -> None:
    uri = otpauth_uri(RFC, account="ann+work@x.example", issuer="Acme: Lab")
    assert uri.startswith("otpauth://totp/Acme%3A%20Lab:ann%2Bwork%40x.example?")
    assert f"secret={base32(RFC)}" in uri
    assert "issuer=Acme%3A%20Lab" in uri
    assert "algorithm=SHA1" in uri and "digits=6" in uri and "period=30" in uri


def test_the_qr_code_is_one_svg_element() -> None:
    svg = qr_svg(otpauth_uri(RFC, account="ann@x.example", issuer="Acme"))
    assert svg.startswith("<svg") and svg.rstrip().endswith("</svg>")
    lowered = svg.lower()
    assert "<script" not in lowered and "href" not in lowered and "<?xml" not in lowered


def test_ten_distinct_recovery_codes_of_80_bits() -> None:
    codes = new_recovery_codes()
    assert len(codes) == RECOVERY_CODES == 10 and len(set(codes)) == 10
    assert all(re.fullmatch(r"[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}", code) for code in codes)


def test_recovery_codes_compare_without_case_spaces_or_dashes() -> None:
    digest = recovery_digest("ABCDEFGHIJKLMNOP")
    assert digest is not None and len(digest) == 64
    assert recovery_digest("abcd-efgh-ijkl-mnop") == recovery_digest("ABCD EFGH IJKL MNOP") == digest


@pytest.mark.parametrize("code", ["ABCDEFGHIJKLMNO", "ABCDEFGHIJKLMNOPQ", "ABCDEFGHIJKLMNO1", "", "ÄBCDEFGHIJKLMNOP"])
def test_what_cant_be_a_recovery_code_has_no_digest(code: str) -> None:
    assert recovery_digest(code) is None

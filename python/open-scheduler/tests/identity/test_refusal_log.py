"""Refusals are logged (M6 spec §2.1): at `info`, with the token's `kid`, `iss` and `sub` as `repr` cut to 100
characters; at most 10 a minute one by one, the rest counted in one line; and never the token itself."""

import logging
import time
from typing import Any

import jwt
import pytest

from open_scheduler.identity import JwtSettings, StaticKeys
from open_scheduler.identity.tokens import Refusal, TokenChecker

from .conftest import Clock, Keys, pem

ISSUER = "https://login.example.com"
LOGGER = "open_scheduler.identity"


def make(keys: Keys, clock: Clock) -> TokenChecker:
    settings = JwtSettings(issuer=ISSUER, audience=("app",), public_keys=("unused",))
    return TokenChecker(settings, StaticKeys([pem(keys.rsa)]), monotonic=clock.monotonic)


def token(keys: Keys, kid: Any = "k1", **claims: Any) -> str:
    now = int(time.time())
    payload = {"iss": ISSUER, "aud": "app", "sub": "alice", "exp": now + 300, **claims}
    return jwt.encode(payload, keys.rsa, algorithm="RS256", headers={"kid": kid})


def refusals(caplog: pytest.LogCaptureFixture) -> list[logging.LogRecord]:
    return [r for r in caplog.records if r.name.startswith(LOGGER)]


def test_a_refusal_is_logged_with_kid_iss_and_sub(keys: Keys, clock: Clock, caplog: pytest.LogCaptureFixture) -> None:
    checker = make(keys, clock)
    long_sub = "s" * 300
    with caplog.at_level(logging.INFO, LOGGER):
        assert checker.check(f"Bearer {token(keys, iss='https://evil.example.com', sub=long_sub)}") == Refusal(
            "the token is from another issuer"
        )
    [record] = refusals(caplog)
    assert record.levelno == logging.INFO
    message = record.getMessage()
    assert "the token is from another issuer" in message
    assert "'k1'" in message
    assert "'https://evil.example.com'" in message
    assert repr(long_sub)[:100] in message
    assert repr(long_sub)[:101] not in message


def test_control_characters_are_escaped(keys: Keys, clock: Clock, caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.INFO, LOGGER):
        odd = token(keys, kid="k\n2", sub="a\x00b\nc")
        make(keys, clock).check(f"Bearer {odd}")
    [record] = refusals(caplog)
    message = record.getMessage()
    assert "\n" not in message and "\x00" not in message
    assert "'a\\x00b\\nc'" in message and "'k\\n2'" in message


def test_ten_refusals_a_minute_are_logged_one_by_one_and_the_rest_counted(
    keys: Keys, clock: Clock, caplog: pytest.LogCaptureFixture
) -> None:
    checker = make(keys, clock)
    wrong = f"Bearer {token(keys, iss='https://evil.example.com')}"
    with caplog.at_level(logging.INFO, LOGGER):
        for _ in range(13):
            checker.check(wrong)
        assert len(refusals(caplog)) == 10
        clock.advance(60)
        checker.check(wrong)
    lines = [r.getMessage() for r in refusals(caplog)]
    assert len(lines) == 12
    assert "3 more" in lines[10]
    assert "another issuer" in lines[11]


def test_the_token_is_never_logged(keys: Keys, clock: Clock, caplog: pytest.LogCaptureFixture) -> None:
    checker = make(keys, clock)
    now = int(time.time())
    tokens = [
        token(keys, iss="https://evil.example.com"),
        token(keys, aud="other"),
        token(keys, exp=now - 3600),
        token(keys, nbf=now + 3600),
        token(keys, sub=""),
        token(keys, sub="a\x00"),
        token(keys, groups=[f"g{n}" for n in range(1001)]),
        jwt.encode({"sub": "x"}, keys.rsa_other, algorithm="RS256"),
        jwt.encode({"sub": "x"}, "s" * 32, algorithm="HS256"),
        token(keys)[:-4] + "AAAA",
        "a.b.c",
    ]
    with caplog.at_level(logging.DEBUG, LOGGER):
        for value in tokens:
            assert isinstance(checker.check(f"Bearer {value}"), Refusal)
    text = caplog.text
    for value in tokens:
        for piece in value.split("."):
            if len(piece) > 8:
                assert piece not in text

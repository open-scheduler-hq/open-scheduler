"""The environment the commands share (M6 part B plan, Task 1; decisions 12–15): parsers, values, secrets from
`X_FILE`, and the database URL with the image's default."""

import os
import sys
from datetime import timedelta
from pathlib import Path

import pytest

from open_scheduler.env import (
    EnvError,
    database_url,
    duration,
    flag,
    items,
    load_object,
    secret,
    value,
)

URL = "OPEN_SCHEDULER_DATABASE_URL"


# --- parsers ----------------------------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("45s", timedelta(seconds=45)),
        ("15m", timedelta(minutes=15)),
        ("2h", timedelta(hours=2)),
        ("90d", timedelta(days=90)),
    ],
)
def test_a_duration_has_one_unit(text: str, expected: timedelta) -> None:
    assert duration(text) == expected


@pytest.mark.parametrize("text", ["10", "1.5m", "-1s", "1w", "0", "0s", "", "m", "1 m", "99999999999999999d"])
def test_a_duration_in_another_form_is_refused_with_the_form_to_write(text: str) -> None:
    with pytest.raises(ValueError, match="write <n>s, <n>m, <n>h or <n>d"):
        duration(text)


def test_a_duration_takes_only_the_units_and_the_zero_its_setting_allows() -> None:
    with pytest.raises(ValueError, match="write <n>s or <n>m"):
        duration("1h", units="sm")
    assert duration("3m", units="sm") == timedelta(minutes=3)
    assert duration("0", units="d", zero=True) == timedelta(0)
    assert duration("0s", units="sm", zero=True) == timedelta(0)
    with pytest.raises(ValueError, match=r"write <n>d, or 0"):
        duration("1h", units="d", zero=True)


@pytest.mark.parametrize("text", ["true", "TRUE", "1", "yes", "On"])
def test_a_flag_is_true(text: str) -> None:
    assert flag(text) is True


@pytest.mark.parametrize("text", ["false", "False", "0", "no", "OFF"])
def test_a_flag_is_false(text: str) -> None:
    assert flag(text) is False


@pytest.mark.parametrize("text", ["", "2", "enabled", "t"])
def test_a_flag_in_other_words_is_refused(text: str) -> None:
    with pytest.raises(ValueError, match="write true or false"):
        flag(text)


def test_items_are_comma_separated_and_blanks_dont_count() -> None:
    assert items(" a, b ,,c ,") == ["a", "b", "c"]
    assert items("") == []


def test_an_object_is_loaded_by_its_module_and_dotted_attribute() -> None:
    assert load_object("os.path:join") is os.path.join
    assert load_object("os:path.join") is os.path.join


@pytest.mark.parametrize(
    ("spec", "message"),
    [
        ("os.path", "write MODULE:ATTRIBUTE"),
        (":join", "write MODULE:ATTRIBUTE"),
        ("no_such_module_here:x", "can't load 'no_such_module_here:x'"),
        ("os:no_such_attribute", "can't load 'os:no_such_attribute'"),
    ],
)
def test_an_object_that_cant_be_loaded_says_why(spec: str, message: str) -> None:
    with pytest.raises(ValueError, match=message):
        load_object(spec)


# --- values -----------------------------------------------------------------------------------------------------------


def test_an_empty_value_is_unset() -> None:
    assert value({"X": ""}, "X") is None
    assert value({}, "X") is None
    assert value({"X": "a"}, "X") == "a"


@pytest.mark.parametrize("given", ['"https://idp"', "'https://idp'", '""'])
def test_a_value_in_quotes_is_refused_naming_its_variable(given: str) -> None:
    with pytest.raises(EnvError, match=r"^X: remove the quotes") as raised:
        value({"X": given}, "X")
    assert raised.value.name == "X"


def test_a_quote_inside_a_value_is_kept() -> None:
    assert value({"X": 'say "hi"'}, "X") == 'say "hi"'
    assert value({"X": "'a"}, "X") == "'a"


# --- secrets ----------------------------------------------------------------------------------------------------------


def test_a_secret_comes_from_its_variable_or_its_file_without_the_trailing_newlines(tmp_path: Path) -> None:
    assert secret({"S": "x"}, "S") == "x"
    unix, windows = tmp_path / "unix", tmp_path / "windows"
    unix.write_text("top secret\n\n", encoding="utf-8")
    windows.write_bytes(b"top secret\r\n")
    assert secret({"S_FILE": str(unix)}, "S") == "top secret"
    assert secret({"S_FILE": str(windows)}, "S") == "top secret"
    assert secret({}, "S") is None


def test_a_secret_in_its_variable_and_its_file_is_an_error(tmp_path: Path) -> None:
    (tmp_path / "s").write_text("y", encoding="utf-8")
    with pytest.raises(EnvError, match=r"^S: give S or S_FILE, not both$"):
        secret({"S": "x", "S_FILE": str(tmp_path / "s")}, "S")


def test_a_secret_file_that_cant_be_read_names_its_variable_and_never_the_content(tmp_path: Path) -> None:
    cases = {"missing": str(tmp_path / "missing"), "directory": str(tmp_path)}
    empty = tmp_path / "empty"
    empty.write_text("\n", encoding="utf-8")
    cases["empty"] = str(empty)
    for path in cases.values():
        with pytest.raises(EnvError, match=r"^S_FILE: ") as raised:
            secret({"S_FILE": path}, "S")
        assert raised.value.name == "S_FILE"


@pytest.mark.skipif(sys.platform == "win32" or os.geteuid() == 0, reason="root reads any file")
def test_an_unreadable_secret_file_names_its_variable_and_not_the_content(tmp_path: Path) -> None:
    locked = tmp_path / "locked"
    locked.write_text("hunter2", encoding="utf-8")
    locked.chmod(0)
    try:
        with pytest.raises(EnvError, match=r"^S_FILE: ") as raised:
            secret({"S_FILE": str(locked)}, "S")
        assert "hunter2" not in str(raised.value)
    finally:
        locked.chmod(0o600)


# --- the database URL -------------------------------------------------------------------------------------------------


def test_the_database_url_comes_from_its_variable_its_file_or_the_images_default(tmp_path: Path) -> None:
    default = {f"{URL}_DEFAULT": "sqlite:////data/open-scheduler.db"}
    assert database_url(default) == "sqlite:////data/open-scheduler.db"
    assert database_url({**default, URL: "sqlite:///a.db"}) == "sqlite:///a.db"
    given = tmp_path / "url"
    given.write_text("postgresql+psycopg://u:p@db/x\n", encoding="utf-8")
    assert database_url({**default, f"{URL}_FILE": str(given)}) == "postgresql+psycopg://u:p@db/x"
    assert database_url({}) is None
    assert database_url({URL: "", f"{URL}_DEFAULT": "sqlite:///d.db"}) == "sqlite:///d.db"  # empty is unset
    with pytest.raises(EnvError, match="not both"):
        database_url({URL: "sqlite:///a.db", f"{URL}_FILE": str(given)})

"""Django's settings come from environment variables (M6 part C plan, decision 3). Each test imports the settings in a
fresh process with the environment it names, since Django reads them once."""

import json
import os
import stat
import subprocess
import sys
from pathlib import Path

import pytest

EXAMPLE_DIR = Path(__file__).resolve().parents[1]
NAMES = (
    "DEBUG",
    "SECRET_KEY",
    "ALLOWED_HOSTS",
    "CSRF_TRUSTED_ORIGINS",
    "SESSION_COOKIE_SECURE",
    "SESSION_COOKIE_HTTPONLY",
    "SESSION_COOKIE_SAMESITE",
    "CSRF_COOKIE_SECURE",
    "DATABASES",
)


def settings_with(env: dict[str, str], key_file: Path) -> dict[str, object]:
    environment = {name: value for name, value in os.environ.items() if not name.startswith(("DJANGO_", "EXAMPLE_"))}
    environment |= {"DJANGO_SECRET_KEY_FILE": str(key_file), **env}
    code = (
        "import json; from scheduler_site import database_url, settings as s; "
        f"print(json.dumps({{**{{n: getattr(s, n) for n in {NAMES!r}}}, 'url': database_url()}}, default=str))"
    )
    done = subprocess.run(
        [sys.executable, "-c", code], env=environment, cwd=EXAMPLE_DIR, capture_output=True, text=True, check=False
    )
    assert done.returncode == 0, done.stderr
    return json.loads(done.stdout)


def test_without_debug_the_cookies_are_secure_http_only_and_lax(tmp_path: Path) -> None:
    found = settings_with({}, tmp_path / "key")
    assert found["DEBUG"] is False
    assert found["SESSION_COOKIE_SECURE"] is True
    assert found["CSRF_COOKIE_SECURE"] is True
    assert found["SESSION_COOKIE_HTTPONLY"] is True
    assert found["SESSION_COOKIE_SAMESITE"] == "Lax"


@pytest.mark.parametrize("value", ["1", "true", "True", "yes", "on"])
def test_debug_lets_the_cookies_go_over_plain_http(tmp_path: Path, value: str) -> None:
    found = settings_with({"DJANGO_DEBUG": value}, tmp_path / "key")
    assert found["DEBUG"] is True
    assert found["SESSION_COOKIE_SECURE"] is False
    assert found["CSRF_COOKIE_SECURE"] is False
    assert found["SESSION_COOKIE_SAMESITE"] == "Lax"


@pytest.mark.parametrize("value", ["", "0", "false", "no"])
def test_anything_else_is_not_debug(tmp_path: Path, value: str) -> None:
    assert settings_with({"DJANGO_DEBUG": value}, tmp_path / "key")["DEBUG"] is False


def test_hosts_and_trusted_origins_come_from_the_environment(tmp_path: Path) -> None:
    default = settings_with({}, tmp_path / "key")
    assert default["ALLOWED_HOSTS"] == ["localhost", "127.0.0.1", "[::1]"]
    assert default["CSRF_TRUSTED_ORIGINS"] == []
    found = settings_with(
        {
            "DJANGO_ALLOWED_HOSTS": "scheduler.example.com, .example.org",
            "DJANGO_CSRF_TRUSTED_ORIGINS": "https://scheduler.example.com,",
        },
        tmp_path / "key",
    )
    assert found["ALLOWED_HOSTS"] == ["scheduler.example.com", ".example.org"]
    assert found["CSRF_TRUSTED_ORIGINS"] == ["https://scheduler.example.com"]


def test_without_a_secret_key_one_is_made_once_readable_only_by_its_owner(tmp_path: Path) -> None:
    key_file = tmp_path / "key"
    first = settings_with({}, key_file)["SECRET_KEY"]
    assert isinstance(first, str)
    assert len(first) >= 50
    assert stat.S_IMODE(key_file.stat().st_mode) == 0o600
    assert settings_with({}, key_file)["SECRET_KEY"] == first
    assert [path.name for path in tmp_path.iterdir()] == ["key"]  # no temporary file left behind


def test_a_secret_key_from_the_environment_makes_no_file(tmp_path: Path) -> None:
    found = settings_with({"DJANGO_SECRET_KEY": "from-the-environment"}, tmp_path / "key")
    assert found["SECRET_KEY"] == "from-the-environment"
    assert not (tmp_path / "key").exists()


def test_one_sqlite_file_holds_django_s_tables_and_open_scheduler_s(tmp_path: Path) -> None:
    default = settings_with({}, tmp_path / "key")
    assert default["DATABASES"] == {
        "default": {"ENGINE": "django.db.backends.sqlite3", "NAME": str(EXAMPLE_DIR / "db.sqlite3")}
    }
    assert default["url"] == f"sqlite:///{EXAMPLE_DIR / 'db.sqlite3'}"
    found = settings_with({"EXAMPLE_DB": str(tmp_path / "site.db")}, tmp_path / "key")
    database = {"ENGINE": "django.db.backends.sqlite3", "NAME": str(tmp_path / "site.db")}
    assert found["DATABASES"] == {"default": database}
    assert found["url"] == f"sqlite:///{tmp_path / 'site.db'}"

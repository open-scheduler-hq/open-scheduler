"""The app's settings (M7 spec §4.2; part C plan, decision 3): the engine's, read by the library with the host's own
hooks, and the app's own. Every problem names its variable, all of them at once, and reading creates nothing."""

from datetime import timedelta
from pathlib import Path

import pytest

from open_scheduler.server import SettingsError
from open_scheduler_app.settings import Limit, describe, read_app_settings

P = "OPEN_SCHEDULER_"


def env(tmp_path: Path, **values: str) -> dict[str, str]:
    """An environment with the data directory in `tmp_path`, plus `values` (names without the prefix)."""
    return {P + "DATA_DIR": str(tmp_path / "data"), **{P + name: value for name, value in values.items()}}


def problems(environ: dict[str, str]) -> list[str]:
    with pytest.raises(SettingsError) as raised:
        read_app_settings(environ)
    return raised.value.problems


def test_defaults_on_localhost(tmp_path: Path) -> None:
    settings, warnings = read_app_settings(env(tmp_path))
    assert warnings == []
    assert settings.data_dir == (tmp_path / "data").resolve()
    assert settings.engine.database_url == f"sqlite:///{(tmp_path / 'data').resolve()}/open-scheduler.db"
    assert settings.public_url == "http://localhost:8080"
    assert settings.origins == ("http://localhost:8080", "http://127.0.0.1:8080", "http://[::1]:8080")
    assert settings.https is False
    assert settings.engine.public_url is None  # no PublicUrl middleware: requests keep the address they came to
    assert (settings.session_idle, settings.session_max) == (timedelta(days=14), timedelta(days=30))
    assert settings.throttle.account_address == Limit(5, timedelta(minutes=15))
    assert settings.secret_key is None and settings.setup_code is None


def test_a_host_on_localhost_takes_the_local_default(tmp_path: Path) -> None:
    for host in ("localhost", "::1", "127.0.0.1"):
        settings, _ = read_app_settings(env(tmp_path, HOST=host, PORT="9000"))
        assert settings.public_url == "http://localhost:9000"


def test_secret_keys_and_their_old_one(tmp_path: Path) -> None:
    settings, _ = read_app_settings(env(tmp_path, SECRET_KEY="n" * 32, SECRET_KEY_OLD="o" * 32))
    assert (settings.secret_key, settings.secret_key_old) == ("n" * 32, "o" * 32)
    found = problems(env(tmp_path, SECRET_KEY="n" * 32, SECRET_KEY_OLD="n" * 32))
    assert any(problem.startswith(f"{P}SECRET_KEY_OLD") for problem in found)


@pytest.mark.parametrize("code", ["ABCD-EFGH-JKMN-PQR!", "ABCD-EFGH-JKMN-PQRU"])
def test_a_setup_code_outside_the_alphabet_is_refused(tmp_path: Path, code: str) -> None:
    assert any(problem.startswith(f"{P}SETUP_CODE") for problem in problems(env(tmp_path, SETUP_CODE=code)))


def test_a_setup_code_reads_o_as_zero_and_i_or_l_as_one(tmp_path: Path) -> None:
    settings, _ = read_app_settings(env(tmp_path, SETUP_CODE="oooo-iiii-llll-abcd"))
    assert settings.setup_code == "000011111111ABCD"


def test_sessions_and_throttle_limits_are_read(tmp_path: Path) -> None:
    settings, _ = read_app_settings(
        env(tmp_path, SESSION_IDLE="12h", SESSION_MAX="7d", THROTTLE_ACCOUNT_ADDRESS="10/1h", THROTTLE_EMAILS="1/30m")
    )
    assert (settings.session_idle, settings.session_max) == (timedelta(hours=12), timedelta(days=7))
    assert settings.throttle.account_address == Limit(10, timedelta(hours=1))
    assert settings.throttle.emails == Limit(1, timedelta(minutes=30))
    assert settings.throttle.account == Limit(50, timedelta(hours=1))


def test_reading_creates_nothing(tmp_path: Path) -> None:
    read_app_settings(env(tmp_path))
    assert list(tmp_path.iterdir()) == []


def test_a_relative_data_directory_is_made_absolute(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.chdir(tmp_path)
    settings, _ = read_app_settings({P + "DATA_DIR": "here"})
    assert settings.data_dir == (tmp_path / "here").resolve()


def test_a_public_url_over_https(tmp_path: Path) -> None:
    settings, warnings = read_app_settings(env(tmp_path, HOST="0.0.0.0", PUBLIC_URL="https://scheduler.example.test"))
    assert (settings.public_url, settings.https, settings.origins) == (
        "https://scheduler.example.test",
        True,
        ("https://scheduler.example.test",),
    )
    assert settings.engine.public_url == "https://scheduler.example.test"
    assert warnings == []


def test_an_http_public_url_on_another_host_warns(tmp_path: Path) -> None:
    _, warnings = read_app_settings(env(tmp_path, HOST="0.0.0.0", PUBLIC_URL="http://scheduler.example.test"))
    assert any("Secure" in warning and f"{P}PUBLIC_URL" in warning for warning in warnings)


def test_the_given_database_and_an_existing_default_are_kept(tmp_path: Path) -> None:
    given, _ = read_app_settings(env(tmp_path, DATABASE_URL=f"sqlite:///{tmp_path}/given.db"))
    assert given.engine.database_url == f"sqlite:///{tmp_path}/given.db"
    image, _ = read_app_settings(env(tmp_path, DATABASE_URL_DEFAULT=f"sqlite:///{tmp_path}/image.db"))
    assert image.engine.database_url == f"sqlite:///{tmp_path}/image.db"


@pytest.mark.parametrize(
    "name",
    ["JWT_ISSUER", "TENANT", "ROLE_MAP", "KNOWN_USERS", "ROOT_PATH", "SERVE_OPENAPI", "CORS_HEADERS"],
)
def test_the_engines_identity_and_path_settings_are_refused(tmp_path: Path, name: str) -> None:
    found = problems(env(tmp_path, **{name: "/x" if name == "ROOT_PATH" else "1"}))
    assert any(P + name in problem for problem in found), found


def test_a_public_url_with_a_path_and_a_public_host_without_one_are_refused(tmp_path: Path) -> None:
    assert any(
        f"{P}PUBLIC_URL" in problem
        for problem in problems(env(tmp_path, PUBLIC_URL="https://x.example.test/app", HOST="0.0.0.0"))
    )
    assert any(f"{P}PUBLIC_URL" in problem for problem in problems(env(tmp_path, HOST="0.0.0.0")))


def test_every_problem_at_once(tmp_path: Path) -> None:
    found = problems(
        env(
            tmp_path,
            SECRET_KEY="x" * 31,
            SESSION_IDLE="30d",
            SESSION_MAX="14d",
            THROTTLE_ACCOUNT="0/1h",
            THROTTLE_ADDRESS="5",
            THROTTLE_EMAILS="5/0s",
            SETUP_CODE="ABCD-EFGH",
            PORT="nope",
        )
    )
    for name in ("SECRET_KEY", "SESSION_MAX", "THROTTLE_ACCOUNT", "THROTTLE_ADDRESS", "THROTTLE_EMAILS", "SETUP_CODE"):
        assert any(problem.startswith(P + name) for problem in found), (name, found)
    assert any(f"{P}PORT" in problem for problem in found)


def test_secrets_come_from_files(tmp_path: Path) -> None:
    key = tmp_path / "key"
    key.write_text("k" * 40 + "\n")
    settings, _ = read_app_settings(env(tmp_path, SECRET_KEY_FILE=str(key), SETUP_CODE="abcd efgh jkmn pqrs"))
    assert settings.secret_key == "k" * 40
    assert settings.setup_code == "ABCDEFGHJKMNPQRS"
    both = problems(env(tmp_path, SECRET_KEY="k" * 40, SECRET_KEY_FILE=str(key)))
    assert any("not both" in problem for problem in both)


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        ("OPEN_SCHEDULER_SESION_IDLE", "did you mean OPEN_SCHEDULER_SESSION_IDLE"),
        ("OPEN_SCHEDULER_SMTP_HOTS", "OPEN_SCHEDULER_SMTP_HOTS isn't a setting"),
        ("OPEN_SCHEDULER_THROTTLE_EVERYTHING", "OPEN_SCHEDULER_THROTTLE_EVERYTHING isn't a setting"),
    ],
)
def test_near_misses_and_unknown_names_in_the_apps_families_stop_it(tmp_path: Path, name: str, expected: str) -> None:
    environ = env(tmp_path)
    environ[name] = "1"
    assert any(expected in problem for problem in problems(environ))


def test_email_and_oidc_names_warn_until_they_are_used_and_other_names_warn_as_the_engines_do(
    tmp_path: Path,
) -> None:
    environ = env(tmp_path, SMTP_HOST="mail.example.test", OIDC_PROVIDERS="[]")
    environ[P + "SOMEPLUGIN_THING"] = "1"
    _, warnings = read_app_settings(environ)
    for name in ("SMTP_HOST", "OIDC_PROVIDERS"):
        assert any(P + name in warning and "isn't used yet" in warning for warning in warnings), warnings
    assert any(f"{P}SOMEPLUGIN_THING" in warning for warning in warnings)
    assert not any("DATA_DIR" in warning for warning in warnings)


def test_no_secret_is_shown(tmp_path: Path) -> None:
    settings, _ = read_app_settings(
        env(
            tmp_path,
            SECRET_KEY="the-secret-key-" + "k" * 20,
            SETUP_CODE="ABCD-EFGH-JKMN-PQRS",
            DATABASE_URL="postgresql+psycopg://os:dbpassword@db/os",
        )
    )
    shown = repr(settings) + "\n".join(f"{name}: {value}" for name, value in describe(settings))
    for secret in ("the-secret-key-", "ABCDEFGHJKMNPQRS", "ABCD-EFGH", "dbpassword"):
        assert secret not in shown
    assert str(settings.data_dir) in shown


def test_the_sign_up_limit_is_read(tmp_path: Path) -> None:
    settings, _ = read_app_settings(env(tmp_path))
    assert settings.throttle.sign_ups == Limit(20, timedelta(hours=1))
    settings, _ = read_app_settings(env(tmp_path, THROTTLE_SIGN_UPS="5/10m"))
    assert settings.throttle.sign_ups == Limit(5, timedelta(minutes=10))

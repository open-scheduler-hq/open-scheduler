"""The app's settings (M7 spec §4.2): the engine's, read by the library with the host's own
hooks, and the app's own. Every problem names its variable, all of them at once, and reading creates nothing."""

import json
from datetime import timedelta
from pathlib import Path
from typing import Any

import pytest

from open_scheduler.server import SettingsError
from open_scheduler_app.mail.config import SmtpConfig
from open_scheduler_app.settings import AppSettings, Limit, describe, read_app_settings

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


def test_email_and_oidc_names_are_read_and_other_names_warn_as_the_engines_do(tmp_path: Path) -> None:
    environ = env(tmp_path, SMTP_HOST="mail.example.test", SMTP_FROM="s@example.test", OIDC_PROVIDERS="[]")
    environ[P + "SOMEPLUGIN_THING"] = "1"
    _, warnings = read_app_settings(environ)
    assert not any("isn't used yet" in warning for warning in warnings), warnings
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


# --- SMTP -------------------------------------------------------------------------------------------------------------

MAIL = {"SMTP_HOST": "mail.example.test", "SMTP_FROM": "Scheduler <scheduler@example.test>"}


def smtp(settings: AppSettings) -> SmtpConfig:
    assert settings.smtp is not None
    return settings.smtp


def test_no_smtp_without_its_host(tmp_path: Path) -> None:
    settings, _ = read_app_settings(env(tmp_path))
    assert settings.smtp is None


def test_smtp_from_the_environment(tmp_path: Path) -> None:
    settings, warnings = read_app_settings(env(tmp_path, **MAIL))
    assert warnings == []
    assert smtp(settings) == SmtpConfig(
        host="mail.example.test",
        port=587,
        security="starttls",
        username=None,
        password=None,
        sender="Scheduler <scheduler@example.test>",
        source="environment",
    )


@pytest.mark.parametrize(("security", "port"), [("starttls", 587), ("tls", 465), ("none", 25)])
def test_the_smtp_port_follows_the_security_unless_given(tmp_path: Path, security: str, port: int) -> None:
    settings, _ = read_app_settings(env(tmp_path, **MAIL, SMTP_SECURITY=security))
    assert (smtp(settings).security, smtp(settings).port) == (security, port)
    settings, _ = read_app_settings(env(tmp_path, **MAIL, SMTP_SECURITY=security, SMTP_PORT="2525"))
    assert smtp(settings).port == 2525


def test_the_smtp_password_comes_from_a_file(tmp_path: Path) -> None:
    secret = tmp_path / "smtp-password"
    secret.write_text("file-password\n")
    settings, _ = read_app_settings(env(tmp_path, **MAIL, SMTP_USERNAME="u", SMTP_PASSWORD_FILE=str(secret)))
    assert (smtp(settings).username, smtp(settings).password) == ("u", "file-password")


@pytest.mark.parametrize("host", ["localhost", "127.0.0.1", "::1"])
def test_a_username_without_security_is_allowed_on_a_loopback_host(tmp_path: Path, host: str) -> None:
    given = {**MAIL, "SMTP_HOST": host, "SMTP_SECURITY": "none", "SMTP_USERNAME": "u", "SMTP_PASSWORD": "p"}
    settings, _ = read_app_settings(env(tmp_path, **given))
    assert smtp(settings).username == "u"


@pytest.mark.parametrize(
    ("given", "name"),
    [
        ({**MAIL, "SMTP_PORT": "0"}, "SMTP_PORT"),
        ({**MAIL, "SMTP_PORT": "65536"}, "SMTP_PORT"),
        ({**MAIL, "SMTP_PORT": "25a"}, "SMTP_PORT"),
        ({**MAIL, "SMTP_SECURITY": "ssl"}, "SMTP_SECURITY"),
        ({"SMTP_HOST": "mail.example.test"}, "SMTP_FROM"),
        ({**MAIL, "SMTP_FROM": "a\nb@example.test"}, "SMTP_FROM"),
        ({**MAIL, "SMTP_FROM": "not an address"}, "SMTP_FROM"),
        ({**MAIL, "SMTP_HOST": "mail example"}, "SMTP_HOST"),
        ({**MAIL, "SMTP_HOST": "smtp://mail.example.test"}, "SMTP_HOST"),
        ({"SMTP_USERNAME": "u"}, "SMTP_USERNAME"),
        ({"SMTP_FROM": "s@example.test"}, "SMTP_FROM"),
        ({**MAIL, "SMTP_PASSWORD": "p"}, "SMTP_PASSWORD"),  # a password without a username
        ({**MAIL, "SMTP_SECURITY": "none", "SMTP_USERNAME": "u", "SMTP_PASSWORD": "p"}, "SMTP_USERNAME"),
    ],
)
def test_a_wrong_smtp_setting_stops_the_start_naming_it(tmp_path: Path, given: dict[str, str], name: str) -> None:
    found = problems(env(tmp_path, **given))
    assert any(problem.startswith(P + name) for problem in found), found


def test_no_smtp_problem_shows_the_password(tmp_path: Path) -> None:
    found = problems(env(tmp_path, SMTP_USERNAME="u", SMTP_PASSWORD="smtp-password-xyz"))
    assert found and not any("smtp-password-xyz" in problem for problem in found)


# --- OIDC providers ---------------------------------------------------------------------------------------------------

CORP: dict[str, Any] = {
    "slug": "corp",
    "name": "Corp",
    "issuer": "https://idp.example.test",
    "client_id": "scheduler",
    "client_secret": "corp-client-secret",
}
LAB: dict[str, Any] = {"slug": "lab", "name": "Lab", "issuer": "http://localhost:9000/realms/lab", "client_id": "lab"}


def test_oidc_providers_from_the_environment(tmp_path: Path) -> None:
    settings, warnings = read_app_settings(env(tmp_path, OIDC_PROVIDERS=json.dumps([CORP, LAB])))
    assert warnings == []
    corp, lab = settings.oidc_providers
    assert (corp.id, corp.slug, corp.name, corp.issuer, corp.client_id) == (
        "env:corp", "corp", "Corp", "https://idp.example.test", "scheduler"
    )  # fmt: skip
    assert (corp.client_secret, corp.source, corp.shadowed) == ("corp-client-secret", "environment", False)
    assert corp.scopes == ("openid", "email", "profile") and corp.enabled
    assert (lab.slug, lab.client_secret) == ("lab", None)


def test_oidc_providers_from_a_file(tmp_path: Path) -> None:
    path = tmp_path / "providers.json"
    path.write_text(json.dumps([CORP]))
    settings, _ = read_app_settings(env(tmp_path, OIDC_PROVIDERS_FILE=str(path)))
    assert [provider.slug for provider in settings.oidc_providers] == ["corp"]


def test_no_oidc_providers_by_default(tmp_path: Path) -> None:
    settings, _ = read_app_settings(env(tmp_path))
    assert settings.oidc_providers == ()


@pytest.mark.parametrize(
    ("given", "expected"),
    [
        ("not json", "JSON"),
        (json.dumps(CORP), "array"),
        (json.dumps([CORP, {**LAB, "slug": "corp"}]), "corp"),
        (json.dumps([{**CORP, "slug": "Corp"}]), "slug"),
        (json.dumps([{**CORP, "issuer": "http://idp.example.test"}]), "issuer"),
        (json.dumps([{**CORP, "issuer": "https://idp.example.test/?tenant=a"}]), "issuer"),
        (json.dumps([{**CORP, "unknown": 1}]), "unknown"),
        (json.dumps(["corp"]), "[0]"),
    ],
)
def test_a_wrong_provider_stops_the_start(tmp_path: Path, given: str, expected: str) -> None:
    found = problems(env(tmp_path, OIDC_PROVIDERS=given))
    assert any(problem.startswith(P + "OIDC_PROVIDERS") and expected in problem for problem in found), found


def test_no_provider_problem_shows_its_client_secret(tmp_path: Path) -> None:
    for wrong in ({**CORP, "client_secret": ["corp-client-secret"]}, {**CORP, "slug": "Corp"}, {**CORP, "x": 1}):
        found = problems(env(tmp_path, OIDC_PROVIDERS=json.dumps([wrong])))
        assert found and not any("corp-client-secret" in problem for problem in found), found


def test_check_shows_smtp_and_providers_and_no_secret(tmp_path: Path) -> None:
    settings, _ = read_app_settings(
        env(
            tmp_path,
            **MAIL,
            SMTP_USERNAME="mailer",
            SMTP_PASSWORD="smtp-password-xyz",
            OIDC_PROVIDERS=json.dumps([CORP, LAB]),
        )
    )
    lines = dict(describe(settings))
    assert lines[P + "OIDC_PROVIDERS"] == "corp (https://idp.example.test), lab (http://localhost:9000/realms/lab)"
    assert (lines[P + "SMTP_HOST"], lines[P + "SMTP_PORT"], lines[P + "SMTP_SECURITY"]) == (
        "mail.example.test", "587", "starttls"
    )  # fmt: skip
    assert (lines[P + "SMTP_USERNAME"], lines[P + "SMTP_PASSWORD"]) == ("mailer", "(set)")
    assert lines[P + "SMTP_FROM"] == "Scheduler <scheduler@example.test>"
    shown = repr(settings) + repr(settings.smtp) + repr(settings.oidc_providers) + "\n".join(lines.values())
    assert "smtp-password-xyz" not in shown and "corp-client-secret" not in shown


def test_check_says_when_there_is_no_smtp_and_no_provider(tmp_path: Path) -> None:
    lines = dict(describe(read_app_settings(env(tmp_path))[0]))
    assert lines[P + "SMTP_HOST"] == "(none: emails are logged; an instance admin can set SMTP in the app)"
    assert lines[P + "OIDC_PROVIDERS"] == "(none)"


def test_the_oidc_start_limit_is_read(tmp_path: Path) -> None:
    settings, _ = read_app_settings(env(tmp_path))
    assert settings.throttle.oidc_start == Limit(300, timedelta(minutes=10))
    settings, _ = read_app_settings(env(tmp_path, THROTTLE_OIDC="30/5m"))
    assert settings.throttle.oidc_start == Limit(30, timedelta(minutes=5))


def test_the_second_factors_day_limit_is_read(tmp_path: Path) -> None:
    settings, _ = read_app_settings(env(tmp_path))
    assert settings.throttle.second_factor_day == Limit(20, timedelta(days=1))
    settings, _ = read_app_settings(env(tmp_path, THROTTLE_SECOND_FACTOR="10/12h"))
    assert settings.throttle.second_factor_day == Limit(10, timedelta(hours=12))


# --- files (M8 part E) ------------------------------------------------------------------------------------------------


def test_pictures_are_kept_in_the_data_directory_by_default(tmp_path: Path) -> None:
    settings = read_app_settings({"OPEN_SCHEDULER_DATA_DIR": str(tmp_path / "data")})[0]
    files = settings.engine.files
    assert (files.kind, files.directory) == ("local", str(tmp_path / "data" / "files"))
    assert not (tmp_path / "data").exists()  # reading creates nothing


def test_pictures_can_go_to_s3_or_nowhere(tmp_path: Path) -> None:
    environ = {
        "OPEN_SCHEDULER_DATA_DIR": str(tmp_path),
        "OPEN_SCHEDULER_FILES": "s3",
        "OPEN_SCHEDULER_S3_BUCKET": "pictures",
        "OPEN_SCHEDULER_S3_ENDPOINT_URL": "https://s3.example.test",
        "OPEN_SCHEDULER_S3_ACCESS_KEY_ID": "id",
        "OPEN_SCHEDULER_S3_SECRET_ACCESS_KEY": "secret",
    }
    files = read_app_settings(environ)[0].engine.files
    assert (files.kind, files.bucket, files.endpoint_url) == ("s3", "pictures", "https://s3.example.test")
    off = read_app_settings({"OPEN_SCHEDULER_DATA_DIR": str(tmp_path), "OPEN_SCHEDULER_FILES": "off"})[0]
    assert off.engine.files.kind == "off"


def test_s3_without_a_bucket_is_refused(tmp_path: Path) -> None:
    with pytest.raises(SettingsError) as error:
        read_app_settings({"OPEN_SCHEDULER_DATA_DIR": str(tmp_path), "OPEN_SCHEDULER_FILES": "s3"})
    assert any("OPEN_SCHEDULER_S3_BUCKET" in problem for problem in error.value.problems)

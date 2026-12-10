"""The engine's settings (M6 spec §3.2; part B plan, Task 2 and decisions 1, 6, 11–17): every setting from the
environment, every problem at once naming its variable, names that are almost right, Kubernetes' service links,
values from files, and `--check`'s view without a secret."""

from datetime import timedelta
from pathlib import Path

import pytest

from open_scheduler.env import Retention, Timeout
from open_scheduler.identity import JwtSettings
from open_scheduler.server.settings import EngineSettings, SettingsError, describe, read_settings

from .conftest import AUDIENCE, ISSUER, Keys, pem

P = "OPEN_SCHEDULER_"


def token_settings(found: EngineSettings) -> JwtSettings:
    """The token hooks' settings, which every read here has (`own_hooks` leaves them out)."""
    assert found.jwt is not None
    return found.jwt


def settings(environ: dict[str, str], **given: str) -> EngineSettings:
    found = read_settings({**environ, **{P + name: text for name, text in given.items()}})
    assert found.warnings == []
    return found.settings


def problems(environ: dict[str, str], **given: str) -> list[str]:
    with pytest.raises(SettingsError) as raised:
        read_settings({**environ, **{P + name: text for name, text in given.items()}})
    assert str(raised.value) == "\n".join(raised.value.problems)
    return raised.value.problems


# --- the defaults -----------------------------------------------------------------------------------------------------


def test_the_least_environment_gives_the_specs_defaults(minimal: dict[str, str], tmp_path: Path) -> None:
    found = settings(minimal)
    assert found.database_url == f"sqlite:///{tmp_path / 'engine.db'}"
    assert (found.host, found.port, found.public_url, found.root_path) == ("127.0.0.1", 8080, None, "")
    assert found.forwarded_allow_ips == ("127.0.0.1",)
    assert (found.migrate, found.run_jobs, found.serve_openapi, found.access_log) == (True, True, True, False)
    assert (found.cors_origins, found.cors_headers, found.max_body_bytes) == ((), (), 1048576)
    assert (found.log_level, found.plugins, found.disabled_plugins) == ("info", (), ())
    assert found.event_retention == Retention("30d", timedelta(days=30))
    assert found.webhook_timeout == Timeout("15s", timedelta(seconds=15))
    assert found.webhooks_allow_private_networks is False
    assert found.stream_max_age == timedelta(minutes=15)
    assert (found.schedules, found.locale) == (True, "en")
    assert (found.role_map, found.known_users, found.known_user_max_age) == (None, True, timedelta(days=90))
    jwt = token_settings(found)
    assert (jwt.issuer, jwt.audience, jwt.key_source, jwt.leeway) == (ISSUER, (AUDIENCE,), "pem", timedelta(seconds=30))
    assert (jwt.user_claim, jwt.name_claims, jwt.groups_claim) == ("sub", ("name", "preferred_username"), "groups")
    assert (jwt.fixed_tenant, jwt.custom_keys) == ("default", False)


def test_every_setting_is_read(minimal: dict[str, str], tmp_path: Path) -> None:
    found = settings(
        minimal,
        HOST="0.0.0.0",
        PORT="9000",
        PUBLIC_URL="https://scheduler.example.com/api/",
        FORWARDED_ALLOW_IPS="10.0.0.1, 10.1.0.0/16",
        MIGRATE="false",
        RUN_JOBS="no",
        SCHEDULES="off",
        LOCALE="de-AT",
        CORS_ORIGINS="https://app.example.com,http://localhost:5173",
        CORS_HEADERS="X-Tickets-Token",
        MAX_BODY_BYTES="2048",
        SERVE_OPENAPI="off",
        LOG_LEVEL="WARNING",
        ACCESS_LOG="true",
        PLUGINS="my_host.plugins:plugin",
        DISABLED_PLUGINS="csv",
        EVENT_RETENTION="7d",
        NOTICE_RETENTION="30d",
        WEBHOOK_TIMEOUT="2.5",
        WEBHOOKS_ALLOW_PRIVATE_NETWORKS="true",
        STREAM_MAX_AGE="5m",
        JWT_ANY_AUDIENCE="false",
        JWT_LEEWAY="0s",
        JWT_USER_CLAIM="oid",
        JWT_NAME_CLAIMS="name",
        JWT_GROUPS_CLAIM="realm_access.roles",
        JWT_TENANT_CLAIM="org",
        JWT_REQUIRED_CLAIMS='{"azp": "scheduler"}',
        ROLE_MAP='{"scheduler-admins": "owner", "staff": ["booking.view"]}',
        KNOWN_USERS="false",
        KNOWN_USER_MAX_AGE="0",
    )
    assert (found.host, found.port) == ("0.0.0.0", 9000)
    assert (found.public_url, found.root_path) == ("https://scheduler.example.com/api", "/api")
    assert found.forwarded_allow_ips == ("10.0.0.1", "10.1.0.0/16")
    assert (found.migrate, found.run_jobs, found.serve_openapi, found.access_log) == (False, False, False, True)
    assert (found.schedules, found.locale) == (False, "de-AT")
    assert found.cors_origins == ("https://app.example.com", "http://localhost:5173")
    assert (found.cors_headers, found.max_body_bytes, found.log_level) == (("X-Tickets-Token",), 2048, "warning")
    assert (found.plugins, found.disabled_plugins) == (("my_host.plugins:plugin",), ("csv",))
    assert found.event_retention.delta == timedelta(days=7)
    assert (found.notice_retention.text, found.notice_retention.delta) == ("30d", timedelta(days=30))
    assert found.webhook_timeout.delta == timedelta(seconds=2.5)
    assert (found.webhooks_allow_private_networks, found.stream_max_age) == (True, timedelta(minutes=5))
    jwt = token_settings(found)
    assert (jwt.leeway, jwt.user_claim, jwt.name_claims) == (timedelta(0), "oid", ("name",))
    assert (jwt.groups_claim, jwt.tenant_claim, dict(jwt.required_claims)) == (
        "realm_access.roles",
        "org",
        {"azp": "scheduler"},
    )
    assert found.role_map == {"scheduler-admins": "owner", "staff": ["booking.view"]}
    assert (found.known_users, found.known_user_max_age) == (False, None)


# --- every problem at once --------------------------------------------------------------------------------------------


def test_every_problem_is_listed_at_once_naming_its_variable(minimal: dict[str, str]) -> None:
    environ = {k: v for k, v in minimal.items() if k != P + "JWT_ISSUER"}
    found = problems(
        environ,
        PORT="8080x",
        STREAM_MAX_AGE="1d",
        LOG_LEVEL="verbose",
        ROLE_MAP="[1, 2]",
        JWT_REQUIRED_CLAIMS='"azp"',
        MAX_BODY_BYTES="100",
        JWT_LEEWAY="6m",
        KNOWN_USER_MAX_AGE="1h",
        JWT_SECRET="s" * 32,
    )
    expected_starts = [
        "OPEN_SCHEDULER_PORT:",
        "OPEN_SCHEDULER_STREAM_MAX_AGE:",
        "OPEN_SCHEDULER_LOG_LEVEL:",
        "OPEN_SCHEDULER_ROLE_MAP:",
        "OPEN_SCHEDULER_JWT_REQUIRED_CLAIMS:",
        "OPEN_SCHEDULER_MAX_BODY_BYTES:",
        "OPEN_SCHEDULER_KNOWN_USER_MAX_AGE:",
    ]
    for start in expected_starts:
        assert any(problem.startswith(start) for problem in found), (start, found)
    text = "\n".join(found)
    assert "OPEN_SCHEDULER_JWT_ISSUER is required" in text
    assert "OPEN_SCHEDULER_JWT_LEEWAY must be between 0 and 5 minutes" in text
    assert "give one key source, not OPEN_SCHEDULER_JWT_PUBLIC_KEYS and OPEN_SCHEDULER_JWT_SECRET" in text
    assert "jwks_url" not in text and "public_keys" not in text and "=True" not in text


@pytest.mark.parametrize("port", ["0", "70000", "8080x", "-1", ""])
def test_a_port_outside_1_to_65535_is_a_problem(minimal: dict[str, str], port: str) -> None:
    if port == "":
        assert settings(minimal, PORT=port).port == 8080  # empty is unset
    else:
        assert problems(minimal, PORT=port)[0].startswith("OPEN_SCHEDULER_PORT: ")


def test_no_audience_needs_any_audience_named_as_a_variable(minimal: dict[str, str]) -> None:
    environ = {k: v for k, v in minimal.items() if k != P + "JWT_AUDIENCE"}
    assert problems(environ) == [
        "OPEN_SCHEDULER_JWT_AUDIENCE is required (or OPEN_SCHEDULER_JWT_ANY_AUDIENCE=true with "
        "OPEN_SCHEDULER_JWT_REQUIRED_CLAIMS)"
    ]


def test_without_a_database_url_the_engine_says_which_variables_give_one(minimal: dict[str, str]) -> None:
    environ = {k: v for k, v in minimal.items() if k != P + "DATABASE_URL"}
    assert problems(environ) == [
        "OPEN_SCHEDULER_DATABASE_URL is required (or OPEN_SCHEDULER_DATABASE_URL_FILE naming a file that holds it)"
    ]
    image = {**environ, P + "DATABASE_URL_DEFAULT": "sqlite:////data/open-scheduler.db"}
    assert settings(image).database_url == "sqlite:////data/open-scheduler.db"


def test_a_database_url_that_isnt_one_is_a_problem_without_quoting_it(minimal: dict[str, str]) -> None:
    found = problems(minimal, DATABASE_URL="hunter2 is not a url")
    assert found == ["OPEN_SCHEDULER_DATABASE_URL: this isn't a database URL (dialect+driver://user:password@host/db)"]


# --- names ------------------------------------------------------------------------------------------------------------


def test_a_misspelt_name_is_a_problem_naming_the_likely_one(minimal: dict[str, str]) -> None:
    assert problems(minimal, JWT_AUDIENCES="x") == [
        "OPEN_SCHEDULER_JWT_AUDIENCES isn't a setting: did you mean OPEN_SCHEDULER_JWT_AUDIENCE?"
    ]
    assert problems(minimal, PUBLC_URL="https://x") == [
        "OPEN_SCHEDULER_PUBLC_URL isn't a setting: did you mean OPEN_SCHEDULER_PUBLIC_URL?"
    ]
    assert problems(minimal, JWT_ANYTHING="x") == [
        "OPEN_SCHEDULER_JWT_ANYTHING isn't a setting of the identity adapter"
    ]


def test_a_name_far_from_the_engines_is_a_warning_since_plugins_read_their_own(minimal: dict[str, str]) -> None:
    found = read_settings({**minimal, P + "TICKETS_URL": "https://tickets", "OTHER": "x", "PATH": "/bin"})
    assert found.warnings == [
        "OPEN_SCHEDULER_TICKETS_URL isn't one of the engine's settings: a plugin's own is fine, else check its name"
    ]


def test_an_installed_plugins_own_names_are_left_to_it(
    minimal: dict[str, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    """A plugin checks the names under its own prefix (OPEN_SCHEDULER_AI_* for `ai`): the engine says nothing of them,
    even one close to an engine setting, and still warns of a name under no installed plugin's prefix."""
    from open_scheduler.server import settings

    monkeypatch.setattr(settings, "_installed_plugins", lambda: ("tickets", "open-vault"))
    found = read_settings(
        {**minimal, P + "TICKETS_URL": "https://tickets", P + "OPEN_VAULT_TOKEN": "x", P + "TICKETS_MODE": "y"}
    )
    assert found.warnings == []
    assert read_settings({**minimal, P + "TICKET_URL": "https://tickets"}).warnings != []


def test_kubernetes_service_links_are_skipped(minimal: dict[str, str]) -> None:
    links = {
        "SERVICE_HOST": "10.0.0.1",
        "SERVICE_PORT": "8080",
        "SERVICE_PORT_HTTP": "8080",
        "PORT_8080_TCP": "tcp://10.0.0.1:8080",
        "PORT_8080_TCP_ADDR": "10.0.0.1",
        "PORT_8080_TCP_PROTO": "tcp",
        "PORT_8080_TCP_PORT": "8080",
        "JWT_SERVICE_HOST": "10.0.0.2",
        "JWT_PORT": "tcp://10.0.0.2:8080",
        "JWT_PORT_8080_TCP_ADDR": "10.0.0.2",
    }
    assert settings(minimal, **links).port == 8080


def test_a_port_from_a_kubernetes_service_link_names_the_way_out(minimal: dict[str, str]) -> None:
    [problem] = problems(minimal, PORT="tcp://10.0.0.1:8080")
    assert problem.startswith("OPEN_SCHEDULER_PORT: tcp://10.0.0.1:8080 comes from Kubernetes")
    assert "enableServiceLinks: false" in problem


# --- values -----------------------------------------------------------------------------------------------------------


def test_an_empty_value_is_unset_and_a_quoted_one_a_problem(minimal: dict[str, str]) -> None:
    assert settings(minimal, PUBLIC_URL="", CORS_ORIGINS="").public_url is None
    assert problems(minimal, JWT_ISSUER=f'"{ISSUER}"') == [
        "OPEN_SCHEDULER_JWT_ISSUER: remove the quotes around the value: the environment keeps them as part of it"
    ]


def test_secrets_and_keys_may_come_from_files(minimal: dict[str, str], keys: Keys, tmp_path: Path) -> None:
    both = tmp_path / "keys.pem"
    both.write_text(pem(keys.rsa) + pem(keys.p256), encoding="utf-8")
    environ = {k: v for k, v in minimal.items() if k != P + "JWT_PUBLIC_KEYS"}
    found = settings(environ, JWT_PUBLIC_KEYS_FILE=str(both))
    assert token_settings(found).public_keys == ((pem(keys.rsa) + pem(keys.p256)).rstrip("\n"),)
    secret = tmp_path / "secret"
    secret.write_text("s" * 32 + "\n", encoding="utf-8")
    assert token_settings(settings(environ, JWT_SECRET_FILE=str(secret))).secret == "s" * 32
    [problem] = problems(environ, JWT_SECRET_FILE=str(tmp_path / "missing"))
    assert problem.startswith("OPEN_SCHEDULER_JWT_SECRET_FILE: there is no file")


# --- a key ring of the host's own (decision 1) ------------------------------------------------------------------------


def test_own_keys_need_algorithms_and_no_key_variable(minimal: dict[str, str]) -> None:
    environ = {k: v for k, v in minimal.items() if k != P + "JWT_PUBLIC_KEYS"}
    found = read_settings({**environ, P + "JWT_ALGORITHMS": "HS256", P + "JWT_ISSUER": "acme"}, own_keys=True)
    assert (token_settings(found.settings).custom_keys, token_settings(found.settings).key_source) == (True, "custom")
    with pytest.raises(SettingsError) as raised:
        read_settings(environ, own_keys=True)
    assert raised.value.problems == [
        "OPEN_SCHEDULER_JWT_ALGORITHMS is required with a key ring of the host's own: the algorithms its keys sign with"
    ]
    with pytest.raises(SettingsError) as raised:
        read_settings({**minimal, P + "JWT_ALGORITHMS": "RS256"}, own_keys=True)
    assert raised.value.problems == [
        "OPEN_SCHEDULER_JWT_PUBLIC_KEYS: the engine checks tokens with the host's own key ring: leave out the key "
        "variables"
    ]


# --- part A's review --------------------------------------------------------------------------------------------------


def test_a_secrets_algorithms_follow_its_length(minimal: dict[str, str]) -> None:
    environ = {k: v for k, v in minimal.items() if k != P + "JWT_PUBLIC_KEYS"}
    assert token_settings(settings(environ, JWT_SECRET="s" * 32)).allowed_algorithms == {"HS256"}
    assert problems(environ, JWT_SECRET="s" * 32, JWT_ALGORITHMS="HS512") == [
        "OPEN_SCHEDULER_JWT_ALGORITHMS: HS512 needs a secret of at least 64 bytes"
    ]


def test_one_audience_or_algorithm_is_one_item(minimal: dict[str, str]) -> None:
    found = settings(minimal, JWT_AUDIENCE="api", JWT_ALGORITHMS="RS256")
    assert (token_settings(found).audience, token_settings(found).algorithms) == (("api",), ("RS256",))


# --- the public URL (decision 6) --------------------------------------------------------------------------------------


def test_the_root_path_follows_the_public_url(minimal: dict[str, str]) -> None:
    assert settings(minimal, PUBLIC_URL="https://s.example.com/api").root_path == "/api"
    assert settings(minimal, PUBLIC_URL="https://s.example.com/api", ROOT_PATH="/api/").root_path == "/api"
    assert settings(minimal, PUBLIC_URL="https://s.example.com").root_path == ""
    assert settings(minimal, ROOT_PATH="/scheduler").root_path == "/scheduler"
    assert settings(minimal, PUBLIC_URL="https://[2001:db8::1]:8443/api").public_url == "https://[2001:db8::1]:8443/api"
    assert problems(minimal, PUBLIC_URL="https://s.example.com/api", ROOT_PATH="/other") == [
        "OPEN_SCHEDULER_ROOT_PATH: with OPEN_SCHEDULER_PUBLIC_URL, leave it out or give the URL's path, /api"
    ]


@pytest.mark.parametrize("value", ["30m", "90", "forever", "-1d"])
def test_a_notice_retention_that_cant_be_one_is_a_problem(minimal: dict[str, str], value: str) -> None:
    [problem] = problems(minimal, NOTICE_RETENTION=value)
    assert problem.startswith("OPEN_SCHEDULER_NOTICE_RETENTION: ")


@pytest.mark.parametrize("value", ["english", "e", "de_AT", "de-", "1x"])
def test_a_locale_that_cant_be_one_is_a_problem(minimal: dict[str, str], value: str) -> None:
    [problem] = problems(minimal, LOCALE=value)
    assert problem.startswith("OPEN_SCHEDULER_LOCALE: ")


def test_describe_lists_the_schedules_and_the_locale(minimal: dict[str, str]) -> None:
    shown = dict(describe(settings(minimal, SCHEDULES="false", LOCALE="de")))
    assert (shown[P + "SCHEDULES"], shown[P + "LOCALE"]) == ("false", "de")


def test_notices_are_kept_90_days_by_default(minimal: dict[str, str]) -> None:
    assert settings(minimal).notice_retention.delta == timedelta(days=90)


@pytest.mark.parametrize(
    "url", ["s.example.com/api", "ftp://s.example.com", "https://s.example.com/api?x=1", "https://s.example.com/v1"]
)
def test_a_public_url_that_cant_be_one_is_a_problem(minimal: dict[str, str], url: str) -> None:
    [problem] = problems(minimal, PUBLIC_URL=url)
    assert problem.startswith("OPEN_SCHEDULER_PUBLIC_URL: ")


def test_a_public_url_path_of_v1_is_refused(minimal: dict[str, str]) -> None:
    for url in ("https://s.example.com/v1", "https://s.example.com/v1/x"):
        [problem] = problems(minimal, PUBLIC_URL=url)
        assert "/v1" in problem and "the API's own paths" in problem


# --- CORS origins (decision 17) ---------------------------------------------------------------------------------------


def test_cors_origins_are_written_as_browsers_send_them(minimal: dict[str, str]) -> None:
    found = settings(minimal, CORS_ORIGINS="HTTPS://App.Example.com:443/, http://localhost:80, http://[::1]:5173, *")
    assert found.cors_origins == ("https://app.example.com", "http://localhost", "http://[::1]:5173", "*")


@pytest.mark.parametrize("origin", ["https://app.example.com/path", "app.example.com", "https://a.example.com?x"])
def test_a_cors_origin_with_a_path_or_without_a_scheme_is_a_problem(minimal: dict[str, str], origin: str) -> None:
    [problem] = problems(minimal, CORS_ORIGINS=origin)
    assert problem.startswith("OPEN_SCHEDULER_CORS_ORIGINS: ")


# --- --check's view ---------------------------------------------------------------------------------------------------


# A base64 password (`openssl rand -base64`) may hold `/`, `+` and `=`; SQLAlchemy reads `/`, `?` and `#` in it as
# the password's too (the M6 part B review).
@pytest.mark.parametrize("password", ["hunter2", "p%40ss:w0rd", "p%40ss", "Zm9v/YmFy+x==", "a?b#c/d"])
def test_describe_masks_every_secret_and_repr_holds_none(minimal: dict[str, str], keys: Keys, password: str) -> None:
    url = f"postgresql+psycopg://scheduler:{password}@db.example.com/scheduler?sslpassword=hunter3&password=hunter4"
    environ = {k: v for k, v in minimal.items() if k != P + "JWT_PUBLIC_KEYS"}
    found = settings(environ, DATABASE_URL=url, JWT_SECRET="hunter5" * 6)
    shown = dict(describe(found))
    text = repr(shown) + repr(found)
    for secret in ("hunter2", password, password.replace("%40", "@"), "hunter3", "hunter4", "hunter5"):
        assert secret not in text, secret
    assert shown[P + "DATABASE_URL"].startswith("postgresql+psycopg://scheduler:***@db.example.com/scheduler?")
    assert shown[P + "JWT_SECRET"] == "***"
    with_keys = dict(describe(settings(minimal)))
    assert with_keys[P + "JWT_PUBLIC_KEYS"].startswith("1 key: SHA256:")
    assert "BEGIN PUBLIC KEY" not in repr(with_keys) + repr(settings(minimal))


def test_no_settings_error_quotes_a_secret(minimal: dict[str, str]) -> None:
    url = "postgresql+psycopg://scheduler:hunter2@db.example.com/scheduler"
    environ = {k: v for k, v in minimal.items() if k != P + "JWT_PUBLIC_KEYS"}
    found = problems(environ, DATABASE_URL=url, JWT_SECRET="hunter2-too-short", PORT="x")
    assert "hunter2" not in "\n".join(found)
    # An unencoded @ in the password makes a URL that isn't one: refused, without quoting it.
    unencoded = "postgresql+psycopg://scheduler:p@ss:hunter2@db.example.com/scheduler"
    assert "hunter2" not in "\n".join(problems(minimal, DATABASE_URL=unencoded))

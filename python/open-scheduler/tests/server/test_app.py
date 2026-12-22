"""The engine's app (M6 spec §3.3): its probes and document, tokens
checked as configured, one database, the host's own hooks or keys, the role map and the users seen, and `check_server`.
"""

import logging
import os
import sqlite3
import stat
import sys
import threading
import time
import traceback
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event, text

import open_scheduler.server.app as server_app
import open_scheduler.server.blocks as server_blocks
import open_scheduler.storage.db as storage_db
from open_scheduler.hooks import AuthCheck, User
from open_scheduler.identity import JwtHooks, KeyCandidate, KnownUsers
from open_scheduler.server.app import check_server, create_server, server_state
from open_scheduler.server.database import prepare_database
from open_scheduler.server.settings import SettingsError, describe, read_settings
from open_scheduler.storage import Database

from ..pictures import png
from .conftest import Keys, P, bearer, engine, pem, settings_of, token

PROBLEM_JSON = "application/problem+json"


def problem(response: Any, status: int, code: str) -> dict[str, Any]:
    assert response.status_code == status, response.text
    assert response.headers["content-type"] == PROBLEM_JSON
    body: dict[str, Any] = response.json()
    assert (body["status"], body["code"]) == (status, code), body
    return body


# --- the probes and the document (spec §3.3) --------------------------------------------------------------------------


def test_healthz_answers_without_the_database(minimal: dict[str, str], tmp_path: Path) -> None:
    app = engine(minimal)
    server_state(app).database.engine.dispose()
    (tmp_path / "engine.db").unlink()
    with TestClient(app) as client:
        response = client.get("/healthz")
    assert (response.status_code, response.json()) == (200, {"status": "ok"})
    assert not (tmp_path / "engine.db").exists()  # no connection was opened: SQLite would have made the file


def test_readyz_says_whether_the_database_is_up_to_date(
    minimal: dict[str, str], caplog: pytest.LogCaptureFixture
) -> None:
    """Anyone may ask `/readyz`: it says what kind of wait, never which histories, revisions or plugins; the log
    names them, once per reason."""
    app = engine(minimal, migrate=False)
    with caplog.at_level(logging.WARNING), TestClient(app) as client:
        for _ in range(3):
            behind = client.get("/readyz")
            assert behind.status_code == 503
            assert behind.json() == {"status": "not_ready", "reason": "the database isn't up to date"}
        logged = [record.getMessage() for record in caplog.records if "/readyz" in record.getMessage()]
        assert logged == [
            "/readyz answers 503: the database isn't up to date (open-scheduler: not migrated; ics: not migrated)"
        ]
        state = server_state(app)
        server_app.prepare_database(state.database, state.migrations, migrate=True)
        ready = client.get("/readyz")
    assert (ready.status_code, ready.json()) == (200, {"status": "ready"})


def test_two_probes_at_once_run_one_check(minimal: dict[str, str], monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[int] = []

    def slow(*args: object, **kwargs: object) -> None:
        calls.append(1)
        time.sleep(0.5)

    monkeypatch.setattr(server_blocks, "readiness", slow)
    app = engine(minimal)
    answers: list[int] = []
    with TestClient(app) as client:
        probes = [threading.Thread(target=lambda: answers.append(client.get("/readyz").status_code)) for _ in "ab"]
        for probe in probes:
            probe.start()
        for probe in probes:
            probe.join(10)
        assert (answers, len(calls)) == ([200, 200], 1)
        client.get("/readyz")  # a later probe checks again
    assert len(calls) == 2


def test_a_readiness_check_that_fails_is_a_reason(minimal: dict[str, str], monkeypatch: pytest.MonkeyPatch) -> None:
    def broken(*args: object, **kwargs: object) -> None:
        raise RuntimeError("hunter2")

    monkeypatch.setattr(server_blocks, "readiness", broken)
    with TestClient(engine(minimal)) as client:
        response = client.get("/readyz")
    assert (response.status_code, response.json()) == (
        503,
        {"status": "not_ready", "reason": "the readiness check failed"},
    )


def test_the_probes_and_the_document_ask_for_no_token(minimal: dict[str, str]) -> None:
    app = engine(minimal)
    with TestClient(app) as client:
        for path in ("/healthz", "/readyz", "/openapi.json"):
            assert client.get(path).status_code == 200, path
        head = client.head("/healthz")
        assert head.status_code == 200


@pytest.mark.parametrize("path", ["/healthz", "/readyz", "/openapi.json"])
def test_another_method_on_the_engines_routes_is_405_as_a_problem(minimal: dict[str, str], path: str) -> None:
    with TestClient(engine(minimal)) as client:
        response = client.post(path, json={})
    problem(response, 405, "method_not_allowed")
    assert response.headers["allow"] == "GET, HEAD"


def test_openapi_json_is_the_apis_document_with_its_plugins_routes(minimal: dict[str, str]) -> None:
    app = engine(minimal)
    with TestClient(app) as client:
        document = client.get("/openapi.json").json()
    assert document == server_state(app).api.openapi()
    assert "/v1/plugins/ics/feeds" in document["paths"]
    assert not {"/healthz", "/readyz", "/openapi.json"} & set(document["paths"])


def test_without_serve_openapi_the_document_is_a_404(minimal: dict[str, str]) -> None:
    with TestClient(engine(minimal, SERVE_OPENAPI="false")) as client:
        problem(client.get("/openapi.json"), 404, "not_found")


def test_any_other_path_is_a_404_problem(minimal: dict[str, str]) -> None:
    with TestClient(engine(minimal)) as client:
        problem(client.get("/nowhere"), 404, "not_found")
        problem(client.get("/healthz/more"), 404, "not_found")


# --- tokens (spec §2) -------------------------------------------------------------------------------------------------


def test_a_token_signed_by_the_key_passes_and_none_is_a_401(minimal: dict[str, str], keys: Keys) -> None:
    with TestClient(engine(minimal)) as client:
        me = client.get("/v1/me", headers=bearer(keys.rsa))
        assert me.status_code == 200, me.text
        assert me.json()["user"]["id"] == "alice"
        refused = client.get("/v1/me")
    problem(refused, 401, "unauthenticated")
    assert refused.headers["www-authenticate"].startswith("Bearer")


def test_a_token_signed_by_either_of_two_public_keys_passes(minimal: dict[str, str], keys: Keys) -> None:
    app = engine(minimal, JWT_PUBLIC_KEYS=pem(keys.rsa) + pem(keys.rsa_other))
    with TestClient(app) as client:
        for signer in (keys.rsa, keys.rsa_other):
            assert client.get("/v1/me", headers=bearer(signer)).status_code == 200


def test_keys_that_cant_be_fetched_are_a_503_and_the_engine_stays_ready(minimal: dict[str, str], keys: Keys) -> None:
    app = engine(minimal, JWT_PUBLIC_KEYS=None, JWT_JWKS_URL="http://127.0.0.1:1/jwks", JWT_JWKS_ALLOW_HTTP="true")
    with TestClient(app) as client:
        unavailable = client.get("/v1/me", headers=bearer(keys.rsa))
        ready = client.get("/readyz")
    problem(unavailable, 503, "identity.keys_unavailable")
    assert unavailable.headers["retry-after"] == "30"
    assert ready.status_code == 200


# --- one database (decision 3) ----------------------------------------------------------------------------------------


def test_the_engine_opens_one_database_with_sqlites_foreign_keys_on(
    minimal: dict[str, str], keys: Keys, monkeypatch: pytest.MonkeyPatch
) -> None:
    made: list[object] = []
    real: Any = getattr(storage_db, "create_engine")  # noqa: B009 - not exported, but what Database calls

    def counted(*args: Any, **kwargs: Any) -> Any:
        made.append(args[0])
        return real(*args, **kwargs)

    monkeypatch.setattr(storage_db, "create_engine", counted)
    app = engine(minimal)
    state = server_state(app)
    with TestClient(app) as client:
        assert client.get("/v1/me", headers=bearer(keys.rsa)).status_code == 200
    assert len(made) == 1
    assert state.scheduler.db is state.database
    with state.database.engine.connect() as connection:
        assert connection.execute(text("PRAGMA foreign_keys")).scalar_one() == 1
    assert KnownUsers(state.database).get("default", "alice") is not None  # the hooks recorded her there


# --- the host's hooks and keys (decision 1) ---------------------------------------------------------------------------


class HeaderHooks:
    """The user from `X-User`; everything allowed."""

    def get_tenant_id(self, request: Any) -> str:
        return "default"

    def get_current_user(self, request: Any) -> User | None:
        found = request.headers.get("x-user")
        return User(id=found, display_name=found.title()) if found else None

    def authorize(self, check: AuthCheck) -> bool:
        return True


def test_the_hosts_hooks_replace_the_token_hooks_and_no_key_ring_is_built(
    minimal: dict[str, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    def no_ring(*args: object) -> None:
        raise AssertionError("a key ring was built")

    monkeypatch.setattr("open_scheduler.identity.hooks.key_ring", no_ring)
    hooks = HeaderHooks()
    app = engine(minimal, hooks=hooks)
    assert server_state(app).scheduler.hooks is hooks
    with TestClient(app) as client:
        assert client.get("/v1/me", headers={"X-User": "bob"}).json()["user"]["id"] == "bob"


def test_with_hooks_of_its_own_a_host_needs_no_identity_settings(tmp_path: Path) -> None:
    """`read_settings(environ, own_hooks=True)`: the host's hooks check the users, so no JWT variable is needed, and
    one given (or another of the token hooks', as ROLE_MAP) is refused rather than ignored; settings read so need the
    hooks (the guide's own-hooks path asked for a JWT issuer and audience it never used)."""
    environ = {P + "DATABASE_URL": f"sqlite:///{tmp_path / 'host.db'}", P + "RUN_JOBS": "false"}
    read = read_settings(environ, own_hooks=True)
    assert read.settings.jwt is None
    assert "issuer=None" in repr(read.settings)
    assert not [name for name, _ in describe(read.settings) if name.startswith(P + "JWT_")]
    app = create_server(read.settings, hooks=HeaderHooks())
    state = server_state(app)
    prepare_database(state.database, state.migrations, migrate=True)
    with TestClient(app) as client:
        assert client.get("/v1/me", headers={"X-User": "bob"}).json()["user"]["id"] == "bob"
    with pytest.raises(ValueError, match=r"own_hooks=True"):
        create_server(read.settings)
    given = {P + "JWT_ISSUER": "https://idp.example.com", P + "ROLE_MAP": '{"*": "member"}', P + "TENANT": "acme"}
    with pytest.raises(SettingsError) as refused:
        read_settings(environ | given, own_hooks=True)
    assert {problem.split(":")[0] for problem in refused.value.problems} == set(given)
    assert all("the host's own hooks" in problem for problem in refused.value.problems)
    with pytest.raises(ValueError, match=r"own_keys"):
        read_settings(environ, own_hooks=True, own_keys=True)


def test_a_hooks_factory_gets_the_engines_database(minimal: dict[str, str], keys: Keys) -> None:
    given: list[Database] = []
    token_settings = settings_of(minimal).jwt
    assert token_settings is not None

    def factory(database: Database) -> JwtHooks:
        given.append(database)
        return JwtHooks(token_settings, users=KnownUsers(database))

    app = engine(minimal, hooks=factory)
    state = server_state(app)
    assert given == [state.database]
    with TestClient(app) as client:
        assert client.get("/v1/me", headers=bearer(keys.rsa, "carol")).status_code == 200
    assert KnownUsers(state.database).get("default", "carol") is not None


class TwoSecrets:
    """A host's own key ring: two secrets, while one replaces the other."""

    def __init__(self, *secrets: bytes) -> None:
        self._candidates = [KeyCandidate(secret, None, None) for secret in secrets]

    def candidates(self, kid: str | None, alg: str) -> list[KeyCandidate]:
        return self._candidates

    def note_failure(self, kid: str | None) -> None:
        return None


def test_the_hosts_key_ring_checks_tokens(minimal: dict[str, str]) -> None:
    old, new = b"o" * 32, b"n" * 32
    app = engine(minimal, keys=TwoSecrets(old, new), own_keys=True, JWT_PUBLIC_KEYS=None, JWT_ALGORITHMS="HS256")
    with TestClient(app) as client:
        for secret in (old, new):
            assert client.get("/v1/me", headers=bearer(secret, alg="HS256")).status_code == 200
        problem(client.get("/v1/me", headers=bearer(b"x" * 32, alg="HS256")), 401, "unauthenticated")


def test_settings_for_the_hosts_keys_need_its_key_ring(minimal: dict[str, str]) -> None:
    settings = settings_of(minimal, own_keys=True, JWT_PUBLIC_KEYS=None, JWT_ALGORITHMS="HS256")
    with pytest.raises(ValueError, match="keys="):
        create_server(settings)


# --- the role map and the users seen (spec §2.4, §2.5) ----------------------------------------------------------------


def test_the_role_map_gives_a_group_its_preset(minimal: dict[str, str], keys: Keys) -> None:
    app = engine(minimal, ROLE_MAP='{"admins": "owner"}')
    with TestClient(app) as client:
        admin = client.get("/v1/me", headers=bearer(keys.rsa, "alice", "admins")).json()
        other = client.get("/v1/me", headers=bearer(keys.rsa, "bob")).json()
        forbidden = client.post("/v1/workspaces", json={"name": "Lab"}, headers=bearer(keys.rsa, "bob"))
        allowed = client.post("/v1/workspaces", json={"name": "Lab"}, headers=bearer(keys.rsa, "alice", "admins"))
    assert (admin["tenant_admin"], other["tenant_admin"]) == (True, False)
    problem(forbidden, 403, "forbidden")
    assert allowed.status_code == 201, allowed.text


def test_without_known_users_ics_leaves_the_api_but_not_the_migrations(minimal: dict[str, str], keys: Keys) -> None:
    app = engine(minimal, KNOWN_USERS="false")
    state = server_state(app)
    assert "ics" in state.migrations.migrations
    with TestClient(app) as client:
        problem(client.get("/v1/plugins/ics/feeds", headers=bearer(keys.rsa)), 404, "not_found")
    assert "/v1/plugins/ics/feeds" not in state.api.openapi()["paths"]


# --- the lifespan (decisions 7, 8) ------------------------------------------------------------------------------------


def test_the_lifespan_runs_the_worker_and_closes_the_hub(minimal: dict[str, str]) -> None:
    app = engine(minimal, RUN_JOBS="true")
    scheduler = server_state(app).scheduler
    assert not scheduler.worker_running
    with TestClient(app):
        assert scheduler.worker_running  # from the start, not at the first request
    assert not scheduler.worker_running
    assert scheduler.hub.closed


def test_without_run_jobs_no_worker_runs(minimal: dict[str, str]) -> None:
    app = engine(minimal, RUN_JOBS="false")
    with TestClient(app) as client:
        client.get("/healthz")
        assert not server_state(app).scheduler.worker_running


# --- check_server (decision 18) ---------------------------------------------------------------------------------------


def test_good_settings_have_no_problem(minimal: dict[str, str]) -> None:
    assert check_server(settings_of(minimal)) == []


def test_a_misspelt_preset_in_the_role_map_is_a_problem(minimal: dict[str, str]) -> None:
    found = check_server(settings_of(minimal, ROLE_MAP='{"admins": "ownr"}'))
    assert len(found) == 1
    assert found[0].startswith(P + "ROLE_MAP: ")
    assert "ownr" in found[0]


def test_a_plugin_that_wont_load_is_a_problem(minimal: dict[str, str]) -> None:
    found = check_server(settings_of(minimal, PLUGINS="nowhere_at_all:plugin"))
    assert len(found) == 1
    assert found[0].startswith(P + "PLUGINS: can't load 'nowhere_at_all:plugin'")


@pytest.mark.parametrize(
    ("url", "says"),
    [
        ("mysql://scheduler:hunter2@db/scheduler", "mysql isn't supported: use PostgreSQL"),
        ("postgres://scheduler:hunter2@db/scheduler", "write postgresql+psycopg://"),
        ("postgresql+asyncpg://scheduler:hunter2@db/scheduler", "the driver 'asyncpg' isn't installed"),
    ],
)
def test_a_database_url_the_engine_cant_use_is_a_problem(minimal: dict[str, str], url: str, says: str) -> None:
    found = check_server(settings_of(minimal, DATABASE_URL=url))
    assert len(found) == 1 and found[0].startswith(P + "DATABASE_URL: "), found
    assert says in found[0]
    assert "hunter2" not in found[0]


def test_postgresql_urls_name_no_problem_with_psycopg(minimal: dict[str, str]) -> None:
    for url in ("postgresql://scheduler:hunter2@db/scheduler", "postgresql+psycopg://scheduler:hunter2@db/scheduler"):
        assert check_server(settings_of(minimal, DATABASE_URL=url)) == [], url


@pytest.mark.parametrize("scheme", ["postgresql", "postgresql+psycopg"])
def test_postgresql_without_psycopg_names_the_extra(
    minimal: dict[str, str], monkeypatch: pytest.MonkeyPatch, scheme: str
) -> None:
    monkeypatch.setitem(sys.modules, "psycopg", None)  # the import fails, as without the extra
    found = check_server(settings_of(minimal, DATABASE_URL=f"{scheme}://scheduler:hunter2@db/scheduler"))
    assert len(found) == 1, found
    assert "pip install 'open-scheduler[postgres]'" in found[0], found
    assert "--build-arg EXTRAS=jwt,server,postgres" in found[0], found  # the engine's image leaves psycopg out


@pytest.mark.skipif(os.name != "posix" or os.geteuid() == 0, reason="needs a directory this user can't write")
def test_a_sqlite_file_in_a_directory_that_isnt_writable_is_a_problem(minimal: dict[str, str], tmp_path: Path) -> None:
    closed = tmp_path / "closed"
    closed.mkdir()
    closed.chmod(0o500)
    try:
        found = check_server(settings_of(minimal, DATABASE_URL=f"sqlite:///{closed / 'engine.db'}"))
    finally:
        closed.chmod(0o700)
    assert len(found) == 1, found
    assert str(closed) in found[0] and "10001" in found[0]


def test_a_sqlite_directory_that_doesnt_exist_is_a_problem(minimal: dict[str, str], tmp_path: Path) -> None:
    found = check_server(settings_of(minimal, DATABASE_URL=f"sqlite:///{tmp_path / 'missing' / 'engine.db'}"))
    assert len(found) == 1 and "doesn't exist" in found[0], found


def test_check_server_neither_migrates_nor_serves(minimal: dict[str, str], tmp_path: Path) -> None:
    assert check_server(settings_of(minimal)) == []
    assert not (tmp_path / "engine.db").exists()


def test_a_failed_insert_logs_no_webhooks_secret(minimal: dict[str, str], keys: Keys) -> None:
    """Security review L1: the engine's log carried the insert's values, the new webhook's signing secret among them,
    in the error a failing write raised."""
    app = engine(minimal, ROLE_MAP='{"admins": "owner"}')

    def fault(conn: Any, cursor: Any, statement: str, parameters: Any, context: Any, many: bool) -> None:
        if statement.startswith("INSERT INTO os_webhook "):
            raise sqlite3.IntegrityError("simulated storage fault")

    event.listen(server_state(app).database.engine, "before_cursor_execute", fault)
    body = {"url": "https://hooks.example.com/b"}
    with TestClient(app) as client, pytest.raises(Exception, match="simulated storage fault") as raised:
        client.post("/v1/webhooks", json=body, headers=bearer(keys.rsa, "alice", "admins"))
    logged = "".join(traceback.format_exception(raised.value))
    assert "INSERT INTO os_webhook" in logged  # the statement that failed is still named
    assert "whsec_" not in logged and "hooks.example.com" not in logged


@pytest.mark.skipif(os.name != "posix", reason="file modes are POSIX's")
def test_the_engines_sqlite_file_is_its_users_alone(minimal: dict[str, str], tmp_path: Path) -> None:
    """Security review L2: it was made 0644, so anyone on the host could read the bookings and the secrets."""
    before = os.umask(0o022)
    try:
        app = engine(minimal)  # migrated, as `serve` does first
        with TestClient(app) as client:
            assert client.get("/readyz").status_code == 200
            modes = {found.name: stat.S_IMODE(found.stat().st_mode) for found in tmp_path.glob("engine.db*")}
    finally:
        os.umask(before)
    assert modes == {"engine.db": 0o600, "engine.db-wal": 0o600, "engine.db-shm": 0o600}


def test_the_engine_images_data_directory_is_its_users_alone() -> None:
    """Security review L2: its volume, the SQLite file's directory, is 0700, as the app's image has it."""
    dockerfile = (Path(__file__).resolve().parents[4] / "deploy" / "engine" / "Dockerfile").read_text()
    assert "&& chown 10001:10001 /data \\\n && chmod 0700 /data\n" in dockerfile


def test_tokens_from_the_test_key_pair_are_well_formed(keys: Keys) -> None:
    assert token(keys.rsa).count(".") == 2


# --- files (M8 spec §6.1) ---------------------------------------------------------------------------------------------


def test_the_engine_keeps_pictures_past_the_general_body_limit(
    minimal: dict[str, str], keys: Keys, tmp_path: Path
) -> None:
    app = engine(
        minimal,
        ROLE_MAP='{"admins": "owner"}',
        FILES="local",
        FILES_DIR=str(tmp_path / "files"),
        MAX_FILE_BYTES=str(2 * 1024 * 1024),
    )
    admin = {**bearer(keys.rsa, "alice", "admins"), "Content-Type": "application/octet-stream"}
    with TestClient(app) as client:
        kept = client.post("/v1/files", content=png(padding=1536 * 1024), headers=admin)  # past the 1 MiB default
        refused = client.post("/v1/files", content=png(padding=3 * 1024 * 1024), headers=admin)
        read = client.get(f"/v1/files/{kept.json()['id']}", headers=bearer(keys.rsa, "bob"))
        json_body = client.post("/v1/workspaces", content=b"{" + b" " * 1100000 + b"}", headers=admin)
    assert kept.status_code == 201, kept.text
    problem(refused, 413, "files.too_large")
    assert (read.status_code, read.headers["content-type"]) == (200, "image/png")
    problem(json_body, 413, "request.too_large")


def test_files_off_answer_501_and_a_directory_that_cant_be_written_is_a_problem(
    minimal: dict[str, str], keys: Keys, tmp_path: Path
) -> None:
    with TestClient(engine(minimal)) as client:
        problem(
            client.get("/v1/files/01a25cad-8269-71d1-a980-ed01256cd389", headers=bearer(keys.rsa)),
            501,
            "files.unsupported",
        )
    blocked = tmp_path / "a-file"
    blocked.write_text("")
    said = check_server(settings_of(minimal, FILES="local", FILES_DIR=str(blocked / "files")))
    assert len(said) == 1 and said[0].startswith(f"{P}FILES_DIR")


def test_the_resource_import_takes_a_file_past_the_general_body_limit(minimal: dict[str, str], keys: Keys) -> None:
    """The csv plugin's import sets its own 6 MiB limit (M10 spec §3.13); every other route keeps 1 MiB."""
    app = engine(minimal, ROLE_MAP='{"admins": "owner"}')
    admin = bearer(keys.rsa, "alice", "admins")
    with TestClient(app) as client:
        kind = client.post("/v1/resource-types", json={"name": "Member"}, headers=admin).json()["id"]
        rows = "".join(f"x{i},Row {i:0>23}\n" for i in range(55_000))  # about 2 MB
        body = {"csv": "external_id,name\n" + rows[: 2 * 1024 * 1024], "resource_type_id": kind, "dry_run": True}
        body["match"] = "external_id"
        passed = client.post("/v1/plugins/csv/resources/import", json=body, headers=admin)
        huge = client.post(
            "/v1/plugins/csv/resources/import", content=b"{" + b" " * (7 * 1024 * 1024) + b"}", headers=admin
        )
    assert passed.status_code == 422, passed.text  # read whole, then refused for its rows, not its size
    assert passed.json()["errors"][0]["code"] in ("csv.too_many_rows", "csv.malformed")
    problem(huge, 413, "request.too_large")

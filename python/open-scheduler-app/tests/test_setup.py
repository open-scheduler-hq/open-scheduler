"""First-run setup (M7 spec §4.6, done-when 5): a code logged at start (or
given), and three steps, each in a write that locks the setup's record, so a retry resumes and two at once make one
admin and one organization."""

import logging
import re
import threading
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import func, select

from open_scheduler.hooks import User
from open_scheduler.storage import Database
from open_scheduler_app import create_app, read_app_settings, setup
from open_scheduler_app.api.schemas import SetupIn
from open_scheduler_app.errors import AppError
from open_scheduler_app.instance import setup_step
from open_scheduler_app.org_settings import organization_settings
from open_scheduler_app.settings import normalize_setup_code
from open_scheduler_app.state import AppState, app_state
from open_scheduler_app.storage import OrganizationRow, SettingRow, UserRow, reading

from .conftest import FakeClock, Secrets
from .helpers import PASSWORD, app_environ

DISPLAYED = re.compile(r"^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$")
GIVEN = "abcd efgh-jkmn pqrs"


def state_for(database: Database, tmp_path: Path, clock: FakeClock, **values: str) -> AppState:
    return app_state(create_app(read_app_settings(app_environ(database, tmp_path / "data", **values))[0], clock=clock))


def body(code: str, **more: str) -> SetupIn:
    fields = {
        "code": code,
        "name": "Ada Admin",
        "email": "ada@x.example",
        "password": PASSWORD,
        "organization": "Acme",
        **more,
    }
    return SetupIn.model_validate(fields)


def run(state: AppState, code: str, **more: str) -> Any:
    return setup.run_setup(
        state.database,
        state.scheduler,
        body(code, **more),
        address="192.0.2.7",
        settings=state.settings,
        throttle=state.throttle,
        clock=state.clock,
    )


def counts(database: Database) -> tuple[int, int]:
    with reading(database) as s:
        return (
            s.scalar(select(func.count()).select_from(UserRow)) or 0,
            s.scalar(select(func.count()).select_from(OrganizationRow)) or 0,
        )


def step(database: Database) -> str:
    with reading(database) as s:
        return setup_step(s)


def stored_code(database: Database) -> object:
    with reading(database) as s:
        found = s.get(SettingRow, "setup_code")
        return found.value if found is not None else None


def test_a_code_is_made_and_only_its_hash_stored(
    database: Database, clock: FakeClock, tmp_path: Path, secrets: Secrets
) -> None:
    state = state_for(database, tmp_path, clock)
    code = setup.prepare_setup(database, state.settings, clock)
    assert code is not None and DISPLAYED.fullmatch(code)
    secrets.secret(normalize_setup_code(code))
    secrets.secret(code)
    assert code not in str(stored_code(database)) and normalize_setup_code(code) not in str(stored_code(database))
    assert setup.setup_required(database)
    again = setup.prepare_setup(database, state.settings, clock)  # a restart: a new code, the old one stops
    assert again is not None and again != code
    secrets.secret(again)
    with pytest.raises(AppError) as refused:
        run(state, code)
    assert refused.value.code == "setup.code_invalid" and refused.value.status == 403
    user_id = run(state, again.lower().replace("-", " "))
    assert user_id is not None and not setup.setup_required(database)


def test_the_logged_line_names_the_setup_page(
    database: Database, clock: FakeClock, tmp_path: Path, secrets: Secrets, caplog: pytest.LogCaptureFixture
) -> None:
    from starlette.testclient import TestClient

    secrets.allow_line("enter the setup code")
    settings = read_app_settings(app_environ(database, tmp_path / "data"))[0]
    with TestClient(create_app(settings, clock=clock)):
        pass
    lines = [record.getMessage() for record in caplog.records if "setup code" in record.getMessage()]
    assert len(lines) == 1 and "http://localhost:8080/setup" in lines[0]
    assert DISPLAYED.search(lines[0].split()[-1].rstrip("."))


def test_the_code_is_logged_even_when_the_log_level_is_error(
    secrets: Secrets, caplog: pytest.LogCaptureFixture
) -> None:
    """With `LOG_LEVEL=error` a fresh install would never show its code, and nothing would say
    why, so the line goes out at the configured level when that is above WARNING."""
    secrets.allow_line("enter the setup code")
    caplog.set_level(logging.ERROR, logger="open_scheduler_app")
    setup.log_setup_code("http://localhost:8080", "ABCD-EFGH-JKMN-PQRS")
    [record] = [r for r in caplog.records if "setup code" in r.getMessage()]
    assert record.getMessage().endswith("ABCD-EFGH-JKMN-PQRS") and record.levelno == logging.ERROR


def test_a_given_code_is_never_logged_and_works_however_typed(
    database: Database, clock: FakeClock, tmp_path: Path, secrets: Secrets
) -> None:
    secrets.secret(normalize_setup_code(GIVEN))
    state = state_for(database, tmp_path, clock, SETUP_CODE=GIVEN)
    assert setup.prepare_setup(database, state.settings, clock) is None
    assert run(state, "ABCD-EFGH-JKMN-PQRS".lower().replace("0", "o"))
    assert setup.prepare_setup(database, state.settings, clock) is None  # done: nothing to log or store
    assert stored_code(database) is None


def test_setup_makes_the_admin_and_the_organization_once(database: Database, clock: FakeClock, tmp_path: Path) -> None:
    state = state_for(database, tmp_path, clock, SETUP_CODE=GIVEN)
    setup.prepare_setup(database, state.settings, clock)
    user_id = run(state, GIVEN)
    with reading(database) as s:
        admin = s.get(UserRow, user_id)
        assert admin is not None and admin.instance_admin and admin.email_verified_at is not None
        organization = s.scalar(select(OrganizationRow))
        assert organization is not None and organization.name == "Acme"
    with state.scheduler.session(str(organization.id), User(id=str(user_id))) as session:
        assert session.me().tenant_admin  # the library's owner
    with pytest.raises(AppError) as done:
        run(state, GIVEN)
    assert (done.value.status, done.value.code) == (409, "setup.done")
    assert counts(database) == (1, 1) and step(database) == "done"


def test_setup_keeps_the_organizations_basics(database: Database, clock: FakeClock, tmp_path: Path) -> None:
    """M10 spec §8.1 step 2: the company's country, region, time zone and language."""
    state = state_for(database, tmp_path, clock, SETUP_CODE=GIVEN)
    setup.prepare_setup(database, state.settings, clock)
    run(state, GIVEN, country="DE", region="BY", time_zone="Europe/Berlin", language="de")
    with reading(database) as s:
        organization = s.scalar(select(OrganizationRow))
        assert organization is not None
        settings = organization_settings(organization)
    assert (settings.country, settings.region, settings.time_zone, settings.language) == (
        "DE",
        "BY",
        "Europe/Berlin",
        "de",
    )


def test_the_body_is_checked_before_anything_is_made(database: Database, clock: FakeClock, tmp_path: Path) -> None:
    state = state_for(database, tmp_path, clock, SETUP_CODE=GIVEN)
    setup.prepare_setup(database, state.settings, clock)
    for bad in (
        {"password": "short"},
        {"email": "not-an-email"},
        {"name": " "},
        {"organization": " "},
        {"country": "XX"},
        {"country": "DE", "region": "ZZ"},
        {"time_zone": "Mars/Base"},
    ):
        with pytest.raises(AppError) as refused:
            run(state, GIVEN, **bad)
        assert refused.value.status == 422
    assert counts(database) == (0, 0) and step(database) == "none"


def test_wrong_codes_are_throttled(database: Database, clock: FakeClock, tmp_path: Path) -> None:
    state = state_for(database, tmp_path, clock, SETUP_CODE=GIVEN)
    setup.prepare_setup(database, state.settings, clock)
    for _ in range(5):
        with pytest.raises(AppError) as wrong:
            run(state, "WRONG-CODE-0000-0000")
        assert wrong.value.code == "setup.code_invalid"
    with pytest.raises(AppError) as waited:
        run(state, GIVEN)
    assert (waited.value.status, waited.value.code) == (429, "throttle.wait")


@pytest.mark.parametrize("failing", ["bootstrap", "done"])
def test_a_retry_resumes_with_the_recorded_user_and_organization(
    database: Database, clock: FakeClock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, failing: str
) -> None:
    state = state_for(database, tmp_path, clock, SETUP_CODE=GIVEN)
    setup.prepare_setup(database, state.settings, clock)
    calls: list[str] = []
    if failing == "bootstrap":
        real = state.scheduler.bootstrap_owner

        def flaky(*args: Any, **kwargs: Any) -> Any:
            calls.append("bootstrap")
            if len(calls) == 1:
                raise RuntimeError("the library failed")
            return real(*args, **kwargs)

        monkeypatch.setattr(state.scheduler, "bootstrap_owner", flaky)
    else:
        real_done = setup._mark_done  # pyright: ignore[reportPrivateUsage]

        def flaky_done(*args: Any, **kwargs: Any) -> Any:
            calls.append("done")
            if len(calls) == 1:
                raise RuntimeError("the database went away")
            return real_done(*args, **kwargs)

        monkeypatch.setattr(setup, "_mark_done", flaky_done)
    with pytest.raises(RuntimeError):
        run(state, GIVEN)
    assert step(database) in ("user", "owner")
    resumed = run(state, GIVEN, name="Somebody Else", email="other@x.example", organization="Other")
    assert counts(database) == (1, 1) and step(database) == "done"
    with reading(database) as s:
        admin = s.get(UserRow, resumed)
        assert admin is not None and admin.email == "ada@x.example"  # the recorded one, not the retry's body
        assert s.scalar(select(OrganizationRow.name)) == "Acme"


def test_two_setups_at_once_make_one_admin(database: Database, clock: FakeClock, tmp_path: Path) -> None:
    state = state_for(database, tmp_path, clock, SETUP_CODE=GIVEN)
    setup.prepare_setup(database, state.settings, clock)
    barrier = threading.Barrier(2)
    outcomes: list[object] = []

    def attempt(email: str) -> None:
        barrier.wait()
        try:
            outcomes.append(run(state, GIVEN, email=email))
        except AppError as error:
            outcomes.append(error.code)

    threads = [threading.Thread(target=attempt, args=(f"{n}@x.example",)) for n in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert counts(database) == (1, 1)
    users = {outcome for outcome in outcomes if outcome != "setup.done"}
    assert len(users) == 1 and len(outcomes) == 2


def test_several_processes_with_a_given_code(
    database: Database, clock: FakeClock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    state = state_for(database, tmp_path, clock, SETUP_CODE=GIVEN)
    starts = [threading.Thread(target=setup.prepare_setup, args=(database, state.settings, clock)) for _ in range(2)]
    for thread in starts:
        thread.start()
    for thread in starts:
        thread.join()
    real = state.scheduler.bootstrap_owner

    def another_replica_starts(*args: Any, **kwargs: Any) -> Any:
        assert setup.prepare_setup(database, state.settings, clock) is None  # between steps 1 and 2
        return real(*args, **kwargs)

    monkeypatch.setattr(state.scheduler, "bootstrap_owner", another_replica_starts)
    assert run(state, GIVEN)
    assert step(database) == "done" and counts(database) == (1, 1)

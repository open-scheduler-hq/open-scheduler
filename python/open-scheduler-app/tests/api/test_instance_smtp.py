"""The instance admin's SMTP settings (part E plan, decision 9; Task 7): read, saved with the password sealed and
never shown, removed, overridden as a whole by the environment, and tested by an email to the calling admin."""

import time
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import timedelta
from email import message_from_bytes
from email.policy import default
from pathlib import Path
from typing import Any, cast

import pytest
from sqlalchemy import select

from open_scheduler.storage import Database
from open_scheduler_app.mail import smtp as smtp_module
from open_scheduler_app.storage import SettingRow, UserRow, reading, writing

from ..conftest import FakeClock, Secrets
from ..helpers import SENDER
from ..smtp_server import SmtpServer
from .conftest import World, make_world, problem

APP = "/api/app/v1"
SMTP_PASSWORD = "smtp password 1"


@dataclass
class Admin:
    world: World
    ivan: UserRow

    def call(self, method: str, path: str, body: Any = None, *, user: UserRow | None = None) -> Any:
        who = user or self.ivan
        session = self.world.sessions.get(who.id) or self.world.sign_in(who)
        return self.world.call(method, APP + path, body, session=session)

    def ok(self, method: str, path: str, body: Any = None, status: int = 200) -> Any:
        response = self.call(method, path, body)
        assert response.status_code == status, response.text
        return response.json() if response.content else None

    def status_smtp(self) -> bool:
        return self.world.client.get(f"{APP}/status").json()["smtp"]


@pytest.fixture
def smtp_world(
    database: Database,
    clock: FakeClock,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    secrets: Secrets,
    smtp: SmtpServer,
) -> Iterator[World]:
    """An app without SMTP in its environment whose TLS trusts the test server's CA."""
    with make_world(database, clock, tmp_path / "data", monkeypatch, secrets, tls=lambda: smtp.client_context) as w:
        yield w


@pytest.fixture
def admin(smtp_world: World) -> Admin:
    smtp_world.secrets.secret(SMTP_PASSWORD)
    return Admin(smtp_world, smtp_world.user("ivan@x.example", "Ivan Admin", instance_admin=True))


def saved(smtp: SmtpServer, **more: Any) -> dict[str, Any]:
    return {
        "host": "127.0.0.1",
        "port": smtp.port,
        "security": "starttls",
        "username": "mailer",
        "password": SMTP_PASSWORD,
        "from": SENDER,
        **more,
    }


NOTHING = {
    "source": "none",
    "host": None,
    "port": None,
    "security": None,
    "username": None,
    "password_set": False,
    "from": None,
}


def test_nothing_saved(admin: Admin) -> None:
    assert admin.ok("GET", "/instance/smtp") == NOTHING
    assert admin.status_smtp() is False


def test_saved_settings_never_show_the_password(admin: Admin, smtp: SmtpServer) -> None:
    put = admin.call("PUT", "/instance/smtp", saved(smtp))
    assert put.status_code == 200, put.text
    expected = {
        "source": "saved",
        "host": "127.0.0.1",
        "port": smtp.port,
        "security": "starttls",
        "username": "mailer",
        "password_set": True,
        "from": SENDER,
    }
    assert put.json() == expected and SMTP_PASSWORD not in put.text
    assert admin.ok("GET", "/instance/smtp") == expected
    assert admin.status_smtp() is True
    with reading(admin.world.database) as s:
        stored = s.get(SettingRow, "smtp")
        assert stored is not None and SMTP_PASSWORD not in str(stored.value)


def test_the_port_follows_the_security_when_left_out(admin: Admin, smtp: SmtpServer) -> None:
    body = saved(smtp, security="tls")
    del body["port"]
    assert admin.ok("PUT", "/instance/smtp", body)["port"] == 465


def test_a_password_left_out_stays_and_null_removes_it(admin: Admin, smtp: SmtpServer) -> None:
    admin.ok("PUT", "/instance/smtp", saved(smtp))
    body = saved(smtp, security="tls", **{"from": "Other <other@example.test>"})
    del body["password"]
    assert admin.ok("PUT", "/instance/smtp", body)["password_set"] is True
    assert admin.ok("PUT", "/instance/smtp", saved(smtp, password=None))["password_set"] is False
    with reading(admin.world.database) as s:
        stored = s.get(SettingRow, "smtp")
        assert stored is not None and cast("dict[str, Any]", stored.value)["password"] is None


@pytest.mark.parametrize("change", [{"host": "smtp.elsewhere.example"}, {"port": 2525}, {"username": "someone-else"}])
def test_a_password_left_out_is_needed_again_for_another_host_port_or_username(
    admin: Admin, smtp: SmtpServer, change: dict[str, Any]
) -> None:
    """Review of M7 part E, M7: the saved password would go to a new host (a typo, or a hostile one) or to another
    server on the same host, or be tried for another account: it's kept only while all three stay the same, and the
    settings stay as they were."""
    admin.ok("PUT", "/instance/smtp", saved(smtp))
    body = saved(smtp, **change)
    del body["password"]
    refused = problem(admin.call("PUT", "/instance/smtp", body), 422, "validation_failed")
    assert [(e["code"], e["path"]) for e in refused["errors"]] == [("value.required", ["body", "password"])]
    found = admin.ok("GET", "/instance/smtp")
    assert (found["host"], found["port"], found["username"]) == ("127.0.0.1", smtp.port, "mailer")
    assert found["password_set"] is True


def test_a_password_left_out_is_needed_again_when_the_security_moves_the_port(admin: Admin, smtp: SmtpServer) -> None:
    """The port left out follows the security: from STARTTLS's 587 to TLS's 465, which another server may answer."""
    body = saved(smtp)
    del body["port"]
    assert admin.ok("PUT", "/instance/smtp", body)["port"] == 587
    del body["password"]
    assert admin.ok("PUT", "/instance/smtp", body)["password_set"] is True  # the same port: kept
    refused = problem(admin.call("PUT", "/instance/smtp", {**body, "security": "tls"}), 422, "validation_failed")
    assert [(e["code"], e["path"]) for e in refused["errors"]] == [("value.required", ["body", "password"])]
    found = admin.ok("GET", "/instance/smtp")
    assert (found["security"], found["port"], found["password_set"]) == ("starttls", 587, True)
    assert admin.ok("PUT", "/instance/smtp", {**body, "security": "tls", "port": 587})["password_set"] is True


def test_a_password_left_out_stays_with_the_hosts_name_in_another_case(admin: Admin, smtp: SmtpServer) -> None:
    admin.ok("PUT", "/instance/smtp", saved(smtp, host="Localhost"))
    body = saved(smtp, host="localhost")
    del body["password"]
    assert admin.ok("PUT", "/instance/smtp", body)["password_set"] is True


def test_a_password_left_out_with_nothing_saved_is_none(admin: Admin, smtp: SmtpServer) -> None:
    body = saved(smtp)
    del body["password"]
    assert admin.ok("PUT", "/instance/smtp", body)["password_set"] is False


@pytest.mark.parametrize(
    ("change", "field", "code"),
    [
        ({"host": "smtp.example.com\nBcc: x"}, "host", "smtp.host_invalid"),
        ({"host": "smtp://smtp.example.com"}, "host", "smtp.host_invalid"),
        ({"port": 0}, "port", "smtp.port_invalid"),
        ({"host": "smtp.example.com", "security": "none"}, "username", "smtp.in_clear"),
        ({"username": None}, "password", "smtp.password_invalid"),
        ({"from": "nobody"}, "from", "smtp.from_invalid"),
        ({"from": "Scheduler <s@example.test>\r\nBcc: x@example.test"}, "from", "smtp.from_invalid"),
    ],
)
def test_settings_that_dont_work_are_refused(
    admin: Admin, smtp: SmtpServer, change: dict[str, Any], field: str, code: str
) -> None:
    body = problem(admin.call("PUT", "/instance/smtp", saved(smtp, **change)), 422, "validation_failed")
    assert [(item["code"], item["path"]) for item in body["errors"]] == [(code, ["body", field])]
    assert admin.ok("GET", "/instance/smtp") == NOTHING


def test_a_username_in_clear_to_this_machine_is_allowed(admin: Admin, smtp: SmtpServer) -> None:
    assert admin.ok("PUT", "/instance/smtp", saved(smtp, security="none"))["security"] == "none"


def test_removing_the_settings_switches_email_off(admin: Admin, smtp: SmtpServer) -> None:
    admin.ok("PUT", "/instance/smtp", saved(smtp))
    admin.ok("DELETE", "/instance/smtp", status=204)
    assert admin.ok("GET", "/instance/smtp") == NOTHING
    assert admin.status_smtp() is False
    admin.ok("DELETE", "/instance/smtp", status=204)  # nothing saved: nothing to do


def test_another_process_saving_shows_within_ten_seconds(admin: Admin, smtp: SmtpServer) -> None:
    admin.ok("PUT", "/instance/smtp", saved(smtp))
    assert admin.status_smtp() is True
    with writing(admin.world.database) as s:
        found = s.get(SettingRow, "smtp")
        assert found is not None
        s.delete(found)
    assert admin.status_smtp() is True  # cached
    admin.world.clock.advance(timedelta(seconds=11))
    assert admin.status_smtp() is False


def test_the_test_email_goes_to_the_calling_admin(admin: Admin, smtp: SmtpServer) -> None:
    smtp.behavior.login = ("mailer", SMTP_PASSWORD)
    admin.ok("PUT", "/instance/smtp", saved(smtp))
    assert admin.ok("POST", "/instance/smtp/test") == {"to": "ivan@x.example"}
    [received] = smtp.received
    assert (received.rcpt_to, received.user, received.tls) == (("ivan@x.example",), "mailer", True)
    message = message_from_bytes(received.data, policy=default)
    assert message["To"] == "Ivan Admin <ivan@x.example>" and message["Subject"] == "Test email from Open Scheduler"


def test_a_refused_test_email_is_502_with_the_reply(admin: Admin, smtp: SmtpServer) -> None:
    admin.ok("PUT", "/instance/smtp", saved(smtp, username=None, password=None))
    smtp.behavior.rcpt_reply = "550 5.1.1 <ivan@x.example> unknown"
    body = problem(admin.call("POST", "/instance/smtp/test"), 502, "smtp.failed")
    assert body["params"]["reply"].startswith("550") and "ivan@x.example" not in body["params"]["reply"]


def test_a_refused_login_is_502(admin: Admin, smtp: SmtpServer) -> None:
    smtp.behavior.login = ("mailer", "another password")
    admin.ok("PUT", "/instance/smtp", saved(smtp))
    body = problem(admin.call("POST", "/instance/smtp/test"), 502, "smtp.failed")
    assert body["params"]["reply"].startswith("535") and SMTP_PASSWORD not in str(body)


def test_a_stalling_server_answers_502_within_the_deadline(
    admin: Admin, smtp: SmtpServer, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A server answering a byte at a time keeps each read under the timeout; the deadline ends it (review RF)."""
    monkeypatch.setattr(smtp_module, "TIMEOUT", 1.0)
    monkeypatch.setattr(smtp_module, "DEADLINE", 1.5)
    admin.ok("PUT", "/instance/smtp", saved(smtp, username=None, password=None))
    smtp.behavior.trickle = 0.2
    started = time.monotonic()
    body = problem(admin.call("POST", "/instance/smtp/test"), 502, "smtp.failed")
    assert time.monotonic() - started < 4 and body["params"]["reply"] is None


def test_the_test_without_smtp_is_409(admin: Admin) -> None:
    problem(admin.call("POST", "/instance/smtp/test"), 409, "smtp.off")


def test_the_environments_settings_win_as_a_whole(mail_world: World, smtp: SmtpServer) -> None:
    admin = Admin(mail_world, mail_world.user("ivan@x.example", "Ivan Admin", instance_admin=True))
    assert admin.ok("GET", "/instance/smtp") == {
        "source": "environment",
        "host": "127.0.0.1",
        "port": smtp.port,
        "security": "starttls",
        "username": None,
        "password_set": False,
        "from": SENDER,
    }
    problem(admin.call("PUT", "/instance/smtp", saved(smtp)), 409, "smtp.environment")
    problem(admin.call("DELETE", "/instance/smtp"), 409, "smtp.environment")
    assert admin.ok("POST", "/instance/smtp/test") == {"to": "ivan@x.example"}
    assert [found.rcpt_to for found in smtp.received] == [("ivan@x.example",)]


def test_a_saved_password_opens_after_a_key_rotation(admin: Admin, smtp: SmtpServer) -> None:
    """`rotate-secrets` re-seals it (part E plan, decision 9); here: it opens as the field it was sealed as."""
    smtp.behavior.login = ("mailer", SMTP_PASSWORD)
    admin.ok("PUT", "/instance/smtp", saved(smtp))
    with reading(admin.world.database) as s:
        row = s.scalar(select(SettingRow).where(SettingRow.key == "smtp"))
        assert row is not None
        sealed = cast("dict[str, Any]", row.value)["password"]
    assert admin.world.state.box.open_setting(sealed, "smtp", "password") == SMTP_PASSWORD.encode()

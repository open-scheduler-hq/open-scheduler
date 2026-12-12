"""The demo's plugin (M4 spec §1.4). Part A, done when 1 to 4: comments on bookings, the permission and the action
that adding one asks, a handler that comments on approvals and refusals, its own table and history, and the commands
that load it. Part B, done when 5 and 6: the field type `demo.ticket`, the rule kind `demo.weekdays`, and their
texts in English and German. Part E, done when 11: the template pack `demo.meeting_rooms`."""

import os
import queue
import signal
import subprocess
import sys
import threading
import time
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import IO, Any
from zoneinfo import ZoneInfo

import httpx2
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from open_scheduler.errors import Forbidden
from open_scheduler.permissions import PRESETS
from open_scheduler.service import JobsRun, Scheduler
from open_scheduler.storage import Database
from open_scheduler.storage.migrate import schema_diff
from open_scheduler.storage.models import Job
from pydantic import ValidationError
from sqlalchemy import create_engine, inspect, select

from demo_host import app as demo_app
from demo_host.app import create_host
from demo_host.hooks import TENANT_ID, USERS, DemoHooks
from demo_host.plugin import DAYS, Comment, TicketSettings, check_ticket, plugin
from demo_host.seed import TIME_ZONE, SeedReport, berlin, seed
from demo_host.seed import main as seed_main

from .conftest import scheduler_of
from .test_seed import TODAY

PLUGIN = "demo_host.plugin:plugin"
API = "/scheduler/v1"
# The UI reads each item of a list param as its own text, `<code>.<param>.<item>` (M4 spec §9.3).
WEEKDAY_NAMES = {
    "en": ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"),
    "de": ("Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag", "Sonntag"),
}


def weekday_texts(locale: str) -> dict[str, str]:
    return {f"demo.weekdays.outside.days.{day}": name for day, name in zip(DAYS, WEEKDAY_NAMES[locale], strict=True)}


COMMENTS = f"{API}/plugins/demo/bookings/{{}}/comments"


@pytest.fixture
def app(database_url: str, elements_dir: Path) -> FastAPI:
    return create_host(database_url, elements_dir=elements_dir, run_jobs=False)


@pytest.fixture
def host(app: FastAPI) -> Iterator[TestClient]:
    with TestClient(app) as client:
        yield client


@pytest.fixture
def report(scheduler: Scheduler) -> SeedReport:
    made = seed(scheduler, today=TODAY)
    # The core's hourly schedule carries "Annual leave" over (M8 plan decision 5): its jobs run first, so each test
    # counts its own.
    scheduler.run_due_jobs()
    return made


def as_user(client: TestClient, user: str) -> TestClient:
    assert client.post("/demo/login", json={"user": user}).status_code == 204
    return client


def comment(client: TestClient, booking: object, text: str) -> httpx2.Response:
    return client.post(COMMENTS.format(booking), json={"text": text})


def comments(client: TestClient, booking: object) -> list[tuple[str, str]]:
    found = client.get(COMMENTS.format(booking))
    assert found.status_code == 200, found.text
    return [(c["author"], c["text"]) for c in found.json()]


def stored_comments(scheduler: Scheduler) -> list[tuple[str, str]]:
    with scheduler.db.session(TENANT_ID) as s:
        return [(c.author, c.text) for c in s.scalars(select(Comment).order_by(Comment.created_at, Comment.id))]


def test_the_plugins_models_match_its_revisions(database_url: str) -> None:
    engine = create_engine(database_url)
    try:
        assert schema_diff(engine, plugin="demo") == []
        assert schema_diff(engine) == []  # the core's history ignores the plugin's table
    finally:
        engine.dispose()


def test_bob_comments_on_a_microscope_booking_and_dana_reads_but_may_not_add(
    host: TestClient, report: SeedReport
) -> None:
    """Done when 1: Dana is a viewer in Lab equipment, and `demo.comment` joins the member preset, not viewer."""
    demo = {p["name"]: p for p in as_user(host, "dana").get(f"{API}/plugins").json()}["demo"]
    assert (demo["version"], demo["builtin"], demo["routes"], demo["permissions"]) == (
        "0.1.0",
        False,
        True,
        ["demo.comment"],
    )
    imaging = report.bookings["microscope_1_imaging"].id
    added = comment(as_user(host, "bob"), imaging, "Please leave the 40x objective in")
    assert added.status_code == 201, added.text
    assert (added.json()["author"], added.json()["booking_id"]) == ("bob", str(imaging))
    assert comments(as_user(host, "dana"), imaging) == [("bob", "Please leave the 40x objective in")]
    refused = comment(host, imaging, "Me too")
    assert (refused.status_code, refused.json()["code"]) == (403, "forbidden")


def test_a_booking_dana_may_not_see_has_no_comments_for_her(host: TestClient, report: SeedReport) -> None:
    sick = report.bookings["bob_sick"].id  # private: Dana isn't in Vacation at all
    assert as_user(host, "dana").get(COMMENTS.format(sick)).status_code == 403
    assert comment(host, sick, "Get well").status_code == 403


def test_the_action_asks_to_see_the_booking_too(database_url: str, report: SeedReport) -> None:
    """Chris holds `demo.comment` in Vacation (staff are members there), but Bob's sick day is private: Chris may not
    see it, so the action refuses him, whoever read the booking (M4 spec §5.3)."""
    sick = report.bookings["bob_sick"]
    judged = Scheduler(database_url, DemoHooks(), plugins=[plugin], load_entry_points=False)
    try:
        with judged.session(TENANT_ID, USERS["bob"]) as s:
            s.authorize("demo.comment", sick)  # his own
        with judged.session(TENANT_ID, USERS["chris"]) as s, pytest.raises(Forbidden):
            s.authorize("demo.comment", sick)
    finally:
        judged.db.engine.dispose()


def test_presets_made_before_the_plugin_catch_up_and_what_alice_took_off_stays_off(
    database_url: str, host: TestClient
) -> None:
    """Done when 2: the sample made without the plugin, as a tenant seeded before it was installed."""
    before = Scheduler(database_url, load_entry_points=False)
    try:
        report = seed(before, today=TODAY)
    finally:
        before.db.engine.dispose()
    imaging = report.bookings["microscope_1_imaging"].id
    assert comment(as_user(host, "bob"), imaging, "Hello").status_code == 403  # Member lacks demo.comment

    alice = as_user(host, "alice")
    caught_up = {r["preset"]: r for r in alice.post(f"{API}/roles/presets").json()}
    assert {preset: r["gained"] for preset, r in caught_up.items()} == {
        "viewer": [],
        **{preset: ["demo.comment"] for preset in ("member", "planner", "approver", "admin", "owner")},
    }
    approver = caught_up["approver"]
    taken_off = alice.patch(f"{API}/roles/{approver['id']}", json={"permissions": list(PRESETS["approver"])})
    assert taken_off.status_code == 200, taken_off.text
    again = {r["preset"]: r for r in alice.post(f"{API}/roles/presets").json()}
    assert (again["approver"]["permissions"], again["approver"]["gained"]) == (list(PRESETS["approver"]), [])
    assert comment(as_user(host, "bob"), imaging, "Hello").status_code == 201


def test_deleting_a_booking_deletes_its_comments(host: TestClient, scheduler: Scheduler, report: SeedReport) -> None:
    """Done when 3: through the key that cascades, on the library's SQLite engine with foreign keys on."""
    imaging = report.bookings["microscope_1_imaging"].id
    assert comment(as_user(host, "bob"), imaging, "Booked for the imaging course").status_code == 201
    assert as_user(host, "alice").delete(f"{API}/bookings/{imaging}").status_code == 204
    assert stored_comments(scheduler) == []


def test_alices_decision_on_bobs_vacation_becomes_a_comment(app: FastAPI, host: TestClient, report: SeedReport) -> None:
    """Done when 3: the handler hears the approval and comments as the plugin. Not with Alice's comment: everyone who
    may see the booking reads the plugin's comments, and the core shows a decision's comment only to those involved and
    to approvers (M3), in the booking's history."""
    request = report.requests["bob_vacation"].id
    approved = as_user(host, "alice").post(f"{API}/bookings/{request}/approve", json={"comment": "Enjoy!"})
    assert approved.status_code == 200, approved.text
    assert comments(host, request) == []  # not yet: the worker runs the handler
    # The handler's job, and the core's that makes the write's notices (M7 spec §2.2: the host has get_user).
    assert scheduler_of(app).run_due_jobs() == JobsRun(done=2, retried=0, failed=0)
    assert comments(host, request) == [("plugin:demo", "alice approved this booking")]
    assert comments(as_user(host, "bob"), request) == [("plugin:demo", "alice approved this booking")]


def test_the_handler_skips_a_booking_deleted_before_it_ran(scheduler: Scheduler, report: SeedReport) -> None:
    request = report.requests["bob_vacation"].id
    with scheduler.session(TENANT_ID, USERS["alice"]) as s:
        s.bookings.approve(request, "Enjoy!")
        s.bookings.delete(request)
    assert scheduler.run_due_jobs() == JobsRun(done=1, retried=0, failed=0)
    assert stored_comments(scheduler) == []


def test_the_handler_comments_once_on_an_event_it_hears_twice(scheduler: Scheduler, report: SeedReport) -> None:
    """A handler may get an event twice (a lease ran out, M4 spec §4.2): the comment keeps the event's id."""
    with scheduler.session(TENANT_ID, USERS["alice"]) as s:
        s.bookings.decline(report.requests["bob_vacation"].id, "Team offsite that week")
    assert scheduler.run_due_jobs() == JobsRun(done=1, retried=0, failed=0)
    with scheduler.db.session("any") as session:  # the job runs again, as when its lease ran out
        [job] = session.scalars(select(Job).where(Job.kind == "demo.decisions"))
        job.status, job.run_at, job.locked_until, job.finished_at = "queued", datetime.now(UTC), None, None
        session.commit()
    assert scheduler.run_due_jobs() == JobsRun(done=1, retried=0, failed=0)
    assert stored_comments(scheduler) == [("plugin:demo", "alice declined this booking")]


# --- the commands (done when 4) -------------------------------------------------------------------------------------


def cli(*args: str, url: str) -> list[str]:
    return [sys.executable, "-m", "open_scheduler.cli", *args, "--url", url, "--plugin", PLUGIN]


def lines_of(stream: IO[str]) -> "queue.Queue[str]":
    """The lines a child process writes, read in a thread so a test can wait for one with a timeout."""
    lines: queue.Queue[str] = queue.Queue()

    def read() -> None:
        for line in stream:
            lines.put(line)
        lines.put("")  # the end

    threading.Thread(target=read, daemon=True).start()
    return lines


def test_db_upgrade_creates_the_plugins_table_in_its_own_history(tmp_path: Path) -> None:
    url = f"sqlite:///{tmp_path / 'fresh.db'}"
    done = subprocess.run(cli("db", "upgrade", url=url), capture_output=True, text=True, timeout=120, check=False)
    assert done.returncode == 0, done.stderr
    assert done.stdout.startswith("database is up to date (open-scheduler ")
    assert done.stdout.endswith(", demo 0001, ics 0001)\n")  # the plugins' histories, by name
    engine = create_engine(url)
    try:
        assert {"osp_demo_comment", "osp_demo_alembic_version"} <= set(inspect(engine).get_table_names())
    finally:
        engine.dispose()


def test_a_worker_of_its_own_runs_the_handler_and_stops_on_sigterm(database_url: str, report: SeedReport) -> None:
    environment = {key: value for key, value in os.environ.items() if not key.startswith("OPEN_SCHEDULER_")}
    process = subprocess.Popen(
        cli("worker", url=database_url),
        env=environment,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        assert process.stdout is not None
        out = lines_of(process.stdout)
        assert out.get(timeout=60) == (
            "worker started (plugins csv, demo, ics, notices; events kept 30d; notices kept 90d; webhook timeout 15s)\n"
        )
        deciding = Scheduler(database_url, DemoHooks(), plugins=[plugin], load_entry_points=False)
        try:
            with deciding.session(TENANT_ID, USERS["alice"]) as s:  # a process that runs the plugin queues its jobs
                s.bookings.approve(report.requests["bob_vacation"].id, "Enjoy!")
            deadline = time.monotonic() + 30
            while not stored_comments(deciding):  # the worker checks for new jobs every 5 seconds
                assert time.monotonic() < deadline, "the worker didn't run the handler"
                time.sleep(0.1)
            assert stored_comments(deciding) == [("plugin:demo", "alice approved this booking")]
        finally:
            deciding.db.engine.dispose()
        process.send_signal(signal.SIGTERM)
        assert out.get(timeout=60) == "worker stopped\n"
        assert process.wait(timeout=60) == 0
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()
    assert process.stderr is not None
    assert "Traceback" not in process.stderr.read()


def tables_of(path: Path) -> set[str]:
    database = Database(f"sqlite:///{path}")
    try:
        return set(inspect(database.engine).get_table_names())
    finally:
        database.engine.dispose()


def test_the_demo_seed_migrates_with_the_plugin(tmp_path: Path) -> None:
    """`demo-seed` migrates with the plugin, so the demo's database has its table."""
    path = tmp_path / "demo.db"
    assert seed_main(["--db", str(path), "--today", TODAY.isoformat()]) == 0
    assert "osp_demo_comment" in tables_of(path)


def test_the_demo_host_migrates_with_the_plugin(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, elements_dir: Path
) -> None:
    """`demo-host` too, on a database `demo-seed` never touched."""
    monkeypatch.setattr(demo_app, "ELEMENTS_DIR", elements_dir)

    def run(app: object, **options: Any) -> None:
        pass

    monkeypatch.setattr(demo_app.uvicorn, "run", run)
    path = tmp_path / "new.db"
    assert demo_app.main(["--db", str(path)]) == 0
    assert "osp_demo_comment" in tables_of(path)


# --- part B: a field type and a rule kind -----------------------------------------------------------------------------


def test_done_when_5_the_allocation_ticket(host: TestClient, report: SeedReport) -> None:
    """Allocation's `ticket` is the demo's field type. Alice, who plans Projects (nobody else may book there), saves
    `OPS-12` and is refused `12`."""
    apollo = report.bookings["bob_apollo"]
    third_monday = report.monday + timedelta(days=14)
    body = {
        "booking_type_id": str(apollo.booking_type_id),
        "start": berlin(third_monday).isoformat(),
        "end": berlin(third_monday + timedelta(days=1)).isoformat(),
        "resources": [{"resource_id": str(apollo.resources[0].resource_id)}],
    }
    alice = as_user(host, "alice")
    saved = alice.post(f"{API}/bookings", json={**body, "fields": {"ticket": "OPS-12"}})
    assert saved.status_code == 201, saved.text
    assert saved.json()["fields"] == {"ticket": "OPS-12"}
    refused = alice.post(f"{API}/bookings", json={**body, "fields": {"ticket": "12"}})
    assert refused.status_code == 422
    assert [(e["code"], e["path"]) for e in refused.json()["errors"]] == [("demo.ticket.invalid", ["fields", "ticket"])]
    assert {b.description: b.fields for b in report.bookings.values() if b.fields.get("ticket")} == {
        "Project Apollo": {"ticket": "APO-7"},
        "Project Zephyr": {"ticket": "ZEP-3"},
        "Website redesign": {"ticket": "WEB-42"},
    }


def test_done_when_6_on_call_only_on_weekends(host: TestClient, report: SeedReport) -> None:
    """On-call's rule takes Saturdays and Sundays. Bob's shift moved to a Tuesday is refused; Alice, who may override
    the type's rules, saves it, marked."""
    shift = report.bookings["bob_on_call"]
    tuesday = report.monday + timedelta(days=8)
    moved = {"start": berlin(tuesday, 17).isoformat(), "end": berlin(tuesday + timedelta(days=1), 9).isoformat()}
    refused = as_user(host, "bob").patch(f"{API}/bookings/{shift.id}", json=moved)
    assert refused.status_code == 422, refused.text
    assert [(e["code"], e["path"], e["params"]) for e in refused.json()["errors"]] == [
        ("demo.weekdays.outside", ["start"], {"days": ["sat", "sun"]})
    ]
    saved = as_user(host, "alice").patch(f"{API}/bookings/{shift.id}", json={**moved, "override_rules": True})
    assert saved.status_code == 200, saved.text
    assert [(w["code"], w["overridden"]) for w in saved.json()["warnings"]] == [("demo.weekdays.outside", True)]


def test_every_seeded_on_call_shift_lies_on_a_weekend(report: SeedReport) -> None:
    """The seed never overrides: each shift runs from a Saturday into the Monday, Berlin time, ending at midnight."""
    for key in ("bob_on_call", "alice_on_call"):
        shift = report.bookings[key]
        assert shift.warnings == [] or [w.overridden for w in shift.warnings] == [False]
        start = shift.start.astimezone(ZoneInfo(TIME_ZONE))
        assert (start.weekday(), (shift.end - shift.start).days) == (5, 2)


def test_the_plugin_lists_its_types_kinds_and_texts(host: TestClient) -> None:
    dana = as_user(host, "dana")
    english = {p["name"]: p for p in dana.get(f"{API}/plugins").json()}["demo"]
    assert (english["field_types"], english["rule_kinds"]) == (["demo.ticket"], ["demo.weekdays"])
    assert english["messages"] == {
        "demo.ticket.invalid": "A ticket looks like ABC-123",
        "demo.weekdays.outside": "On-call shifts only on {days}",
        **weekday_texts("en"),
    }
    german = {p["name"]: p for p in dana.get(f"{API}/plugins", params={"locale": "de"}).json()}["demo"]
    assert german["messages"] == {
        "demo.ticket.invalid": "Ein Ticket sieht so aus: ABC-123",
        "demo.weekdays.outside": "Bereitschaft nur am {days}",
        **weekday_texts("de"),
    }


def test_a_ticket_pattern_is_letters_digits_and_text_not_a_regular_expression() -> None:
    """An admin writes the pattern, so it's no regular expression, which some make slow or huge to compile or match:
    `A` is a capital letter, `9` a digit, `+` after either one or more of them, any other character itself."""
    default = TicketSettings()
    assert default.pattern == "A+-9+"
    assert [check_ticket(ticket, default) for ticket in ("OPS-12", "APO-7", "WEB-42")] == [None, None, None]
    refused = ("demo.ticket.invalid", {"pattern": "A+-9+"})
    for wrong in ("12", "ops-12", "OPS-", "OPS-12x", "OPS--12", "OPS-12" + "1" * 95, 12):  # 101 characters, a number
        assert check_ticket(wrong, default) == refused, wrong
    three = TicketSettings(pattern="AAA-9+")
    assert (check_ticket("APO-7", three), check_ticket("AP-7", three) is None) == (None, False)
    braces = TicketSettings(pattern="A{3}")  # a capital letter between braces, not three of them
    assert (check_ticket("B{3}", braces), check_ticket("AAA", braces) is None) == (None, False)


def test_a_ticket_pattern_that_one_pass_couldnt_match_is_refused() -> None:
    """A `+` follows `A` or `9`, and a run can't be followed by what it would take, so one pass matches any pattern;
    a pattern has at most 40 characters."""
    for broken in ("A+A", "A+B-9", "9+9", "9+5", "A++", "+A", "-+", "A" * 41, ""):
        with pytest.raises(ValidationError):
            TicketSettings(pattern=broken)
    huge_as_regex = TicketSettings(pattern="((a{300}){300}){300}")  # gigabytes to compile as a regular expression
    assert check_ticket(huge_as_regex.pattern, huge_as_regex) is None  # here it's text, which matches itself


def test_without_the_plugin_the_sample_has_no_tickets_and_no_weekdays_rule(database_url: str) -> None:
    """As for a tenant seeded before the plugin was installed."""
    before = Scheduler(database_url, load_entry_points=False)
    try:
        report = seed(before, today=TODAY)
        with before.session(TENANT_ID, USERS["alice"]) as s:
            allocation = s.booking_types.get(report.bookings["bob_apollo"].booking_type_id)
            on_call = s.booking_types.get(report.bookings["bob_on_call"].booking_type_id)
    finally:
        before.db.engine.dispose()
    assert (allocation.field_defs, on_call.rules) == ([], [])
    assert all(b.fields == {} for key, b in report.bookings.items() if key != "bob_sick")


# --- part E: a template pack ------------------------------------------------------------------------------------------


def test_done_when_11_the_meeting_rooms_template(host: TestClient, report: SeedReport) -> None:
    """The demo's pack, listed with its plugin and in German; a dry run keeps nothing; applied, the samples that land on
    working days are on the new workspace's timeline, and the others are warnings (they're relative to today)."""
    alice = as_user(host, "alice")
    demo = {p["name"]: p for p in alice.get(f"{API}/plugins").json()}["demo"]
    assert demo["templates"] == ["demo.meeting_rooms"]
    [german] = alice.get(f"{API}/templates", params={"locale": "de"}).json()
    assert (german["id"], german["name"]) == ("demo.meeting_rooms", "Besprechungsräume")
    assert [(p["key"], p["label"], p["required"]) for p in german["parameters"]] == [("seats", "Plätze pro Raum", True)]
    before = alice.get(f"{API}/workspaces", params={"limit": 100}).json()["items"]
    body = {"template": "demo.meeting_rooms", "parameters": {"seats": 8}}
    dry = alice.post(f"{API}/templates/apply", json={**body, "dry_run": True})
    assert dry.status_code == 200, dry.text
    assert alice.get(f"{API}/workspaces", params={"limit": 100}).json()["items"] == before
    applied = alice.post(f"{API}/templates/apply", json=body)
    assert applied.status_code == 201, applied.text
    made = applied.json()
    assert made["workspace"]["name"] == "Meeting rooms"
    now = datetime.now(UTC)
    window = {"from": now.isoformat(), "to": (now + timedelta(days=16)).isoformat()}  # the samples are next week
    shown = alice.get(f"{API}/workspaces/{made['workspace']['id']}/timeline", params=window).json()["bookings"]
    left_out = [w for w in made["warnings"] if w["left_out"]]
    assert len(shown) + len(left_out) == 2
    for booking in shown:
        assert datetime.fromisoformat(booking["start"]).astimezone(ZoneInfo(TIME_ZONE)).weekday() < 5
    assert all(w["path"][:2] == ["template", "bookings"] for w in left_out)

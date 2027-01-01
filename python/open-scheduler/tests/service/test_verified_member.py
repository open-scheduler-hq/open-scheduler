"""The host's optional `verified_member_by_email` and `get_user`, as plugins ask them (M10 spec §4.2): from a request's
session or a job's, never inside an operation, and a wrong answer counts as none."""

from datetime import UTC, datetime, timedelta, timezone
from typing import Any

import pytest
from fastapi import Request

from open_scheduler.hooks import AuthCheck, User
from open_scheduler.permissions import decide
from open_scheduler.plugins import JobKind, Running, hookimpl, queue
from open_scheduler.service import Scheduler
from open_scheduler.storage import Database

from .series_build import Clock


class Host:
    """Hooks with `get_user` (Ann and Bo exist) and `verified_member_by_email` answering `answer`."""

    def __init__(self, answer: object = "u-ann") -> None:
        self.answer = answer
        self.asked: list[tuple[str, str]] = []

    def get_tenant_id(self, request: Request) -> str:
        return "acme"

    def get_current_user(self, request: Request) -> User | None:
        return None

    def authorize(self, check: AuthCheck) -> bool:
        return decide(check)

    def get_user(self, tenant_id: str, user_id: str) -> User | None:
        return User(id=user_id, display_name=user_id) if user_id in ("u-ann", "u-bo") else None

    def verified_member_by_email(self, tenant_id: str, email: str) -> object:
        self.asked.append((tenant_id, email))
        if isinstance(self.answer, Exception):
            raise self.answer
        return self.answer


class Plain:
    """Hooks without either lookup."""

    def get_tenant_id(self, request: Request) -> str:
        return "acme"

    def get_current_user(self, request: Request) -> User | None:
        return None

    def authorize(self, check: AuthCheck) -> bool:
        return decide(check)


class Asking:
    """A plugin whose job asks the lookups and records the answers."""

    OPEN_SCHEDULER_NAME = "asking"
    OPEN_SCHEDULER_REQUIRES = ">=0"

    def __init__(self) -> None:
        self.answers: list[Any] = []

    def ask(self, running: Running) -> None:
        session = running.session
        self.answers.append((session.verified_member_by_email("ann@x.example"), session.known_user("u-bo")))

    @hookimpl
    def job_kinds(self) -> list[JobKind]:
        return [JobKind("asking.ask", self.ask)]


ANN = User(id="u-ann", display_name="Ann")


def test_a_host_without_the_hooks_answers_none(db: Database) -> None:
    scheduler = Scheduler(db, Plain(), load_entry_points=False)
    with scheduler.session("acme", ANN) as session:
        assert session.verified_member_by_email("ann@x.example") is None
        assert session.known_user("u-ann") is False
        assert session.gone_user("u-ann") is False  # it can't say


def test_the_hook_is_asked_with_the_sessions_tenant(db: Database) -> None:
    host = Host()
    scheduler = Scheduler(db, host, load_entry_points=False)
    with scheduler.session("acme", ANN) as session:
        assert session.verified_member_by_email("ann@x.example") == "u-ann"
        assert session.known_user("u-bo") is True
        assert session.known_user("u-zed") is False
        assert session.known_user("open-scheduler") is False  # the library's own
        gone = [session.gone_user(user) for user in ("u-bo", "u-zed", "open-scheduler")]
        assert gone == [False, True, False]
    assert host.asked == [("acme", "ann@x.example")]


@pytest.mark.parametrize("answer", [RuntimeError("down"), 42, "", "open-scheduler", "plugin:x"])
def test_a_wrong_answer_counts_as_none(db: Database, answer: object) -> None:
    scheduler = Scheduler(db, Host(answer), load_entry_points=False)
    with scheduler.session("acme", ANN) as session:
        assert session.verified_member_by_email("ann@x.example") is None


def test_asking_inside_an_operation_is_refused(db: Database) -> None:
    scheduler = Scheduler(db, Host(), load_entry_points=False)
    with scheduler.session("acme", ANN) as session:
        with session.write(), pytest.raises(RuntimeError):
            session.verified_member_by_email("ann@x.example")
        with session.read(), pytest.raises(RuntimeError):
            session.known_user("u-ann")


def test_a_job_can_ask(db: Database) -> None:
    asking = Asking()
    scheduler = Scheduler(db, Host(), plugins=[asking], load_entry_points=False, clock=Clock())
    with scheduler.session("acme", ANN) as session, session.write() as s:
        queue(s, "asking.ask", {})
    scheduler.run_due_jobs()
    assert asking.answers == [("u-ann", True)]


def test_a_session_tells_the_schedulers_time(db: Database) -> None:
    fixed = datetime(2027, 3, 1, 9, 30, tzinfo=timezone(timedelta(hours=1)))
    scheduler = Scheduler(db, Host(), load_entry_points=False, clock=lambda: fixed)
    with scheduler.session("acme", ANN) as session:
        assert session.now() == datetime(2027, 3, 1, 8, 30, tzinfo=UTC)


def test_finds_members_says_whether_the_host_answers(db: Database) -> None:
    with Scheduler(db, Host(), load_entry_points=False).session("acme", ANN) as session:
        assert session.finds_members() is True
        with session.read():
            assert session.finds_members() is True  # asks no hook: allowed inside an operation
    with Scheduler(db, Plain(), load_entry_points=False).session("acme", ANN) as session:
        assert session.finds_members() is False


def test_a_lookup_that_fails_calls_nobody_gone(db: Database) -> None:
    class Failing(Host):
        def get_user(self, tenant_id: str, user_id: str) -> User | None:
            raise RuntimeError("no connection")

    with Scheduler(db, Failing(), load_entry_points=False).session("acme", ANN) as session:
        assert session.gone_user("u-zed") is False
        assert session.known_user("u-bo") is False

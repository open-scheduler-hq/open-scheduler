"""A plugin's reminder about a workspace (M10 spec §3.12): `workspaces.remind` emits `workspace.reminded`, only for a
plugin, and its notice kind tells the users it names and the workspace's admins. What it's about stays on the server."""

import json
import uuid
from collections.abc import Iterator, Sequence
from typing import Any

import pytest
from sqlalchemy import select

from open_scheduler.errors import Forbidden
from open_scheduler.hooks import User
from open_scheduler.plugins import (
    JobKind,
    NoticeContext,
    NoticeDraft,
    NoticeKind,
    PluginError,
    Running,
    hookimpl,
    queue,
)
from open_scheduler.schemas import EventOut, NoticeItem, WebhookIn
from open_scheduler.service import Scheduler
from open_scheduler.storage import Database
from open_scheduler.storage.models import Event, NoticeRecipient

from .privacy_build import hookless
from .receivers import Receiver
from .series_build import Clock
from .test_handover import NOW, Hooks, Lab
from .test_live_ops import watch

SECRET = "certificate:mia:2027-01-20"


def _nudge(running: Running) -> None:
    payload = running.job.payload
    running.session.workspaces.remind(uuid.UUID(str(payload["workspace_id"])), about=str(payload["about"]))


def _make(context: NoticeContext) -> Sequence[NoticeDraft]:
    assert context.about is not None
    _, person, until = context.about.split(":")
    values = {"person": person, "until": until, "thing": "Laser"}
    return [NoticeDraft("workspace", context.event.subject_id, (person, "admins"), values=values)]


class Pings:
    OPEN_SCHEDULER_NAME = "pings"
    OPEN_SCHEDULER_REQUIRES = ">=0"

    def __init__(self, **kind: Any) -> None:
        self._kind: dict[str, Any] = {
            "values": ("person", "until", "thing"),
            "user_values": ("person",),
            "date_values": ("until",),
            **kind,
        }

    @hookimpl
    def job_kinds(self) -> list[JobKind]:
        return [JobKind("pings.nudge", _nudge)]

    @hookimpl
    def notice_kinds(self) -> list[NoticeKind]:
        return [NoticeKind("pings.ending", ("workspace.reminded",), _make, **self._kind)]

    @hookimpl
    def messages(self) -> dict[str, dict[str, str]]:
        return {
            "en": {"pings.ending.title": "{person}: {thing} ends", "pings.ending.line.1": "Last day: {until}"},
            "de": {"pings.ending.title": "{person}: {thing} endet", "pings.ending.line.1": "Letzter Tag: {until}"},
        }


@pytest.fixture
def clock() -> Clock:
    return Clock(NOW)


@pytest.fixture
def hooks() -> Hooks:
    return Hooks()


@pytest.fixture
def receiver() -> Iterator[Receiver]:
    found = Receiver()
    yield found
    found.close()


@pytest.fixture
def scheduler(db: Database, hooks: Hooks, clock: Clock) -> Scheduler:
    return Scheduler(db, hooks, clock=clock, plugins=[Pings()], load_entry_points=False)


@pytest.fixture
def lab(db: Database) -> Lab:
    with hookless(db) as setup:
        return Lab(setup)


def _nudged(scheduler: Scheduler, lab: Lab, about: str = SECRET, tenant: str = "acme") -> None:
    with scheduler.session(tenant, User(id="alice")) as s, s.write() as w:
        queue(w, "pings.nudge", {"workspace_id": str(lab.ws.id), "about": about})
    scheduler.run_due_jobs()


def _inbox(scheduler: Scheduler, user: str, locale: str = "en") -> list[NoticeItem]:
    with scheduler.session("acme", User(id=user)) as s:
        return [n for n in s.notices.list(locale=locale).items if n.kind == "pings.ending"]


def _events(db: Database, tenant: str = "acme") -> list[Event]:
    with db.session(tenant) as session:
        return list(session.scalars(select(Event).where(Event.type == "workspace.reminded")))


def test_a_plugin_job_reminds_about_a_workspace(scheduler: Scheduler, db: Database, lab: Lab) -> None:
    _nudged(scheduler, lab)
    [event] = _events(db)
    assert (event.subject_id, event.workspace_id, event.actor) == (lab.ws.id, lab.ws.id, "plugin:pings")
    with scheduler.session("acme", User(id="alice")) as s:
        assert s.workspaces.get(lab.ws.id) == lab.ws  # its updated_at too


def test_a_user_session_may_not_remind(scheduler: Scheduler, lab: Lab) -> None:
    with scheduler.session("acme", User(id="alice")) as s, pytest.raises(Forbidden) as refused:
        s.workspaces.remind(lab.ws.id, about="x")
    assert refused.value.code == "plugin.only"


def test_reminding_about_another_tenants_workspace_is_not_found(scheduler: Scheduler, db: Database, lab: Lab) -> None:
    _nudged(scheduler, lab, tenant="beta")
    assert _events(db) == [] and _events(db, "beta") == []


def test_about_never_leaves_the_server(scheduler: Scheduler, lab: Lab) -> None:
    _nudged(scheduler, lab)
    with scheduler.session("acme", User(id="alice")) as s:
        shown = [e for e in s.events.list(after=0, limit=200).items if e.type == "workspace.reminded"]
    assert len(shown) == 1 and isinstance(shown[0], EventOut)
    assert "certificate" not in json.dumps(shown[0].model_dump(mode="json"))


def test_a_webhook_gets_the_event_without_what_its_about(
    db: Database, hooks: Hooks, clock: Clock, lab: Lab, receiver: Receiver
) -> None:
    scheduler = Scheduler(
        db, hooks, clock=clock, plugins=[Pings()], load_entry_points=False, webhooks_allow_private_networks=True
    )
    with hookless(db) as setup:
        setup.webhooks.create(WebhookIn(url=f"{receiver.url}/in", events=["workspace.reminded"]))
    _nudged(scheduler, lab)
    scheduler.run_due_jobs()
    [got] = receiver.received
    assert json.loads(got.body)["type"] == "workspace.reminded"
    assert b"certificate" not in got.body and b"2027-01-20" not in got.body


def test_a_live_timeline_doesnt_reload_for_it(scheduler: Scheduler, lab: Lab) -> None:
    with scheduler.session("acme", User(id="alice")) as s:
        after = s.events.list().last_seq
        _nudged(scheduler, lab)
        assert s.events.list().last_seq > after
        assert [ops for ops in watch(s, lab.ws, after) if ops] == []


def test_the_notice_goes_to_the_user_named_and_the_admins(scheduler: Scheduler, db: Database, lab: Lab) -> None:
    _nudged(scheduler, lab)
    with db.session("acme") as session:
        told = sorted(session.scalars(select(NoticeRecipient.user_id)))
    assert told == ["alice", "mia"]  # not Hank, who approves, nor Max, a member


def test_an_admin_who_is_the_person_named_hears_once(scheduler: Scheduler, db: Database, lab: Lab) -> None:
    _nudged(scheduler, lab, "certificate:alice:2027-01-20")
    with db.session("acme") as session:
        assert list(session.scalars(select(NoticeRecipient.user_id))) == ["alice"]


def test_one_who_cant_view_the_workspace_gets_none(scheduler: Scheduler, db: Database, lab: Lab) -> None:
    _nudged(scheduler, lab, "certificate:stranger:2027-01-20")
    with db.session("acme") as session:
        assert list(session.scalars(select(NoticeRecipient.user_id))) == ["alice"]


def test_values_show_a_name_and_a_day_in_the_readers_language(scheduler: Scheduler, lab: Lab) -> None:
    _nudged(scheduler, lab)
    [mine] = _inbox(scheduler, "mia")
    assert (mine.subject_kind, mine.subject_id, mine.level, mine.subject) == ("workspace", lab.ws.id, "full", None)
    assert mine.title == "Mia: Laser ends"
    assert "2027" in mine.lines[0] and "2027-01-20" not in mine.lines[0]
    [german] = _inbox(scheduler, "mia", "de")
    assert german.title == "Mia: Laser endet"
    assert "Januar 2027" in german.lines[0]


def test_after_losing_the_workspace_the_notice_shows_no_values(scheduler: Scheduler, db: Database, lab: Lab) -> None:
    _nudged(scheduler, lab)
    with hookless(db) as setup:
        for given in setup.role_assignments.list(workspace_id=lab.ws.id).items:
            if given.principal.id == "mia":
                setup.role_assignments.delete(given.id)
    [mine] = _inbox(scheduler, "mia")
    assert mine.level == "ids"
    assert "Mia" not in mine.title and "Laser" not in mine.title and mine.lines == []


@pytest.mark.parametrize("key", ["user_values", "date_values"])
def test_the_named_values_must_be_values(db: Database, key: str) -> None:
    with pytest.raises(PluginError, match=key):
        Scheduler(db, Hooks(), plugins=[Pings(**{key: ("other",)})], load_entry_points=False)

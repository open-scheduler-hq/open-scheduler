"""Making notices (M7 spec §2.2–§2.4, §2.6–§2.7): one `notices.make` job per write whose events a notice kind hears,
queued only by a scheduler whose hooks have `get_user`; it resolves each draft's audiences, leaves out the actor and the
library's ids, checks each recipient as the API would, and stores the notice, its recipients and their deliveries in
one write. It runs twice without adding anything."""

import logging
import time
import uuid
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select, update

from open_scheduler.plugins import (
    JobKind,
    NoticeContext,
    NoticeDraft,
    NoticeKind,
    PluginError,
    Plugins,
    Running,
    hookimpl,
    queue,
)
from open_scheduler.service import Scheduler, jobs
from open_scheduler.storage import Database
from open_scheduler.storage.models import Event, Job

from . import notice_build as nb
from .notice_build import DirectoryHost, Host, NoGetUser, Office, Pings, PreferringHost, as_user, book

MAKE = "notices.make"
NOW = datetime(2026, 12, 7, tzinfo=UTC)


@pytest.fixture
def office(db: Database) -> Office:
    return nb.make_office(db)


def scheduler(db: Database, hooks: object | None, pings: Pings) -> Scheduler:
    return Scheduler(db, hooks, plugins=[pings], load_entry_points=False, disabled_plugins=["notices"])  # pyright: ignore[reportArgumentType]


# --- failing closed ---------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("hooks", [None, NoGetUser()], ids=["no hooks", "no get_user"])
def test_without_get_user_no_notice_is_queued(db: Database, office: Office, hooks: object | None) -> None:
    with as_user(scheduler(db, hooks, Pings()), "alice") as alice:
        book(alice, office.meeting, office.bob, booked_for="bob")
    assert nb.notice_jobs(db) == []


def test_a_scheduler_without_get_user_never_claims_a_notice_job(db: Database, office: Office) -> None:
    with as_user(scheduler(db, Host(), Pings()), "alice") as alice:
        book(alice, office.meeting, office.bob, booked_for="bob")
    (job,) = nb.notice_jobs(db)
    assert job.kind == MAKE
    for hooks in (None, NoGetUser()):
        bare = scheduler(db, hooks, Pings())
        assert MAKE not in bare.kinds
        bare.run_due_jobs()
    (job,) = nb.notice_jobs(db)
    assert (job.status, job.attempts) == ("queued", 0)


def test_a_worker_without_get_user_says_notice_jobs_wait_for_one_with_it(
    db: Database, office: Office, caplog: pytest.LogCaptureFixture
) -> None:
    """The review of part A: `open-scheduler worker` beside an API with `run_jobs=False` leaves notices undelivered;
    its log says so at start and daily, instead of failing them silently 30 days later."""
    caplog.set_level(logging.INFO, logger="open_scheduler")
    with as_user(scheduler(db, Host(), Pings()), "alice") as alice:
        book(alice, office.meeting, office.bob, booked_for="bob")
    for hooks in (None, NoGetUser()):
        caplog.clear()
        bare = scheduler(db, hooks, Pings())
        bare.start_worker(poll_every=timedelta(seconds=60))
        try:
            deadline = time.monotonic() + 5
            while "notice jobs wait" not in caplog.text:
                assert time.monotonic() < deadline, caplog.text
                time.sleep(0.02)
        finally:
            bare.stop_worker()
        assert "1 notice jobs wait for a worker whose hooks have get_user" in caplog.text
    caplog.clear()
    with_hooks = scheduler(db, Host(), Pings())
    with_hooks.start_worker(poll_every=timedelta(seconds=60))
    try:
        deadline = time.monotonic() + 5
        while "the worker pruned" not in caplog.text:
            assert time.monotonic() < deadline, caplog.text
            time.sleep(0.02)
    finally:
        with_hooks.stop_worker()
    assert "notice jobs wait" not in caplog.text


class Broken:
    """A plugin whose kind fails until `fixed`."""

    OPEN_SCHEDULER_NAME = "broken"
    OPEN_SCHEDULER_REQUIRES = ">=0"

    def __init__(self) -> None:
        self.fixed = False

    def _make(self, context: NoticeContext) -> Sequence[NoticeDraft]:
        if not self.fixed:
            raise RuntimeError("bug in a plugin's kind")
        return [NoticeDraft("booking", context.event.subject_id, ("people",))]

    @hookimpl
    def notice_kinds(self) -> list[NoticeKind]:
        return [NoticeKind("broken.kind", ("booking.created",), self._make)]

    @hookimpl
    def messages(self) -> dict[str, dict[str, str]]:
        return {"en": {"broken.kind.title": "x"}}


def test_a_failing_kind_holds_up_no_other_and_runs_again(db: Database, office: Office) -> None:
    """The review of part A: the other kinds' notices of the write are stored; the job runs again for the failing one
    alone, as M4's handlers each have a job of their own."""
    broken = Broken()
    host = Scheduler(db, Host(), plugins=[broken], load_entry_points=False, clock=lambda: NOW)
    with as_user(host, "dana") as dana:
        book(dana, office.meeting, office.bob, booked_for="bob")
    nb.make_notices(host)
    assert [n.kind for n in nb.notices(db)] == ["booking.booked_for_you"]
    (job,) = nb.notice_jobs(db, MAKE)
    assert (job.status, job.attempts) == ("queued", 1)
    broken.fixed = True
    with db.system_session() as s:
        s.execute(update(Job).where(Job.id == job.id).values(run_at=NOW))
        s.commit()
    nb.make_notices(host)
    assert sorted(n.kind for n in nb.notices(db)) == ["booking.booked_for_you", "broken.kind"]
    (job,) = nb.notice_jobs(db, MAKE)
    assert job.status == "done"


def test_a_plugin_cant_queue_a_notice_job(db: Database) -> None:
    with (
        as_user(scheduler(db, Host(), Pings()), "alice") as alice,
        alice.write() as s,
        pytest.raises(ValueError, match="unknown job kind"),
    ):
        queue(s, MAKE, {"write_id": str(uuid.uuid4())})


class Impostor:
    OPEN_SCHEDULER_NAME = "notices"
    OPEN_SCHEDULER_REQUIRES = ">=0"

    @hookimpl
    def job_kinds(self) -> list[JobKind]:
        return [JobKind(MAKE, lambda running: None)]


def test_no_plugin_declares_the_cores_notice_job(db: Database) -> None:
    with pytest.raises(PluginError, match=r"plugin 'notices'.*notices\.make"):
        Plugins([Impostor()], load_entry_points=False)


def test_a_plugin_job_writing_in_a_process_with_get_user_makes_notices(db: Database, office: Office) -> None:
    class Booker:
        OPEN_SCHEDULER_NAME = "booker"
        OPEN_SCHEDULER_REQUIRES = ">=0"

        @hookimpl
        def job_kinds(self) -> list[JobKind]:
            return [JobKind("booker.book", self._book)]

        @staticmethod
        def _book(running: Running) -> None:
            book(running.session, office.meeting, office.bob, booked_for="bob")

    pings = Pings()
    host = Scheduler(db, Host(), plugins=[pings, Booker()], load_entry_points=False, disabled_plugins=["notices"])
    with as_user(host, "alice") as alice, alice.write() as s:
        queue(s, "booker.book", {})
    host.run_due_jobs()  # the plugin's job, then the notices it makes
    assert nb.recipients(db) == {"bob": True}


# --- recipients -------------------------------------------------------------------------------------------------------


def test_the_people_are_told_but_not_the_actor(db: Database, office: Office) -> None:
    host = scheduler(db, Host(), Pings())
    with as_user(host, "dana") as dana:  # a planner books for Bob, on Bob, and on Sam
        book(dana, office.meeting, office.bob, office.sam, booked_for="bob")
    nb.make_notices(host)
    (notice,) = nb.notices(db)
    assert (notice.kind, notice.actor, notice.subject_kind) == ("pings.booked", "dana", "booking")
    assert nb.recipients(db, notice) == {"bob": True, "sam": True}  # Bob once, though he's in it twice


def test_approvers_are_those_who_may_approve_it(db: Database, office: Office) -> None:
    host = scheduler(db, Host(), Pings(("approvers",)))
    with as_user(host, "bob") as bob:
        book(bob, office.leave, office.bob, booked_for="bob")
    with as_user(host, "sam") as sam:
        book(sam, office.leave, office.sam, booked_for="sam", day=1)  # Sam may approve his own, and is the actor
    nb.make_notices(host)
    first, second = nb.notices(db)
    assert set(nb.recipients(db, first)) == {"alice", "chris", "frank"}
    assert set(nb.recipients(db, second)) == {"alice", "chris", "frank"}


def test_a_self_approver_is_told_of_their_own_booking(db: Database, office: Office) -> None:
    host = scheduler(db, Host(), Pings(("approvers",)))
    with as_user(host, "dana") as dana:  # a planner books Sam's leave
        book(dana, office.leave, office.sam, booked_for="sam")
    nb.make_notices(host)
    assert set(nb.recipients(db)) == {"alice", "chris", "frank", "sam"}


def test_a_private_booking_reaches_only_approvers_who_may_view_it(db: Database, office: Office) -> None:
    host = scheduler(db, Host(), Pings(("approvers",)))
    with as_user(host, "bob") as bob:
        book(bob, office.sick, office.bob, booked_for="bob")
    nb.make_notices(host)
    assert set(nb.recipients(db)) == {"alice"}  # Chris and Frank may not view sick leave


def test_audiences_are_united_in_one_notice(db: Database, office: Office) -> None:
    host = scheduler(db, Host(), Pings(("people", "approvers", "gina", "eve")))
    with as_user(host, "dana") as dana:
        book(dana, office.leave, office.bob, booked_for="bob")
    nb.make_notices(host)
    (notice,) = nb.notices(db)
    assert set(nb.recipients(db, notice)) == {"bob", "alice", "chris", "frank", "eve"}  # Gina may not view it


def test_unknown_users_and_the_librarys_ids_are_never_recipients(db: Database, office: Office) -> None:
    host = scheduler(db, Host(), Pings(("ghost", "plugin:x", "open-scheduler", "bob")))
    with as_user(host, "alice") as alice:
        book(alice, office.meeting, office.rooms[0])
    nb.make_notices(host)
    assert set(nb.recipients(db)) == {"bob"}


def test_groups_and_everyone_need_a_directory(db: Database, office: Office) -> None:
    with Scheduler(db, load_entry_points=False).session(nb.TENANT, nb.User(id="setup")) as s:
        approvers = next(r for r in s.roles.presets() if r.preset == "approver")
        nb.give(s, approvers.id, "group", "leads", office.ws)
    host = DirectoryHost()
    host.groups = {"leads": ["lea", "gina"]}
    host.known |= {"lea": nb.User(id="lea", groups=("leads",))}
    for hooks, day in ((Host(), 0), (host, 1)):  # recipients are found when the notice is made
        each = scheduler(db, hooks, Pings(("approvers",)))
        with as_user(each, "bob") as bob:
            book(bob, office.leave, office.bob, booked_for="bob", day=day)
        nb.make_notices(each)
    without, with_directory = nb.notices(db)
    assert set(nb.recipients(db, without)) == {"alice", "chris", "frank"}
    assert set(nb.recipients(db, with_directory)) == {"alice", "chris", "frank", "lea"}  # Gina isn't in "leads"


def test_more_than_1000_candidates_go_to_the_first_1000(
    db: Database, office: Office, caplog: pytest.LogCaptureFixture
) -> None:
    many = [f"u{n:04}" for n in range(1001)]
    with Scheduler(db, load_entry_points=False).session(nb.TENANT, nb.User(id="setup")) as s:
        viewers = next(r for r in s.roles.presets() if r.preset == "viewer")
        nb.give(s, viewers.id, "everyone", None, office.ws)
    host = Host()
    host.known |= {user: nb.User(id=user) for user in many}
    with as_user(scheduler(db, host, Pings()), "alice") as alice:
        book(alice, office.meeting, office.rooms[0])
    pings = Pings(tuple(many))
    caplog.set_level(logging.WARNING)
    nb.make_notices(scheduler(db, host, pings))
    assert sorted(nb.recipients(db)) == many[:1000]
    assert "1001 candidates" in caplog.text


# --- two phases ------------------------------------------------------------------------------------------------------


def test_running_twice_adds_nothing(db: Database, office: Office) -> None:
    host = scheduler(db, PreferringHost(), Pings(("people",)))
    with as_user(host, "alice") as alice:
        book(alice, office.meeting, office.bob, booked_for="bob")
    (job,) = nb.notice_jobs(db, MAKE)
    nb.make_notices(host)
    with db.system_session() as s:  # the same job again
        s.add(Job(id=uuid.uuid4(), tenant_id=nb.TENANT, kind=MAKE, payload=job.payload, run_at=_now(), attempts=0,
                  status="queued", created_at=_now()))  # fmt: skip
        s.commit()
    nb.make_notices(host)
    assert len(nb.notices(db)) == 1
    assert len(nb.recipients(db)) == 1
    assert len(nb.notice_jobs(db, "notices.pings.sms")) == 1


def test_a_failure_while_reading_stores_nothing_and_the_retry_makes_it_all(db: Database, office: Office) -> None:
    hooks = Host()
    host = scheduler(db, hooks, Pings(("people",)))
    with as_user(host, "alice") as alice:
        book(alice, office.meeting, office.bob, booked_for="bob")
    hooks.fail_lookups = 1
    nb.make_notices(host)
    assert nb.notices(db) == []
    (job,) = nb.notice_jobs(db, MAKE)
    assert (job.status, job.attempts) == ("queued", 1)
    with db.system_session() as s:
        failed = s.get(Job, job.id)
        assert failed is not None
        failed.run_at = _now()
        s.commit()
    nb.make_notices(host)
    assert nb.recipients(db) == {"bob": True}
    assert len(nb.notice_jobs(db, "notices.pings.sms")) == 1


def test_a_failure_while_storing_rolls_all_of_it_back(
    db: Database, office: Office, monkeypatch: pytest.MonkeyPatch
) -> None:
    host = scheduler(db, Host(), Pings(("people",)))
    with as_user(host, "alice") as alice:
        book(alice, office.meeting, office.bob, office.sam, booked_for="bob")
    real = jobs.queue_known
    calls = 0

    def second_fails(*args: object, **kw: object) -> object:
        nonlocal calls
        calls += 1
        if calls == 2:
            raise RuntimeError("the database went away")
        return real(*args, **kw)  # pyright: ignore[reportArgumentType]

    monkeypatch.setattr(jobs, "queue_known", second_fails)
    nb.make_notices(host)
    assert nb.notices(db) == []
    assert nb.recipients(db) == {}
    assert nb.notice_jobs(db, "notices.pings.sms") == []


def test_more_than_one_draft_per_event_and_kind_keeps_the_first(
    db: Database, office: Office, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.WARNING)
    host = scheduler(db, Host(), Pings(("people",), drafts=2))
    with as_user(host, "alice") as alice:
        book(alice, office.meeting, office.bob, booked_for="bob")
    nb.make_notices(host)
    assert len(nb.notices(db)) == 1
    assert "2 notices" in caplog.text


def test_a_write_whose_events_were_pruned_gives_up(db: Database, office: Office) -> None:
    host = scheduler(db, Host(), Pings())
    with as_user(host, "alice") as alice:
        book(alice, office.meeting, office.bob, booked_for="bob")
    with db.session(nb.TENANT) as s:
        for row in s.scalars(select(Event)):
            s.delete(row)
        s.commit()
    nb.make_notices(host)
    (job,) = nb.notice_jobs(db, MAKE)
    assert job.status == "failed"


def test_the_kind_sees_the_whole_write(db: Database, office: Office) -> None:
    pings = Pings()
    host = scheduler(db, Host(), pings)
    with as_user(host, "alice") as alice:
        book(alice, office.meeting, office.bob, booked_for="bob")
    nb.make_notices(host)
    (made,) = pings.made
    assert made.event.type == "booking.created"
    assert [e.id for e in made.write] == [made.event.id]
    assert made.event.write is not None
    assert made.session.user.id == "plugin:pings"


# --- preferences ------------------------------------------------------------------------------------------------------


def test_preferences_choose_each_recipients_channels(db: Database, office: Office) -> None:
    hooks = PreferringHost()
    hooks.wants = {"bob": ["pings.sms"], "sam": ["inbox", "nope"]}
    host = scheduler(db, hooks, Pings(("people", "chris")))
    with as_user(host, "alice") as alice:
        book(alice, office.meeting, office.bob, office.sam, booked_for="bob")
    nb.make_notices(host)
    assert nb.recipients(db) == {"bob": False, "sam": True, "chris": True}
    sent = {job.payload["user_id"] for job in nb.notice_jobs(db, "notices.pings.sms")}
    assert sent == {"bob", "chris"}


def _now() -> datetime:
    return datetime.now(UTC)

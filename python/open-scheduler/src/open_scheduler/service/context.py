"""What every operation shares: the tenant's sessions, authorization, lookups, pagination and window checks."""

import base64
import binascii
import logging
import uuid
from collections.abc import Callable, Collection, Generator, Iterable, Iterator, Mapping, Sequence
from contextlib import contextmanager, nullcontext
from contextvars import ContextVar
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime, timedelta
from functools import partial
from typing import Any, Final, NoReturn, TypeVar

from sqlalchemy import Select, select
from sqlalchemy.exc import DBAPIError, IntegrityError

from ..engine.fields import FieldDef, FieldType, Issue
from ..errors import ExternalIdTaken, ExternalIdUnavailable, Forbidden, NotFound, ValidationFailed
from ..files import FileStore
from ..hooks import (
    ACTIONS,
    TARGETED_WRITES,
    WIDENABLE,
    AuthCheck,
    BookingFacts,
    Claims,
    Hooks,
    User,
    UserLookup,
    Write,
)
from ..plugins import Plugins
from ..schemas import BookingDraft, BookingOut, Page, SeriesOut, WorkspaceOut
from ..storage import Database, OSSession
from ..storage.base import MainEntity, Record
from ..storage.db import DEADLOCK, sqlstate, violated
from ..storage.models import Booking, BookingSeries, Quota, QuotaGrant, Workspace
from . import access, events, jobs, stages
from .batches import in_batches
from .users import lookup_user

__all__ = [
    "ANSWERS_KEY",
    "CONTEXT_KEY",
    "DEADLOCK",
    "EARLIEST_CALENDAR_TIME",
    "EVENT_FACTS_KEY",
    "FOREIGN_KEY",
    "LATEST_CALENDAR_TIME",
    "MAX_LIMIT",
    "MAX_WINDOW",
    "PLUGIN_CHECKED_KEY",
    "WRITE_KEY",
    "Context",
    "system_clock",
]

FOREIGN_KEY: Final = "23503"
"""PostgreSQL's code for a row that others still point at."""
_TRIES: Final = 5  # of a write that may run again: each time another write was in the way, which has ended by then

MAX_LIMIT = 1000
MAX_WINDOW = timedelta(days=400)

# Calendars look a day past each end of a window, in any zone: keep that inside the years datetime can hold.
EARLIEST_CALENDAR_TIME = datetime(2, 1, 1, tzinfo=UTC)
LATEST_CALENDAR_TIME = datetime(9998, 12, 31, tzinfo=UTC)

M = TypeVar("M", bound=Record)
Out = TypeVar("Out")
T = TypeVar("T")
_log = logging.getLogger(__name__)


# The session of the operation that is running, so authorization can read the user's role assignments and the users
# of a booking's resources in it (M3 spec §3): once per operation, cached in the session's `info`.
_operation: ContextVar[OSSession | None] = ContextVar("open_scheduler_operation", default=None)


def operation_running() -> bool:
    """Whether a read or write of any context runs in this thread now."""
    return _operation.get() is not None


CONTEXT_KEY: Final = "open_scheduler.context"  # in an operation's session `info`: the context whose operation it is
WRITE_KEY: Final = "open_scheduler.write"  # in a write's session `info`: True
PLUGIN_CHECKED_KEY: Final = "open_scheduler.plugin_checked"  # plugins whose own action this operation allowed
_ASSIGNMENTS = "open_scheduler.assignments"
_RESOURCE_USERS = "open_scheduler.resource_users"
_UNLINKED_PEOPLE = "open_scheduler.unlinked_people"  # resources that are people without a user (M3 spec §2.3)
_PEOPLE_TYPES = "open_scheduler.people_types"
_PRIVATE_TYPES = "open_scheduler.private_types"
_SELF_HANDOVER = "open_scheduler.self_handover_types"
_OTHERS_ASSIGNMENTS = "open_scheduler.others_assignments"  # the users a substitute stands in for
EVENT_FACTS_KEY: Final = "open_scheduler.event_facts"  # event_facts' cache
ANSWERS_KEY: Final = "open_scheduler.visibility"  # visibility's answers
# What an operation keeps about records while it runs, in its session's `info`: dropped after a joined call that changed
# something, or rolled back (`_forget`).
_STAGE_KEYS: Final = (
    stages.STAGE_TYPES_KEY,
    stages.STAGE_FIELDS_KEY,
    stages.WORKSPACE_APPROVERS_KEY,
    stages.SUBSTITUTIONS_KEY,
)
_KEPT: Final = (
    _ASSIGNMENTS,
    _OTHERS_ASSIGNMENTS,
    _RESOURCE_USERS,
    _UNLINKED_PEOPLE,
    _PEOPLE_TYPES,
    _PRIVATE_TYPES,
    EVENT_FACTS_KEY,
    ANSWERS_KEY,
    *_STAGE_KEYS,
)
_WRITE_IN_READ: Final = (
    "a write can't start inside a read in this thread: call it after your session.read(), or make that read a "
    "session.write(), which the services' calls join"
)
_OTHER_SESSION: Final = (
    "a call can't start inside another session's write, nor a write inside another session's read, in this thread: "
    "a session's calls join only its own operations, since another user's checks differ; call it before or after"
)


def _refuse_nesting(ctx: "Context", write: bool) -> None:
    """One transaction at a time in a thread: a second one, on another connection, waits out
    SQLite's lock on the first, or on PostgreSQL commits apart from it and can wait forever on a row it locked. A call
    of the session whose operation is running joins it before this is asked (M4 spec §13.3); what's left is refused:
    a write inside a read, and anything inside another session's write. A read inside another session's read is
    harmless."""
    outer = _operation.get()
    if outer is None:
        return
    if outer.info.get(WRITE_KEY) or (write and outer.info.get(CONTEXT_KEY) is not ctx):
        raise RuntimeError(_OTHER_SESSION)
    if write:
        raise RuntimeError(_WRITE_IN_READ)


# What booking checks are asked about: a stored booking, a booking as it would be saved, or a series' template.
BookingTarget = BookingOut | BookingDraft | SeriesOut


def system_clock() -> datetime:
    return datetime.now(UTC)


def _workspace_of(target: object | None) -> uuid.UUID | None:
    """The workspace a check is about: a workspace's id, else the target's `workspace_id`, if it has one."""
    if isinstance(target, WorkspaceOut):
        return target.id
    found = getattr(target, "workspace_id", None)
    return found if isinstance(found, uuid.UUID) else None


def _forget(s: OSSession) -> None:
    """Drop what the operation keeps about records (`_KEPT`): a part of it changed them, or was rolled back."""
    for key in _KEPT:
        s.info.pop(key, None)


RULE_READ_LIMIT: Final = 10_000  # rows a rule may read in one call (M8 spec §2.3)


@dataclass(frozen=True)
class Context:
    db: Database
    tenant_id: str
    user: User
    hooks: Hooks | None
    plugins: Plugins
    clock: Callable[[], datetime] = field(default=system_clock)
    notices: bool = False
    """Whether this context's writes queue notices (M7 spec §2.2): set by schedulers whose hooks have `get_user`, for
    their sessions and their jobs alike."""
    rule_read_limit: int = RULE_READ_LIMIT
    """The most rows a rule's read of the workspace gives (M8 spec §2.3)."""
    locale: str = "en"
    """The engine's language (`OPEN_SCHEDULER_LOCALE`) for texts it writes, unless the hooks' `TenantLocale` says
    otherwise."""
    files: FileStore | None = None
    """Where pictures are kept (M8 spec §6.1); None: the host keeps none, and the files routes answer 501."""
    unnamed_file_limit: int = 200
    """The most files of a day that no field names, per tenant; tests lower it."""
    claims: Claims = field(default_factory=Claims, repr=False)
    """What the caller's credentials say of them (`AuthCheck.claims`); empty without a request."""
    plugin: str | None = None
    """The plugin whose route this session serves (M10 spec §3.3): `as_plugin()` acts as it. None elsewhere."""
    lookups: object | None = None
    """The scheduler's host hooks, for looking people up only (`get_user`, `verified_member_by_email`), never for
    `authorize`: jobs, which have no `hooks`, ask them through it (M10 spec §4.2). None: `hooks` are asked."""
    _prepared: dict[str, User | None] = field(default_factory=dict[str, User | None], init=False, compare=False)
    """The users the caller stands in for, as `get_user` answered before an operation (`prepare_stages`): None for
    one the host doesn't know. Never copied by `dataclasses.replace`, which makes a context of another user."""

    def now(self) -> datetime:
        """The current time in UTC, from the scheduler's clock (fixed in tests)."""
        value = self.clock()
        if value.tzinfo is None or value.utcoffset() is None:
            raise ValueError("the clock must return an aware datetime")
        return value.astimezone(UTC)

    # --- transactions -------------------------------------------------------------------------------------------

    def _own(self, *, write: bool) -> OSSession | None:
        """This session's operation running in this thread, if a call may join it: any of them for a read, only a
        write for a write (M4 spec §13.3)."""
        outer = _operation.get()
        if outer is None or outer.info.get(CONTEXT_KEY) is not self:
            return None
        return outer if not write or outer.info.get(WRITE_KEY) else None

    def running_write(self) -> OSSession | None:
        """This context's write, if one runs in this thread."""
        return self._own(write=True)

    @contextmanager
    def read(self) -> Generator[OSSession]:
        """One read, with the tenant filter, closed without a commit. Inside an operation of this context in this
        thread, it joins it, so a read inside a write sees the write's changes. `RuntimeError` inside another
        session's write (`_refuse_nesting`)."""
        joined = self._own(write=False)
        if joined is not None:
            yield joined
            return
        _refuse_nesting(self, write=False)
        s = self.db.session(self.tenant_id)
        s.info[CONTEXT_KEY] = self
        token = _operation.set(s)
        try:
            yield s
        finally:
            _operation.reset(token)
            del s.info[CONTEXT_KEY]
            s.close()

    @contextmanager
    def write(self, *, dry_run: bool = False, wait: float | None = None) -> Generator[OSSession]:
        """One write transaction: BEGIN IMMEDIATE / READ COMMITTED first, commit on success, rollback otherwise.

        `dry_run`: everything runs, including the database's own checks at the flush, then the transaction rolls back
        (M2 spec §8.5). The events the write recorded are numbered and stored right before the commit, as its last
        step; after a commit with events, the database tells its listeners (M3 spec §5.1, §6.4), and after one that
        queued jobs, this process's worker (§7.2).

        Inside a write of this context in this thread, it joins it (M4 spec §13.3): the block runs in that transaction,
        with no begin, commit, event numbering or listeners of its own, so it commits or rolls back with it. It runs in
        a savepoint, flushed at the end as its commit would have been: a block that raises leaves none of its rows or
        events, so a caller that catches the error carries on as if it hadn't run; a joined `dry_run`'s savepoint is
        always rolled back. What the operation keeps about records (the user's role assignments, the users of
        resources, the types' privacy, event facts, authorization answers) is dropped after a joined block that
        changed something or was rolled back, so the calls after it see what it did.
        `RuntimeError` inside a read, or inside another session's operation (`_refuse_nesting`).

        `wait`: how many seconds at most to wait while another write holds SQLite's one write lock, 0 for not at all
        (None: half a minute); then the write is refused as busy (`Database.system_write`). A joined write has the lock.
        """
        joined = self._own(write=True)
        if joined is not None:
            with self._savepoint(joined, keep=not dry_run):
                yield joined
            return
        _refuse_nesting(self, write=True)
        s = self.db.session(self.tenant_id)
        s.info[CONTEXT_KEY] = self
        s.info[WRITE_KEY] = True
        token = _operation.set(s)
        queued = False
        try:
            self.db.begin_write(s, wait=wait)
            yield s
            if dry_run:
                s.flush()
                s.rollback()
                last_seq = 0
            else:
                notice_kinds = self.plugins.notice_kinds if self.notices else None
                last_seq = events.append_pending(
                    s, self.tenant_id, self.user.id, self.now(), self.plugins.handlers, notice_kinds
                )
                queued = jobs.queued(s)
                s.commit()
        except IntegrityError as error:
            s.rollback()
            if "external_id" in str(error.orig):
                raise ExternalIdTaken("this external_id is already used") from error
            raise
        except BaseException:
            s.rollback()
            raise
        finally:
            _operation.reset(token)
            del s.info[CONTEXT_KEY], s.info[WRITE_KEY]
            s.close()
        if last_seq:
            self.db.events_committed(self.tenant_id, last_seq)
        if queued:
            self.db.jobs_queued()

    def write_again(self, work: Callable[[OSSession], T], *, on: Collection[str] = (DEADLOCK,)) -> T:
        """`work` in one write, and the whole write once more, from its start, when PostgreSQL ends it with one of the
        codes `on`: for a write that takes so much of a tenant that it can't keep to every other write's order. A try
        that failed is rolled back whole, its events and jobs were told to nobody (`write` does that after its commit),
        and it holds no lock while the other write goes on. So `work` changes nothing but the database, and keeps
        nothing of a try outside it. With `FOREIGN_KEY` among them, a second try that breaks the same constraint as the
        one before is the last: that row isn't another write's that just came, but there to stay.

        Inside a write of this context it runs once: that write's other rows would be lost with it, and only the one
        who began it can begin it again."""
        tries = 1 if self._own(write=True) is not None else _TRIES
        broken: str | None = None  # the constraint of the try before
        while True:
            try:
                with self.write() as s:
                    return work(s)
            except DBAPIError as error:
                tries -= 1
                if not tries or sqlstate(error) not in on:
                    raise
                name = violated(error)
                if name is not None and name == broken:
                    raise
                broken = name
                _log.info("a write met another one (SQLSTATE %s): it kept nothing and runs again", sqlstate(error))

    @contextmanager
    def savepoint(self) -> Generator[OSSession]:
        """A part of this context's write that may fail alone: a SAVEPOINT, flushed at the end; on an exception it
        rolls back to it, drops the events recorded since, and re-raises, and the write carries on if the caller
        catches it (M4 spec §13.3: sample bookings). A job queued in a part rolled back still wakes the worker after the
        commit, for nothing. `RuntimeError` outside a write of this context."""
        s = self._own(write=True)
        if s is None:
            raise RuntimeError("savepoint() runs inside this session's write(), in the same thread")
        with self._savepoint(s, keep=True):
            yield s

    @contextmanager
    def _savepoint(self, s: OSSession, *, keep: bool) -> Generator[None]:
        mark = events.mark(s)
        nested = s.begin_nested()
        try:
            yield
            s.flush()
        except BaseException:
            nested.rollback()
            events.rewind(s, mark)
            _forget(s)
            raise
        if keep:
            nested.commit()
            if events.mark(s) != mark:
                _forget(s)
        else:
            nested.rollback()
            events.rewind(s, mark)
            _forget(s)

    @contextmanager
    def as_plugin(self) -> Generator[None]:
        """Checks inside the block answer yes, as a plugin's job's do (M4 spec §4.1), and its events name the plugin as
        `via` (M10 spec §3.3). Only inside this context's read or write, after an allowed `authorize` of one of the
        plugin's own actions in it; in a write, the block is a savepoint of it, so one that raises leaves nothing. What
        the operation keeps about permissions is dropped before and after, so no answer crosses the block's edges.
        `RuntimeError` otherwise."""
        plugin = self.plugin
        if plugin is None:
            raise RuntimeError("as_plugin() is for a session that serves a plugin's route")
        s = self._own(write=False)
        if s is None:
            raise RuntimeError("as_plugin() runs inside this session's read() or write(), in the same thread")
        if s.info.get(events.AS_PLUGIN_KEY) is not None:
            raise RuntimeError("as_plugin() doesn't nest")
        if plugin not in s.info.get(PLUGIN_CHECKED_KEY, ()):
            raise RuntimeError(
                f"as_plugin() follows an allowed session.authorize() of one of {plugin!r}'s own actions in this "
                "read or write"
            )
        _forget(s)
        s.info[events.AS_PLUGIN_KEY] = plugin
        try:
            with self._savepoint(s, keep=True) if s.info.get(WRITE_KEY) else nullcontext():
                yield
        finally:
            del s.info[events.AS_PLUGIN_KEY]
            _forget(s)

    def writes_as_plugin(self, s: OSSession) -> bool:
        """Whether the write `s` is a plugin's own: its job's, its public route's, or inside `as_plugin()`."""
        return s.info.get(events.AS_PLUGIN_KEY) is not None or self.user.id.startswith("plugin:")

    @contextmanager
    def operation(self) -> Generator[OSSession]:
        """The session of this context's operation that is running, or a read of its own: where a plugin's
        `session.authorize` asks (M4 spec §3). Another context's operation is never borrowed: its cached role
        assignments are another user's."""
        s = _operation.get()
        if s is not None and s.info.get(CONTEXT_KEY) is self:
            yield s
            return
        with self.read() as s:
            yield s

    # --- authorization ------------------------------------------------------------------------------------------

    def allowed(
        self,
        action: str,
        target: object | None,
        *,
        booking: BookingFacts | None = None,
        workspace_id: uuid.UUID | None = None,
        substitute: bool = True,
    ) -> bool:
        """Ask the host's `authorize` hook (M3 spec §3.1). The check carries the workspace it's about (`workspace_id`,
        else the target's), the user's permissions there and, on `booking.*` actions, the booking's facts: `booking`,
        or else derived from the target, the booking, draft or series template. A plugin's action carries the plugin's
        rule, and the facts when its target is a booking, a draft or a series (M4 spec §5.3). Runs inside an operation
        (`read()` or `write()`).

        A refused `booking.approve` on a requested booking, series or series template, asked with facts read from the
        rows, is asked again with `stage_approver` true when the caller acts as a current substitute
        (`stages.acting_for`, M8 spec §3.3), so the host keeps the last word on a substitute too; not when
        `substitute` is False (confirming at once: `booking_steps.authorize_confirm`). Facts given (an event's) never
        substitute: those answers are about then."""
        s = _operation.get()
        guarded = (
            target if isinstance(target, Write) and action in TARGETED_WRITES and self.plugins.protecting else None
        )
        if self.hooks is None:
            if guarded is not None and s is not None:  # no hook decides: the plugins' guards still keep their records
                self.plugins.protect(action, guarded, read=s)
            return True
        given = booking is not None
        assert s is not None, "authorization runs inside an operation's session"
        if s.info.get(events.AS_PLUGIN_KEY) is not None and s.info.get(CONTEXT_KEY) is self:
            if guarded is not None:
                self.plugins.protect(action, guarded, read=s)
            return True  # inside as_plugin(): checked as the plugin, which, like its jobs, has no hooks
        rule = None
        if action not in ACTIONS and (declared := self.plugins.actions.get(action)) is not None:
            rule = declared.decide
        if booking is None and action.startswith("booking."):
            assert isinstance(target, BookingTarget), f"{action} needs a booking, a draft or a series"
            booking = self.facts(s, target)
            if action == "booking.approve":
                booking = stages.stage_facts(self, s, target, booking)
        elif booking is None and rule is not None and isinstance(target, BookingTarget):
            booking = self.facts(s, target)
        if workspace_id is None:
            workspace_id = _workspace_of(target)
        if booking is None and action == "workspace.approve" and workspace_id is not None:
            approver = workspace_id in stages.workspace_approvers(self, s)
            booking = BookingFacts(own=False, involved=False, stage_approver=approver)
        check = AuthCheck(
            self.tenant_id,
            self.user,
            action,
            target,
            workspace_id=workspace_id,
            booking=booking,
            permissions=access.permissions_from(self._assignments(s), workspace_id),
            plugin_rule=rule,
            claims=self.claims,
            widen=partial(self.plugins.widen, read=s) if action in WIDENABLE and self.plugins.widening else None,
        )
        if self.hooks.authorize(check):
            if guarded is not None:  # after the decision: one who may not write gets 403, not the guard's answer
                self.plugins.protect(action, guarded, read=s)
            return True
        if (
            substitute
            and not given
            and action == "booking.approve"
            and booking is not None
            and not booking.stage_approver
            and isinstance(target, BookingTarget)
            and stages.acting_for(self, s, target) is not None
        ):
            return self.hooks.authorize(replace(check, booking=replace(booking, stage_approver=True)))
        return False

    def allowed_as(
        self, s: OSSession, user: User, action: str, target: object | None, *, booking: BookingFacts | None = None
    ) -> bool:
        """Ask the host's `authorize` hook as `user`, in this operation: a substitute's
        check of what the user they stand in for may do, and whether a substitute may view a workspace. `user`'s
        role assignments are read once per operation; `booking`, their facts, is given whole (never derived, never
        substituted). The check has no claims: the caller's say nothing of `user`."""
        if self.hooks is None:
            return True
        if s.info.get(events.AS_PLUGIN_KEY) is not None and s.info.get(CONTEXT_KEY) is self:
            return True  # inside as_plugin(): checked as the plugin (M10 spec §3.3)
        known: dict[tuple[str, tuple[str, ...]], access.Assignments] = s.info.setdefault(_OTHERS_ASSIGNMENTS, {})
        key = (user.id, tuple(user.groups))
        if key not in known:
            known[key] = access.load_assignments(s, user)
        workspace_id = _workspace_of(target)
        check = AuthCheck(
            self.tenant_id,
            user,
            action,
            target,
            workspace_id=workspace_id,
            booking=booking,
            permissions=access.permissions_from(known[key], workspace_id),
        )
        return bool(self.hooks.authorize(check))

    def prepare_stages(self) -> None:
        """Look up, through `get_user`, the users the caller stands in for, before an operation opens: the methods that
        may ask `booking.approve` call it first, and the checks as those users read what it found. A short read of the
        caller's rows; nothing outside an operation's start (a call joining one), nor without `UserLookup`."""
        if not isinstance(self.hooks, UserLookup) or _operation.get() is not None:
            return
        with self.read() as s:
            ids = stages.standing_in_for(s, self.user.id, self.now())
        for user_id in ids:
            if user_id not in self._prepared:
                self._prepared[user_id] = lookup_user(self.hooks, self.tenant_id, user_id)

    def prepared_user(self, user_id: str) -> tuple[bool, User | None]:
        """Whether `prepare_stages` looked `user_id` up, and the user `get_user` gave (None: unknown to the host)."""
        return user_id in self._prepared, self._prepared.get(user_id)

    def authorize(
        self,
        action: str,
        target: object | None,
        *,
        booking: BookingFacts | None = None,
        workspace_id: uuid.UUID | None = None,
        substitute: bool = True,
    ) -> None:
        if not self.allowed(action, target, booking=booking, workspace_id=workspace_id, substitute=substitute):
            raise Forbidden(f"{action} is not allowed")

    def facts(self, s: OSSession, target: BookingTarget, *, user_id: str | None = None) -> BookingFacts:
        """What the user (or `user_id`) is to a booking, draft or series template (M3 spec §2.3), and whether its
        type is private (§4.1). The users of resources and the privacy of types are read once per session."""
        ids = [a.resource_id for a in target.resources]
        known = self._resource_users(s, ids)
        users = {id: user for id in ids if (user := known[id]) is not None}
        unlinked: set[uuid.UUID] = s.info[_UNLINKED_PEOPLE]  # read with the users
        private = self.private_types(s, [target.booking_type_id]).get(target.booking_type_id, False)
        handover_self = self.self_handover_types(s, [target.booking_type_id]).get(target.booking_type_id, False)
        return access.booking_facts(
            user_id or self.user.id,
            target.booked_for,
            target.created_by,
            access.users_in(ids, users),
            private=private,
            handover_self=handover_self,
            unlinked=any(id in unlinked for id in ids),
        )

    def prime_facts(self, s: OSSession, targets: Iterable[BookingTarget]) -> None:
        """Read which users the resources of all these bookings are, and whether their types are private, in one
        query each, before asking about each of them (a timeline or a list asks about every booking it shows).
        Without hooks no check needs facts, so nothing is read."""
        listed = list(targets)
        self.prime_ids(
            s, [a.resource_id for target in listed for a in target.resources], [t.booking_type_id for t in listed]
        )

    def prime_ids(self, s: OSSession, resource_ids: Sequence[uuid.UUID], type_ids: Sequence[uuid.UUID]) -> None:
        """`prime_facts` from the ids alone: the resources' users and the types' privacy, in one query each."""
        if self.hooks is not None:
            self._resource_users(s, resource_ids)
            self.private_types(s, type_ids)
            self.self_handover_types(s, type_ids)
            stages.prime_stages(self, s, resource_ids, type_ids)

    def resource_users(self, s: OSSession, ids: Sequence[uuid.UUID]) -> Mapping[uuid.UUID, str | None]:
        """The user each resource is, or None, for at least `ids`, read once per operation."""
        return self._resource_users(s, ids)

    def permissions_in(self, s: OSSession, workspace_id: uuid.UUID | None) -> frozenset[str]:
        """The user's permissions in a workspace from their role assignments (tenant-wide ones with None)."""
        return access.permissions_from(self._assignments(s), workspace_id)

    def _resource_users(self, s: OSSession, ids: Sequence[uuid.UUID]) -> dict[uuid.UUID, str | None]:
        """The user each resource is, or None, for at least `ids`, and which of them are people without one
        (`_UNLINKED_PEOPLE`): each resource is read once per session."""
        known: dict[uuid.UUID, str | None] = s.info.setdefault(_RESOURCE_USERS, {})
        unlinked: set[uuid.UUID] = s.info.setdefault(_UNLINKED_PEOPLE, set())
        missing = [id for id in dict.fromkeys(ids) if id not in known]
        if missing:
            found = access.users_of(s, missing)
            known.update({id: found.get(id) for id in missing})
            unlinked |= access.unlinked_people(s, [id for id in missing if id not in found])
        return known

    def people_types(self, s: OSSession, ids: Sequence[uuid.UUID]) -> dict[uuid.UUID, bool]:
        """Whether each resource type holds people, for at least `ids`: each type is read once per session."""
        known: dict[uuid.UUID, bool] = s.info.setdefault(_PEOPLE_TYPES, {})
        missing = [id for id in dict.fromkeys(ids) if id not in known]
        if missing:
            known.update(access.people_types(s, missing))
        return known

    def private_types(self, s: OSSession, ids: Sequence[uuid.UUID]) -> dict[uuid.UUID, bool]:
        """Whether each booking type is private, for at least `ids`: each type is read once per session."""
        known: dict[uuid.UUID, bool] = s.info.setdefault(_PRIVATE_TYPES, {})
        missing = [id for id in dict.fromkeys(ids) if id not in known]
        if missing:
            known.update(access.private_types(s, missing))
        return known

    def self_handover_types(self, s: OSSession, ids: Sequence[uuid.UUID]) -> dict[uuid.UUID, bool]:
        """Whether each booking type says `handover: "self"`, for at least `ids`: each type is read once per session."""
        known: dict[uuid.UUID, bool] = s.info.setdefault(_SELF_HANDOVER, {})
        missing = [id for id in dict.fromkeys(ids) if id not in known]
        if missing:
            known.update(access.self_handover_types(s, missing))
        return known

    def forget_assignments(self, s: OSSession) -> None:
        """Read the user's role assignments again at the next check (a stream that saw them change)."""
        s.info.pop(_ASSIGNMENTS, None)

    def known_assignments(self, s: OSSession) -> access.Assignments | None:
        """The user's role assignments as this operation read them; None if it didn't."""
        return s.info.get(_ASSIGNMENTS)

    def use_assignments(self, s: OSSession, assignments: access.Assignments) -> None:
        """Take `assignments` as the user's role assignments in this operation instead of reading them: a stream that
        read them before, and sees every change of them in its events."""
        s.info[_ASSIGNMENTS] = assignments

    def _assignments(self, s: OSSession) -> access.Assignments:
        """The user's role assignments, read once per operation."""
        found: access.Assignments | None = s.info.get(_ASSIGNMENTS)
        if found is None:
            found = access.load_assignments(s, self.user)
            s.info[_ASSIGNMENTS] = found
        return found


# --- lookups ----------------------------------------------------------------------------------------------------------


def get_or_404(s: OSSession, model: type[M], id: uuid.UUID) -> M:
    found = s.get(model, id)
    if found is None:
        raise NotFound(f"{model.__name__} {id} not found")
    return found


def lookup(s: OSSession, model: type[M], id: uuid.UUID, path: tuple[str | int, ...], issues: list[Issue]) -> M | None:
    """A record named in the body: missing (or another tenant's) adds `reference.not_found`."""
    found = s.get(model, id)
    if found is None:
        issues.append(Issue("reference.not_found", path, {"id": str(id)}))
    return found


def lookup_shared(
    s: OSSession, model: type[M], id: uuid.UUID, path: tuple[str | int, ...], issues: list[Issue]
) -> M | None:
    """Like `lookup`, but the row stays locked against deletion (`FOR KEY SHARE`) until the transaction ends, so a
    delete that is running now finishes first and the reference is checked against what it left."""
    found = s.scalars(select(model).where(model.id == id).with_for_update(read=True, key_share=True)).first()
    if found is None:
        issues.append(Issue("reference.not_found", path, {"id": str(id)}))
    return found


def shared_ids(s: OSSession, model: type[M], ids: Iterable[uuid.UUID]) -> set[uuid.UUID]:
    """Those of `ids` that are there, each locked as `lookup_shared` locks one, in id order."""
    found: set[uuid.UUID] = set()
    for some in in_batches(sorted(set(ids))):
        rows = select(model.id).where(model.id.in_(some)).order_by(model.id)
        found.update(s.scalars(rows.with_for_update(read=True, key_share=True)))
    return found


def raise_issues(issues: Sequence[Issue]) -> None:
    if issues:
        raise ValidationFailed(issues)


PRODUCT_PREFIX: Final = "product:"
"""External ids starting so are the products' (M10 spec §2.3): only activation gives them."""


def refuse_reserved_external_id(external_id: str | None) -> None:
    """422 `value.invalid` (`reserved`) at `external_id` for one starting `product:`."""
    if external_id is not None and external_id.startswith(PRODUCT_PREFIX):
        raise ValidationFailed([Issue("value.invalid", ("external_id",), {"reason": "reserved"})])


def ensure_external_id_free(
    s: OSSession, model: type[MainEntity] | type[QuotaGrant], external_id: str | None, own_id: uuid.UUID | None = None
) -> None:
    """409 when another record of `model`'s table holds `external_id`, which is unique per tenant and table (M1 spec
    §2.1): `external_id.taken` when the caller may see that record (`_sees`), else `external_id.unavailable`, which
    doesn't say which record, nor where (the refusal still tells that the id is held). A dry run answers the same."""
    if external_id is None:
        return
    statement = select(model).where(model.external_id == external_id)  # pyright: ignore[reportAttributeAccessIssue,reportUnknownMemberType,reportUnknownArgumentType]
    if own_id is not None:
        statement = statement.where(model.id != own_id)  # pyright: ignore[reportAttributeAccessIssue,reportUnknownMemberType]
    held: object = s.scalars(statement.limit(1)).first()
    if held is not None:
        _refuse_external_id(s, held)


def ensure_external_ids_free(s: OSSession, model: type[MainEntity], external_ids: Iterable[str | None]) -> None:
    """`ensure_external_id_free` for several new records of `model`'s table at once, in a query for each few hundred of
    them. Two of them with the same one are refused as well."""
    wanted = [id for id in external_ids if id is not None]
    if len(wanted) == 1:
        ensure_external_id_free(s, model, wanted[0])
        return
    if len(set(wanted)) < len(wanted):
        raise ExternalIdTaken("two of the new records have the same external_id")
    for some in in_batches(wanted):
        held = s.scalars(select(model).where(model.external_id.in_(some)).limit(1)).first()
        if held is not None:
            _refuse_external_id(s, held)


def _refuse_external_id(s: OSSession, held: object) -> NoReturn:
    ctx = s.info.get(CONTEXT_KEY)
    if isinstance(ctx, Context) and not _sees(ctx, s, held):
        raise ExternalIdUnavailable("this external_id can't be used: choose another")
    raise ExternalIdTaken("this external_id is already used")


def _sees(ctx: Context, s: OSSession, record: object) -> bool:
    """Whether the caller may see `record`, which holds an external id they asked for: a booking or a series when
    `booking.view` allows it (M3 spec §4.1, so not another's private one); a workspace, or a record of one (a grant:
    its quota's), when they may view the workspace; the tenant's other records, which those who write them read whole,
    always."""
    from .convert import booking_out, series_out, workspace_out  # convert imports this module

    if isinstance(record, Booking):
        return ctx.allowed("booking.view", booking_out(record))
    if isinstance(record, BookingSeries):
        return ctx.allowed("booking.view", series_out(record))
    if isinstance(record, QuotaGrant):
        record = s.get(Quota, record.quota_id)
    workspace = record if isinstance(record, Workspace) else None
    workspace_id = getattr(record, "workspace_id", None)
    if workspace is None and isinstance(workspace_id, uuid.UUID):
        workspace = s.get(Workspace, workspace_id)
    return workspace is None or ctx.allowed("workspace.view", workspace_out(workspace))


def field_defs(stored: Sequence[dict[str, Any]]) -> list[FieldDef]:
    return [FieldDef.model_validate(item) for item in stored]


def _shape(definition: FieldDef) -> str:
    """The shape of a field's values: a list of principals, a list of options, a file's id, a resource's id, or one
    value (M8 spec §2.2, §6.1, M10 spec §3.4)."""
    if definition.type == FieldType.PRINCIPALS:
        return "principals"
    if definition.type == FieldType.IMAGE:
        return "image"
    if definition.type == FieldType.RESOURCE:
        return "resource"
    return "list" if definition.type == FieldType.SELECT and definition.multiple else "one"


def field_shape_issues(
    stored: Sequence[FieldDef],
    new: Sequence[FieldDef],
    *,
    holds_values: Callable[[Sequence[str]], bool],
    allow_principals: bool,
) -> list[Issue]:
    """What a change of field definitions may not do (M8 spec §2.1, §2.2, §6.1, M10 spec §3.4): a `principals`,
    `image` or `resource` field, or a `unique` one, where it isn't allowed, which is anywhere but a resource type
    (`allow_principals`; `field.type_not_allowed`, `value.invalid`), and a change of a key's value shape (one value, a
    list of options, principals, a file's id, a resource's id) while
    values are stored under it (`field.shape_change`). A key removed and added back, in the same write or later, is
    compared with what it held: added back as a list while values are stored, it's refused. Other type changes stay
    allowed, so readers tolerate values of the wrong shape."""
    issues: list[Issue] = []
    before = {d.key: d for d in stored}
    for index, definition in enumerate(new):
        if definition.type in (FieldType.PRINCIPALS, FieldType.IMAGE, FieldType.RESOURCE) and not allow_principals:
            issues.append(Issue("field.type_not_allowed", ("field_defs", index, "type"), {"key": definition.key}))
            continue
        if definition.unique and not allow_principals:
            where = ("field_defs", index, "unique")
            issues.append(Issue("value.invalid", where, {"reason": "unique_on_resource_types"}))
            continue
        old = before.get(definition.key)
        shape = _shape(definition)
        # a removed field's leftover values are taken as one value each: added back as a list, it's a change
        changed = _shape(old) != shape if old is not None else shape != "one"
        if not changed or not holds_values([definition.key]):
            continue
        same_type = old is not None and old.type == definition.type
        part = "multiple" if same_type or (old is None and shape == "list") else "type"
        issues.append(Issue("field.shape_change", ("field_defs", index, part), {"key": definition.key}))
    return issues


def dump_field_defs(defs: Sequence[FieldDef]) -> list[dict[str, Any]]:
    """Definitions as stored: `multiple` and `unique` only when true (M8, M10), so definitions made before them don't
    change."""
    dumped = [d.model_dump(mode="json", exclude_none=True) for d in defs]
    for definition in dumped:
        for key in ("multiple", "unique"):
            if not definition.get(key):
                definition.pop(key, None)
    return dumped


# --- pagination -------------------------------------------------------------------------------------------------------


def encode_cursor(id: uuid.UUID) -> str:
    return base64.urlsafe_b64encode(id.bytes).rstrip(b"=").decode()


def decode_cursor(cursor: str | None) -> uuid.UUID | None:
    if cursor is None:
        return None
    try:
        raw = base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4))
        if len(raw) != 16:
            raise ValueError("wrong length")
        return uuid.UUID(bytes=raw)
    except (ValueError, binascii.Error) as error:
        raise ValidationFailed([Issue("value.invalid", ("cursor",), {"reason": "invalid_cursor"})]) from error


def encode_text_cursor(text: str) -> str:
    """A cursor for lists ordered by text rather than id, such as balances by subject."""
    return base64.urlsafe_b64encode(text.encode()).rstrip(b"=").decode()


def decode_text_cursor(cursor: str | None) -> str | None:
    if cursor is None:
        return None
    try:
        return base64.b64decode(cursor + "=" * (-len(cursor) % 4), altchars=b"-_", validate=True).decode()
    except (ValueError, binascii.Error) as error:  # UnicodeDecodeError is a ValueError
        raise ValidationFailed([Issue("value.invalid", ("cursor",), {"reason": "invalid_cursor"})]) from error


def check_limit(limit: int) -> None:
    if not 1 <= limit <= MAX_LIMIT:
        raise ValidationFailed([Issue("value.invalid", ("limit",), {"min": 1, "max": MAX_LIMIT})])


def paginate(
    s: OSSession,
    base: Select[M],
    model: type[M],
    *,
    limit: int,
    cursor: str | None,
    convert: Callable[[M], Out],
    keep: Callable[[Out], bool] | None = None,
    prime: Callable[[Sequence[M]], None] | None = None,
    descending: bool = False,
) -> Page[Out]:
    """Items in id order after `cursor` (`descending`: newest first, ids being UUIDv7). With `keep`, rows are scanned
    until `limit` items pass the filter, and `next_cursor` comes only when a further row passes it too: rows the
    filter hides never show, not even as a next page. `prime` gets each batch of rows read before its rows are
    converted and kept (to read what `keep` needs in one query)."""
    check_limit(limit)
    after = decode_cursor(cursor)
    items: list[Out] = []
    last_seen: uuid.UUID | None = None
    has_more = False

    def rows() -> Iterator[M]:
        last = after
        while True:
            statement = base.order_by(model.id.desc() if descending else model.id).limit(limit + 1)
            if last is not None:
                statement = statement.where(model.id < last if descending else model.id > last)
            batch = list(s.scalars(statement))
            if prime is not None and batch:
                prime(batch)
            yield from batch
            if len(batch) < limit + 1:
                return
            last = batch[-1].id

    for row in rows():
        item = convert(row)
        if keep is not None and not keep(item):
            continue
        if len(items) == limit:  # a further item the user may see: a row the filter hides makes no next page
            has_more = True
            break
        last_seen = row.id
        items.append(item)
    return Page[Out](items=items, next_cursor=encode_cursor(last_seen) if has_more and last_seen else None)


# --- time windows -----------------------------------------------------------------------------------------------------


def check_filters(**filters: str | None) -> None:
    """Text filters go to the database as they are: refuse NUL characters, which PostgreSQL can't take."""
    issues = [
        Issue("value.invalid", (name,), {"reason": "nul_character"})
        for name, value in filters.items()
        if value is not None and "\x00" in value
    ]
    raise_issues(issues)


def check_window(start: datetime | None, end: datetime | None) -> tuple[datetime, datetime]:
    """`from`/`to` of lists and the timeline: both with an offset, `to` after `from`, at most 400 days apart."""
    issues: list[Issue] = []
    for name, value in (("from", start), ("to", end)):
        if value is None:
            issues.append(Issue("value.invalid", (name,), {"reason": "required"}))
        elif value.tzinfo is None or value.utcoffset() is None:
            issues.append(Issue("time.missing_offset", (name,)))
    raise_issues(issues)
    assert start is not None and end is not None
    if end <= start:
        raise ValidationFailed([Issue("value.invalid", ("to",), {"reason": "not_after_from"})])
    if end - start > MAX_WINDOW:
        raise ValidationFailed([Issue("time.window_too_large", ("to",), {"max_days": MAX_WINDOW.days})])
    return start, end


def check_calendar_window(start: datetime | None, end: datetime | None) -> tuple[datetime, datetime]:
    """`check_window`, in UTC, for windows that calendars are read over: within the years 2 to 9998."""
    start, end = check_window(start, end)
    start, end = start.astimezone(UTC), end.astimezone(UTC)
    raise_issues(calendar_range_issues(start, end, ("from", "to")))
    return start, end


def calendar_range_issues(start: datetime, end: datetime, names: tuple[str, str]) -> list[Issue]:
    """`value.invalid` (reason `out_of_range`) at the first of `start`, `end` outside the years 2 to 9998: local
    times and calendars are computed a day past each end, which the years 1 and 9999 can't hold in every zone."""
    for name, value in zip(names, (start, end), strict=True):
        if not EARLIEST_CALENDAR_TIME <= value <= LATEST_CALENDAR_TIME:
            return [Issue("value.invalid", (name,), {"reason": "out_of_range"})]
    return []

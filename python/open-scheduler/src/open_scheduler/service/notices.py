"""Notices (M7 spec §2): who should hear about what, made by the core's job `notices.make`, one per write whose events
a notice kind hears, and delivered by one job per recipient and channel, of the kind `notices.<channel>`.

Making runs in two phases. The first reads the write's events and asks the notice kinds and the host (the recipients'
users, their permissions, the directory, the preferences) with no write open; the second stores every notice, its
recipients and their deliveries in one write. A failure in the first stores nothing, and the job runs again; the second
is all or nothing; a job that runs again for a write whose notices are stored adds nothing.

**Fail closed:** recipients are checked through the host's `get_user` and `authorize`. A scheduler whose hooks have no
`get_user` (a bare worker, the CLI) neither queues nor runs these jobs: their kinds aren't among its kinds, so it never
claims them, and a run that finds no `get_user` anyway raises `Retry`."""

import logging
import uuid
from collections.abc import Callable, Collection, Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import datetime, timedelta
from functools import cache, partial
from typing import TYPE_CHECKING, Any, Final, cast

from sqlalchemy import CursorResult, Engine, and_, delete, func, select, update
from sqlalchemy.orm import Session

from ..hooks import NotificationPreferences, User, UserLookup, reserved_user_id
from ..plugins.declarations import AUDIENCES, Delivery, NoticeContext, NoticeDraft, NoticeKind
from ..retries import WEBHOOK_RETRIES
from ..schemas import BookingOut, EventOut, SeriesOut, WorkspaceOut, event_patterns_match
from ..storage.models import Event, Job, Notice, NoticeRecipient
from . import jobs
from .context import Context
from .event_facts import asked
from .event_reads import event_out
from .holders import Principals, expand, may_as
from .notice_views import RESOURCES, Deleted, deleted_subject, read_notice, seen, user_context
from .plugin_events import of_plugin
from .stages import substitutes_of
from .users import lookup_user

if TYPE_CHECKING:
    from . import Scheduler

__all__ = [
    "CORE_JOB_KINDS",
    "INBOX",
    "MAKE",
    "MAX_RECIPIENTS",
    "delivery_kind",
    "kinds_for",
    "notices_on",
    "queue_notices",
    "stage_approvers",
]

_log = logging.getLogger(__name__)

MAKE: Final = "notices.make"
"""The core's job that makes a write's notices."""

INBOX: Final = "inbox"
"""The core's own channel: a recipient's row says whether the notice is in their inbox."""

MAX_RECIPIENTS: Final = 1000
"""The most candidates a notice is checked for and goes to (M7 spec §2.4): the first, by id."""

DEFAULT_NOTICE_RETENTION: Final = timedelta(days=90)
"""How long notices are kept by default (M7 spec §2.6)."""

CORE_JOB_KINDS: Final = frozenset({MAKE})
"""Job kinds no plugin may declare: a plugin named `notices` could otherwise shadow the core's."""

_Users = Callable[[str], User | None]
_VIEW: Final = "booking.view"
_GONE: Final = frozenset({"booking.deleted", "series.deleted"})
_CHUNK: Final = 500  # notice rows per statement: far below SQLite's and PostgreSQL's limits on parameters
_APPROVE: Final = "booking.approve"
_SELF_APPROVE: Final = "booking.self_approve"
_HANDOVER: Final = "booking.handover"
_VIEW_WORKSPACE: Final = "workspace.view"
_ADMIN: Final = "workspace.admin"


def notices_on(hooks: object | None) -> bool:
    """Whether a scheduler with `hooks` makes and delivers notices: only when they have `get_user` (M7 spec §2.6)."""
    return isinstance(hooks, UserLookup)


def delivery_kind(channel: str) -> str:
    """The job kind of a channel's deliveries."""
    return f"notices.{channel}"


def _lane(name: str) -> Callable[[dict[str, Any]], str]:
    return lambda payload: name


def kinds_for(scheduler: "Scheduler") -> dict[str, jobs.Kind]:
    """The notice job kinds a scheduler runs: `notices.make` and one per channel, or none without `get_user`."""
    if not notices_on(scheduler.hooks):
        return {}
    found = {MAKE: jobs.Kind(run=_make, retries=WEBHOOK_RETRIES, jitter=0.1, lane=_lane(MAKE))}
    for name, channel in scheduler.plugins.channels.items():
        kind = delivery_kind(name)
        found[kind] = jobs.Kind(
            run=_deliverer(name), retries=tuple(channel.retries), jitter=channel.jitter, lane=_lane(kind)
        )
    return found


def queue_notices(s: Session, rows: Sequence[Event], now: datetime, kinds: Mapping[str, NoticeKind]) -> int:
    """Queue `notices.make` for the write whose events are `rows` when a notice kind hears one of them, in that write
    (M7 spec §2.2); returns how many jobs it queued, 0 or 1."""
    heard = [row for row in rows if not of_plugin(row)]  # as `_make` reads them
    if not any(event_patterns_match(kind.events, row.type) for row in heard for kind in kinds.values()):
        return 0
    write_id = rows[0].write_id
    assert write_id is not None, "the events are appended with their write"
    make = jobs.Kind(run=_make, lane=_lane(MAKE))
    jobs.queue_known(s, MAKE, make, {"write_id": str(write_id)}, now=now)
    return 1


# --- making ---------------------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class _Recipient:
    user_id: str
    inbox: bool
    channels: tuple[str, ...]


@dataclass(frozen=True)
class _Planned:
    kind: str
    event: EventOut
    draft: NoticeDraft
    recipients: tuple[_Recipient, ...]
    deleted: Deleted | None = None  # what the recipients, who could all see it, are told of a deleted subject
    resources: tuple[str, ...] = ()  # its subject's resources' ids, whose names its values may hold


def _make(running: jobs.Running) -> None:
    scheduler = running.scheduler
    if not notices_on(scheduler.hooks):
        raise jobs.Retry("notices need the host's get_user, which this process's hooks don't have")
    write_id = uuid.UUID(running.job.payload["write_id"])
    with running.ctx.read() as s:
        rows = list(s.scalars(select(Event).where(Event.write_id == write_id).order_by(Event.seq)))
        if not rows:
            raise jobs.GiveUp(f"the events of write {write_id} were pruned from the log before their notices were made")
        # No notice is about a plugin's own record, and a kind that hears everything mustn't tell of it (M12 §4.7).
        rows = [row for row in rows if not of_plugin(row)]
        made = {(event_id, kind) for event_id, kind in s.execute(
            select(Notice.event_id, Notice.kind).where(Notice.event_id.in_([row.id for row in rows]))
        )}  # fmt: skip
        write = [event_out(row, row.data, row.changes, row.comment) for row in rows]
        facts: dict[uuid.UUID, dict[str, Any]] = {row.id: dict(row.facts) for row in rows}
    users = _users(running)
    planned, failed = _plan(running, write, facts, made, users)
    earlier = _told_before(running, write, facts, users)
    now = running.ctx.now()
    with running.ctx.write() as s:
        for plan in planned:
            _store(s, scheduler, plan, now)
        for ids, kept in earlier:
            _keep(s, running.job.tenant_id, ids, kept)
    if failed:  # the others are stored: a run again asks only the failing ones, until the job's retries run out
        raise jobs.Retry(f"notice kinds {', '.join(sorted(failed))} failed: they run again")


def _plan(
    running: jobs.Running,
    write: Sequence[EventOut],
    facts: Mapping[uuid.UUID, Mapping[str, Any]],
    made: Collection[tuple[uuid.UUID, str]],
    users: "_Users",
) -> tuple[list[_Planned], set[str]]:
    """Phase 1: each kind's drafts for each event of the write, with their checked recipients, and the kinds that
    failed (raised, or the host's hooks did for them): one failing kind holds up no other. Asks the kinds and the host;
    writes nothing."""
    scheduler = running.scheduler
    registry = scheduler.plugins
    planned: list[_Planned] = []
    failed: set[str] = set()
    for event in write:
        for name, kind in registry.notice_kinds.items():
            if (event.id, name) in made or not event_patterns_match(kind.events, event.type):
                continue
            try:
                plan = _plan_one(running, name, kind, event, write, facts, users)
            except Exception:
                _log.exception("notice kind %r failed on event %d of tenant %r", name, event.seq, running.job.tenant_id)
                failed.add(name)
                continue
            if plan is not None:
                planned.append(plan)
    return planned, failed


def _plan_one(
    running: jobs.Running,
    name: str,
    kind: NoticeKind,
    event: EventOut,
    write: Sequence[EventOut],
    facts: Mapping[uuid.UUID, Mapping[str, Any]],
    users: "_Users",
) -> _Planned | None:
    scheduler = running.scheduler
    plugin = scheduler.plugins.notice_kind_plugins[name]
    about = facts[event.id].get("about")
    drafts = list(kind.make(NoticeContext(event, write, _plugin_session(running, plugin), scheduler, about)))
    if not drafts:
        return None
    if len(drafts) > 1:
        _log.warning(
            "notice kind %r made %d notices from event %d of tenant %r: one per event is kept, the first",
            name, len(drafts), event.seq, running.job.tenant_id,
        )  # fmt: skip
    draft = drafts[0]
    acted_for = facts[event.id].get("on_behalf_of")
    if isinstance(acted_for, str) and "on_behalf_of" in kind.values and "on_behalf_of" not in draft.values:
        draft = replace(draft, values={**draft.values, "on_behalf_of": acted_for})  # whom a substitute acted for
    if draft.subject_kind == "workspace":
        told = _workspace_recipients(running, name, event, draft, users)
        return _Planned(name, event, draft, tuple(told)) if told else None
    recipients = _recipients(running, name, event, draft, write, facts, users)
    if not recipients:
        return None
    found = _subject(draft, write, facts)
    resources = tuple(str(item.resource_id) for item in found[1].resources) if found is not None else ()
    return _Planned(name, event, draft, tuple(recipients), _deleted(running, draft, write, facts), resources)


def _deleted(
    running: jobs.Running,
    draft: NoticeDraft,
    write: Sequence[EventOut],
    facts: Mapping[uuid.UUID, Mapping[str, Any]],
) -> Deleted | None:
    """What to keep of the draft's subject when the write deleted it, for its recipients: `_recipients` asked, with the
    facts of the deletion, whether each may see it (an approver too, `Visibility.may`). None while it's there."""
    found = _subject(draft, write, facts)
    if found is None or not found[0].type.endswith(".deleted"):
        return None
    with running.ctx.read() as s:
        return deleted_subject(s, found[1], found[2])


def _told_before(
    running: jobs.Running, write: Sequence[EventOut], facts: Mapping[uuid.UUID, Mapping[str, Any]], users: "_Users"
) -> list[tuple[list[uuid.UUID], dict[str, object] | None]]:
    """Phase 1, for each booking or series the write deleted: the rows of the recipients of the notices made about it
    before, with what each keeps of it (M7 spec §2.5, amended 2026-12-22): what its deletion's notice keeps, for those
    who could see it as it was deleted, each checked as the deletion's own recipients are (§2.4); nothing for the
    others, who read ids only from now on. Asks the host; writes nothing."""
    scheduler, tenant = running.scheduler, running.job.tenant_id
    first = min(event.seq for event in write)
    found: list[tuple[list[uuid.UUID], dict[str, object] | None]] = []
    for event in write:
        subject = _about(event.subject_kind, event.subject_id, write, facts) if event.type in _GONE else None
        if subject is None or subject[0].id != event.id:
            continue
        about, target, known = subject
        mine = and_(Notice.id == NoticeRecipient.notice_id, Notice.tenant_id == NoticeRecipient.tenant_id)
        with running.ctx.read() as s:
            rows = s.execute(
                select(NoticeRecipient.id, NoticeRecipient.user_id)
                .join(Notice, mine)
                .where(
                    Notice.subject_kind == event.subject_kind,
                    Notice.subject_id == event.subject_id,
                    Notice.event_seq < first,  # this write's own are checked as they're made
                )
            ).all()
            kept = deleted_subject(s, target, known).stored() if rows else None
        staged = target.model_copy(update={"approval_stage": _stage(about)})
        asked_of = {user for _, user in rows}
        seeing = {user for user in asked_of if _saw(scheduler, tenant, users(user), target, staged, known)}
        found.append(([id for id, user in rows if user in seeing], kept))
        found.append(([id for id, user in rows if user not in seeing], None))
    return found


def _saw(
    scheduler: "Scheduler",
    tenant: str,
    user: User | None,
    target: BookingOut | SeriesOut,
    staged: BookingOut | SeriesOut,
    known: Mapping[str, Any],
) -> bool:
    """Whether the user could view the target as it was deleted, as the API would have checked them then (§2.4)."""
    if user is None:
        return False
    ctx = Context(scheduler.db, tenant, user, scheduler.hooks, scheduler.plugins, scheduler.clock)
    return may_as(ctx, _VIEW, target, facts=asked(user.id, staged, known, user.groups))


def _keep(s: Session, tenant: str, ids: Sequence[uuid.UUID], kept: Mapping[str, object] | None) -> None:
    """Phase 2: what the rows `ids` keep of their deleted subject (`_told_before`)."""
    for start in range(0, len(ids), _CHUNK):
        chunk = ids[start : start + _CHUNK]
        rows = update(NoticeRecipient).where(NoticeRecipient.tenant_id == tenant, NoticeRecipient.id.in_(chunk))
        s.execute(rows.values(deleted=kept).execution_options(synchronize_session=False))


def _plugin_session(running: jobs.Running, plugin: str) -> "Any":
    """A session of the job's tenant acting as the kind's plugin, without the host's hooks (as event handlers get)."""
    from . import SchedulerSession  # the package imports this module

    scheduler = running.scheduler
    ctx = Context(scheduler.db, running.job.tenant_id, User(id=f"plugin:{plugin}"), None, scheduler.plugins,
                  scheduler.clock, lookups=scheduler.hooks)  # fmt: skip
    return SchedulerSession(ctx, scheduler.hub)


def _subject(
    draft: NoticeDraft, write: Sequence[EventOut], facts: Mapping[uuid.UUID, Mapping[str, Any]]
) -> tuple[EventOut, BookingOut | SeriesOut, Mapping[str, Any]] | None:
    """The draft's subject as the write's last event about it shows it, with its facts then."""
    return _about(draft.subject_kind, draft.subject_id, write, facts)


def _about(
    kind: str, id: uuid.UUID, write: Sequence[EventOut], facts: Mapping[uuid.UUID, Mapping[str, Any]]
) -> tuple[EventOut, BookingOut | SeriesOut, Mapping[str, Any]] | None:
    """The booking or series `id` as the write's last event about it shows it, with its facts then."""
    for event in reversed(write):
        if event.subject_kind == kind and event.subject_id == id:
            model = BookingOut if kind == "booking" else SeriesOut
            known = facts[event.id]
            then = known.get("after") or known.get("before")
            return (event, model.model_validate(event.data), then) if then is not None else None
    return None


def _people(target: BookingOut | SeriesOut, known: Mapping[str, Any]) -> set[str]:
    """The booking's people (M7 spec §2.3): its creator, the person it's for, and the users its resources are."""
    users: Mapping[str, str] = known.get("users", {})
    found = {users[id] for id in known.get("resources", []) if id in users}
    found.update(user for user in (target.created_by, target.booked_for) if user)
    return found


def _stage(event: EventOut) -> str | None:
    """The approval stage the event's subject was at for its approvers (decision 14): where it waits now, else where
    it waited before the event (a request cancelled, declined or approved at that stage)."""
    for found in (event.data.get("approval_stage"), (event.changes or {}).get("approval_stage")):
        if isinstance(found, str) and found:
            return found
    return None


def stage_approvers(
    scheduler: "Scheduler", tenant: str, target: BookingOut | SeriesOut, known: Mapping[str, Any]
) -> set[str]:
    """Who may approve the target at its `approval_stage`, as candidates, from its facts
    then (`known["stages"]`): a permission stage's holders; a field stage's users (less the people) and its groups'
    members through `UserDirectory`, or `booking.approve`'s holders when it names no one else; then the current
    substitutes of the users found. Asks the host: call it with no library transaction open."""
    stages: Sequence[Mapping[str, Any]] = known.get("stages") or []
    stage = next((found for found in stages if found.get("key") == target.approval_stage), None)
    if stage is None and stages and target.approval_stage is not None:
        stage = stages[0]  # a key gone from the type counts as its first stage, as `stage_at` reads it
    workspace = target.workspace_id
    if stage is None or "users" not in stage:
        permission = stage.get("permission") if stage is not None else None
        found = scheduler.holders(tenant, workspace, permission or _APPROVE)
    else:
        users = frozenset(stage["users"]) - _people(target, known)
        groups = frozenset(stage["groups"])
        if users or groups:
            found = expand(scheduler.hooks, tenant, workspace, (), Principals(users, groups, everyone=False))
        else:  # nobody left to approve it: the holders of booking.approve (spec §3.2)
            found = scheduler.holders(tenant, workspace, _APPROVE)
    with scheduler.db.session(tenant) as s:
        found |= substitutes_of(s, found, workspace, scheduler.clock())
    return found


def _candidates(found: Collection[str], kind: str, event: EventOut, tenant: str) -> list[str]:
    """The users found, by id, without the event's actor and the library's ids, `MAX_RECIPIENTS` at most."""
    candidates = sorted(
        user
        for user in found
        if isinstance(cast(object, user), str) and user and user != event.actor and not reserved_user_id(user)
    )  # an untyped kind may draft anything
    if len(candidates) > MAX_RECIPIENTS:
        _log.warning(
            "a %s notice of event %d in tenant %r has %d candidates: it goes to the first %d, by id",
            kind, event.seq, tenant, len(candidates), MAX_RECIPIENTS,
        )  # fmt: skip
    return candidates[:MAX_RECIPIENTS]


def _users(running: jobs.Running) -> "_Users":
    """The host's users by id (`lookup_user`), each asked once in the job's run: a write that deletes a series with
    its occurrences checks the same people against each."""
    scheduler, tenant = running.scheduler, running.job.tenant_id
    return cache(partial(lookup_user, scheduler.hooks, tenant))


def _workspace_recipients(
    running: jobs.Running, kind: str, event: EventOut, draft: NoticeDraft, users: "_Users"
) -> list[_Recipient]:
    """A workspace notice's audiences as users (M10 spec §3.12): the users named who may view the workspace, and for
    `"admins"` the holders of `workspace.admin`, each checked through the host's hooks."""
    scheduler, tenant = running.scheduler, running.job.tenant_id
    if event.subject_kind != "workspace" or event.subject_id != draft.subject_id or event.type == "workspace.deleted":
        _log.warning("notice kind %r drafted a notice about workspace %s, which its event isn't about: left out",
                     kind, draft.subject_id)  # fmt: skip
        return []
    target = WorkspaceOut.model_validate(event.data)
    asked_for: dict[str, set[str]] = {}
    for audience in draft.audiences:
        if audience == "admins":
            for user in scheduler.holders(tenant, target.id, _ADMIN):
                asked_for.setdefault(user, set()).add(_ADMIN)
        elif audience not in AUDIENCES:
            asked_for.setdefault(audience, set()).add(_VIEW_WORKSPACE)
    recipients: list[_Recipient] = []
    for user_id in _candidates(asked_for, kind, event, tenant):
        user = users(user_id)
        if user is None:
            continue
        ctx = Context(scheduler.db, tenant, user, scheduler.hooks, scheduler.plugins, scheduler.clock)
        with ctx.read():
            passed = any(ctx.allowed(action, target) for action in sorted(asked_for[user_id]))
        if passed:
            recipients.append(_Recipient(user_id, *_channels(scheduler, tenant, user_id, kind)))
    return recipients


def _recipients(
    running: jobs.Running,
    kind: str,
    event: EventOut,
    draft: NoticeDraft,
    write: Sequence[EventOut],
    facts: Mapping[uuid.UUID, Mapping[str, Any]],
    users: "_Users",
) -> list[_Recipient]:
    """The draft's audiences as users, each checked as the API would check them (M7 spec §2.3, §2.4): the people may
    view it, the approvers may approve it, the users named may view it. Never the actor, never the library's ids."""
    scheduler = running.scheduler
    tenant = running.job.tenant_id
    found = _subject(draft, write, facts)
    if found is None:
        _log.warning(
            "notice kind %r drafted a notice about %s %s, which no event of its write is about: left out",
            kind, draft.subject_kind, draft.subject_id,
        )  # fmt: skip
        return []
    about, target, known = found
    people = _people(target, known)
    staged = target.model_copy(update={"approval_stage": _stage(about)})  # asked about at the stage it was at
    asked_for: dict[str, set[str]] = {}
    for audience in draft.audiences:
        if audience == "people":
            for user in people:
                asked_for.setdefault(user, set()).add(_VIEW)
        elif audience == "approvers":
            approvers = stage_approvers(scheduler, tenant, staged, known)
            approvers |= people & scheduler.holders(tenant, staged.workspace_id, _SELF_APPROVE)
            for user in approvers:
                asked_for.setdefault(user, set()).add(_APPROVE)
        elif audience == "handlers":  # who hands the workspace's bookings over (M8 spec §5.1), if they may view it
            for user in scheduler.holders(tenant, target.workspace_id, _HANDOVER):
                asked_for.setdefault(user, set()).add(_VIEW)
        elif audience not in AUDIENCES:
            asked_for.setdefault(audience, set()).add(_VIEW)
    candidates = _candidates(asked_for, kind, event, tenant)
    gone = about.type.endswith(".deleted")
    recipients: list[_Recipient] = []

    def passes(user_id: str, actions: set[str]) -> str | None:
        """The first of `actions` the user may take, approving first, as the API would check them; or None."""
        user = users(user_id)
        if user is None:
            return None
        ctx = Context(scheduler.db, tenant, user, scheduler.hooks, scheduler.plugins, scheduler.clock)
        then = asked(user.id, staged, known, user.groups) if gone else None
        if _APPROVE in actions:
            ctx.prepare_stages()  # whom they stand in for, before the check (decision 20)
        return next(
            (
                action
                for action in sorted(actions, key=lambda action: action != _APPROVE)
                if may_as(ctx, action, staged if action == _APPROVE else target, facts=then)
            ),
            None,
        )

    def add(user_id: str) -> None:
        inbox, channels = _channels(scheduler, tenant, user_id, kind)
        recipients.append(_Recipient(user_id, inbox, channels))

    told_approver = False
    for user_id in candidates:
        passed = passes(user_id, asked_for[user_id])
        if passed is not None:
            told_approver |= passed == _APPROVE
            add(user_id)
    if "approvers" in draft.audiences and not told_approver:
        # Nobody the stage names may act on it (a private type's field): whoever may approve it hears of
        # it instead, the holders of booking.approve and workspace.admin, each still checked.
        ws = staged.workspace_id
        wider = scheduler.holders(tenant, ws, "booking.approve") | scheduler.holders(tenant, ws, "workspace.admin")
        checked = {recipient.user_id for recipient in recipients} | set(candidates)
        extra = sorted(user for user in wider - checked if user != event.actor and not reserved_user_id(user))[
            :MAX_RECIPIENTS
        ]
        for user_id in extra:
            if passes(user_id, {_APPROVE}) is not None:
                add(user_id)
    return recipients


def _channels(scheduler: "Scheduler", tenant: str, user_id: str, kind: str) -> tuple[bool, tuple[str, ...]]:
    """Whether the notice goes to the user's inbox, and through which of the plugins' channels (M7 spec §2.7)."""
    available = list(scheduler.plugins.channels)
    hooks = scheduler.hooks
    wanted = hooks.notice_channels(tenant, user_id, kind) if isinstance(hooks, NotificationPreferences) else None
    if wanted is None:
        return True, tuple(available)
    chosen = {name for name in cast(Collection[object], wanted) if isinstance(name, str)}  # as the host answered
    unknown = chosen - {*available, INBOX}
    if unknown:
        _log.debug("the preferences of %r in tenant %r name unknown channels %s", user_id, tenant, sorted(unknown))
    return INBOX in chosen, tuple(name for name in available if name in chosen)


def _store(s: Session, scheduler: "Scheduler", plan: _Planned, now: datetime) -> None:
    """Phase 2: the notice, its recipients and their deliveries, in the job's write."""
    event, draft = plan.event, plan.draft
    notice = Notice(
        kind=plan.kind,
        workspace_id=event.workspace_id,
        subject_kind=draft.subject_kind,
        subject_id=draft.subject_id,
        event_id=event.id,
        event_seq=event.seq,
        write_id=event.write,
        actor=event.actor,
        comment=draft.comment,
        values={
            **{str(key): str(value) for key, value in draft.values.items() if key != RESOURCES},
            **({RESOURCES: list(plan.resources)} if plan.resources else {}),
        },
        created_at=now,
        updated_at=now,
    )
    s.add(notice)
    s.flush()
    kinds = scheduler.kinds
    for recipient in plan.recipients:
        s.add(
            NoticeRecipient(
                notice_id=notice.id,
                user_id=recipient.user_id,
                inbox=recipient.inbox,
                deleted=plan.deleted.stored() if plan.deleted is not None else None,
                created_at=now,
                updated_at=now,
            )
        )
        for channel in recipient.channels:
            name = delivery_kind(channel)
            payload = {"notice_id": str(notice.id), "user_id": recipient.user_id}
            jobs.queue_known(s, name, kinds[name], payload, now=now)


# --- retention ------------------------------------------------------------------------------------------------------


def waiting(engine: Engine) -> int:
    """How many notice jobs (making and delivering) wait in every tenant (read outside any tenant): a worker without
    `get_user` leaves them to one with it."""
    with engine.connect() as connection:
        found = select(func.count()).select_from(Job).where(Job.kind.like("notices.%"), Job.status == "queued")
        return int(connection.scalar(found) or 0)


def tenants_to_prune(engine: Engine, before: datetime) -> list[str]:
    """The tenants holding notices made before `before` (read outside any tenant)."""
    with engine.connect() as connection:
        found = select(Notice.tenant_id).where(Notice.created_at < before).distinct()
        return sorted(connection.scalars(found))


def prune(s: Session, before: datetime) -> int:
    """Delete the session's tenant's notices made before `before`, recipients first; how many notices went."""
    old = select(Notice.id).where(Notice.created_at < before)
    s.execute(
        delete(NoticeRecipient).where(NoticeRecipient.notice_id.in_(old)).execution_options(synchronize_session=False)
    )
    gone = s.execute(delete(Notice).where(Notice.created_at < before).execution_options(synchronize_session=False))
    return cast(CursorResult[Any], gone).rowcount


# --- delivering -----------------------------------------------------------------------------------------------------


def _deliverer(channel: str) -> Callable[[jobs.Running], None]:
    """The run of `channel`'s delivery jobs: one notice for one recipient, read as they may see it now (M7 spec
    §2.5). It gives up when the notice, the recipient's row, the user or the channel is gone, and retries when it runs
    without `get_user` (fail closed) or the host's lookup fails."""

    def run(running: jobs.Running) -> None:
        scheduler = running.scheduler
        if not notices_on(scheduler.hooks):
            raise jobs.Retry("delivering a notice needs the host's get_user (M7 spec §2.6)")
        tenant, payload = running.job.tenant_id, running.job.payload
        notice_id, user_id = uuid.UUID(str(payload["notice_id"])), str(payload["user_id"])
        with running.ctx.read() as s:
            notice = read_notice(s, notice_id, user_id)
        if notice is None:
            raise jobs.GiveUp(f"the notice {notice_id} or its recipient {user_id!r} is gone")
        found = scheduler.plugins.channels.get(channel)
        if found is None:
            raise jobs.GiveUp(f"the channel {channel!r} is gone")
        user = lookup_user(scheduler.hooks, tenant, user_id)
        if user is None:
            raise jobs.GiveUp(f"the host no longer knows the user {user_id!r}")
        view = seen(user_context(scheduler, tenant, user), notice)
        found.deliver(
            Delivery(
                notice_id=notice.id,
                tenant_id=tenant,
                kind=notice.kind,
                recipient=user,
                level=view.level,
                subject=view.subject,
                workspace_id=view.workspace_id,
                workspace_name=view.workspace_name,
                actor_name=view.actor_name,
                comment=view.comment,
                texts=view.texts,
            )
        )

    return run

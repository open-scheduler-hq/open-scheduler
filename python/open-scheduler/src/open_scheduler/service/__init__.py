"""The service layer: every operation with its rules and its own transaction (spec §4.2).

    scheduler = Scheduler("sqlite:///scheduler.db", hooks)
    with scheduler.session(tenant_id="acme", user=user) as s:
        s.bookings.create(BookingIn(...))

Without hooks, `authorize` always allows (scripts and tests). With hooks, every operation asks `hooks.authorize`.
A plugin's handlers use the same session: the services, `authorize`, and `read()` and `write()` for its own tables
(M4 spec §3).
"""

import logging
import threading
import uuid
from collections import ChainMap, Counter
from collections.abc import Callable, Collection, Generator, Mapping, Sequence
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from types import MappingProxyType
from typing import Literal, cast

from pydantic import BaseModel
from sqlalchemy import Engine, select

from ..engine.fields import CustomFieldType
from ..engine.utilization import UtilizationStep
from ..errors import Forbidden, NotFound
from ..files import FileStore
from ..hooks import (
    ACTIONS,
    SYSTEM_USER_ID,
    Claims,
    Hooks,
    MemberEmailCheck,
    User,
    UserLookup,
    UserRecords,
    VerifiedMemberLookup,
    VisitorHost,
    reserved_user_id,
)
from ..i18n import pick
from ..plugins import Plugins, Schedule, UiModule
from ..schemas import (
    CurrentUserOut,
    MeOut,
    NoticeKindOut,
    PluginOut,
    PurgeReport,
    ScheduleRunOut,
    TenantDeleteReport,
    TimelineOut,
    UtilizationOut,
)
from ..secrets import SecretStore
from ..storage import Database, OSSession
from ..storage.models import Role, RoleAssignment
from . import carry_over as carry_over  # registers its job kinds and schedule, as delivery does
from . import events, holders, jobs, notices, plugin_events
from . import overdue as overdue  # the same: the `bookings.overdue` schedule (M8 spec §5.1)
from .availability import Availability
from .blocked_periods import BlockedPeriods
from .booking_types import BookingTypes
from .bookings import Bookings
from .bridges import Bridges
from .calendars import Calendars
from .context import (
    PLUGIN_CHECKED_KEY,
    RULE_READ_LIMIT,
    BookingTarget,
    Context,
    check_filters,
    operation_running,
    system_clock,
)
from .delivery import DEFAULT_TIMEOUT, MAX_TIMEOUT
from .event_reads import Events
from .events import DEFAULT_RETENTION, MIN_RETENTION, PruneResult
from .files import DEFAULT_MAX_FILE_BYTES, UNNAMED_LIMIT, Files
from .handover import Handover
from .holders import Principals
from .inbox import Inbox
from .jobs import JobsRun
from .live import Live
from .names import Names
from .nodes import Nodes
from .notices import DEFAULT_NOTICE_RETENTION
from .principals import PrincipalDirectory
from .products import Products, give_default_roles
from .purge import check_user_id, purge_group, purge_user, refuse_user_id
from .quotas import QuotaAllowances, QuotaGrants, Quotas
from .resource_types import ResourceTypes
from .resources import Resources
from .roles import OwnerBootstrap, RoleAssignments, Roles, bootstrap_owner
from .schedules import CORE_SCHEDULES, check_every, queue_now, queue_slot, slot_start
from .series import Series
from .stream import DEFAULT_MAX_AGE, Hub, LiveStream
from .substitutes import ApprovalSubstitutes
from .templates import Templates
from .tenant_delete import delete_tenant
from .timeline import build_timeline
from .users import lookup_user, users_known
from .utilization import build_utilization
from .webhooks import Webhooks
from .worker import POLL_EVERY, THREADS, Worker
from .workspaces import Workspaces

__all__ = ["JobsRun", "LiveStream", "OwnerBootstrap", "Principals", "PruneResult", "Scheduler", "SchedulerSession"]

_log = logging.getLogger(__name__)


def _ui_address(plugin: str, module: UiModule | None) -> str | None:
    """Where a plugin's UI module is served, relative to the API's mount, tagged with its digest (M7 spec §3.1)."""
    return None if module is None else f"/v1/plugins/{plugin}/ui.js?v={module.digest}"


def _takes_settings(model: type[BaseModel] | None) -> bool:
    """Whether a plugin's field type or rule kind checked against `model` can be given any settings."""
    return model is not None and (bool(model.model_fields) or model.model_config.get("extra") == "allow")


class SchedulerSession:
    """The operations for one tenant and one user. Each call runs in its own transaction, or joins this session's
    `write()` or `read()` when one is running in the thread (M4 spec §13.3). `secrets`: the scheduler's store, which
    seals webhook secrets (M9 spec §2.5)."""

    def __init__(self, ctx: Context, hub: Hub, *, secrets: SecretStore | None = None) -> None:
        self._ctx = ctx
        self._hub = hub
        self.secrets = secrets
        """The scheduler's store of sealed values (`Scheduler.secrets`), for a plugin's own (`sealed_columns`); None:
        the host keeps no secrets."""
        self.workspaces = Workspaces(ctx)
        self.bridges = Bridges(ctx)
        self.availability = Availability(ctx)
        self.resource_types = ResourceTypes(ctx)
        self.resources = Resources(ctx)
        self.calendars = Calendars(ctx)
        self.nodes = Nodes(ctx)
        self.booking_types = BookingTypes(ctx)
        self.bookings = Bookings(ctx)
        self.handover = Handover(ctx)
        self.files = Files(ctx)
        self.series = Series(ctx)
        self.blocked_periods = BlockedPeriods(ctx)
        self.quotas = Quotas(ctx)
        self.quota_grants = QuotaGrants(ctx)
        self.quota_allowances = QuotaAllowances(ctx)
        self.roles = Roles(ctx)
        self.role_assignments = RoleAssignments(ctx)
        self.approval_substitutes = ApprovalSubstitutes(ctx)
        self.events = Events(ctx)
        self.live = Live(ctx)
        self.webhooks = Webhooks(ctx, secrets)
        self.notices = Inbox(ctx)
        self.templates = Templates(ctx, self)
        self.products = Products(ctx, self)
        self.principal_directory = PrincipalDirectory(ctx)
        self.names = Names(ctx)

    @property
    def tenant_id(self) -> str:
        return self._ctx.tenant_id

    @property
    def user(self) -> User:
        return self._ctx.user

    @property
    def field_types(self) -> Mapping[str, CustomFieldType]:
        """The active plugins' field types by their names, for a plugin that has custom fields of its own: what
        `validate_field_defs`, `kept_values` and `validate_values` (`open_scheduler.engine.fields`) check them with.
        Read-only: a plugin adds its own through the `field_types` hook."""
        return MappingProxyType(self._ctx.plugins.field_types)

    def me(self, workspace_id: uuid.UUID | None = None) -> MeOut:
        """Who the user is, as the host's `get_current_user` gave them, and whether the hook allows them
        `tenant.admin` (M5 spec §3.1); with `workspace_id`, their permissions there from their role assignments, a
        UI's hint (M10 spec §2.4). 404 for a workspace they may not view."""
        user = self._ctx.user
        permissions: list[str] | None = None
        if workspace_id is not None:
            try:
                self.workspaces.get(workspace_id)
            except Forbidden:
                raise NotFound("There's no such workspace.") from None
            with self._ctx.read() as s:
                permissions = sorted(self._ctx.permissions_in(s, workspace_id))
        with self._ctx.read():
            tenant_admin = self._ctx.allowed("tenant.admin", None)
        return MeOut(
            user=CurrentUserOut(id=user.id, display_name=user.display_name, groups=list(user.groups)),
            tenant_admin=tenant_admin,
            permissions=permissions,
        )

    def purge_user(self, user_id: str) -> PurgeReport:
        """Remove what the library and its plugins keep of the user `user_id` of this tenant (M7 spec §3.6): their role
        assignments, their place among notices' recipients, and what plugins keep (the `ics` plugin's feeds), as the
        caller: `tenant.admin`, then `role.assign` on each assignment, so one they couldn't unassign is a 403 with
        nothing removed. Bookings, events, quotas and resources stay. `LastAdmin` when no tenant-wide admin assignment
        would be left; 422 for an id that can't be a user's. The host's own records are its `forget_user`'s."""
        refuse_user_id(user_id)
        return purge_user(self._ctx, user_id)

    def run_schedule(self, name: str) -> ScheduleRunOut:
        """Queue the periodic schedule `name`'s job for this tenant now (`POST /v1/schedules/{name}/run`), for a host
        that runs schedules itself: the worker runs it. `tenant.admin`. `NotFound` (`schedule.not_found`) for a schedule
        that doesn't exist."""
        ctx = self._ctx
        with ctx.read():
            ctx.authorize("tenant.admin", None)
        schedule = ctx.plugins.schedules.get(name) or CORE_SCHEDULES.get(name)
        if schedule is None:
            raise NotFound(f"no periodic schedule {name!r}", code="schedule.not_found", params={"name": name})
        kind = ctx.plugins.job_kinds.get(schedule.job_kind) or jobs.KINDS[schedule.job_kind]
        return ScheduleRunOut(name=name, job_id=queue_now(ctx.db, schedule, kind, ctx.tenant_id, ctx.now()))

    def remove_user(self, user_id: str) -> PurgeReport:
        """`purge_user`, then the host's `forget_user` (`DELETE /v1/users`, M7 spec §3.6): `tenant.admin` is asked once,
        by the purge, before anything goes, since the purge may take the caller's own admin role. `NotFound`
        (`user.not_found`) when nothing was purged and the host doesn't know them, or keeps no users."""
        report = self.purge_user(user_id)
        purged = report.role_assignments or report.notices or report.resources or any(report.plugins.values())
        if not self._host_forgets(user_id) and not purged:
            raise NotFound(f"no user {user_id!r} is known", code="user.not_found", params={"id": user_id})
        return report

    def _host_forgets(self, user_id: str) -> bool:
        hooks = self._ctx.hooks
        return isinstance(hooks, UserRecords) and hooks.forget_user(self._ctx.tenant_id, user_id)

    def forget_user(self, user_id: str) -> None:
        """Make the host forget the user `user_id` of this tenant, through its optional `forget_user`
        (`hooks.UserRecords`, M6 spec §2.5). `tenant.admin`, asked in a read that has closed before the host is asked,
        so a host reading its own tables doesn't wait for this one's connection. `NotFound` (`user.not_found`) when the
        host doesn't know them, or keeps no users."""
        check_filters(id=user_id)
        with self._ctx.read():
            self._ctx.authorize("tenant.admin", None)
        if not self._host_forgets(user_id):
            raise NotFound(f"no user {user_id!r} is known", code="user.not_found", params={"id": user_id})

    def timeline(
        self,
        workspace_id: uuid.UUID,
        *,
        start: datetime,
        end: datetime,
        locale: str | None = None,
        include_inactive: bool = False,
    ) -> TimelineOut:
        """Everything a timeline view of `[start, end)` needs, in one read (spec §5.3, M2 spec §10.1); holiday names
        in the language that matches `locale` (None: each country's own). Resources retired before the window are left
        out unless `include_inactive` (M10 spec §3.15)."""
        self._ctx.prepare_stages()  # whom a substitute stands in for, before the read
        return build_timeline(self._ctx, workspace_id, start, end, locale, include_inactive=include_inactive)

    def utilization(
        self,
        workspace_id: uuid.UUID,
        *,
        start: datetime | None,
        end: datetime | None,
        step: UtilizationStep = UtilizationStep.DAY,
        week_start: int = 1,
    ) -> UtilizationOut:
        """What each resource of the workspace's tree uses of its capacity over `[start, end)`, per day, week or
        month of the workspace's zone (M5 spec §13); weeks start on `week_start` (1 Monday to 7 Sunday).
        `workspace.view`; at most 400 days."""
        return build_utilization(self._ctx, workspace_id, start=start, end=end, step=step, week_start=week_start)

    def stream(self, workspace_id: uuid.UUID, after: int | None = None, *, until: datetime | None = None) -> LiveStream:
        """The user's stream of the workspace's timeline (M3 spec §6.2), going on after the seq `after`: a timeline's
        `last_seq`, or the last message's (None: from now). It ends with `restart` (`max_age`) at the hub's
        `max_age`, or at `until` if that comes first: when the caller's credentials expire (an aware datetime; M6 spec
        §2.8). 503 `service_unavailable` once the hub is closed (`Hub.close()`); 404 for a workspace that doesn't
        exist; `workspace.view`. Iterate its `messages()` on an asyncio event loop; `live` gives the same changes to a
        transport of a host's own."""
        return self._hub.open(self._ctx, workspace_id, after, until)

    # --- for plugins (M4 spec §3) -----------------------------------------------------------------------------------

    @contextmanager
    def read(self) -> Generator[OSSession]:
        """A read of the tenant's rows, in a transaction of its own: a SQLAlchemy session with the tenant filter,
        closed without a commit when the block ends. `authorize` asks inside it, and the services' calls join it."""
        with self._ctx.read() as s:
            yield s

    @contextmanager
    def write(self, *, dry_run: bool = False, wait: float | None = None) -> Generator[OSSession]:
        """A write, as the core's: the same transaction and locks (BEGIN IMMEDIATE on SQLite, READ COMMITTED on
        PostgreSQL), committed when the block ends, rolled back if it raises. The jobs it queues go with the commit.
        `dry_run`: everything runs, the database's checks included, then it rolls back. The services' calls inside it
        join it, so they commit or roll back with it, and their reads and checks see its changes; one that raises
        leaves nothing of what it did, so the caller may catch the error and carry on. `savepoint()` undoes several
        calls, and the block's own rows, together. SQLite lets one write in at a time: `wait`, how many seconds at most
        to wait for another (None: half a minute; a moment for what may as well be written later); then it's refused,
        which `open_scheduler.storage.database_busy(error)` tells."""
        with self._ctx.write(dry_run=dry_run, wait=wait) as s:
            yield s

    @contextmanager
    def savepoint(self) -> Generator[OSSession]:
        """Inside `write()`: a part that may fail alone, such as several service calls and rows of your own. If the
        block raises, what it did is rolled back (a SAVEPOINT) with the events it recorded, and the error goes on, for
        the caller to catch and carry on with the write.
        `RuntimeError` outside a write of this session."""
        with self._ctx.savepoint() as s:
            yield s

    def now(self) -> datetime:
        """The current time in UTC, from the scheduler's clock, which tests fix: what a plugin should record as now."""
        return self._ctx.now()

    def authorize(self, action: str, target: object | None = None, *, workspace_id: uuid.UUID | None = None) -> None:
        """Raise `Forbidden` (403) unless the user may do `action`, as the services do: the host's `authorize` hook
        gets the check, with `target` and the workspace it's about (`workspace_id`, else the target's) and the user's
        permissions there. Asks in the running `read()` or `write()`, or in a read of its own. `ValueError` for an
        action that is neither the core's (`hooks.ACTIONS`) nor a plugin's, and for a `booking.*` action without the
        booking (its `BookingOut`, a `BookingDraft` or a series' `SeriesOut`)."""
        if action not in ACTIONS and action not in self._ctx.plugins.actions:
            raise ValueError(f"unknown action {action!r}: neither the core's nor an active plugin's")
        if action.startswith("booking.") and not isinstance(target, BookingTarget):
            raise ValueError(f"{action} is asked about a booking: pass its BookingOut, a BookingDraft or a SeriesOut")
        with self._ctx.operation() as s:
            self._ctx.authorize(action, target, workspace_id=workspace_id)
            plugin = self._ctx.plugin
            if plugin is not None and action in self._ctx.plugins.actions and action.partition(".")[0] == plugin:
                checked: set[str] = s.info.setdefault(PLUGIN_CHECKED_KEY, set())
                checked.add(plugin)  # `as_plugin()` may follow, in this operation (M10 spec §3.3)

    def verified_member_by_email(self, email: str) -> str | None:
        """The host's verified member with `email` (`hooks.VerifiedMemberLookup`, M10 spec §4.2), asked with this
        session's tenant: an account id, or None when there's none, the host lacks the method, it fails (logged), or
        it answers anything but an id that isn't the library's own. `RuntimeError` inside a read or write: hosts are
        asked outside operations."""
        self._outside("verified_member_by_email")
        hooks = self._lookups()
        if not isinstance(hooks, VerifiedMemberLookup):
            return None
        try:
            answer = cast(object, hooks.verified_member_by_email(self._ctx.tenant_id, email))
        except Exception:
            _log.exception("the host's verified_member_by_email() failed; taken as no account")
            return None
        if not isinstance(answer, str) or not answer or reserved_user_id(answer):
            if answer is not None:
                _log.error("the host's verified_member_by_email() answered %.100r; taken as no account", answer)
            return None
        return answer

    def member_has_email(self, user_id: str, email: str) -> bool | None:
        """Whether `email` is the email of the host's member `user_id`, verified or not (`hooks.MemberEmailCheck`),
        asked with this session's tenant; None when the host lacks the method, it fails (logged) or it answers anything
        but a bool. `RuntimeError` inside a read or write: hosts are asked outside operations."""
        self._outside("member_has_email")
        hooks = self._lookups()
        if not isinstance(hooks, MemberEmailCheck):
            return None
        try:
            answer = cast(object, hooks.member_has_email(self._ctx.tenant_id, user_id, email))
        except Exception:
            _log.exception("the host's member_has_email() failed; taken as no answer")
            return None
        return answer if isinstance(answer, bool) else None

    def finds_members(self) -> bool:
        """Whether the host answers `verified_member_by_email` at all (`hooks.VerifiedMemberLookup`), so a None from it
        means "no such member" rather than "can't tell". Asks nothing: allowed inside an operation."""
        return isinstance(self._lookups(), VerifiedMemberLookup)

    def known_user(self, user_id: str) -> bool:
        """Whether the host knows `user_id` in this session's tenant now (its `get_user`); False for the library's own
        ids, for a host without `get_user`, and when it fails (logged). Without hooks, as `AllowAll`, any id.
        `RuntimeError` inside a read or write."""
        self._outside("known_user")
        hooks = self._lookups()
        if hooks is not None and not isinstance(hooks, UserLookup):
            return False
        try:
            return lookup_user(hooks, self._ctx.tenant_id, user_id) is not None
        except Exception:
            _log.exception("the host's get_user() failed; the user is taken as unknown")
            return False

    def gone_user(self, user_id: str) -> bool:
        """Whether the host says that it doesn't know `user_id` (any more), by its `get_user`; False where it can't say:
        for the library's own ids, for a host without `get_user`, and when it fails (logged). `RuntimeError` inside a
        read or write."""
        self._outside("gone_user")
        hooks = self._lookups()
        if reserved_user_id(user_id) or (hooks is not None and not isinstance(hooks, UserLookup)):
            return False
        try:
            return lookup_user(hooks, self._ctx.tenant_id, user_id) is None
        except Exception:
            _log.exception("the host's get_user() failed; the user isn't taken as gone")
            return False

    def announce(
        self,
        name: str,
        workspace_id: uuid.UUID,
        subject_id: uuid.UUID,
        data: Mapping[str, str | int | bool | None],
        *,
        private: bool = False,
    ) -> None:
        """Inside `write()`: add an event of a plugin's kind `name` (`event_kinds()`) to the log (M12 spec §4.7), in the
        workspace and about `subject_id`, a record of the plugin's. It commits with the write, in the order of its other
        events, and reaches the log, the workspace's live stream, webhooks and other plugins' handlers.

        `data` is for ids and numbers, at most 1 KB: say what changed, not its content, which the viewer asks your
        routes for. Viewers hear of it only if the kind's `sees` says so. Webhooks and handlers have no viewer: with
        `private`, only those with `include_private` get it, so set it for what only some people may see.

        `RuntimeError` outside a write of this session; `ValueError` for a kind no active plugin declares; `NotFound`
        for a workspace the tenant doesn't have; `TypeError` and `ValueError` for data that isn't whole numbers,
        booleans, None or texts of at most 255 characters, or is over 1 KB."""
        plugin_events.announce(self._ctx, name, workspace_id, subject_id, data, private=private)

    @property
    def visitor_host(self) -> VisitorHost | None:
        """The host's hooks when they take visitors (`hooks.VisitorHost`), a job's too; else None. What it's asked, ask
        it outside `read()` and `write()`."""
        hooks = self._lookups()
        return hooks if isinstance(hooks, VisitorHost) else None

    def _lookups(self) -> object | None:
        return self._ctx.lookups if self._ctx.lookups is not None else self._ctx.hooks

    def _outside(self, name: str) -> None:
        if operation_running():
            raise RuntimeError(f"{name}() asks the host: call it outside read() and write()")

    @contextmanager
    def as_plugin(self) -> Generator[None]:
        """Inside `write()` or `read()`, after `authorize()` allowed one of your plugin's own actions in it: write, or
        read, as the plugin (M10 spec §3.3). Checks inside the block answer as for your plugin's jobs, so the services
        return what they return to your jobs, private values included: don't hand it to the user as it is. Records and
        events keep the user, and the events name your plugin as `via`, so its event handlers don't hear them. For
        keeping derived records in step, never for skipping a check the user should face. `RuntimeError` outside a
        plugin route's session, outside a read or write of this session, before that authorize, or inside another
        `as_plugin()`."""
        with self._ctx.as_plugin():
            yield

    def plugins(self, locale: str = "en") -> list[PluginOut]:
        """The active plugins, in name order, for any signed-in user (M4 spec §2.4), with their messages in `locale`,
        falling back key by key to English (§9.2)."""
        registry = self._ctx.plugins
        permissions: dict[str, list[str]] = {}
        for plugin, permission in registry.permission_declarations:
            permissions.setdefault(plugin, []).append(permission.name)
        field_types: dict[str, list[str]] = {}
        plain_types: dict[str, list[str]] = {}
        for plugin, field_type in registry.field_type_declarations:
            field_types.setdefault(plugin, []).append(field_type.name)
            if not _takes_settings(field_type.settings):
                plain_types.setdefault(plugin, []).append(field_type.name)
        rule_kinds: dict[str, list[str]] = {}
        plain_kinds: dict[str, list[str]] = {}
        for plugin, rule_kind in registry.rule_kind_declarations:
            rule_kinds.setdefault(plugin, []).append(rule_kind.name)
            if not _takes_settings(rule_kind.params):
                plain_kinds.setdefault(plugin, []).append(rule_kind.name)
        templates: dict[str, list[str]] = {}
        for plugin, template in registry.template_declarations:
            templates.setdefault(plugin, []).append(template.name)
        notice_kinds: dict[str, list[NoticeKindOut]] = {}
        for plugin, notice_kind in registry.notice_kind_declarations:
            out = NoticeKindOut(name=notice_kind.name, email_default=notice_kind.email_default)
            notice_kinds.setdefault(plugin, []).append(out)
        channels: dict[str, list[str]] = {}
        for plugin, channel in registry.channel_declarations:
            channels.setdefault(plugin, []).append(channel.name)
        listed: list[PluginOut] = []
        for active in registry.active:
            routes = registry.routes.get(active.name)
            serves = routes is not None and any(r is not None and r.routes for r in (routes.router, routes.public))
            listed.append(
                PluginOut(
                    name=active.name,
                    version=active.version,
                    builtin=active.builtin,
                    routes=serves,
                    permissions=permissions.get(active.name, []),
                    field_types=field_types.get(active.name, []),
                    rule_kinds=rule_kinds.get(active.name, []),
                    field_types_without_settings=plain_types.get(active.name, []),
                    rule_kinds_without_settings=plain_kinds.get(active.name, []),
                    templates=templates.get(active.name, []),
                    messages=pick(registry.messages.get(active.name, {}), locale),
                    notice_kinds=notice_kinds.get(active.name, []),
                    channels=channels.get(active.name, []),
                    ui=_ui_address(active.name, registry.ui_modules.get(active.name)),
                )
            )
        return listed


class Scheduler:
    def __init__(
        self,
        db: Database | Engine | str,
        hooks: Hooks | None = None,
        *,
        plugins: Sequence[object] = (),
        load_entry_points: bool = True,
        disabled_plugins: Collection[str] = (),
        clock: Callable[[], datetime] | None = None,
        event_retention: timedelta = DEFAULT_RETENTION,
        stream_max_age: timedelta = DEFAULT_MAX_AGE,
        webhooks_allow_private_networks: bool = False,
        webhook_timeout: timedelta = DEFAULT_TIMEOUT,
        notice_retention: timedelta = DEFAULT_NOTICE_RETENTION,
        schedules: bool = True,
        locale: str = "en",
        files: FileStore | None = None,
    ) -> None:
        """`plugins`: plugin objects in code, besides the built-in and installed ones (`load_entry_points=False`
        skips the installed ones); `disabled_plugins`: names of plugins to switch off, built-in ones included (M4 spec
        §2.3). With `hooks`, a plugin may leave itself out (`unavailable`).
        `clock` returns the current time as an aware datetime (default: the system clock); tests fix it.
        `event_retention`: how long `prune_events` keeps events, at least an hour (M3 spec §5.4); else `ValueError`.
        `notice_retention`: how long `prune_notices` keeps notices, at least an hour (M7 spec §2.6); else `ValueError`.
        `stream_max_age`: how long a stream runs before it tells the client to load the timeline again and reconnect
        (M3 spec §6.5), so that changes to a host's own rules reach open timelines; positive, else `ValueError`.
        `webhooks_allow_private_networks`: deliver webhooks to private, loopback and other non-global addresses too
        (§7.6; demos and tests). `webhook_timeout`: how long a delivery may take, the whole request (§7.5); positive
        and at most a minute, so it ends well inside its job's lease, else `ValueError`. `schedules`: queue the periodic
        schedules' jobs (M8 spec §4.1; False: a host runs them itself, through the route). `locale`: the language of the
        texts jobs write when the hooks have no `TenantLocale`. `files`: where pictures are kept
        (M8 spec §6.1; None: nowhere, and the files routes answer 501)."""
        if event_retention < MIN_RETENTION:
            raise ValueError("event_retention must be at least one hour")
        if notice_retention < MIN_RETENTION:
            raise ValueError("notice_retention must be at least one hour")
        if stream_max_age <= timedelta(0):
            raise ValueError("stream_max_age must be positive")
        if not timedelta(0) < webhook_timeout <= MAX_TIMEOUT:
            raise ValueError("webhook_timeout must be positive and at most a minute")
        self.db = db if isinstance(db, Database) else Database(db)
        self.hooks = hooks
        self.plugins = Plugins(plugins, load_entry_points=load_entry_points, disabled=disabled_plugins, hooks=hooks)
        self.clock: Callable[[], datetime] = clock or system_clock
        self.event_retention = event_retention
        self.notice_retention = notice_retention
        self.webhooks_allow_private_networks = webhooks_allow_private_networks
        self.webhook_timeout = webhook_timeout
        self.rule_read_limit = RULE_READ_LIMIT
        """The most rows a rule's read of the workspace gives (M8 spec §2.3); tests lower it."""
        self.hub = Hub(self.db, max_age=stream_max_age)  # the streams; its timings are knobs for tests
        self.notices = notices.notices_on(hooks)
        """Whether this scheduler makes and delivers notices: its hooks have `get_user` (M7 spec §2.6)."""
        self._notice_kinds = notices.kinds_for(self)
        self._worker: Worker | None = None
        self._stopped: Worker | None = None  # the last one stopped
        self._worker_lock = threading.Lock()
        self.schedules_on = schedules
        self.locale = locale
        self.files = files
        self.max_file_bytes = DEFAULT_MAX_FILE_BYTES
        """The most `POST /v1/files` takes (`create_app(max_file_bytes=…)`)."""
        self.unnamed_file_limit = UNNAMED_LIMIT
        """The most files of a day that no field names, per tenant; tests lower it."""
        self.secrets: SecretStore | None = None
        """What seals stored secrets (M9 spec §2.5): `create_app(secret_key=…)` sets it, or the host does; None: no
        secret can be stored."""
        self._slots: dict[str, datetime] = {}  # each schedule's last slot this process queued
        self._failed_slots: dict[str, datetime] = {}  # each schedule's last slot it couldn't queue (logged once)
        self._slots_lock = threading.Lock()

    @property
    def stream_max_age(self) -> timedelta:
        return self.hub.max_age

    @property
    def users_known(self) -> bool:
        """Whether `get_user` can answer: the hooks have the method (`hooks.UserLookup`), or there are none, which works
        as `AllowAll` does."""
        return users_known(self.hooks)

    def get_user(self, tenant_id: str, user_id: str) -> User | None:
        """The host's user `user_id` of the tenant as they are now, from the hooks' `get_user` (M4 spec §12.4), or None:
        for a user the host doesn't know, and for the library's own ids (`hooks.reserved_user_id`), without asking. An
        answer that isn't that user counts as none, logged as the host's error. Without hooks, any id is a user, as with
        `AllowAll`. `RuntimeError` when the hooks have no `get_user` (`users_known`)."""
        return lookup_user(self.hooks, tenant_id, user_id)

    @contextmanager
    def session(
        self, tenant_id: str, user: User, *, claims: Mapping[str, object] | None = None, plugin: str | None = None
    ) -> Generator[SchedulerSession]:
        """The operations for one tenant and one user. `ValueError` for a tenant id that isn't 1 to 64 characters, for
        a user id of the library's own (`open-scheduler`, `plugin:…`; `hooks.reserved_user_id`), and for a `plugin`
        that isn't active. `claims` (experimental): what the user's credentials say of them, checked, for the host's
        `authorize` (`AuthCheck.claims`). `plugin`: the plugin whose route the session serves, which
        `session.as_plugin()` acts as (M10 spec §3.3)."""
        self.db.session(tenant_id).close()  # validates the tenant id
        if reserved_user_id(user.id):
            raise ValueError(f"the user id {user.id!r} is reserved for the library")
        if plugin is not None and plugin not in self.plugins.names:
            raise ValueError(f"no active plugin {plugin!r}")
        ctx = Context(
            self.db,
            tenant_id,
            user,
            self.hooks,
            self.plugins,
            self.clock,
            notices=self.notices,
            rule_read_limit=self.rule_read_limit,
            locale=self.locale,
            files=self.files,
            unnamed_file_limit=self.unnamed_file_limit,
            claims=Claims(claims),
            plugin=plugin,
        )
        yield SchedulerSession(ctx, self.hub, secrets=self.secrets)

    @contextmanager
    def plugin_session(self, tenant_id: str, plugin: str) -> Generator[SchedulerSession]:
        """A session of the tenant as the active plugin `plugin` itself (`plugin:<name>`), as its jobs have one (M4 spec
        §4.1): for its **public** routes, which have no user (M10 spec §6.5). No host hook is asked, so **every check
        passes**, private values included: the route decides itself what the request may do and what its answer shows.
        The bookings' rules, capacities and quotas hold as for anyone. `ValueError` for a plugin that isn't active and
        for a tenant id that isn't 1 to 64 characters."""
        if plugin not in self.plugins.names:
            raise ValueError(f"no active plugin {plugin!r}")
        self.db.session(tenant_id).close()  # validates the tenant id
        ctx = jobs.own_context(self, tenant_id, User(id=f"plugin:{plugin}"))
        yield SchedulerSession(ctx, self.hub, secrets=self.secrets)

    @property
    def visitor_host(self) -> VisitorHost | None:
        """The hooks when they take visitors (`hooks.VisitorHost`), else None. What it's asked, ask it outside
        operations."""
        return self.hooks if isinstance(self.hooks, VisitorHost) else None

    def holders(self, tenant_id: str, workspace_id: uuid.UUID, permission: str) -> set[str]:
        """The users who hold `permission` in the workspace (M7 spec §2.4): named in role assignments of roles holding
        it, tenant-wide or there; the members of groups and everyone so assigned, through the hooks' `UserDirectory`;
        and whom the hooks' `PermissionHolders` adds. Never the library's own ids. A candidate list: the host's
        `authorize` still decides each one."""
        with self.db.session(tenant_id) as s:
            found = holders.assigned(s, workspace_id, [permission])
        return holders.expand(self.hooks, tenant_id, workspace_id, [permission], found)

    def principals(self, tenant_id: str, permission: str, *, workspace_id: uuid.UUID | None = None) -> Principals:
        """Whom role assignments give `permission` (M7 part D): the users, groups and whether everyone named in the
        tenant-wide assignments of roles holding it, and with `workspace_id` that workspace's too. Never the library's
        own ids. It asks no hook, for a host's own checks, such as counting the people who hold `tenant.admin`."""
        with self.db.session(tenant_id) as s:
            return holders.assigned(s, workspace_id, [permission])

    @contextmanager
    def system_read(self) -> Generator[OSSession]:
        """A session without a tenant (M4 spec §3), for plugins' system tables (`SystemTable`): a statement on a
        tenant's table raises `TenantNotSetError`. Closed without a commit when the block ends."""
        s = self.db.system_session()
        try:
            yield s
        finally:
            s.close()

    def prune_events(self) -> PruneResult:
        """Delete the events older than `event_retention` in every tenant, each tenant in its own transaction, and
        raise each one's `pruned_through`, so a reader whose position is gone starts again (M3 spec §5.4). Part D's
        worker runs it daily; `open-scheduler events prune` runs it once."""
        try:
            before = self.clock() - self.event_retention
        except OverflowError:  # a retention reaching past the calendar: nothing is that old
            return PruneResult(deleted=0, tenants=0, before=datetime.min.replace(tzinfo=UTC))
        deleted = tenants = 0
        for tenant in events.tenants_to_prune(self.db.engine):
            with self.db.session(tenant) as s:
                self.db.begin_write(s)
                gone = events.prune(s, tenant, before)
                s.commit()
            if gone:
                deleted, tenants = deleted + gone, tenants + 1
        return PruneResult(deleted=deleted, tenants=tenants, before=before)

    def prune_notices(self) -> int:
        """Delete the notices made longer than `notice_retention` ago, with their recipients, in every tenant, each
        tenant in its own transaction (M7 spec §2.6); how many went. The worker runs it daily, with `prune_events`;
        `open-scheduler events prune` runs both once. It needs no hooks: it's the storage's upkeep."""
        try:
            before = self.clock() - self.notice_retention
        except OverflowError:  # a retention reaching past the calendar: nothing is that old
            return 0
        deleted = 0
        for tenant in notices.tenants_to_prune(self.db.engine, before):
            with self.db.session(tenant) as s:
                self.db.begin_write(s)
                deleted += notices.prune(s, before)
                s.commit()
        return deleted

    @property
    def kinds(self) -> Mapping[str, jobs.Kind]:
        """The job kinds this scheduler runs: the core's (`jobs.KINDS`), its plugins' (M4 spec §4.1), and, when its
        hooks have `get_user`, the notices' (M7 spec §2.6). Its worker and `run_due_jobs` claim only these; another
        process's scheduler, with other plugins or hooks, runs its own."""
        return ChainMap(self._notice_kinds, self.plugins.job_kinds, jobs.KINDS)

    @property
    def job_limits(self) -> dict[str, int]:
        """How many jobs of a kind may run at once in all, for the kinds that say so (`JobKind.max_running`). Each
        claim of its worker and `run_due_jobs` keeps to it, whichever workers run the others."""
        return jobs.limits_of(self.kinds)

    @property
    def worker_running(self) -> bool:
        """Whether this scheduler's worker runs: started by `start_worker`, `run_worker` or `create_app`'s first
        request, not stopped, and its claiming loop not ended (by `SystemExit`, for one; M4 spec §4.3)."""
        worker = self._worker
        return worker is not None and not worker.ended

    @property
    def worker_left_jobs(self) -> bool:
        """Whether this scheduler's worker, once stopped, didn't wait for all of its jobs: the time for them was up, or
        another stop came. Its log names them; a command that ran it says so in its exit code."""
        return self._stopped is not None and self._stopped.left

    def start_worker(self, *, threads: int = THREADS, poll_every: timedelta = POLL_EVERY) -> None:
        """Start a worker in this process, in threads of its own (M3 spec §7.2): `threads` (4) run the jobs of every
        tenant, as soon as a write through this scheduler queues them, and those of other processes when it checks,
        every `poll_every` (5 seconds); it prunes events, notices, jobs and webhook attempts at start, then daily. A
        host whose jobs should run right after a restart calls it at startup; `create_app` calls it at the first
        request. Starting it again does nothing, unless its claiming loop ended: then a new worker replaces it. Its
        threads end with the process: a job cut short runs again once its lease runs out (5 minutes)."""
        with self._worker_lock:
            ended = self._worker
            if ended is not None and not ended.ended:
                return
            worker = Worker(self, threads=threads, poll_every=poll_every)
            worker.start()
            self._worker = worker
        if ended is not None:
            ended.stop(0)  # its pool threads end after the jobs they run

    def stop_worker(self, timeout: float | None = 30.0) -> bool:
        """Stop this scheduler's worker: it claims nothing more, and this waits up to `timeout` seconds (None: as long
        as it takes) for the jobs it runs. Returns whether they finished, True when no worker ran. Jobs still running
        end in their threads, or, if the process ends first, run again once their lease runs out."""
        with self._worker_lock:
            worker, self._worker = self._worker, None
            if worker is not None:
                self._stopped = worker
        return worker.stop(timeout) if worker is not None else True

    def run_worker(
        self, *, threads: int = THREADS, poll_every: timedelta = POLL_EVERY, drain: float | None = 30.0
    ) -> bool:
        """Run a worker as `start_worker` does, but keep the calling thread until `stop_worker()` is called from
        another thread or a KeyboardInterrupt comes; then wait up to `drain` seconds for the jobs it runs, and return
        whether they finished. `open-scheduler worker` runs it. Raises `RuntimeError` if this scheduler's worker
        already runs."""
        with self._worker_lock:
            ended = self._worker
            if ended is not None and not ended.ended:
                raise RuntimeError("this scheduler's worker already runs")
            worker = self._worker = Worker(self, threads=threads, poll_every=poll_every)
        if ended is not None:
            ended.stop(0)
        try:
            return worker.run(drain=drain)
        finally:
            with self._worker_lock:
                self._stopped = worker
                if self._worker is worker:
                    self._worker = None

    @property
    def schedules(self) -> Mapping[str, Schedule]:
        """The periodic schedules this scheduler queues (M8 spec §4.1): the library's (`CORE_SCHEDULES`) and its
        plugins'."""
        return ChainMap(self.plugins.schedules, CORE_SCHEDULES)

    def queue_schedules(self, now: datetime) -> list[str]:
        """Queue, for each schedule whose slot `now` falls in this process hasn't handled yet, its jobs, one per tenant,
        each once whichever worker gets there first. Returns the keys inserted. Nothing when this
        scheduler's `schedules` is off. The worker calls it before each claim, `run_due_jobs` at its start. A schedule
        that can't be queued (its plugin's `tenants` raised) is logged once per slot and tried again at each call; the
        others still queue theirs."""
        if not self.schedules_on:
            return []
        inserted: list[str] = []
        for name, schedule in self.schedules.items():
            slot = slot_start(now, check_every(schedule.every))
            with self._slots_lock:
                if self._slots.get(name) == slot:
                    continue
            try:
                inserted += queue_slot(self.db, schedule, self.kinds, now)
            except Exception:  # a plugin's `tenants`, or the database: the other schedules still queue theirs
                with self._slots_lock:
                    first = self._failed_slots.get(name) != slot
                    self._failed_slots[name] = slot
                if first:  # once per slot; it's tried again at each check
                    _log.exception("could not queue the jobs of schedule %r", name)
                continue
            with self._slots_lock:
                self._slots[name] = slot
        return inserted

    def run_due_jobs(self) -> JobsRun:
        """Run the jobs that are due by the scheduler's clock, one after another in this thread, until none is due, and
        say how they went (M3 spec §7.2); a job that comes due meanwhile, such as one a job queued, runs too. Tests and
        the demo use it; hosts run a worker. Claims are as a worker's, so it can run beside workers."""
        outcomes = Counter[jobs.Outcome]()
        self.queue_schedules(self.clock())
        while claimed := jobs.claim(self.db, self.clock(), limit=1, kinds=self.kinds, limits=self.job_limits):
            for job in claimed:
                outcomes[jobs.run(self, job)] += 1
        return JobsRun(done=outcomes["done"], retried=outcomes["retried"], failed=outcomes["failed"])

    def purge_user(
        self, tenant_id: str, user_id: str, *, only_if: Callable[[OSSession], bool] | None = None
    ) -> PurgeReport:
        """`SchedulerSession.purge_user` as the library (`open-scheduler`, whom its events name), asking no hook: for
        the host's own code, such as an app's command line (M7 spec §3.6). `LastAdmin` still applies. Raises
        `ValueError` for a tenant id that isn't 1 to 64 characters and a user id that isn't 1 to 255, or is one of the
        library's own (`hooks.reserved_user_id`).

        `only_if`, for a purge the host puts off or repeats: asked with the purge's session, first in its write;
        nothing is purged when it says no. What it writes to the host's own tables on that session's connection stays or
        goes with the purge, and what it locks there is held until the purge has ended. It may be asked again: a purge
        that deadlocks is rolled back and runs once more."""
        self.db.session(tenant_id).close()  # validates the tenant id
        reason = check_user_id(user_id)
        if reason is not None:
            raise ValueError(f"the user id {user_id!r} can't be purged ({reason})")
        ctx = Context(self.db, tenant_id, User(id=SYSTEM_USER_ID), None, self.plugins, self.clock)
        return purge_user(ctx, user_id, only_if=only_if)

    def owner_ids(self, tenant_id: str) -> set[str]:
        """The tenant's owners: the users given its preset `owner` role tenant-wide, directly, not through a group
        (M10 spec §3.14), for a host deciding who may delete it. Raises `ValueError` for a tenant id that isn't 1 to
        64 characters."""
        with self.db.session(tenant_id) as s:
            found = s.scalars(
                select(RoleAssignment.principal_id)
                .join(Role, Role.id == RoleAssignment.role_id)
                .where(
                    Role.preset == "owner",
                    RoleAssignment.principal_kind == "user",
                    RoleAssignment.workspace_id.is_(None),
                )
            )
            return set(found)

    def delete_tenant(self, tenant_id: str) -> TenantDeleteReport:
        """Delete every row of the tenant, the library's and each active plugin's (`purge_tenant`), in one write, then
        its files' bytes (M10 spec §3.14), asking no hook: for the host, which decides who may (the app: an instance
        admin or the organization's owner). Rows the host keeps itself are the host's to delete. Running it again on a
        deleted tenant finds nothing. Raises `ValueError` for a tenant id that isn't 1 to 64 characters."""
        self.db.session(tenant_id).close()  # validates the tenant id
        return delete_tenant(self, tenant_id)

    def purge_group(self, tenant_id: str, group_id: str) -> int:
        """Take a group the host deleted out of every resource's `principals` fields and every quota per group of the
        tenant, as the library (whom its `resource.updated` and `quota.updated` events name), asking no hook. An
        emptied field keeps an entry that matches no one, as a purged user's does; a quota left without groups limits
        nobody. How many resources changed. Raises `ValueError` for a tenant id that isn't 1 to
        64 characters and a group id that isn't 1 to 255, or holds a NUL."""
        self.db.session(tenant_id).close()  # validates the tenant id
        if not 1 <= len(group_id) <= 255 or "\x00" in group_id:
            raise ValueError(f"the group id {group_id!r} can't be purged")
        ctx = Context(self.db, tenant_id, User(id=SYSTEM_USER_ID), None, self.plugins, self.clock)
        return purge_group(ctx, group_id)

    def bootstrap_owner(self, tenant_id: str, user_id: str, *, reset_role: bool = False) -> OwnerBootstrap:
        """Make `user_id` owner of the tenant without asking any hook (M3 spec §3.4); running it again changes nothing.
        `reset_role` also gives the `owner` role back every permission someone took off it. It acts as that user.
        `open-scheduler roles bootstrap` runs it. Raises `ValueError` for a tenant id that isn't 1 to 64 characters, a
        user id that isn't 1 to 255, and one of the library's own (`hooks.reserved_user_id`)."""
        self.db.session(tenant_id).close()  # validates the tenant id
        if reserved_user_id(user_id):
            raise ValueError(f"the user id {user_id!r} is reserved for the library")
        ctx = Context(self.db, tenant_id, User(id=user_id), None, self.plugins, self.clock)
        return bootstrap_owner(ctx, user_id, reset_role=reset_role)

    def give_default_roles(
        self, tenant_id: str, user_id: str, kind: Literal["invited", "external"], *, actor: str
    ) -> list[uuid.UUID]:
        """Give `user_id` the tenant's active products' default roles for `kind` without asking any hook (M10 spec
        §2.1, §4.2): for a host that decided the account may have them, such as an account accepting an invitation
        that gives them. The events name `actor` (the inviter). Running it again changes nothing. Raises `ValueError`
        for a user id the library reserves, as `bootstrap_owner`."""
        self.db.session(tenant_id).close()  # validates the tenant id
        if reserved_user_id(user_id):
            raise ValueError(f"the user id {user_id!r} is reserved for the library")
        ctx = Context(self.db, tenant_id, User(id=actor), None, self.plugins, self.clock)
        return give_default_roles(ctx, user_id, kind)

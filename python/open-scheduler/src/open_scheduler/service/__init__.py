"""The service layer: every operation with its rules and its own transaction (spec §4.2).

    scheduler = Scheduler("sqlite:///scheduler.db", hooks)
    with scheduler.session(tenant_id="acme", user=user) as s:
        s.bookings.create(BookingIn(...))

Without hooks, `authorize` always allows (scripts and tests). With hooks, every operation asks `hooks.authorize`.
"""

import uuid
from collections.abc import Callable, Generator, Sequence
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta

from sqlalchemy import Engine

from ..hooks import Hooks, User
from ..plugins import Plugins
from ..schemas import TimelineOut
from ..storage import Database
from . import events
from .blocked_periods import BlockedPeriods
from .booking_types import BookingTypes
from .bookings import Bookings
from .calendars import Calendars
from .context import Context, system_clock
from .event_reads import Events
from .events import DEFAULT_RETENTION, MIN_RETENTION, PruneResult
from .live import Live
from .nodes import Nodes
from .quotas import QuotaAllowances, QuotaGrants, Quotas
from .resource_types import ResourceTypes
from .resources import Resources
from .roles import OwnerBootstrap, RoleAssignments, Roles, bootstrap_owner
from .series import Series
from .timeline import build_timeline
from .workspaces import Workspaces

__all__ = ["OwnerBootstrap", "PruneResult", "Scheduler", "SchedulerSession"]


class SchedulerSession:
    """The operations for one tenant and one user. Each call runs in its own transaction."""

    def __init__(self, ctx: Context) -> None:
        self._ctx = ctx
        self.workspaces = Workspaces(ctx)
        self.resource_types = ResourceTypes(ctx)
        self.resources = Resources(ctx)
        self.calendars = Calendars(ctx)
        self.nodes = Nodes(ctx)
        self.booking_types = BookingTypes(ctx)
        self.bookings = Bookings(ctx)
        self.series = Series(ctx)
        self.blocked_periods = BlockedPeriods(ctx)
        self.quotas = Quotas(ctx)
        self.quota_grants = QuotaGrants(ctx)
        self.quota_allowances = QuotaAllowances(ctx)
        self.roles = Roles(ctx)
        self.role_assignments = RoleAssignments(ctx)
        self.events = Events(ctx)
        self.live = Live(ctx)

    @property
    def tenant_id(self) -> str:
        return self._ctx.tenant_id

    @property
    def user(self) -> User:
        return self._ctx.user

    def timeline(
        self, workspace_id: uuid.UUID, *, start: datetime, end: datetime, locale: str | None = None
    ) -> TimelineOut:
        """Everything a timeline view of `[start, end)` needs, in one read (spec §5.3, M2 spec §10.1); holiday names
        in the language that matches `locale` (None: each country's own)."""
        return build_timeline(self._ctx, workspace_id, start, end, locale)


class Scheduler:
    def __init__(
        self,
        db: Database | Engine | str,
        hooks: Hooks | None = None,
        *,
        plugins: Sequence[object] = (),
        load_entry_points: bool = True,
        clock: Callable[[], datetime] | None = None,
        event_retention: timedelta = DEFAULT_RETENTION,
    ) -> None:
        """`clock` returns the current time as an aware datetime (default: the system clock); tests fix it.
        `event_retention`: how long `prune_events` keeps events, at least an hour (M3 spec §5.4); else `ValueError`."""
        if event_retention < MIN_RETENTION:
            raise ValueError("event_retention must be at least one hour")
        self.db = db if isinstance(db, Database) else Database(db)
        self.hooks = hooks
        self.plugins = Plugins(plugins, load_entry_points=load_entry_points)
        self.clock: Callable[[], datetime] = clock or system_clock
        self.event_retention = event_retention

    @contextmanager
    def session(self, tenant_id: str, user: User) -> Generator[SchedulerSession]:
        self.db.session(tenant_id).close()  # validates the tenant id
        yield SchedulerSession(Context(self.db, tenant_id, user, self.hooks, self.plugins, self.clock))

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

    def bootstrap_owner(self, tenant_id: str, user_id: str, *, reset_role: bool = False) -> OwnerBootstrap:
        """Make `user_id` owner of the tenant without asking any hook (M3 spec §3.4); running it again changes nothing.
        `reset_role` also gives the `owner` role back every permission someone took off it. It acts as that user.
        `open-scheduler roles bootstrap` runs it. Raises `ValueError` for a tenant id that isn't 1 to 64 characters or
        a user id that isn't 1 to 255."""
        self.db.session(tenant_id).close()  # validates the tenant id
        ctx = Context(self.db, tenant_id, User(id=user_id), None, self.plugins, self.clock)
        return bootstrap_owner(ctx, user_id, reset_role=reset_role)

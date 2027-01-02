"""Hook definitions. Experimental during 0.x: hooks may change between minor versions (spec §4.8).

`validate_booking` runs on every check. The others are called once, at startup, and what they return is kept (M4 spec
§2.5); a plugin implements those it needs."""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime
from decimal import Decimal
from pathlib import Path
from typing import Any, Literal

import pluggy
from sqlalchemy.orm import Session

from ..engine import BookingSpec
from ..engine.calendars import Calendar
from ..engine.fields import CustomFieldType
from ..engine.quotas import QuotaCheck
from ..engine.rules import NO_RULES, BlockedPeriodSpec, TypeRules
from ..hooks import AuthCheck, Hooks, User, Write
from .declarations import (
    Action,
    EncryptedColumn,
    EventHandler,
    EventKind,
    JobKind,
    NoticeKind,
    NotificationChannel,
    Permission,
    PluginRoutes,
    Product,
    PurgeContext,
    RuleKind,
    Schedule,
    Template,
)
from .read import WorkspaceRead

__all__ = ["PROJECT", "BookingCheck", "Finding", "HookSpec", "RuleCheck", "RuleViolation", "hookimpl", "hookspec"]

PROJECT = "open_scheduler"
hookspec = pluggy.HookspecMarker(PROJECT)
hookimpl = pluggy.HookimplMarker(PROJECT)


@dataclass(frozen=True, slots=True)
class Finding:
    """A rule's verdict on a booking (spec §8.1).

    A rejecting `conflict` finding stops the save with 409 (the capacity check's kind); a rejecting `rule` finding with
    422, its `path` pointing at the part of the request that breaks the rule. Findings that don't reject become
    warnings. `overridable`: a request with `override_rules`, from a user allowed `booking.override`, saves despite
    it, and gets it as a warning marked `overridden` (M3 spec §3.7). The built-in booking-type rules and blocked
    periods set it; the grid, quotas and the capacity check don't.
    """

    code: str
    reject: bool
    params: Mapping[str, object] = field(default_factory=dict[str, object])
    kind: Literal["conflict", "rule"] = "conflict"
    path: tuple[str | int, ...] = ()
    overridable: bool = False


@dataclass(frozen=True, slots=True, kw_only=True)
class BookingCheck:
    """Everything a rule gets about a booking about to be saved (spec §8.2). Later versions may add fields.

    - `candidate`: the booking as it would be saved; `stored`: as it is stored (None on a create).
    - `existing`: the bookings that overlap the candidate on any of its resources (including the stored version on an
      update); `capacities`: every resource of the candidate, with its capacity.
    - `booking_type`: the candidate's type's granularity, step and rules.
    - `calendars`: every resource of the candidate, with its resolved calendar, or None if it works all the time.
    - `time_zone`: the workspace's zone; `now`: the current time; `user`: who makes the change.
    - `blocked_periods`: the workspace's blocked periods that overlap the candidate, with the resources they cover.
    - `quotas`: the workspace's quotas that count the candidate's type or the stored one, each with every subject the
      booking uses before or after the change: that subject's other usage, the booking's stored and new usage, and
      the allowance and grants it may use (spec §6.4).
    - `read`: the workspace, read-only, for rules that look beyond the booking (M8 spec §2.3); None when the check
      wasn't made by the service, such as in a plugin's own unit test.
    - `tables`: the write's session, filtered to the tenant, covering the plugins' own tables (M10 spec §3.8), to read
      with and never to change; None when the check runs outside a write.
    """

    candidate: BookingSpec
    stored: BookingSpec | None
    existing: Sequence[BookingSpec]
    capacities: Mapping[str, Decimal]
    now: datetime
    booking_type: TypeRules = NO_RULES
    calendars: Mapping[str, Calendar | None] = field(default_factory=dict[str, Calendar | None])
    time_zone: str = "UTC"
    user: User | None = None
    blocked_periods: Sequence[BlockedPeriodSpec] = ()
    quotas: Sequence[QuotaCheck] = ()
    read: WorkspaceRead | None = None
    tables: Session | None = None


@dataclass(frozen=True)
class RuleViolation:
    """What a plugin's rule kind finds (M4 spec §8): an error code in the plugin's namespace (or a core `booking.*` code
    the kind reuses), values for its message, and where in the booking it is (`("start",)`, `("resources", 0)`, …).
    Whether it rejects is the rule's `on_violation`; it's always overridable, like the built-in kinds' findings."""

    code: str
    params: Mapping[str, object] = field(default_factory=dict[str, object])
    path: tuple[str | int, ...] = ()


@dataclass(frozen=True)
class RuleCheck:
    """What a plugin's rule kind checks (M4 spec §8): the booking check (`candidate`, and `stored` on an update, so a
    kind can skip what the change doesn't move, as the built-in kinds do), the rule's `params` as the kind's model
    parsed them, whether the rule rejects (or only warns), and its index in the type's rules. `resource_ids`: the
    booking's resources the rule covers (M10 spec §3.7), all of them for a rule without limits; a kind checks these and
    may read the rest of the booking for context. A finding at another resource is dropped."""

    booking: BookingCheck
    params: Any
    rejects: bool
    index: int
    resource_ids: frozenset[str] = frozenset()

    @property
    def read(self) -> WorkspaceRead | None:
        """The booking's workspace, read-only (M8 spec §2.3): `booking.read`."""
        return self.booking.read

    @property
    def tables(self) -> Session | None:
        """The write's session, filtered to the tenant, for the plugin's own tables (M10 spec §3.8): `booking.tables`.
        To read with, never to change."""
        return self.booking.tables


class HookSpec:
    @hookspec
    def validate_booking(self, check: BookingCheck) -> list[Finding]:  # pyright: ignore[reportUnusedParameter]
        """Check a booking about to be saved. Return findings; an empty list means no objection."""
        raise NotImplementedError

    @hookspec
    def unavailable(self, hooks: Hooks) -> str | None:  # pyright: ignore[reportUnusedParameter]
        """The reason the plugin can't run with the host's `hooks`, or None (M4 spec §2.3). A plugin with a reason is
        left out, and the reason logged. Asked only when the scheduler has hooks."""
        raise NotImplementedError

    @hookspec
    def api_routes(self) -> PluginRoutes | None:
        """The plugin's routes, served under `/v1/plugins/<name>/` (M4 spec §3)."""
        raise NotImplementedError

    @hookspec
    def job_kinds(self) -> list[JobKind]:
        """The plugin's kinds of jobs (M4 spec §4.1)."""
        raise NotImplementedError

    @hookspec
    def schedules(self) -> list[Schedule]:
        """The plugin's periodic schedules (M8 spec §4.1), each of a job kind the plugin declares."""
        raise NotImplementedError

    @hookspec
    def event_handlers(self) -> list[EventHandler]:
        """The plugin's reactions to the event log (M4 spec §4.2)."""
        raise NotImplementedError

    @hookspec
    def event_kinds(self) -> list[EventKind]:
        """The kinds of events the plugin adds to the log (M12 spec §4.7), each named `<plugin>.<what_happened>`, with
        who may hear of them. Its writes append them with `session.announce()`."""
        raise NotImplementedError

    @hookspec
    def permissions(self) -> list[Permission]:
        """The permissions the plugin adds to the role model (M4 spec §5.1)."""
        raise NotImplementedError

    @hookspec
    def actions(self) -> list[Action]:
        """The actions the plugin asks about, each with its rule (M4 spec §5.3)."""
        raise NotImplementedError

    @hookspec
    def widen(self, check: AuthCheck, held: frozenset[str], read: Session) -> bool | None:  # pyright: ignore[reportUnusedParameter]
        """Allow a core action the built-in rule refuses (M10 spec §3.2): asked only for `hooks.WIDENABLE`'s actions,
        only when `permissions.decide()` refused, and only `True` allows; the host's `authorize` still has the last
        word. `held`: the user's permissions in the check's workspace with their tenant-wide ones. `read`: the
        operation's session, with the tenant filter, to read with, never to change (it doesn't flush while you read).

        Look at `check.target.changes` and `.body` as well as `.record`: an update can move a record out of what your
        permission covers. Widening `resource.write` doesn't widen `resource.view_private`: private fields keep their
        values, and making a type's private field public asks `tenant.admin`, which no plugin widens. A list read may
        ask once per row (`resource.view_private` on a list of resources): read little, and the same thing once per
        operation. An implementation may take a subset of the arguments."""
        raise NotImplementedError

    @hookspec
    def protect(self, action: str, write: Write, read: Session) -> None:  # pyright: ignore[reportUnusedParameter]
        """Keep a record the plugin needs: asked for every check of an action in `hooks.TARGETED_WRITES` whose target is
        a `Write`, once the decision allowed it, and on writes no hook decides (inside `as_plugin()`, a plugin's job, a
        host without hooks). Refuse by raising a `SchedulerError`, whose status and code reach the client; return to
        let it pass. A guard is not a permission: it never allows anything, and `decide()` still narrows nothing.
        `read`: the operation's session, to read with, never to change. An implementation may take a subset of the
        arguments."""
        raise NotImplementedError

    @hookspec
    def migrations(self) -> Path:
        """The directory of the plugin's migration revisions, its own history (M4 spec §6)."""
        raise NotImplementedError

    @hookspec
    def field_types(self) -> list[CustomFieldType]:
        """The plugin's field types (M4 spec §7)."""
        raise NotImplementedError

    @hookspec
    def rule_kinds(self) -> list[RuleKind]:
        """The plugin's rule kinds (M4 spec §8)."""
        raise NotImplementedError

    @hookspec
    def messages(self) -> dict[str, dict[str, str]]:
        """The plugin's texts, `{locale: {key: ICU text}}`, keys in its namespace, every key in English, the fallback
        (M4 spec §9.2). `GET /v1/plugins` hands them to UIs, which call the plugin by `<plugin>.plugin.name` and say
        what it is for by `<plugin>.plugin.about`."""
        raise NotImplementedError

    @hookspec
    def templates(self) -> list[Template]:
        """The plugin's workspace templates, its pack (M4 spec §13.4), each named `<plugin>.<name>`."""
        raise NotImplementedError

    @hookspec
    def products(self) -> list[Product]:
        """The plugin's products (M10 spec §2.1), each named `<plugin>.<name>`, checked when plugins load. People see
        them in the order of this list."""
        raise NotImplementedError

    @hookspec
    def notice_kinds(self) -> list[NoticeKind]:
        """The plugin's kinds of notices (M7 spec §2.2), each named `<plugin>.<kind>`."""
        raise NotImplementedError

    @hookspec
    def notification_channels(self) -> list[NotificationChannel]:
        """The plugin's ways of delivering notices (M7 spec §2.6), each named `<plugin>.<channel>`."""
        raise NotImplementedError

    @hookspec
    def sealed_columns(self) -> list[EncryptedColumn]:
        """The plugin's columns sealed with the host's secret key (M9 spec §2.5), in its own tables
        (`osp_<plugin>_…`), which `rotate-secrets` re-seals."""
        raise NotImplementedError

    @hookspec
    def purge_user(self, context: PurgeContext, user_id: str) -> int | None:
        """Remove what the plugin keeps of the user `user_id` in `context.tenant_id` (M7 spec §3.6), with
        `context.session`, the purge's write; return how many rows went (None counts as 0). Raising rolls the whole
        purge back, and the error reaches the caller. Change nothing but the database: a purge that deadlocks with
        another write is rolled back and runs again, this hook too."""
        raise NotImplementedError

    @hookspec
    def purge_tenant(self, context: PurgeContext, tenant_id: str) -> int | None:
        """Remove every row the plugin keeps of the tenant `tenant_id` (M10 spec §3.14), with `context.session`, the
        delete's write: the tenant is being deleted. Filter on `tenant_id` in each statement yourself: the tenant
        filter doesn't cover Core statements or `SystemTable` models. Return how many rows went (None counts as 0).
        Raising rolls the whole delete back, and the error reaches the caller. Change nothing but the database: a
        delete that another write got in the way of is rolled back and runs again, this hook too."""
        raise NotImplementedError

    @hookspec
    def ui_module(self) -> Path | None:
        """The plugin's UI module (M7 spec §3.1): one self-contained `.js` or `.mjs` file of at most 1 MiB inside the
        plugin's package, whose default export is `{name, register(registry, context)}`. It is read once at startup
        and served to anyone at `/v1/plugins/<name>/ui.js`, so it holds no secrets."""
        raise NotImplementedError

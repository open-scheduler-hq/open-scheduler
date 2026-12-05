"""What a plugin declares (M4 spec §2): its name's rules, and the classes its hooks return. Experimental during 0.x.

Everything a plugin adds is named `<plugin>.<thing>`. The classes are plain frozen dataclasses: a plugin builds them,
the registry checks them once at startup, and the library keeps them.
"""

import re
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path
from typing import TYPE_CHECKING, Any, Final

from fastapi import APIRouter
from pydantic import BaseModel

from ..engine.fields import CustomFieldType
from ..hooks import AuthCheck
from ..retries import WEBHOOK_RETRIES

if TYPE_CHECKING:
    from ..schemas import EventOut
    from ..service import SchedulerSession
    from ..service.jobs import Running
    from .spec import RuleCheck, RuleViolation

__all__ = [
    "MAX_CONTRIBUTION",
    "NAME",
    "RESERVED",
    "THING",
    "Action",
    "CustomFieldType",
    "EventHandler",
    "Handling",
    "JobKind",
    "Permission",
    "PluginError",
    "PluginRoutes",
    "RuleKind",
    "Template",
]

NAME: Final = re.compile(r"[a-z][a-z0-9]{1,31}")
"""A plugin's name: a lowercase letter, then 1 to 31 lowercase letters or digits. No underscores, so that `osp_<name>_`
starts one plugin's tables only, whichever others are installed, and `<name>_` its operation ids."""

THING: Final = re.compile(r"[a-z][a-z0-9_]*")
"""What follows `<plugin>.` in the name of a permission, action, job kind, event handler, field type or rule kind."""

MAX_CONTRIBUTION: Final = 64
"""The longest name of a permission, action, job kind, event handler, field type or rule kind: a role's permissions
and `os_job.kind` hold 64 characters."""

RESERVED: Final = frozenset(
    {
        # the first segments of the core's error codes
        "booking",
        "booking_type",
        "calendar",
        "events",
        "external_id",
        "field",
        "forbidden",
        "http",
        "identity",
        "method_not_allowed",
        "network",
        "node",
        "not_found",
        "quota",
        "reference",
        "request",
        "resource",
        "resource_type",
        "role",
        "role_assignment",
        "series",
        "service_unavailable",
        "time",
        "ui",
        "unauthenticated",
        "unknown",
        "unsupported_media_type",
        "validation_failed",
        "value",
        "webhook",
        # the event log's kinds, and the prefixes of the permissions, actions and job kinds not named above
        "blocked_period",
        "quota_allowance",
        "quota_grant",
        "tenant",
        "workspace",
        # words the core uses, or will
        "api",
        "auth",
        "core",
        "event",
        "group",
        "job",
        "jobs",
        "open_scheduler",
        "plugin",
        "plugins",
        "rule",
        "rules",
        "system",
        "template",
        "templates",
        "timeline",
        "user",
        "users",
    }
)
"""Names no plugin may take: the core's own namespaces (M4 spec §2.1)."""


class PluginError(RuntimeError):
    """A plugin can't run: a missing or reserved name, a clash, or something it adds that breaks the rules. Startup
    stops, and the message names the plugin."""


@dataclass(frozen=True)
class PluginRoutes:
    """What `api_routes()` returns (M4 spec §3): two FastAPI routers, either of them None, served under
    `/v1/plugins/<name>/`. `router` must come from `open_scheduler.plugins.router()` (signed in, as the core's routes);
    `public` from `public_router()` (no user, no tenant, no host hook)."""

    router: APIRouter | None = None
    public: APIRouter | None = None


@dataclass(frozen=True)
class JobKind:
    """A plugin's kind of job (M4 spec §4.1): `run` does one attempt with a `Running` (`running.job`,
    `running.session`), and returns when it succeeded. Raising `Retry`, or anything else, fails the attempt, and the job
    runs again after `retries[n - 1]` (n: its attempts so far), up to `jitter` of that longer at random; after the last
    wait's attempt, it's `failed`. Raising `GiveUp` fails it at once. `lane`, given a job's payload, names the lane its
    job runs in (None: none); the library puts `<plugin>:` before it. A tenant's jobs in one lane run one at a time."""

    name: str
    run: "Callable[[Running], None]"
    retries: tuple[timedelta, ...] = ()
    jitter: float = 0.0
    lane: Callable[[dict[str, Any]], str | None] | None = None


@dataclass(frozen=True)
class EventHandler:
    """A plugin's reaction to the events of the log (M4 spec §4.2), run by the worker as a job of its own for each
    event that matches: at least once, about in the order written, one at a time per tenant.

    `events`: patterns as webhooks take them (`*`, `booking.*`, `booking.approved`). `include_private`: whether events
    of private bookings, and of quotas that count a private type, reach the handler; those that reach it are complete.
    `retries` and `jitter` as for a `JobKind`; by default the webhooks' schedule, about three days."""

    name: str
    run: "Callable[[Handling], None]"
    events: tuple[str, ...] = ("*",)
    include_private: bool = False
    retries: tuple[timedelta, ...] = WEBHOOK_RETRIES
    jitter: float = 0.1


@dataclass(frozen=True)
class Handling:
    """What an event handler gets: the event, complete; a session of the event's tenant, acting as `plugin:<name>`
    without the host's hooks; and the attempt, 1 the first time."""

    event: "EventOut"
    session: "SchedulerSession"
    attempt: int


@dataclass(frozen=True)
class Permission:
    """A plugin's permission (M4 spec §5.1), for roles to hold: `presets` names the preset roles that include it
    (`viewer`, `member`, `planner`, `approver`, `admin`); `owner` includes every permission."""

    name: str
    presets: tuple[str, ...] = ()


@dataclass(frozen=True)
class Action:
    """A plugin's action (M4 spec §5.3), asked with `session.authorize(name, target, workspace_id=...)`. `decide` is
    the plugin's rule, which `open_scheduler.permissions.decide()` applies: it gets the check, with the user's
    permissions in the workspace and, for a booking, the booking's facts."""

    name: str
    decide: Callable[[AuthCheck], bool]


@dataclass(frozen=True)
class RuleKind:
    """A plugin's kind of booking-type rule (M4 spec §8). A type's `rules` use it as `{"kind": "plugin", "type":
    <name>, "params": {...}, "on_violation": "reject" | "warn"}`; `params` is the Pydantic model a rule's params are
    checked against. `check` gets a `RuleCheck` for each booking of the type that's checked, and returns what the
    booking breaks (nothing: it passes). What it finds rejects or warns as the rule's `on_violation` says, and is
    overridable, like the built-in kinds' findings."""

    name: str
    params: type[BaseModel]
    check: "Callable[[RuleCheck], Sequence[RuleViolation]]"


@dataclass(frozen=True)
class Template:
    """A workspace template of a plugin's pack (M4 spec §13.4): its `document` in the template format (§13.1), or the
    `Path` of a UTF-8 JSON file of one. Checked at startup, for its structure, refs and parameters; kept as a JSON
    copy, so changing the document afterwards changes nothing. `GET /v1/templates` lists it by `name`."""

    name: str
    document: Mapping[str, Any] | Path

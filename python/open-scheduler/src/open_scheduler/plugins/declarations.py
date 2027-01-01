"""What a plugin declares (M4 spec §2): its name's rules, and the classes its hooks return. Experimental during 0.x.

Everything a plugin adds is named `<plugin>.<thing>`. The classes are plain frozen dataclasses: a plugin builds them,
the registry checks them once at startup, and the library keeps them.
"""

import re
import uuid
from collections.abc import Callable, Collection, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from pathlib import Path
from typing import TYPE_CHECKING, Any, Final, Literal

from fastapi import APIRouter
from pydantic import BaseModel

from ..engine.fields import CustomFieldType
from ..hooks import AuthCheck, User
from ..retries import WEBHOOK_RETRIES

if TYPE_CHECKING:
    from sqlalchemy import Engine
    from sqlalchemy.orm import Session

    from ..schemas import BookingOut, EventOut, PrivateBookingOut, SeriesOut, WorkspaceOut
    from ..service import Scheduler, SchedulerSession
    from ..service.jobs import Running
    from .read import WorkspaceRead
    from .spec import RuleCheck, RuleViolation

__all__ = [
    "AUDIENCES",
    "COMMON_VALUES",
    "MAX_CHANNEL",
    "MAX_CONTRIBUTION",
    "NAME",
    "PAGE_VIEWS",
    "RESERVED",
    "THING",
    "WIZARD_KINDS",
    "Action",
    "CustomFieldType",
    "DefaultRoles",
    "Delivery",
    "EncryptedColumn",
    "EventHandler",
    "EventKind",
    "Handling",
    "JobKind",
    "NoticeContext",
    "NoticeDraft",
    "NoticeKind",
    "NotificationChannel",
    "Permission",
    "PluginError",
    "PluginRoutes",
    "Product",
    "ProductDefaults",
    "ProductPage",
    "ProductRole",
    "ProductSetup",
    "ProductTeardown",
    "PurgeContext",
    "RenderedTexts",
    "RuleKind",
    "Schedule",
    "Template",
    "WizardKind",
    "WizardOption",
    "WizardQuestion",
    "notice_text_key",
]

NAME: Final = re.compile(r"[a-z][a-z0-9]{1,31}")
"""A plugin's name: a lowercase letter, then 1 to 31 lowercase letters or digits. No underscores, so that `osp_<name>_`
starts one plugin's tables only, whichever others are installed, and `<name>_` its operation ids."""

THING: Final = re.compile(r"[a-z][a-z0-9_]*")
"""What follows `<plugin>.` in the name of a permission, action, job kind, event handler, event kind, field type or rule
kind."""

MAX_CONTRIBUTION: Final = 64
"""The longest name of a permission, action, job kind, event handler, event kind, field type or rule kind: a role's
permissions, `os_job.kind` and `os_event.type` hold 64 characters."""

RESERVED: Final = frozenset(
    {
        # the first segments of the core's error codes and texts
        "booking",
        "booking_type",
        "bridge",
        "calendar",
        "database",
        "events",
        "external_id",
        "field",
        "files",
        "forbidden",
        "gantt",
        "bookings",
        "grant",
        "handover",
        "holidays",
        "http",
        "identity",
        "internal_error",
        "method_not_allowed",
        "network",
        "node",
        "not_found",
        "principals",
        "quota",
        "reference",
        "request",
        "resource",
        "resource_type",
        "role",
        "role_assignment",
        "series",
        "service_unavailable",
        "too_many_requests",
        "unprocessable",
        "substitute",
        "time",
        "ui",
        "unauthenticated",
        "unknown",
        "unsupported",
        "unsupported_media_type",
        "validation_failed",
        "value",
        "webhook",
        # the event log's kinds, and the prefixes of the permissions, actions and job kinds not named above
        "approval_substitute",
        "blocked_period",
        "file",  # `file.write` (M10 spec §3.1)
        "quota_allowance",
        "quota_grant",
        "quotas",
        "tenant",
        "workspace",
        # words the core uses, or will
        "api",
        "app",  # the web app's own texts (`app.…`), which a plugin of this name would replace
        "auth",
        "core",
        "event",
        "group",
        "job",
        "jobs",
        "open_scheduler",
        "plugin",
        "plugins",
        "product",  # not "products": the products' plugin is named so (M10 spec §13)
        "rule",
        "rules",
        "schedule",
        "schedules",
        "system",
        "template",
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
class EncryptedColumn:
    """A column whose values are sealed with the host's secret key (M9 spec §2.5): `rotate-secrets` re-seals it. Each
    value is bound to its table, column and row, the row named by `key_column`, a UUID (`key_type="uuid"`) or text."""

    table: str
    column: str
    key_column: str = "id"
    key_type: Literal["uuid", "text"] = "uuid"


@dataclass(frozen=True)
class PluginRoutes:
    """What `api_routes()` returns (M4 spec §3): two FastAPI routers, either of them None, served under
    `/v1/plugins/<name>/`. `router` must come from `open_scheduler.plugins.router()` (signed in, as the core's routes);
    `public` from `public_router()` (no user, no tenant, no host hook).

    `body_limits`: routes that take more (or less) than the host's general body limit (M10 spec §3.13), as
    `(method, path) → bytes`; the path as the route declares it, below the plugin's prefix (`("POST", "/import")`),
    without path parameters, and at most `MAX_PLUGIN_BODY_BYTES`. A host that applies the library's `BodyLimit` gives
    them through `server.plugin_limits`."""

    router: APIRouter | None = None
    public: APIRouter | None = None
    body_limits: Mapping[tuple[str, str], int] = field(default_factory=dict[tuple[str, str], int])


MAX_PLUGIN_BODY_BYTES: Final = 20 * 1024 * 1024  # as the largest file upload a host may allow


@dataclass(frozen=True)
class JobKind:
    """A plugin's kind of job (M4 spec §4.1): `run` does one attempt with a `Running` (`running.job`,
    `running.session`), and returns when it succeeded. Raising `Retry`, or anything else, fails the attempt, and the job
    runs again after `retries[n - 1]` (n: its attempts so far), up to `jitter` of that longer at random; after the last
    wait's attempt, it's `failed`. Raising `GiveUp` fails it at once. `lane`, given a job's payload, names the lane its
    job runs in (None: none); the library puts `<plugin>:` before it. A tenant's jobs in one lane run one at a time.
    `running.ctx` and `running.scheduler` are the library's internals and may change in any 0.x release.
    `max_running`: at most this many of the kind's jobs run at once in the whole instance, of every tenant and on every
    worker together (None: no limit); the rest wait, the earliest due next, without using up attempts. Set it on a kind
    whose jobs take long, so they leave the worker's threads to email and webhooks."""

    name: str
    run: "Callable[[Running], None]"
    retries: tuple[timedelta, ...] = ()
    jitter: float = 0.0
    lane: Callable[[dict[str, Any]], str | None] | None = None
    max_running: int | None = None


@dataclass(frozen=True)
class Schedule:
    """A periodic schedule (M8 spec §4.1): every `every` (an ISO 8601 duration from `PT5M` to `P1D` that divides a day,
    so slots line up with midnight UTC), the worker queues one job of `job_kind`, a kind the same plugin declares, for
    each tenant `tenants` returns (default: the tenants that have workspaces). `tenants` gets the database's
    SQLAlchemy engine and must not use a tenant's session. A slot missed while no worker ran isn't queued: the kind's
    work must make things as they should be now, never assume it ran at every slot."""

    name: str
    job_kind: str
    every: str
    tenants: "Callable[[Engine], list[str]] | None" = None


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
class EventKind:
    """A kind of event a plugin adds to the log (M12 spec §4.7), named `<plugin>.<what_happened>`: its writes append one
    with `session.announce()`. `sees` decides who hears of each: it gets a read session of the event's tenant, the
    viewer, their permissions in the event's workspace (as they are now), the event's subject id and its data. Only
    `True` shows the event: `GET /v1/events` leaves it out otherwise, and the workspace's live stream says nothing.

    It's asked for every viewer and event, so read little, and by primary key (`read.get(...)`): `read` keeps what it
    loaded for the other events of the same page or batch, so they cost no statement. The subject may be gone by then.
    `read` is the check's own and read-only: a check that writes, raises or leaves it broken hides the event.

    Webhooks and other plugins' handlers have no viewer: for them, the announcement says whether it's `private`."""

    name: str
    sees: "Callable[[Session, User, frozenset[str], uuid.UUID, Mapping[str, Any]], bool]"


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
    """A plugin's kind of booking-type rule (M4 spec §8). A type's `rules` use it as `{"kind": "plugin", "name":
    <name>, "params": {...}, "on_violation": "reject" | "warn"}`; `params` is the Pydantic model a rule's params are
    checked against. `check` gets a `RuleCheck` for each booking of the type that's checked, and returns what the
    booking breaks (nothing: it passes). What it finds rejects or warns as the rule's `on_violation` says, and is
    overridable, like the built-in kinds' findings. `refused_resources`, optional, answers which resources the rule
    would refuse a user (M10 spec §3.8), so the allowed-resources read and the free-time search agree with `check`."""

    name: str
    params: type[BaseModel]
    check: "Callable[[RuleCheck], Sequence[RuleViolation]]"
    refused_resources: "Callable[[RefusalCheck], Collection[str]] | None" = None


@dataclass(frozen=True)
class RefusalCheck:
    """What a rule kind's `refused_resources` gets (M10 spec §3.8): the workspace, read-only; the write's or read's
    session for the plugin's own tables, filtered to the tenant, to read with; the user and their groups; the type; the
    rule's params as the kind's model parsed them and its index; the resources the rule covers, of which it answers
    the ones it would refuse the user; and the current time and the workspace's zone, for a kind whose answer depends
    on the day (no booking is known yet)."""

    read: "WorkspaceRead"
    tables: "Session"
    user_id: str
    groups: tuple[str, ...]
    booking_type_id: str
    params: Any
    index: int
    resource_ids: frozenset[str]
    now: datetime
    time_zone: str


@dataclass(frozen=True)
class Template:
    """A workspace template of a plugin's pack (M4 spec §13.4): its `document` in the template format (§13.1), or the
    `Path` of a UTF-8 JSON file of one. Checked at startup, for its structure, refs and parameters; kept as a JSON
    copy, so changing the document afterwards changes nothing. `GET /v1/templates` lists it by `name`."""

    name: str
    document: Mapping[str, Any] | Path


# --- products (M10 spec §2.1) ----------------------------------------------------------------------------------------

WizardKind = Literal["text", "number", "choice", "time", "date", "month", "list"]
"""What a wizard question asks for: a text, a number, one of its options, a time (`HH:MM`), a date, a month (1–12), or
a list of texts."""

WIZARD_KINDS: Final[frozenset[str]] = frozenset({"text", "number", "choice", "time", "date", "month", "list"})

PAGE_VIEWS: Final[frozenset[str]] = frozenset({"timeline", "list", "calendar"})
"""The app's generic pages a product's page may be (`{"kind": "generic", "view": …}`)."""


@dataclass(frozen=True)
class WizardOption:
    """One answer a `choice` question offers: its `value` and its `label`, a message key."""

    value: str
    label: str


@dataclass(frozen=True)
class WizardQuestion:
    """One question of a product's wizard (M10 spec §2.1): its `key` in the answers, its `kind`, the message keys of its
    `label` and `help`, its `default` (the answer when none is given), whether an answer is `required`, and a `choice`
    question's `options`."""

    key: str
    kind: WizardKind
    label: str
    help: str | None = None
    default: Any = None
    required: bool = True
    options: tuple[WizardOption, ...] = ()


@dataclass(frozen=True)
class ProductRole:
    """A role a product brings (M10 spec §2.1, §3.2): its `id` within the product, its `name` (a message key), the
    permissions it holds in the product's workspace (`permissions`, and those of the role model's `preset`, if any)
    and those it holds across the organization (`organization_permissions`). Activation makes a tenant role for each
    part that holds any."""

    id: str
    name: str
    permissions: tuple[str, ...] = ()
    organization_permissions: tuple[str, ...] = ()
    preset: str | None = None


@dataclass(frozen=True)
class DefaultRoles:
    """The roles, by id, that an invited employee and a self-registered or external account get (M10 spec §2.1)."""

    invited: str | None = None
    external: str | None = None


@dataclass(frozen=True)
class ProductPage:
    """One navigation entry of a product (M10 spec §2.1): its `id`, `label` (a message key) and `icon`, how it is
    `delivery`ed (`{"kind": "builtin", "page": …}`, `{"kind": "generic", "view": "timeline" | "list" | "calendar"}` or
    `{"kind": "element", "tag": …}`, a web component of the plugin's UI module), and the `permissions`, any of which
    shows it (none: everyone with the product)."""

    id: str
    label: str
    icon: str
    delivery: Mapping[str, str]
    permissions: tuple[str, ...] = ()


ProductSetup = Callable[["SchedulerSession", "WorkspaceOut", Mapping[str, Any]], None]
"""Turns a product's wizard answers into records, in the activation's write (M10 spec §2.3)."""

ProductTeardown = Callable[["SchedulerSession", "WorkspaceOut"], None]
"""Removes what a product keeps in its plugin's own tables before its workspace is deleted."""

ProductDefaults = Callable[[Mapping[str, Any]], Mapping[str, Any]]
"""The wizard's defaults for an organization's basics (`country`, `time_zone`, …), replacing the questions' own."""


@dataclass(frozen=True)
class Product:
    """A product a plugin offers (M10 spec §2.1): one workspace per organization, made from `template` (or `samples`
    in a sample organization) and the wizard's answers through `setup`; its roles, pages and landing page (`home`, a
    page id); whether its workspace holds the organization's people (`uses_people`); and, per notice kind, the message
    key under which its bookings' notices find their texts (`notice_texts`). `name` and `description` are message keys
    of the plugin's messages. The plugin's `requires` covers its products."""

    id: str
    name: str
    description: str
    template: str
    setup: ProductSetup
    samples: str | None = None
    wizard: tuple[WizardQuestion, ...] = ()
    defaults: ProductDefaults | None = None
    roles: tuple[ProductRole, ...] = ()
    default_roles: DefaultRoles = DefaultRoles()
    uses_people: bool = False
    pages: tuple[ProductPage, ...] = ()
    home: str | None = None
    notice_texts: Mapping[str, str] = field(default_factory=dict[str, str])
    teardown: ProductTeardown | None = None


# --- notifications (M7 spec §2) ---------------------------------------------------------------------------------------

MAX_CHANNEL: Final = 56
"""The longest channel name: each channel's deliveries are jobs of the kind `notices.<channel>`, and `os_job.kind`
holds 64 characters."""

AUDIENCES: Final = frozenset({"people", "approvers", "handlers", "admins"})
"""The audiences a draft names besides users: the subject's people (its creator, the person it's for, the users its
resources are), those who may approve it (M7 spec §2.3, §2.4), and those who hand its workspace's bookings over, the
holders of `booking.handover` (M8 spec §5.1)."""

COMMON_VALUES: Final = ("actor", "workspace", "type", "start", "end", "comment")
"""The values every notice kind's texts may use (`{actor}`, …), filled in at delivery as the recipient may see them."""


def notice_text_key(plugin: str, kind: str) -> str:
    """Where the texts of `plugin`'s notice kind `kind` start in its messages: the kind's name, which starts with the
    plugin's (`pings.booked`); for the built-in plugin's kinds, named as the core's events are, `notices.<kind>`."""
    return kind if kind.startswith(f"{plugin}.") else f"{plugin}.{kind}"


@dataclass(frozen=True)
class NoticeDraft:
    """A notice a kind makes from an event (M7 spec §2.2): about the booking or series `subject_id`, for the
    `audiences` — `"people"`, `"approvers"` and user ids, united — with the event's `comment` where it has one, and
    `values` for its texts beyond the common ones. The library resolves the audiences, leaves out the actor and library
    ids, and checks each recipient through the host's hooks: a kind can't skip that.

    `values` show to every recipient who may view the subject (`booking.view`), whether or not they may see its private
    fields (`booking.view_private`): never put a private field's value, such as a sick leave's reason, in them.

    A notice may also be about the workspace `subject_id`, from a `workspace.reminded` event (M10 spec §3.12). Its
    audiences are user ids, who need `workspace.view`, and `"admins"`, the holders of `workspace.admin`; the other
    names give nobody there, as `"admins"` does for a booking. Its `values` show to who may view the workspace."""

    subject_kind: Literal["booking", "series", "workspace"]
    subject_id: uuid.UUID
    audiences: tuple[str, ...]
    comment: str | None = None
    values: Mapping[str, str] = field(default_factory=lambda: {})


@dataclass(frozen=True)
class NoticeContext:
    """What a notice kind's `make` gets: the `event`, complete; the `write`'s events, this one included, in order (so
    a kind can tell a series' occurrences changed with it); a `session` of the event's tenant, acting as the kind's
    plugin without the host's hooks, to read; and the `scheduler`. `about`: what a `workspaces.remind` was about, for
    a `workspace.reminded` event."""

    event: "EventOut"
    write: "Sequence[EventOut]"
    session: "SchedulerSession"
    scheduler: "Scheduler"
    about: str | None = None


@dataclass(frozen=True)
class PurgeContext:
    """What a plugin's `purge_user` (M7 spec §3.6) and `purge_tenant` (M10 spec §3.14) get: the tenant, the write
    `session` (flush, never commit: the purge commits once, all or nothing), and `now`. The session's tenant filter
    covers ORM reads of the plugin's tenant models only, not Core statements (`delete(...)`, `update(...)`) nor
    `SystemTable` models: a purge filters on `tenant_id` in each statement itself."""

    tenant_id: str
    session: "Session"
    now: datetime


@dataclass(frozen=True)
class NoticeKind:
    """A kind of notice (M7 spec §2.2): made by `make` from the events matching `events` (patterns as webhooks take
    them), at most one notice per event and kind. `email_default`: whether hosts should email it unless a user says
    otherwise. `values`: the names its texts may use beyond `COMMON_VALUES`, as its drafts fill them. Its texts are
    `<name>.title` and `<name>.line.<n>` (n from 1) in its plugin's `messages()` (`notice_text_key`), with `{value}`
    placeholders only; a line whose values are missing or empty is left out. Of the `values`, `user_values` hold a
    user's id, shown by name, and `date_values` an ISO date, written out as a day in the reader's language."""

    name: str
    events: tuple[str, ...]
    make: Callable[[NoticeContext], Sequence[NoticeDraft]]
    email_default: bool = False
    values: tuple[str, ...] = ()
    user_values: tuple[str, ...] = ()
    date_values: tuple[str, ...] = ()


@dataclass(frozen=True)
class RenderedTexts:
    """A notice's texts in one locale and time zone: a title and its lines."""

    title: str
    lines: tuple[str, ...]


@dataclass(frozen=True)
class Delivery:
    """One notice for one recipient, as a channel delivers it (M7 spec §2.5, §2.6). `level` says what the recipient may
    see now: `full`, the subject as the API gives it to them; `private`, its private block; `ids`, nothing but ids (once
    its booking or series is deleted, `texts` still say its type, its dates and the kind's own values, to who could see
    it as it was deleted).
    `subject`, `comment`, the workspace's and actor's names and `texts(locale, time_zone)` are cut to that level;
    `texts` with the time zone None writes times in the workspace's zone, for a recipient without a zone of their own.
    `tenant_id`: the notice's tenant, so a channel can link into it and read the host's own data for it."""

    notice_id: uuid.UUID
    tenant_id: str
    kind: str
    recipient: User
    level: Literal["full", "private", "ids"]
    subject: "BookingOut | SeriesOut | PrivateBookingOut | None"
    workspace_id: uuid.UUID | None
    workspace_name: str | None
    actor_name: str | None
    comment: str | None
    texts: Callable[[str, str | None], RenderedTexts]


@dataclass(frozen=True)
class NotificationChannel:
    """A way of delivering notices (M7 spec §2.6), named `<plugin>.<channel>`, at most `MAX_CHANNEL` characters.
    `deliver` gets one `Delivery` per notice and recipient, as a job of its own; raising `Retry`, or anything else,
    tries again after `retries`, as for a `JobKind`, and `GiveUp` stops."""

    name: str
    deliver: Callable[[Delivery], None]
    retries: tuple[timedelta, ...] = WEBHOOK_RETRIES
    jitter: float = 0.1

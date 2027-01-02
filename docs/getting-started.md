# Getting started

Open Scheduler is a scheduling engine you build into your own app: a Python library with a REST API that you mount
next to your own routes, and web components for your pages (a timeline, a calendar, a list and a booking form), also
as React components. This guide shows the three ways to use the library, how to say when resources work and what
bookings may do, how to put the elements on a page, and how plugins add to them.

> **Status:** the v1 roadmap (M1–M11) is done; 0.2.0 is the latest release. The library v1 (M1–M6) covers:
>
> - the walking skeleton and the rules engine: calendars, time zones, booking rules, approvals, quotas and series;
> - permissions and privacy;
> - events with live updates and webhooks;
> - plugins, exports and templates;
> - the elements in English and German, on phones, in light and dark, and in React;
> - embedding in Django and Flask, and service mode, with a Spring Boot example.
>
> The app, the templates, the optional AI and the products are built on it (M7–M10: [self-hosting](self-hosting.md),
> [templates](developers/templates.md), [AI](ai.md), [product plugins](developers/products.md)). The packages are on
> PyPI and npm. Before 1.0, a minor version may still change names and APIs ([changelog](../CHANGELOG.md)).

## Try the demo first

You need [uv](https://docs.astral.sh/uv/), Node 24 or newer, [pnpm](https://pnpm.io/) 10 and
[just](https://just.systems/):

```sh
just setup   # Python and JS dependencies, and the browsers that the end-to-end tests drive
just demo    # sample data on http://127.0.0.1:8000
```

The demo host, [`examples/fastapi`](../examples/fastapi), is a small app built the way this guide describes.

## Install

Python 3.11 or newer, with SQLite or PostgreSQL 15 or newer:

```sh
pip install open-scheduler               # SQLite
pip install 'open-scheduler[postgres]'   # PostgreSQL too (psycopg 3)
```

With uv: `uv add open-scheduler`. From a checkout: `pip install -e path/to/open-scheduler/python/open-scheduler`.

**With your app's versions.** The library works with SQLAlchemy 2.0 (from 2.0.4) and 2.1, Alembic 1.16 or newer,
FastAPI 0.138 or newer and Pydantic 2.10 or newer; each package's `pyproject.toml` has the whole list. The Python tests
run on the lowest versions those lists allow together (`just test-lowest`) as well as on the ones in `uv.lock`. A
`postgresql://` URL without a driver means psycopg 3 with either SQLAlchemy when the library opens it; your own engine
on 2.0 has to say `postgresql+psycopg://`, since 2.0 takes it for psycopg2, which isn't tested.

## Create the tables

All tables are named `os_*`, and the migration history has a table of its own, `os_alembic_version`. So they can live
in your app's database without touching your tables or your own migrations. Running the migrations again is safe:
run them on every deploy.

```sh
open-scheduler db upgrade --url sqlite:///scheduler.db   # or set OPEN_SCHEDULER_DATABASE_URL
```

Or from code:

```python
from sqlalchemy import create_engine

from open_scheduler.storage import migrate

migrate(create_engine("sqlite:///scheduler.db"))
```

It's safe at every start of every worker: on PostgreSQL, both hold an advisory lock (`MIGRATION_LOCK`), so processes
that start together migrate one after another and the later ones find nothing to do. The lock stands on a connection of
its own, so there the engine you pass to `migrate()` must give two connections at once. With a pool of one (`pool_size=1,
max_overflow=0`, or a `StaticPool`) it raises a `RuntimeError` that says so, within 10 seconds, and migrates nothing:
migrate with an engine of its own then, as above.

## 1. Mount the API in your app

Your app keeps its own login. It answers three questions through *hooks*: which tenant a request belongs to, who is
calling, and whether they may do what they ask.

<!-- The embedding example: python/open-scheduler/tests/test_docs.py runs it and calls it. -->
```python
# main.py. To run it: pip install uvicorn itsdangerous, then SESSION_SECRET=<a long random string> uvicorn main:app
import os

from fastapi import FastAPI, Request
from starlette.middleware.sessions import SessionMiddleware  # signs its cookie with itsdangerous

from open_scheduler.api import create_app
from open_scheduler.hooks import AuthCheck, User

ADMINS = {"alice"}


class MyHooks:
    def get_tenant_id(self, request: Request) -> str:
        return "default"  # an app with a single tenant uses one fixed id

    def get_current_user(self, request: Request) -> User | None:
        user_id = request.session.get("user_id")  # your login sets it: request.session["user_id"] = ...
        return User(id=user_id) if user_id else None  # None: the API answers 401

    def authorize(self, check: AuthCheck) -> bool:
        # check.action: e.g. workspace.view or booking.create; section 9 lists them all, with a ready-made model.
        # check.target: the record, or the booking as it would be saved.
        return check.action != "tenant.admin" or check.user.id in ADMINS


app = FastAPI()
app.add_middleware(SessionMiddleware, secret_key=os.environ["SESSION_SECRET"])  # the session your login keeps
app.mount("/scheduler", create_app("sqlite:///scheduler.db", MyHooks()))
```

The API is now at `/scheduler/v1/…`, for example `GET /scheduler/v1/workspaces`. Starlette mounts it the same way;
Django and Flask mount it too, with their own login (section 19).

Tenants are kept apart: every query on the library's tables is filtered by the tenant your hook returns, and another
tenant's records answer 404, as if they didn't exist.

**Cookies:** set your login's session cookie to `SameSite=Lax` or stricter. Starlette's `SessionMiddleware` does so by
default. The API takes only `application/json` bodies (anything else gets 415), and together with such cookies that
stops other sites from sending forms to it in your users' names (CSRF).

**Your own engine:** `create_app` also takes your SQLAlchemy engine instead of a URL, so both share one connection
pool. On SQLite, turn on foreign keys for that engine, and choose its journal mode. SQLite leaves foreign keys off, and
the library turns them on only in engines it creates itself, because it never adds listeners to yours. The library's
foreign keys include the tenant, so they're a second guard between tenants.

An engine that `Database` (and so `create_app`) creates from a `sqlite:///` URL also puts the file in **write-ahead
log** mode (WAL), in which readers and the writer don't wait for each other; yours keeps the mode you give it. We
recommend WAL there too, as below, on a local disk: it doesn't work on network file systems. SQLite keeps the mode in
the file, so every program that opens it uses WAL from then on, and the newest changes are in a `-wal` file beside it:
[the self-hosting guide](self-hosting.md#sqlites-files) says what that means for copies and backups.

```python
from sqlalchemy import create_engine, event

engine = create_engine("sqlite:///scheduler.db")


@event.listens_for(engine, "connect")
def set_up_sqlite(dbapi_connection, connection_record):
    dbapi_connection.execute("PRAGMA journal_mode = WAL")
    dbapi_connection.execute("PRAGMA foreign_keys = ON")


with engine.connect() as connection:
    print(connection.exec_driver_sql("PRAGMA foreign_keys").scalar())  # 1
```

**Plugins** add booking rules through the `validate_booking` hook, and routes, permissions, jobs, event handlers and
tables through the others (section 13). Packages that register in the `open_scheduler.plugins` entry-point group load
automatically. Pass `plugins=[...]` to `create_app` to add your own in code, `load_entry_points=False` to load no
installed ones, or `disabled_plugins=` to switch some off. Each plugin states the core versions it supports
(`OPEN_SCHEDULER_REQUIRES`), and startup fails if one doesn't support the running version. A plugin runs inside your
app with all its rights, so install only trusted plugins. The hooks may change until 1.0.

The API serves no `/docs` page and no `/openapi.json`: [`openapi.json`](../openapi.json) is in the repository and in
every release, and `create_app(...).openapi()` returns it if you want to serve it yourself.

## 2. Call it without HTTP

`Scheduler` offers the same operations, with the same rules and transactions, to scripts, background jobs, tests and
Django or Flask views. The caller names the tenant and the user. With the hooks from above:

```python
from datetime import UTC, datetime

from open_scheduler.errors import Conflict
from open_scheduler.hooks import User
from open_scheduler.schemas import (
    AllocationIn,
    BookingIn,
    BookingTypeIn,
    NodeIn,
    ResourceIn,
    ResourceTypeIn,
    WorkspaceIn,
)
from open_scheduler.service import Scheduler

scheduler = Scheduler("sqlite:///scheduler.db", MyHooks())
alice = User(id="alice", display_name="Alice")

with scheduler.session(tenant_id="default", user=alice) as s:
    device = s.resource_types.create(ResourceTypeIn(name="Device"))  # capacity 1, unless a resource says otherwise
    microscope = s.resources.create(ResourceIn(resource_type_id=device.id, name="Microscope 1"))
    lab = s.workspaces.create(WorkspaceIn(name="Lab equipment"))
    s.nodes.create(lab.id, NodeIn(resource_id=microscope.id))  # a row on the lab's timeline
    lab_booking = s.booking_types.create(BookingTypeIn(workspace_id=lab.id, name="Booking"))  # refuses overbooking

    def book(start_hour: int, end_hour: int) -> None:
        s.bookings.create(
            BookingIn(
                booking_type_id=lab_booking.id,
                start=datetime(2026, 12, 14, start_hour, tzinfo=UTC),  # times need an offset; they're kept in UTC
                end=datetime(2026, 12, 14, end_hour, tzinfo=UTC),
                resources=[AllocationIn(resource_id=microscope.id)],
            )
        )

    book(9, 12)
    book(12, 13)  # starts when the other one ends: no conflict
    try:
        book(11, 14)
    except Conflict as error:  # error.code is "booking.conflict"; error.conflicts lists each time span and its load
        print(error.detail)  # Microscope 1 is over capacity from 2026-12-14T11:00:00Z to 2026-12-14T13:00:00Z.
```

`Scheduler` also takes your SQLAlchemy engine. Without hooks, `Scheduler("sqlite:///scheduler.db")` allows every
operation, which suits scripts and tests.

## 3. Use the engine alone

The capacity check is plain Python, with no database and no web code. Give it the booking to check, the bookings that
already exist and the capacities:

```python
from datetime import UTC, datetime
from decimal import Decimal

from open_scheduler.engine import Allocation, Blocks, BookingSpec, OnConflict, check_capacity


def laptops(id: str, start_hour: int, end_hour: int, amount: int) -> BookingSpec:
    return BookingSpec(
        id=id,
        workspace_id="lab",
        blocks=Blocks.SHARED,
        on_conflict=OnConflict.REJECT,
        start=datetime(2026, 12, 14, start_hour, tzinfo=UTC),
        end=datetime(2026, 12, 14, end_hour, tzinfo=UTC),
        allocations=(Allocation("laptops", Decimal(amount)),),
    )


workshop = laptops("workshop", 9, 17, 8)
[overflow] = check_capacity(laptops("loan", 13, 15, 3), [workshop], {"laptops": Decimal(10)})
assert (overflow.start.hour, overflow.end.hour, overflow.peak_load) == (13, 15, 11)  # 11 of 10 laptops
assert overflow.reject  # the loan's type rejects overbooking, so it can't be saved
```

`blocks` says what a booking type takes away: `everywhere` (the resource in every workspace, like a vacation), `shared`
(the capacity that all `shared` bookings share, like project allocations) or `workspace` (capacity only within its own
workspace, like an on-call shift). `on_conflict` says what happens when a resource would go over its capacity:
`reject` refuses the booking, `warn` saves it with a warning.

## 4. Calendars

A calendar says when something works: weekly hours, public holidays and dated exceptions, all read in the calendar's
own time zone. A calendar can inherit from another: it keeps its own week and takes its parent's zone, holidays and
exceptions, though an exception from above its own week can only shorten or close its days. A resource uses its own
calendar, or else its type's; without either it works around the clock.

```python
from datetime import datetime
from zoneinfo import ZoneInfo

from open_scheduler.schemas import CalendarExceptionIn, CalendarIn, HolidayRegionIn, HoursIn, IntervalOut, WeekPatternIn

BERLIN = ZoneInfo("Europe/Berlin")
nine_to_five = [HoursIn(start="09:00", end="17:00")]


def shown(spans: list[IntervalOut]) -> list[str]:
    return [f"{span.start.astimezone(BERLIN):%a %H:%M}–{span.end.astimezone(BERLIN):%H:%M}" for span in spans]


with scheduler.session(tenant_id="default", user=alice) as s:
    germany = s.calendars.create(
        CalendarIn(
            name="Germany (Bavaria)",
            time_zone="Europe/Berlin",  # a calendar without a parent needs a zone
            weeks=[WeekPatternIn(days={day: nine_to_five for day in ("mon", "tue", "wed", "thu", "fri")})],
            holidays=[HolidayRegionIn(country="DE", subdivision="BY")],  # from the `holidays` package
            exceptions=[
                CalendarExceptionIn(
                    start_date="2026-12-24",
                    end_date="2026-12-24",
                    hours=[HoursIn(start="09:00", end="12:00")],
                    name="Christmas Eve",
                )
            ],
        )
    )
    part_time = s.calendars.create(  # its own week; Germany's zone, holidays and exceptions
        CalendarIn(
            name="Part-time (Mon–Wed)",
            parent_id=germany.id,
            weeks=[WeekPatternIn(days={day: nine_to_five for day in ("mon", "tue", "wed")})],
        )
    )
    christmas = s.calendars.working_time(
        germany.id, start=datetime(2026, 12, 24, tzinfo=BERLIN), end=datetime(2026, 12, 27, tzinfo=BERLIN), locale="en"
    )
    one_week = s.calendars.working_time(
        part_time.id, start=datetime(2026, 12, 14, tzinfo=BERLIN), end=datetime(2026, 12, 21, tzinfo=BERLIN)
    )

days_off = sorted({span.name for span in christmas.non_working if span.name})
print(shown(christmas.working))  # ['Thu 09:00–12:00']
print(days_off)  # ['Christmas Day', 'Christmas Eve', 'Second Day of Christmas']
print(shown(one_week.working))  # ['Mon 09:00–17:00', 'Tue 09:00–17:00', 'Wed 09:00–17:00']
```

`non_working` says why each stretch is off: `off` (outside the week's hours), `holiday` or `exception`, with its name.
Holiday names come in the language of `locale`, or else in the country's own. Over HTTP it's `POST /v1/calendars` and
`GET /v1/calendars/{id}/working-time?from=&to=&locale=`. Set `calendar_id` on a resource type for all its resources,
or on one resource, such as a part-timer.

## 5. Booking rules

A booking type says where its bookings start and end, in the workspace's zone: `granularity` `any`, `minute` (on a
multiple of `minute_step` minutes), `half_day` or `day`. It can carry rules: `duration`, `notice` (how far ahead),
`working_time` (within each resource's working time) and `overlap` (no other booking of the listed types on the same
resource). The working-time rule's `scope` says what it asks: `entire` (the default), the whole booking; `endpoints`,
its start and its end; `some`, at least some working time in it, so leave may span a weekend or a holiday but not be
one. A broken rule refuses the booking (`on_violation: "reject"`, the default) or saves it with a warning (`"warn"`).
Continuing the example:

```python
from open_scheduler.errors import ValidationFailed
from open_scheduler.schemas import DurationRuleIn, ResourcePatch, WorkingTimeRuleIn, WorkspacePatch

with scheduler.session(tenant_id="default", user=alice) as s:
    s.workspaces.update(lab.id, WorkspacePatch(time_zone="Europe/Berlin"))  # grids and durations follow it
    s.resources.update(microscope.id, ResourcePatch(calendar_id=germany.id))
    instrument_time = s.booking_types.create(
        BookingTypeIn(
            workspace_id=lab.id,
            name="Instrument time",
            granularity="minute",
            minute_step=30,  # on the hour or the half hour
            rules=[
                DurationRuleIn(kind="duration", min="PT30M", max="PT4H"),
                WorkingTimeRuleIn(kind="working_time"),  # all of it, on every resource
            ],
        )
    )
    try:
        s.bookings.create(
            BookingIn(
                booking_type_id=instrument_time.id,
                start=datetime(2026, 12, 15, 16, 10, tzinfo=BERLIN),  # Tuesday 16:10 to 21:10
                end=datetime(2026, 12, 15, 21, 10, tzinfo=BERLIN),
                resources=[AllocationIn(resource_id=microscope.id)],
            )
        )
    except ValidationFailed as error:  # 422 over HTTP, listing every broken rule with where it is
        refused = [(issue.code, *issue.path) for issue in error.issues]

print(refused[:2])  # [('booking.misaligned', 'start'), ('booking.misaligned', 'end')]
print(refused[2:])  # [('booking.too_long', 'end'), ('booking.outside_working_time', 'resources', 0)]
```

The start and the end are off the half-hour grid, the booking is longer than four hours, and the microscope stops
working at 17:00. Each issue's `params` hold the details, such as the times outside working time, and
`@open-scheduler/core` turns them into English or German messages. A rule set to `warn` saves the booking and lists
the issue under `warnings`. A blocked period (`POST /v1/blocked-periods`) closes a workspace, or
some branches of its tree, to some or all booking types for a while, such as a year-end closing for vacations.

### People and groups in fields

A resource type's field of type `principals` holds people and groups: a list of `{"kind": "user" | "group", "id": …}`,
your hooks' ids, at most 100. A booking type's fields refuse it (`field.type_not_allowed`). Reads keep the stored
shape and name the people and groups beside it: the timeline's `users` and `groups`, and `GET /v1/resources?include=users`
answers a page with `items`, `next_cursor`, `users` and `groups`. A private field the reader can't see adds no names.
The CSV export writes the names joined by `; `, and `purge_user` takes the user out of every such value. A value it
would leave empty keeps `{"kind": "user", "id": "open-scheduler:purged"}` instead, which matches no one, so a
resource only that person could book stays closed until an admin edits the field (`open-scheduler:` ids are the
library's own: no user of yours can have one).

To find people, implement the optional hook `PrincipalSearch`: `search_principals(tenant_id, query, kinds, limit)`
answers `FoundPrincipal(kind, id, name)`s, and `get_groups(tenant_id, ids)` the groups' names. Answer names, never
emails: the app finds its members by part of their name or by their exact email, never by part of an email. `GET
/v1/principals?query=…&kind=user` searches (at least 2 characters, at most 20 found) and
`?principal=user:<id>&principal=group:<id>` names up to 50, for admins of a workspace or of the tenant; without the
hook it answers 501 `principals.unsupported`, and the field editor then shows the ids it holds and can't add any.
`@open-scheduler/elements`' editor for the field is a search box with chips; give `buildField` its source with
`principalSource(client)` from `@open-scheduler/core`.

### Capacity units

A resource type's `capacity_unit` says what its capacity counts, as people read it: "3 of 10 units left". It's one
text for everyone (`"seats"`, `"%"`), or a text by language, with a label for exactly one where the language has one:

```json
{"capacity_unit": {"en": {"one": "seat", "other": "seats"}, "de": {"one": "Platz", "other": "Plätze"}}}
```

Without one, a type counts units (German: Stück). A read gives both forms: `capacity_unit` stays one string whatever
the reader's language (the text it was given, or of several the English one, else the first), and
`capacity_unit_texts` has the texts by language, `{}` for one text. Our elements and the app show each person the text
in their language, else the English one, else `capacity_unit`, and the singular where the language's plural rules ask
for it; `unitLabel(type, locale, amount)` in `@open-scheduler/core` does the same for your own screens. In a `PATCH`,
the `capacity_unit` a read gave keeps the languages; any other string replaces them all.

### Several values

A `select` field with `multiple: true` holds a list of its options' values, without duplicates; a required one needs
at least one. Its editor is a row of checkboxes, or chips past ten options. `<os-timeline>`'s filter lists such fields
and `principals` fields among the resources' fields and matches a resource holding any picked value; it can't group by
them. Once values are stored under a key, changing their shape is refused with `field.shape_change` at the
definition's `multiple` or `type`: turning `multiple` on or off, or changing the type to or from `principals`. Other
type changes stay allowed, so the readers tolerate a value of the wrong shape: the timeline and the CSV show it as it
is, and the rules and the filter treat it as no value.

### Unique values and links to resources

A resource type's field with `unique` on holds a value no two resources of the type share: a `text` (compared
ignoring case), a `date`, a `select` without `multiple`, or a `resource`. Empty values don't count. A write that would
repeat a value answers 422 `field.not_unique` at `fields.<key>`, and two writes at once can't both pass. Turning
`unique` on while two resources share a value answers `field.not_unique` at the definition's `unique`. Only resource
types take it (`value.invalid`, reason `unique_on_resource_types`, elsewhere). The check comes after the private-field
check, so a writer who may not set a private field gets `field.private` whatever the value; but anyone who may write a
unique private field can learn whether a value exists, since the write is refused.

A field of type `"resource"` holds the id of another resource of the tenant, such as a member's household or a
device's room. `resource_type_ids` lists the types it may name (none: any). A value naming no resource of the tenant
answers `reference.not_found`, one of another type `field.resource_type`, both at `fields.<key>`; a value that doesn't
change isn't checked again, so deleting the resource it names doesn't stop other edits. Only resource types take it,
the API returns the id as stored, and `buildField` (section 16) edits it as a choice of the resources of the listed
types, when its options give it `resources`. A field stage of an approval may name a `resource` field: the user of the
resource it names approves. Only a `resource` field references: a text field holding a resource's id names no one.

A plugin's field type may read too: `CustomFieldType(..., reads=True)` makes the check `check(value, settings, read)`,
with `read` the write's session, filtered to the tenant, over the core's tables and the plugin's own. Read with it;
never change anything through it. Template parameters have no session, so their values of such a type aren't checked.

### Rules that look across resources

Two rules look beyond the booking itself. `concurrent` allows at most `max` resources busy at once with bookings of the
counted types (`booking_type_ids`; none means this type), among the resources of a `scope`: `"group"` (the default: the
resource's group in the workspace's tree), `"workspace"`, or `{"field": key}`, the resources sharing a value of a
`select` or `text` field. Its finding, `booking.concurrent_limit`, gives the limit, the first moment it's exceeded and
the scope's name (a group's label, or the name of the resource the group sits under), never who else is busy.
`allowed_users` lets only the people a resource's `principals` field names book it, as users or through one of their
groups; `if_empty` says whether an empty field lets `anyone` (the default) or `no_one` book. Its finding is
`booking.not_allowed_user`. Both are rule findings, so `override_rules` lifts them. Continuing the example, in a tenant
of its own:

```python
from open_scheduler.engine.fields import FieldDef, FieldOption
from open_scheduler.schemas import AllowedUsersRuleIn, ConcurrentRuleIn, FieldScope

bob = User(id="bob", display_name="Bob")
cem = User(id="cem", display_name="Cem", groups=("imaging-staff",))
QUALIFIED = [{"kind": "user", "id": "alice"}, {"kind": "group", "id": "imaging-staff"}]


def session_at(who: User, instrument: str, hour: int) -> None:
    with scheduler.session(tenant_id="imaging", user=who) as s:
        s.bookings.create(
            BookingIn(
                booking_type_id=sessions.id,
                start=datetime(2027, 3, 1, hour, tzinfo=UTC),
                end=datetime(2027, 3, 1, hour + 2, tzinfo=UTC),
                resources=[AllocationIn(resource_id=instruments[instrument].id)],
            )
        )


with scheduler.session(tenant_id="imaging", user=alice) as s:
    north_south = [FieldOption(value="north", label="North wing"), FieldOption(value="south", label="South wing")]
    instrument_type = s.resource_types.create(
        ResourceTypeIn(
            name="Instrument",
            field_defs=[
                FieldDef(key="wing", label="Wing", type="select", options=north_south),
                FieldDef(key="qualified", label="Qualified", type="principals"),
            ],
        )
    )
    imaging = s.workspaces.create(WorkspaceIn(name="Imaging"))
    instruments = {}
    for name, wing in [("Confocal", "north"), ("Two-photon", "north"), ("Light sheet", "south")]:
        fields = {"wing": wing, "qualified": QUALIFIED}
        instruments[name] = s.resources.create(ResourceIn(resource_type_id=instrument_type.id, name=name, fields=fields))
        s.nodes.create(imaging.id, NodeIn(resource_id=instruments[name].id))
    sessions = s.booking_types.create(
        BookingTypeIn(
            workspace_id=imaging.id,
            name="Session",
            rules=[
                ConcurrentRuleIn(kind="concurrent", max=1, scope=FieldScope(field="wing")),  # one at a time per wing
                AllowedUsersRuleIn(kind="allowed_users", field="qualified"),
            ],
        )
    )

session_at(alice, "Confocal", 9)
session_at(cem, "Light sheet", 10)  # Cem is in imaging-staff; the south wing is free
try:
    session_at(cem, "Two-photon", 10)  # the north wing has its one session at 10:00
except ValidationFailed as error:
    print([(issue.code, issue.params["scope"]) for issue in error.issues])  # [('booking.concurrent_limit', 'North wing')]
try:
    session_at(bob, "Light sheet", 14)
except ValidationFailed as error:
    print([(issue.code, issue.params["resource_name"]) for issue in error.issues])  # [('booking.not_allowed_user', 'Light sheet')]
with scheduler.session(tenant_id="imaging", user=alice) as s:
    refused = s.principal_directory.allowed_resources(imaging.id, sessions.id, user_id="bob").refused
print(sorted(r.reject for r in refused))  # [True, True, True]
```

`GET /v1/workspaces/{id}/allowed-resources?booking_type_id=…&user=…` answers the same as `allowed_resources`: the
tree's resources the type's `allowed_users` rules would refuse the user (the caller without `user`; another user needs
the action `workspace.book_others`), each with whether the rule rejects. The rule and the read call one function, so they can't
disagree. A plugin's rule kind joins in when it answers `refused_resources` (section 13). `<os-booking-form>` reads it when the type or the person changes and marks those resources "not allowed for
this person" (or "will warn"), never turning them off, so someone who may override the rules can still pick one.

**The lock.** A write of a booking whose old or new type has a rejecting `concurrent` rule first locks the workspace,
before its series, bookings, quotas and resources, so two such writes in one workspace can't both pass. An update
that finds the type changed under it in the meantime answers 412 `booking.stale`; read it again and retry. A warning
takes no lock.

**Your own rule kinds** read the workspace the same way: `RuleCheck.read` is a `WorkspaceRead` (from
`open_scheduler.plugins`), inside the write's transaction and under its locks. It offers `nodes()` (the tree, parents
first), `resources(ids)` (those in the tree), `resource_types()` (their field definitions), `bookings(start, end, *,
resource_ids=None, booking_type_ids=None)` (the workspace's active bookings) and `user_groups(user_id)`. A write makes
one view, shared by a series' occurrences, which keeps what it has read. Past `Scheduler.rule_read_limit` (10,000) it
raises `ReadLimitExceeded`; a kind that doesn't catch it gets the finding `rule.read_limit`, which rejects when the rule
does. In a very big workspace, keep such rules on very long bookings to warnings. A `RuleCheck` made without a view
(your own unit test) has `read` None, and the two built-in kinds above answer `rule.unavailable`.

### What a type books, and rules for some resources

A booking type's `resource_type_ids` lists the resource types its bookings may use; empty (the default), any. A booking
on a resource of another type answers 422 `booking.resource_type` at `resources.<i>.resource_id`. An update keeps the
resources the booking already holds, so narrowing a type's list doesn't stop edits of its bookings; moving a booking to
another type checks them all. The free-time search lists such resources under `refused`, and `<os-booking-form>` offers
only the type's resources, and those the booking holds.

Every rule may take `resource_ids`: the rule then applies to those resources only, and replaces the type's rules of
the same kind there (for a plugin rule, the same `name`). So a type may ask a week's notice everywhere and a day's on
one resource. Two rules of one kind limited to a shared resource answer `value.invalid`, reason
`overlapping_resources`. The ids must be the tenant's resources (`reference.not_found` at
`rules.<i>.resource_ids.<j>`), checked only when they aren't already on the type, so a resource deleted since doesn't
stop other changes. Rules that look at one resource (`duration`, `notice`, `working_time`, `overlap`) check only the
resources they cover; the others read the whole booking and report findings only at the resources they cover. Free
time, the allowed-resources read and the booking form apply each rule only where it applies. Templates name a type's
resource types under `resource_types` and a rule's resources under `resources`.

### Free time

`GET /v1/availability/free` finds when resources are free together: `workspace_id`, one `resource_id` or more (up to
20, all in the workspace's tree), `from` and `to` (at most 62 days apart), `length` (ISO 8601, such as `PT2H` or
`P1D`), and optionally `booking_type_id` (its grid, notice, duration and working-time rules apply too), `amount` (what
each resource must have left: by default the type's default amount, or 1 without a type) and `step` (where slots
start; the type's grid by default). A slot lies inside each resource's working time, unless the type has a
working-time rule of its own, which then decides as it does for a booking (a day-long loan may start and end in
opening hours), or books whole or half days. The answer's `slots` hold at most 50 starts with their ends, earliest
first; `cut` says there were more. A resource the type's allowed-users rule keeps the person from booking is named in
`refused`, and then there are no slots. Bookings of other workspaces count, as they do when booking; quotas and
approval don't, so a slot can still be refused when it's booked. It needs `workspace.view`. In Python, `session.availability.free(workspace_id,
resource_ids, start=…, end=…, length="PT2H")` answers the same.

The other way round, `session.availability.free_each(workspace_id, resource_ids, start=…, end=…, booking_type_id=…)`
takes one time and up to 100 resources, and answers for each on its own: `left`, the fewest units free at any moment of
it, and `issues`, what a booking of the type would draw there (the codes of a booking's dry run: `booking.misaligned`,
`booking.too_soon`, `booking.outside_working_time`, `booking.blocked`, `booking.conflict`, …, with their params, and
`booking.refused` when a rule refuses the person the resource). An empty list means it can be booked as far as these
checks go. It reads as often for a hundred resources as for one and never says whose booking is in the way. It has no
route of its own: a plugin offers it, as Equipment's Find & book does.

## 6. Approvals and quotas

A booking type with `approval: "required"` takes new bookings as `requested`. A request counts against capacity and
quotas while it waits, and someone allowed `booking.approve` confirms or declines it. Who that is, is your `authorize`
hook's call: its target carries `created_by`, so a host can refuse self-approval, as here. The ready-made model of
section 9 does so too, unless the user's role allows it. Each status change goes into the booking's history, with an
optional comment. Approvers must see the request: on a private type (section 10), such as sick leave, that takes
`booking.view_private`, which the ready-made `approver` preset doesn't have, so its holders neither see those requests
nor can approve them. Give that type's approvers a role with both, such as "HR". Continuing the example:

```python
from open_scheduler.errors import Forbidden
from open_scheduler.schemas import BookingDraft, BookingOut


class TeamHooks(MyHooks):
    def authorize(self, check: AuthCheck) -> bool:
        # booking.approve covers approving, declining, and booking `confirmed` on a type that needs approval.
        if check.action == "booking.approve" and isinstance(check.target, BookingOut | BookingDraft):
            return check.target.created_by != check.user.id  # nobody approves their own bookings
        return super().authorize(check)


team_scheduler = Scheduler("sqlite:///scheduler.db", TeamHooks())
bob = User(id="bob", display_name="Bob")

with team_scheduler.session(tenant_id="default", user=alice) as s:
    team = s.workspaces.create(WorkspaceIn(name="Team", time_zone="Europe/Berlin"))
    person = s.resource_types.create(ResourceTypeIn(name="Person", calendar_id=germany.id))
    bob_row = s.resources.create(ResourceIn(resource_type_id=person.id, name="Bob"))
    s.nodes.create(team.id, NodeIn(resource_id=bob_row.id))
    vacation = s.booking_types.create(
        BookingTypeIn(workspace_id=team.id, name="Vacation", granularity="day", approval="required")
    )

with team_scheduler.session(tenant_id="default", user=bob) as s:
    request = s.bookings.create(
        BookingIn(
            booking_type_id=vacation.id,
            start=datetime(2027, 1, 4, tzinfo=BERLIN),  # Monday to Friday: a day ends at the midnight after it
            end=datetime(2027, 1, 9, tzinfo=BERLIN),
            resources=[AllocationIn(resource_id=bob_row.id)],
        )
    )
    try:
        s.bookings.approve(request.id)
    except Forbidden as error:  # 403 over HTTP
        print(error.code)  # forbidden

with team_scheduler.session(tenant_id="default", user=alice) as s:
    approved = s.bookings.approve(request.id, "Enjoy the snow!")
    history = s.bookings.history(request.id).items

print(request.status, approved.status)  # requested confirmed
print([(h.status, h.user_id) for h in history])  # [('requested', 'bob'), ('confirmed', 'alice')]
print(history[-1].comment)  # Enjoy the snow!
```

Over HTTP it's `POST /v1/bookings/{id}/approve`, `/decline` or `/cancel`, with an optional `{"comment": "…"}` and
the `If-Match` header, and `GET /v1/bookings/{id}/history`. A booking can be cancelled while it's `requested` or
`confirmed` (`booking.cancel`). `declined` and `cancelled` bookings stop counting and leave the timeline, but the list
of bookings still returns them, each with its status, unless `status=` filters it:
`GET /v1/bookings?workspace_id=…&status=requested` lists every request waiting for approval.

A quota caps what bookings of some types use per period: here 25 working days of vacation a year per person. Grants
add to it for a while, like days carried over from last year; allowances change one subject's amount from a date on,
like a part-timer's. A booking that would go over is refused, or saved with a warning if the quota says
`on_exceed: "warn"`:

```python
from datetime import date
from decimal import Decimal

from open_scheduler.schemas import QuotaGrantIn, QuotaIn

with team_scheduler.session(tenant_id="default", user=alice) as s:
    annual_leave = s.quotas.create(  # it counts the bookings that already exist, such as Bob's week
        QuotaIn(
            workspace_id=team.id,
            name="Annual leave",
            booking_type_ids=[vacation.id],
            unit="days",  # working days, by each person's calendar: Germany (Bavaria)
            per="resource",
            period="year",
            allowance=Decimal(25),
        )
    )
    s.quota_grants.create(
        annual_leave.id,
        QuotaGrantIn(
            subject=str(bob_row.id),
            amount=Decimal(3),
            valid_from=date(2027, 1, 1),
            valid_until=date(2027, 3, 31),  # carried over, to take by the end of March
            note="Carried over",
        ),
    )

with team_scheduler.session(tenant_id="default", user=bob) as s:
    try:
        s.bookings.create(
            BookingIn(
                booking_type_id=vacation.id,
                start=datetime(2027, 2, 1, tzinfo=BERLIN),  # six weeks
                end=datetime(2027, 3, 13, tzinfo=BERLIN),
                resources=[AllocationIn(resource_id=bob_row.id)],
            )
        )
    except ValidationFailed as error:
        [issue] = error.issues
        print(issue.code, issue.params["used"], issue.params["available"])  # quota.exceeded 34 28
    [balance] = s.quotas.balances(annual_leave.id, day=date(2027, 1, 15), subjects=[str(bob_row.id)]).items

numbers = balance.model_dump(mode="json", include={"allowance", "granted", "used", "remaining", "expiring"})
print(numbers)  # {'allowance': 25, 'granted': 3, 'used': 4, 'remaining': 24, 'expiring': []}
```

Bob's week counts four days, because January 6 is a public holiday in Bavaria. Usage draws first on what runs out
first, so his week used up the carried-over days and nothing is left to expire in March. The refused request's `used`
counts it too: 34 days in total against 28 available. Amounts are Decimals in Python and plain numbers in JSON.
`@open-scheduler/core` turns the issue into "This exceeds “Annual leave” for Bob from Jan 1, 2027 to Dec 31, 2027:
34 days in total, 28 days available." Over HTTP the quota is `POST /v1/quotas`, its grants
`POST /v1/quotas/{id}/grants`, and the balance `GET /v1/quotas/{id}/balances?date=&subject=`. A dry run,
`POST /v1/bookings?dry_run=true`, checks a booking without saving it and answers what it would use of each quota.
It also answers `working_time`: per resource, the working `days` and `hours` the booking covers by that resource's
calendar and holidays, quota or not, as a form shows "2 working days" before anyone books, measured as a `days` and a
`working_hours` quota would count it. On a resource without a calendar, where every hour is working time, a booking
from 00:00 to 12:00 is 0.5 days and 12 hours. A saved booking, and a series' dry run, answer `null`. A balance has its parts too: `carried_over` (the part of `granted` brought over from the period
before), and `used_past` and `used_future`, the used amount split by whether a booking has ended by now, so a card
reads "6 used, 4 planned".

Usage is stored when a booking is written, by the calendars of that moment. After someone's calendar or the
workspace's zone changes, recompute their usage from a date on: `s.quotas.recompute(...)`, or
`POST /v1/quotas/{id}/recompute` with `{"subject", "from"}`; so too after a resource's capacity changes, for quotas
counted by share (`weight: "share"`, below), whose usage is the booking's amount over the capacity it had then.
Creating a quota, or adding a type to one, while people are booking needs no recompute: bookings saved meanwhile wait
for it and are counted.

A quota may also be shared by the members of a group: `per="group"` with `group_ids`, 1 to 50 ids of your host's
groups. A booking counts whole in the balance of every one of these groups that the person it's for (`booked_for`) is
in, and is refused as soon as one of them is full: `quota.exceeded` with the group's `group_id` and `group_name`.
Someone in none of the groups isn't limited by it. The caller's groups are those of the request; anyone else's come
from your `get_user` hook (section 14), asked once per person and write, and only when such a quota counts the
booking's type:

- **It must answer with the groups the person is in now**, as `User(id=…, groups=(…))`. An answer without them counts
  the booking in no group, so it gets past the limit.
- **It should raise when it can't tell**, rather than answer without groups: the booking is then refused with 503
  `quota.groups_unavailable`, to be tried again. Other bookings don't ask, and are saved as always.
- **`None` means someone you know nothing of**, or not any more. A new booking for them is in no group. One they
  already have keeps the groups it counts in when it's changed or counted again.
- **If your `get_user` gives groups only while they're fresh**, because groups give rights, add
  `last_known_groups(tenant_id, user_id) -> Collection[str] | None`: the groups you last knew, however old they are.
  Only this counting asks it, and then doesn't ask `get_user`. A limit takes something away, so old groups are nearer
  to the truth than none.
- **It's asked before the write begins**, with no transaction of the library open, so it may take its time and may
  read the same database. Two cases ask inside the write: a call inside your own `session.write()`, and someone whose
  booking came in between.
- **A booking's check asks for groups before the caller's permission is checked**, at most twice per request. Nothing of
  the answer goes back to someone who may not book.
- **Hooks without `get_user`** can't have such quotas: making one is 501 `quota.groups_unsupported`.
- **When someone joins or leaves a group**, nothing is counted again by itself. New and changed bookings use the groups
  of that moment, and a recompute counts the bookings again with today's members.
- **`get_groups`** (section 5) names the groups in refusals and balances (`subject_name`); without it they show ids.
  It's asked before a booking's write too.

`balances: "own"` shows a group's balance to its members and the admins. When the quota counts a private type, only
those who may see private details see it, not even the members, and a refusal names the full group to its members only.

### Approval in stages

A type that needs approval may list `approval_stages`, in order, at most five. Each has a `key`, a `label` that UIs
show ("Waiting for: Team lead (1 of 2)"), and its approvers: everyone allowed a permission in the workspace
(`{"permission": "booking.approve"}`, or a plugin's permission), or the people and groups a `principals` field names on
the booking's resources (`{"field": "manager"}`), or the user of the resource a `resource` field names there. A request stays `requested` through its stages, and every read says
which one it waits at in `approval_stage` (null once it isn't requested). Approving approves the current stage: the last
one confirms it. Declining declines it at any stage. A change that needs approval again starts again at the first
stage, and a type's stages are kept while `approval` is off. Without stages, a type has one implicit stage,
`approval`, approved by those allowed `booking.approve`.

Your `authorize` hook keeps the last word. On `booking.approve`, `check.booking` carries the stage:
`stage_approver` is true for someone the stage's field names who isn't involved in the booking, and for their
substitute; `stage_permission` names the permission whose holders approve it, or is None when the field names someone
else than the people involved. When it names only them, the stage falls back to `booking.approve`, so a request never
waits on its own requester. `escalation` says whether a workspace admin may approve any stage. The ready-made model of
section 9 does all this for you; a host with its own `authorize` reads the facts, as here:

```python
from datetime import date, timedelta

from open_scheduler.schemas import ApprovalStageIn, ApprovalSubstituteIn, FieldApprovers, PermissionApprovers


class StagedHooks(MyHooks):
    def authorize(self, check: AuthCheck) -> bool:
        if check.action == "booking.approve" and check.booking is not None:
            # A field stage's approvers, and their substitutes; a permission stage's holders: here, Alice alone.
            stage = check.booking
            return stage.stage_approver or (stage.stage_permission is not None and check.user.id == "alice")
        return super().authorize(check)


staged_scheduler = Scheduler("sqlite:///scheduler.db", StagedHooks())
carol, dana, erin = (User(id=name.lower(), display_name=name) for name in ("Carol", "Dana", "Erin"))

with staged_scheduler.session(tenant_id="default", user=alice) as s:
    lab = s.workspaces.create(WorkspaceIn(name="Lab", time_zone="Europe/Berlin"))
    staff = s.resource_types.create(
        ResourceTypeIn(name="Staff", field_defs=[FieldDef(key="manager", label="Manager", type="principals")])
    )
    erin_row = s.resources.create(
        ResourceIn(resource_type_id=staff.id, name="Erin", fields={"manager": [{"kind": "user", "id": "carol"}]})
    )
    s.nodes.create(lab.id, NodeIn(resource_id=erin_row.id))
    leave = s.booking_types.create(
        BookingTypeIn(
            workspace_id=lab.id,
            name="Leave",
            granularity="day",
            approval="required",
            approval_stages=[
                ApprovalStageIn(key="lead", label="Team lead", approvers=FieldApprovers(field="manager")),
                ApprovalStageIn(key="hr", label="HR", approvers=PermissionApprovers(permission="booking.approve")),
            ],
        )
    )


def ask_for(first_day: int) -> BookingOut:
    with staged_scheduler.session(tenant_id="default", user=erin) as s:
        return s.bookings.create(
            BookingIn(
                booking_type_id=leave.id,
                start=datetime(2027, 3, first_day, tzinfo=BERLIN),
                end=datetime(2027, 3, first_day + 2, tzinfo=BERLIN),
                resources=[AllocationIn(resource_id=erin_row.id)],
            )
        )


first = ask_for(1)
with staged_scheduler.session(tenant_id="default", user=carol) as s:
    at_hr = s.bookings.approve(first.id)  # Carol is Erin's manager
with staged_scheduler.session(tenant_id="default", user=alice) as s:
    done = s.bookings.approve(first.id)

print(first.approval_stage, at_hr.approval_stage, done.status)  # lead hr confirmed
```

Over HTTP the stages are the booking type's `approval_stages`, and `POST /v1/bookings/{id}/approve` approves the current
one. Each step is a row of the history, with its `stage` and, for a substitute's, `on_behalf_of`; `GET
/v1/bookings/{id}/history?include=users` names their people. The `approvable=true` filter of `GET /v1/bookings` lists
the requests whose current stage the user may act on. The notice `booking.requested` goes to the current stage's
approvers: when the request is made, and again after each stage approval, to the next stage's, since it now waits for
them; the new `booking.stage_approved` tells the booking's people. A series waits at the stage of its earliest pending
date. A field stage on a **private** type waits for someone who may see its bookings: the people the field names can't,
without `booking.view_private`, so give them a role with it, or use a permission stage.

### Substitutes

A substitute approves for someone while they're away: a row of `/v1/approval-substitutes` names the user, the
substitute, a workspace or every one, and a first and a last day, both included, in each workspace's zone, at most a
year. The substitute acts on the stages the user may act on, on bookings they aren't involved in themselves; never with
the user's other rights, and never as anyone's substitute's substitute. The history and the notice say for whom:

```python
today = date.today()
with staged_scheduler.session(tenant_id="default", user=carol) as s:
    s.approval_substitutes.create(
        ApprovalSubstituteIn(substitute_id="dana", start=today - timedelta(days=1), end=today + timedelta(days=13))
    )

second = ask_for(8)
with staged_scheduler.session(tenant_id="default", user=dana) as s:
    s.bookings.approve(second.id)
    step = s.bookings.history(second.id).items[-1]

print(step.status, step.stage, step.user_id, step.on_behalf_of)  # requested lead dana carol
```

People manage their own rows; someone allowed `booking.approve` and `workspace.admin` in a row's workspace, or
`tenant.admin` for a row without one, manages others'. Your `authorize` hook is asked `substitute.manage` for this,
with the row (an `ApprovalSubstituteOut`) as `target` and its workspace as `workspace_id`, when a row is created and
when someone else's rows are listed or deleted; `decide()` answers as just said, so a host with its own hook must answer
it too. A row naming oneself (`substitute.self`), longer than a year
(`substitute.too_long`), or a substitute who can't view the workspace (`substitute.no_view`) is refused. Standing in
for someone through a permission stage needs your `get_user` hook (section 9): without it, substitutes act on field
stages only.


### Quotas over time

A quota's numbers change with time: what's left at the end of a year carries over, someone who joins in July gets half
a year's leave, and a holiday on a Thursday makes the Friday worth taking.

**Carry-over.** A quota with a period other than `none` may say `carry_over`: `{"max": …, "expires_after": …}`, at most
`max` (null: all of it), valid for `expires_after`, an ISO 8601 period such as `"P3M"` (null: without end). For each
subject, what's left at a period's end of its allowance and of the grants that end with it becomes one grant in the
next period, with a `carried_from` date (the first day of the period it comes from) and a note in the organization's
language. The hourly `quotas.carry_over` schedule makes sure the current period has them, so a new year gets them
within an hour of its midnight, and corrects each while it's still valid: a December booking declined in January
changes it. Usage takes carried days first, since they run out first. A carried grant can't be edited or deleted
through the grants routes (409 `grant.carried_over`); add another grant to adjust it. While carried grants exist, the
quota's `period` and `year_start_month` stay as they are (422 `value.invalid`, reason `carried`): they belong to its
periods. To change them, turn carry-over off, which makes them ordinary grants, and delete them.

`POST /v1/quotas/{id}/carry-over` with `{"period": "<a day of the period to carry>"}` carries one period at once, for
`workspace.admin`, and answers how many grants it `created`, `updated` and left `unchanged`; without `period`, it's the
one before the current period. A period that hasn't ended is refused (422 `period_not_ended`). The schedule leaves out
a period that ended before the quota was set up and resources added after it ended; `force` includes them. A resource
whose `active_until` is before the next period's first day gets nothing, nor does its user, also with `force`. The three
counts are null for a caller without `workspace.view_private` when they'd tell about private bookings (section 10).

**Pro-rating.** A quota `per: "resource"` may say `pro_rate`: the allowance times the share of the period between the
resource's `start_field` and `end_field`, two `date` fields of its type (either may be empty). `by` counts
`"full_months"` (the default, § 5 BUrlG: the calendar months wholly employed), `"months_15"` (a month counts when one
joins by the 15th or leaves from the 15th) or `"days"`. With `part_time_days` (say 5), it's also times the days a week
the resource's calendar works over that, at most 1. `round` is `"none"`, `"up_half_day"`, `"half_up_half_day"`,
`"half_or_more_up"` (the default, § 5 (2) BUrlG: half a day or more rounds up to a whole one) or `"up_day"`. Balances
then show `allowance`, pro-rated, beside `allowance_full`. A subject's own allowance row with `"pro_rate": false` is
taken as it is. Continuing the example, with Chris, who joined on 1 July last year:

```python
from open_scheduler.schemas import CarryOverIn, CarryOverRunIn, FieldDef, ProRateIn, QuotaPatch, ResourceTypePatch

last_year = date.today().year - 1
with team_scheduler.session(tenant_id="default", user=alice) as s:
    s.resource_types.update(
        person.id, ResourceTypePatch(field_defs=[FieldDef(key="joined", label="Joined", type="date")])
    )
    chris_row = s.resources.create(
        ResourceIn(resource_type_id=person.id, name="Chris", fields={"joined": f"{last_year}-07-01"})
    )
    s.nodes.create(team.id, NodeIn(resource_id=chris_row.id))
    s.quotas.update(
        annual_leave.id,
        QuotaPatch(
            carry_over=CarryOverIn(max=Decimal(5), expires_after="P3M"),  # by the end of March, § 7 BUrlG
            pro_rate=ProRateIn(start_field="joined"),  # whole months, half a day or more up: § 5 BUrlG
        ),
    )
    # The quota is newer than last year, and so is Chris: `force` carries it over anyway.
    ran = s.quotas.carry_over(annual_leave.id, CarryOverRunIn(period=date(last_year, 1, 1), force=True))
    [then] = s.quotas.balances(annual_leave.id, day=date(last_year, 12, 31), subjects=[str(chris_row.id)]).items
    [now] = s.quotas.balances(annual_leave.id, day=date(last_year + 1, 2, 1), subjects=[str(chris_row.id)]).items

print(ran.created, ran.updated, ran.unchanged)  # 2 0 0
print(then.model_dump(mode="json", include={"allowance", "allowance_full"}))  # {'allowance': 13, 'allowance_full': 25}
print(now.model_dump(mode="json", include={"allowance", "granted"}))  # {'allowance': 25, 'granted': 5}
print([(e.on.month, e.on.day) for e in now.expiring])  # [(3, 31)]
```

Chris's six months of last year give 12.5 days, rounded up to 13; Bob and Chris each carry 5 of what's left, which
expire on 31 March.

**Counting by share.** A quota in `hours` or `working_hours` made with `weight: "share"` counts each resource's time
times the booking's amount over its capacity, so half of someone's capacity for a 40-hour week uses 20 hours, and with
`per: "workspace"` two people at half time for that week use 40: a project's hour budget. `weight` is set when the
quota is made and never changes, like its unit.

**Whose balances.** A quota with `balances: "own"` shows each subject's balances only to its own user (the resource's
user, or the user of a `per: "user"` quota), to `workspace.admin` and to holders of `booking.view_private`; the default,
`"everyone"`, shows them to everyone who may view the workspace. A quota that counts a private type stays private either
way (section 10). Others get 403 `forbidden` for the balances read, and `GET /v1/quotas` still lists the quota.

**Bridge days.** `GET /v1/workspaces/{id}/bridge-days?resource=&from=&to=&max_days=2` suggests short runs of working
days to take, at most `max_days` (1 to 3): ones that join days off around a holiday or a calendar exception, not only
a weekend, and give at least twice as many days off in a row as they cost. The window is at most a year (the
workspace's current year by default, or a year from the one end given); the route needs `workspace.view` and a resource in the workspace's tree, and
doesn't look at bookings. In Bavaria in May 2027:

```python
with team_scheduler.session(tenant_id="default", user=bob) as s:
    may = s.bridges.suggest(team.id, resource_id=bob_row.id, start=date(2027, 5, 1), end=date(2027, 5, 31), max_days=1)

print([(b.take[0].isoformat(), b.off.days, b.holidays) for b in may.items])  # [('2027-05-07', 4, ['Ascension Day']), ('2027-05-28', 4, ['Corpus Christi'])]
```

**Schedules.** Periodic work like the carry-over runs through schedules: a plugin's `schedules()` hook returns
`Schedule(name, job_kind, every)`, every 5 minutes to a day, and the worker (section 12) queues each schedule's job for
the current slot, once even with several workers, and one job per tenant. A slot missed while nothing ran isn't made
up, so a schedule's job makes things as they should be now. `OPEN_SCHEDULER_SCHEDULES=off` (`schedules=False` in
`create_app`) turns them all off for a host with its own cron, which calls `POST /v1/schedules/{name}/run` for each
tenant as `tenant.admin` instead, e.g. `quotas.carry_over` once an hour.

### Handover

Things that are lent out are handed over and come back. A booking type's `handover` says whether its bookings are:
`"none"` (the default), `"staff"` (people with the permission `booking.handover` check them out and take them back) or
`"self"` (also the person the booking is for, when none of its resources is someone else's: a lab without a desk). The
handover state is apart from the approval status, which stays `confirmed`.

- **`POST /v1/bookings/{id}/check-out`** takes an optional `comment` and `at` (default now, never in the future). The
  booking must be `confirmed`, not out or back already (409 `handover.state`), and start at most a day after `at` (409
  `handover.too_early`); a type without handover answers 409 `handover.off`. It emits `booking.checked_out`.
- **`POST /v1/bookings/{id}/return`** takes the same, and `release`. A return can't be before its check-out (422
  `value.invalid`, reason `before_check_out`). Before the booking's end, `release: true` ends the booking at the
  return, rounded up to its type's grid and never shorter than one step, exempt from the type's rules and from
  approval, and gives back the quota it no longer uses. It emits `booking.returned`.
- **Reads** carry `checked_out_at`, `checked_out_by`, `returned_at`, `returned_by`, and `overdue`: out, not back, and
  past its end at the time of the read. Busy blocks and private rows carry none of them. A history row of a handover
  has `handover` (`check_out` or `return`) and keeps the booking's status; its comment shows to those who see comments
  and to holders of `booking.handover`.
- **While it's out**, the booking can't be cancelled, deleted or declined, nor have its start, resources, amounts, type
  or `booked_for` changed, nor its end moved earlier (409 `booking.checked_out`): return it first. Its end may move
  later through the usual checks, unless that change would need approval again (`params.reason: "needs_approval"`). A
  series write leaves checked-out occurrences as it leaves started ones.
- **Overdue.** The library's `bookings.overdue` schedule runs every 5 minutes and emits `booking.overdue` once per
  booking; its notice goes to the booking's people and to the holders of `booking.handover` who may view it. An
  overdue loan doesn't grow into the next booking. The timeline read also brings loans still out from before its
  window, and `GET /v1/bookings?overdue=true` lists every one, whatever its dates.

```python
from datetime import timedelta
from decimal import Decimal

with scheduler.session(tenant_id="default", user=alice) as s:
    loans = s.workspaces.create(WorkspaceIn(name="Loans"))
    pool = s.resources.create(ResourceIn(resource_type_id=device.id, name="Loaner laptops", capacity=Decimal(5)))
    s.nodes.create(loans.id, NodeIn(resource_id=pool.id))
    loan_type = s.booking_types.create(
        BookingTypeIn(workspace_id=loans.id, name="Loan", handover="staff", granularity="minute", minute_step=30)
    )
    this_hour = datetime.now(UTC).replace(minute=0, second=0, microsecond=0)
    lent = s.bookings.create(
        BookingIn(
            booking_type_id=loan_type.id,
            start=this_hour,
            end=this_hour + timedelta(hours=6),
            resources=[AllocationIn(resource_id=pool.id, amount=Decimal(1))],
        )
    )
    out = s.handover.check_out(lent.id, comment="Charger included")
    back = s.handover.return_(lent.id, release=True)  # early: the booking ends now, on the half hour

print(out.checked_out_by, out.overdue)  # alice False
print(back.returned_by, back.end < lent.end)  # alice True
```

### Files and pictures

A resource type's field of type `image` holds a picture: its value is the id of a file uploaded before. The timeline's
tooltip, the booking form's resource list and the app's resource page show it. Only resource types take `image`
fields (a booking type's answers 422 `field.type_not_allowed`), and an `image` field can't be `required`.

- **The store.** Pass `files=` to `Scheduler()` and `create_app()`: `LocalFiles(directory)`, one folder per tenant,
  or `S3Files(...)` for any S3-compatible store (AWS, MinIO, Garage, Ceph). The engine reads `OPEN_SCHEDULER_FILES`
  (`off`, the default; `local` with `OPEN_SCHEDULER_FILES_DIR`; `s3` with `OPEN_SCHEDULER_S3_BUCKET` and its
  endpoint, region, prefix and keys). Without a store, uploads and reads answer 501 `files.unsupported`, and adding an
  `image` field to a type answers 501 too.
- **`POST /v1/files`** takes the picture's bytes as the body, `Content-Type` `image/png`, `image/jpeg` or
  `image/webp`, at most `max_file_bytes` (5 MiB by default; 413 `files.too_large`), for holders of `tenant.admin`. The
  server tells the type by the bytes, never by the header or a name: an SVG, or an HTML file named `.png`, is refused
  (415 `files.content_type`, 422 `files.not_an_image`), and so is a picture over 8,192 pixels a side or 40 megapixels
  (`files.dimensions`). It answers the file's id, type, size, hash, width and height.
- **`GET /v1/files/{id}`** serves the bytes to anyone in the tenant, with `Content-Security-Policy: sandbox`,
  `nosniff` and a private cache of a day. A browser's `<img>` can't send a bearer token: `ImageCache` in
  `@open-scheduler/core` fetches each picture once with the API client and hands out a `blob:` URL, so a page's
  content security policy needs `img-src blob:`.
- **Cleanup.** A file no resource names is kept a day, for the form that uploaded it, then removed by the
  `files.cleanup` schedule, hourly; at most a number of such files a day per tenant (`files.too_many`, 429). Setting a
  resource's field to a file id that isn't there answers 422 `field.file_not_found`.

```python
import struct
import zlib
from pathlib import Path

from open_scheduler.errors import SchedulerError
from open_scheduler.files import LocalFiles


def one_pixel_png() -> bytes:
    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    header = chunk(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0))
    return b"\x89PNG\r\n\x1a\n" + header + chunk(b"IDAT", zlib.compress(b"\x00\xff\xff\xff")) + chunk(b"IEND", b"")


scheduler.files = LocalFiles(Path("pictures"))  # usually Scheduler(..., files=LocalFiles(...))

with scheduler.session(tenant_id="default", user=alice) as s:
    camera = s.resource_types.create(
        ResourceTypeIn(name="Camera", field_defs=[FieldDef(key="photo", label="Photo", type="image")])
    )
    picture = s.files.create(one_pixel_png())  # what POST /v1/files does with the request's body
    lens = s.resources.create(ResourceIn(resource_type_id=camera.id, name="Camera 1", fields={"photo": str(picture.id)}))
    try:
        s.files.create(b"<svg xmlns='http://www.w3.org/2000/svg'/>")
    except SchedulerError as error:
        refused = error.code

print(picture.content_type, picture.width, picture.height)  # image/png 1 1
print(lens.fields["photo"] == str(picture.id), refused)  # True files.not_an_image
```

**A resource's page and QR codes** are the app's (self-hosting: "Pictures and QR codes"): `/o/<organization>/r/<id>`
shows a resource's picture, fields, loan and next two weeks, and the admin's "Print QR codes" lays out a code per
resource of a workspace's tree, each holding that page's address. A host builds its own the same way: the library's
`GET /v1/workspaces?resource_id=` and `GET /v1/bookings?resource_id=` find the workspaces and the bookings of one
resource.

### Tentative bookings, categories and archived types

Staffing pencils people in before a project is sure, groups its types by client, and retires a project when it ends.
A booking type has three settings for that:

- **`tentative`** (default `false`): its bookings may be marked tentative. A booking's own `tentative` (default
  `false`) says it's only pencilled in. A tentative booking counts like any other, for capacity, conflicts and quotas;
  it only reads differently. Marking a booking tentative when its type doesn't allow it answers 422
  `booking.tentative_off`. A type switched off keeps its tentative bookings: they can still be edited, and made firm.
  Changing only `tentative` never sends a booking back for approval, and keeps its stage.
- **`category`** (optional, up to 100 characters): a free-form group, such as a client. The filter panel shows the
  types under their categories, as typed, and the rest under "Other".
- **`archived`** (default `false`): no new bookings or series of the type, and no booking moved to it (422
  `booking_type.archived`). Its bookings stay: they're read, exported, counted in their quotas and can still be edited.

Tentative shows wherever a booking does. Calendar feeds say `STATUS:TENTATIVE`, the CSV export has a `tentative`
column, and the utilization strip's cells carry `tentative`: the share of the booked load that is only pencilled in,
in the timeline read's own workspace (never another workspace's, nor a private type's). The elements draw a tentative
booking hatched the other way from a request, with the class `os-tentative`, and say "Tentative" in its tooltip and
the list. The form shows a "Tentative" switch for a type that allows it, and the filter's `hideTentative` hides them.
Archived types are left out of the form's type picker (an edit keeps its own) and of the filter panel, unless the user
ticks "Show archived types".

**A project's budget** is a quota: on the project's type alone, `per: "workspace"`, `unit: "working_hours"`,
`weight: "share"` (each booking counts by its share of the people's working hours) and `period: "none"`, with
`on_exceed: "warn"`. The app edits it as "Budget", in the type's row under "Booking types".

```python
from open_scheduler.schemas import BookingPatch, BookingTypePatch

with scheduler.session(tenant_id="default", user=alice) as s:
    projects = s.workspaces.create(WorkspaceIn(name="Projects"))
    studio = s.resources.create(ResourceIn(resource_type_id=device.id, name="Design studio", capacity=Decimal(100)))
    s.nodes.create(projects.id, NodeIn(resource_id=studio.id))
    apollo = s.booking_types.create(
        BookingTypeIn(workspace_id=projects.id, name="Apollo", category="Acme", tentative=True, granularity="day")
    )
    monday = datetime(2027, 3, 1, tzinfo=UTC)
    pencilled = s.bookings.create(
        BookingIn(
            booking_type_id=apollo.id,
            start=monday,
            end=monday + timedelta(days=2),
            resources=[AllocationIn(resource_id=studio.id, amount=Decimal(50))],
            tentative=True,
        )
    )
    s.booking_types.update(apollo.id, BookingTypePatch(archived=True))  # the project is over
    firm = s.bookings.update(pencilled.id, BookingPatch(tentative=False))  # its bookings can still be edited
    try:
        s.bookings.create(
            BookingIn(
                booking_type_id=apollo.id,
                start=monday + timedelta(days=7),
                end=monday + timedelta(days=8),
                resources=[AllocationIn(resource_id=studio.id, amount=Decimal(50))],
            )
        )
    except SchedulerError as error:
        refused = [(issue.code, *issue.path) for issue in error.issues]

print(pencilled.tentative, firm.tentative, firm.status)  # True False confirmed
print(refused)  # [('booking_type.archived', 'booking_type_id')]
```

**Kinds, prototypes and copies.** A booking type may name its `kind`, a short word your app chooses, such as `course`
(a lowercase letter, then up to 39 lowercase letters, digits, `_` or `-`; empty: none). One type of a kind in a
workspace may be its `prototype`: the pattern the kind's other types are copied from. A prototype takes no bookings: a
booking, a series, a move to it and a free-time search on it are 422 `booking_type.prototype`. A workspace has one
prototype per kind, and a type that has bookings or series can't become one. A quota may be a `prototype` too,
counting exactly one prototype type, which no other prototype quota counts: it counts nothing, shows no balances and
never carries over. `POST /v1/booking-types/{id}/copy` makes a new type with every property of the original but those
you send (`name`, and `color`, `category`, `archived`, `default_amount`, `tentative`, `field_defs`, `external_id`),
and `prototype` false; the original's quotas aren't copied. `POST /v1/quotas/{id}/copy` copies a prototype quota onto
one type of its kind (`booking_type_id`), named after that type, with the prototype's settings and the `allowance` you
send, if you send one; it counts the type's bookings at once. Copying a quota that isn't a prototype is 422
`not_a_prototype`, onto a type of another kind `other_kind`. A role can let someone manage one kind's types without
the rest of the workspace (section 9).

### Retired resources

A resource's `active_until` (a date, optional) retires it after that day. The workspace's timeline read, which the
timeline, the calendar and the list all use, leaves it out once the window starts after that day in the workspace's
zone, unless a booking of the window uses it or the read sets `include_inactive`
(`GET /v1/workspaces/{id}/timeline?…&include_inactive=true`). What sat under it in the tree moves up to its parent.
`GET /v1/resources` lists every resource with its `active_until`, so an admin finds a retired one to bring it back by
clearing the date. Retiring changes nothing else: its bookings stay, and a booking may still be made on it.

### Anonymizing a resource

When someone leaves and must not be named any more, `POST /v1/resources/{id}/anonymize` (`s.resources.anonymize(id)`)
keeps the resource and its bookings, so quotas, usage and history still add up, and clears what identifies it: its
name becomes "Former member 123456" (a number from its id, in the tenant's language), and its fields, `user_id`,
`description`, `metadata` and `external_id` are emptied. What its balances count by stays, so they don't change: the
date fields a pro-rating quota reads (`start_field`, `end_field`), and its calendar, which takes the new name when no
other resource, type or calendar uses it. Its `resource.updated` event names what changed without the values before;
earlier events keep what they hold. It needs `resource.write`, asked as a targeted write with `op: "anonymize"` and
every cleared key in `changes`, and running it again changes nothing. A picture an `image` field named loses its last
reference and goes at the next hourly clean-up of files.

## 7. Series

A series is a booking that repeats: a booking's fields plus a `rule`, a subset of an RFC 5545 `RRULE`.
`FREQ` is `DAILY`, `WEEKLY`, `MONTHLY` or `YEARLY`, with `INTERVAL`, `BYDAY`, `BYMONTHDAY`, `BYMONTH`, `BYSETPOS` and
`WKST`, and the rule must end with `COUNT` or `UNTIL`: at most 500 occurrences, within 3 years. The first
occurrence's start and end set the pattern's local times, in the series' `time_zone` (the workspace's unless it says
otherwise), so a session at 10:00 stays at 10:00 when the clocks change. Each occurrence is an ordinary booking, checked
and authorized like one, which carries the series' id and its `recurrence_id`, its start in the pattern. When one is
refused, nothing is saved, unless the series says `on_conflict: "skip"`: then the rest are booked, and the refused
ones are listed. Continuing the example, with a weekly training on the microscope, in 2030 so that it's still ahead
whenever you run this:

```python
from open_scheduler.errors import SeriesRejected
from open_scheduler.schemas import SeriesIn, SeriesPatch


def day_of(moment: datetime) -> str:
    return moment.astimezone(BERLIN).date().isoformat()


training = SeriesIn(
    booking_type_id=instrument_time.id,
    start=datetime(2030, 1, 8, 10, tzinfo=BERLIN),  # Tuesday 10:00 to 12:00, the first of ten weeks
    end=datetime(2030, 1, 8, 12, tzinfo=BERLIN),
    resources=[AllocationIn(resource_id=microscope.id)],
    description="Microscopy training",
    rule="FREQ=WEEKLY;COUNT=10",
)

with scheduler.session(tenant_id="default", user=alice) as s:
    s.bookings.create(  # someone has the microscope in the fourth week
        BookingIn(
            booking_type_id=instrument_time.id,
            start=datetime(2030, 1, 29, 11, tzinfo=BERLIN),
            end=datetime(2030, 1, 29, 13, tzinfo=BERLIN),
            resources=[AllocationIn(resource_id=microscope.id)],
        )
    )
    try:
        s.series.create(training)
    except SeriesRejected as error:  # 409 series.rejected over HTTP, and nothing is saved
        refused = [(day_of(o.start), o.problem.code) for o in error.occurrences]
    series = s.series.create(training.model_copy(update={"on_conflict": "skip"}))

print(refused)  # [('2030-01-29', 'booking.conflict')]
print(len(series.bookings), [day_of(t) for t in series.excluded])  # 9 ['2030-01-29']

with scheduler.session(tenant_id="default", user=alice) as s:
    changed = s.series.update(series.id, SeriesPatch(description="Microscopy training, level 2"))

print(changed.version, len(changed.bookings), changed.bookings[0].description)  # 2 9 Microscopy training, level 2
```

Each refused occurrence comes with the problem a single booking at its times would have got: here
`booking.conflict`, with its `conflicts`. A skipped one joins the series' `excluded`.

A change to a series reaches only the occurrences that haven't started; the others stay as they are. A template change
(`resources`, `fields`, `description`, `metadata`) sets what it changes on each requested or confirmed occurrence, as
an update of that booking would, over what the occurrence had of its own; their times, their type and their other
properties stay. A schedule change (`rule`, `start`, `end` or `time_zone`) ends the series before its next occurrence
and starts a new series there, which the answer returns; the dates taken out of the old series stay out of the new
one. One occurrence can still be moved, changed, approved or cancelled on its own,
as a booking: it stays in the series, and when it's cancelled or deleted, the series excludes it. `s.series.approve`,
`decline` and `cancel` act on every occurrence that hasn't started, and `s.series.delete` deletes those and the series,
keeping the ones that have started as plain bookings.

Over HTTP it's `POST /v1/series`, `GET /v1/series?workspace_id=`, `GET`, `PATCH` and `DELETE /v1/series/{id}`, and
`POST /v1/series/{id}/approve`, `/decline` and `/cancel`; `GET /v1/bookings?workspace_id=…&series_id=…` lists the
occurrences. A rejected series is 409 `series.rejected`, whose `occurrences` list each refused one with its problem. A
series has a `version` and an `ETag`, as a booking has. Writing one takes the booking permissions for each occurrence it
touches: `booking.create` for a new one, `booking.update`, `booking.delete`, `booking.approve` or `booking.cancel` for
the others. On the timeline, an occurrence shows ↻ before its name.

## 8. Put `<os-timeline>` on a page

`<os-timeline>` shows one workspace: its tree of resources as rows, its bookings as bars, and the bookings that other
workspaces have on the same resources as grey busy blocks, without their details. People can drag, resize and draw
bookings, and open them in a form (section 16). The element waits for the server before it accepts a change; if the server refuses, the bar goes back and
the reason is shown.

Each row is shaded where its resource doesn't work, and hatched where a blocked period closes it; hovering shows the
holiday's, exception's or blocked period's name. A line marks the current time. A drag snaps to the grid of the
booking's type, and bookings of `day` types show and edit whole days.

The npm package `@open-scheduler/elements` holds a standalone bundle, `dist/standalone/os-elements.js`, with Bryntum
Scheduler Community inside (in a checkout, `just build` writes it to `js/elements/dist/standalone/`). Serve that file
from your app and load it with a script tag:

```html
<script type="module" src="/static/os-elements.js"></script>

<os-timeline api-base="/scheduler" workspace="WORKSPACE-ID" locale="de" view="week" date="2026-12-14"></os-timeline>
```

An app with its own bundler imports the npm package instead: `import '@open-scheduler/elements';`
defines the element. Bryntum's Community packages (`@bryntum/core-community`, `@bryntum/grid-community` and
`@bryntum/scheduler-community`, 8.0.2 or a later 8.0 patch, all at one version) are peer dependencies, so the app keeps
a single copy of Bryntum.

The bundle and the package hold five elements:

| Element | Shows | Section |
|---|---|---|
| `<os-timeline>` | a workspace's resources as rows and its bookings as bars | this one |
| `<os-booking-form>` | one booking, new or existing, or a series | 16 |
| `<os-calendar>` | a workspace's bookings by day, week, month or year, or as an agenda, for the resources picked | 16 |
| `<os-list>` | a workspace's bookings as a list, or its requests to approve | 16 |
| `<os-balances>` | a person's or a resource's quota balances, and bridge days | 16 |

`<os-calendar>` needs Bryntum Calendar Community too: `@bryntum/calendar-community`, at the others' version, an
optional peer dependency. An app with a bundler imports `@open-scheduler/elements/calendar`, which defines the
calendar and the other three; `@open-scheduler/elements` alone defines the other three and never loads Bryntum
Calendar. The standalone bundle holds all four, with one copy of Bryntum.

| Attribute | Meaning | Default |
|---|---|---|
| `api-base` | where you mounted the API (required) | |
| `workspace` | the workspace's id (required) | |
| `locale` | a BCP 47 tag such as `en`, `en-GB`, `de` or `de-AT`: German texts for German tags, English for the rest, and dates, numbers and the first day of the week as the tag has them (section 16) | `en` |
| `theme` | `light`, `dark`, or `auto`, which follows the system's setting (section 16) | `light` |
| `view` | `day`, `week`, `month` or `year` (section 16) | the workspace's `views.range`, else `month` |
| `date` | a day of the period to show first, `YYYY-MM-DD` | today, in the zone shown |
| `time-zone` | the zone to show times in: an IANA name such as `America/New_York`, or `local` for the browser's | the workspace's |
| `credentials` | `same-origin`, or `include` for an API on another origin that needs cookies | `same-origin` |
| `live` | follow the workspace's changes as they happen (section 11); `false` or `off` turns it off | on |
| `controls` | the toolbar's navigation, grouping and filter (section 16); `false` or `off` hides them, for a page with its own | on |
| `utilization` | a strip at the bottom of each row with the share of its capacity that's booked (section 16); present turns it on, unless it's `false` or `off`; `left` writes the units left ("3 of 5"); `none` keeps it off and leaves the toolbar's "Utilization" out, for a page where capacity means nothing, such as a leave calendar | the workspace's `views.utilization`, else off |
| `resources` | the ids of the resources whose rows show, comma-separated, under the groups that hold them; the reader's own filter works among them. An empty value names none and shows them all: a page with no resource to show leaves the element out | all of the workspace's |
| `resources-if-booked` | the ids of resources, comma-separated, whose rows show only while something is booked in them, such as those your page no longer offers. What counts are the days shown: the whole day, week, month or year in view, and what is on screen beside it | none |
| `open-resources` | a resource's name in the first column can be pressed, which tells the page (`os-open-resource`); present turns it on, unless it's `false` or `off` | off |
| `confirm-moves` | a dragged booking, or one whose edge was pulled, moves only after a question over the element: whose it is, of what, its times before and after, and who will be told; Enter is a yes, Escape puts the bar back. Once somebody else changes or deletes the booking, the question goes and a message says why. Present turns it on, unless it's `false` or `off` | off |
| `deletable` | the booking menu's Delete, for those who may; it asks first and names the booking. `false` or `off` leaves it out, e.g. where bookings are to be cancelled, which keeps them in the history; the booking form has a Delete of its own | on |

"Who will be told" are the people the built-in `notices` plugin tells of such a change, but the reader: the element
names them only while the server has that plugin on.

The element calls the API with the browser's cookies, so your hooks see the user's own session. It never puts tokens
in URLs or in `localStorage`. It's 600 px high unless your CSS says otherwise, e.g. `os-timeline { height: 80vh; }`.
The shading takes its colours from `--os-non-working-color`, `--os-holiday-color`, `--os-blocked-color` and
`--os-now-color`.

Bryntum lays out its time axis in the browser's own zone. When the zone shown is another one, on the days the
browser's clocks change one hour of the zone shown is missing or shown twice.

A screen of your own that shows or takes times in a workspace's zone does the same arithmetic as the elements, from
`@open-scheduler/core`: `naiveMs(utc, zone)` gives the wall clock of an instant (milliseconds) in `zone`, as naive
milliseconds whose UTC fields read that clock, and `instantOf(naive, zone)` goes back (a repeated time takes the first
instant, a time in a gap moves forward by the gap, as the server does). Read and set the naive value's UTC fields,
never a `Date`'s local fields, which follow the browser's zone.

It dispatches DOM events that bubble out of its shadow root:

| Event | `detail` |
|---|---|
| `os-booking-saved` | `{ booking, warnings, created }`: the server saved it; `warnings` holds e.g. `booking.over_capacity` |
| `os-booking-deleted` | `{ id }` |
| `os-booking-rejected` | `{ problem, message }`: the server (or the element) refused a change, and the bar went back. A page that says it itself calls `event.preventDefault()`: the element then shows no message of its own |
| `os-error` | `{ problem, message }`: something else failed, such as loading the timeline, or the stream of changes stopped for good (section 11). `event.preventDefault()` as for `os-booking-rejected` |
| `os-loaded` | `{}`: the element has read what it shows: at first, each time it reads again, and when the user is back at days it has after others couldn't be read. A page that says an `os-error` itself takes it back then. While the timeline's utilization can't be read, it comes only once that can be, or its strip is off. `<os-list>`, `<os-calendar>` and `<os-balances>` send it too |
| `os-view-change` | `{ view, date, start, end, visibleStart, visibleEnd, groupBy, utilization }`: the user (or the page) moved or scrolled the view, grouped the rows another way, or turned the utilization strip on or off; `utilization` is `off`, `percent` or `left` (section 16) |
| `os-filter-change` | `{ filter }`: the user changed the filter, or another workspace dropped parts it doesn't have (section 16) |
| `os-new-booking` | `{ resources, start, end }` (`Date`s; the same twice for a double click): the user drew a new booking and the form is about to open. A page with a form of its own calls `event.preventDefault()`: the element then opens nothing and takes the drawn bar off. `<os-calendar>` sends it too |
| `os-open-booking` | `{ booking, allowed }`: the user opened a booking (a double click, a tap, Enter, or "Edit" in its menu) and the form is about to open; `allowed` is what they may do with it, such as `update`. A page with a form of its own calls `event.preventDefault()`: the element then opens nothing. `<os-list>` and `<os-calendar>` send it too |
| `os-move-booking` | `{ booking, start, end, fromResourceId, toResourceId }`: the user dragged a booking or pulled its edge, and the element is about to save it, or to ask first (`confirm-moves`). `booking` is as it was, `start` and `end` (`Date`s) are the times that would be saved; the two ids are there only for a drop on another row. A page that doesn't want the booking there calls `event.preventDefault()` in the handler itself, not after an `await`: nothing is asked or saved, and the booking goes back. The element says nothing then: your page says why. `<os-calendar>` sends it too, without the ids |
| `os-booking-click` | `{ booking, allowed }`: one click of a mouse on a booking, which opens nothing by itself. A page that opens bookings with one click opens its own form, or the element's with `openBooking(id)`, which sends no `os-open-booking`. `<os-calendar>` sends it and has `openBooking(id)` too |
| `os-open-resource` | `{ resource }`, its id: with `open-resources`, the user pressed a resource's name (a click, a tap, or Enter on it). The element opens nothing itself: your page shows what the resource is. A group's name isn't one |
| `os-live-change` | `{}`: a change arrived on the element's stream (the user's own come back on it too), or the element caught up after the stream was down. For what your page shows beside it, so that it needs no stream of its own; several may follow each other quickly. `<os-list>` and `<os-calendar>` send it too |

```js
document.querySelector('os-timeline').addEventListener('os-booking-saved', (event) => {
  console.log(event.detail.created ? 'created' : 'changed', event.detail.booking.id);
});
```

## 9. Permissions

Your `authorize` hook decides every operation, as in section 1. Open Scheduler also comes with a ready-made model that
most hosts can use as it is, or with rules of their own on top:

- A **role** is a named set of permissions. A tenant starts from six **presets**, `viewer`, `member`, `planner`,
  `approver`, `admin` and `owner`, and can change them or add its own, such as "HR".
- A **role assignment** gives a role to a user, to a group or to everyone, in one workspace or tenant-wide. Groups
  come from your app: the `groups` of the `User` your hook returns.
- Before it asks your hook, the library puts the user's permissions where the operation happens into
  `check.permissions`, and what the user is to the booking into `check.booking`. `decide(check)` answers from those
  two alone, and refuses anything it doesn't know.

| Permission | Allows | Presets that have it |
|---|---|---|
| `tenant.admin` | workspaces, resource types, resources, calendars, roles and tenant-wide assignments; it counts only tenant-wide | `owner` |
| `workspace.view` | the workspace, its tree, types, bookings and timeline; everything below needs it too | all six |
| `workspace.admin` | changing the workspace, its tree, types, rules, blocked periods, quotas and its assignments | `admin`, `owner` |
| `booking.book_own` | creating, changing, cancelling and deleting your own bookings | all but `viewer` |
| `booking.book_any` | the same for any booking | `planner`, `admin`, `owner` |
| `booking.approve` | approving and declining requests you aren't involved in, and booking `confirmed` where the type needs approval | `approver`, `admin`, `owner` |
| `booking.self_approve` | the same for bookings you're involved in | `admin`, `owner` |
| `booking.view_private` | private bookings and private fields in full (section 10) | `owner` |
| `booking.override_rules` | saving through a broken rule, with `override_rules` | `admin`, `owner` |

Plugins add permissions of their own, in the presets they name (section 13).

**Whose booking is it?** Every booking has `booked_for`, the user it's for. When a write doesn't say, it's the user of
the booking's only resource that is a user, or else its creator: Alice entering a vacation on Bob's row books it for
Bob. On the row of a person without an account (no `user_id`, and the resource type says `people`), it's for nobody
(`null`): that person isn't Alice. A booking is someone's *own* when it's for them and none of its resources is another
user or a person without an account; they're *involved* when they created it, it's for them, or one of its resources is
them. Approving needs the user not to be involved, unless their role has `booking.self_approve`.
So link people's rows to their users (`user_id` on the resource) before giving them `member`: a row that isn't linked
counts as nobody, and, if its type doesn't say `people`, a member's booking on it is their own. Bookings made before you
link a row keep whom they're for (from M2, their creator); an admin re-points one by sending `booked_for` in a `PATCH`.
A booking moved from one person's row to another's becomes the other's; moved to a row that
is nobody's user, it's for nobody (`null`), until it moves to a user's row.

**The first owner.** Under `decide()`, a tenant without assignments allows nobody anything. The command line lets the
first owner in, without asking your hook: it creates the presets the tenant lacks, with the permissions of the plugins
it loads (section 13), and makes the user `owner`, tenant-wide.

```bash
open-scheduler roles bootstrap --url sqlite:///scheduler.db --tenant default --user alice
```

`--url` falls back to the `OPEN_SCHEDULER_DATABASE_URL` environment variable. Running it again changes nothing, and it's
also the way back in when no owner is left. Nobody can give a role a permission they don't hold, so an owner who takes
one off the `owner` role can't put it back: the command says what the role lacks, and `--reset-owner-role` gives it
every permission again, the plugins' included. Once there is one, the tenant keeps one: deleting the last tenant-wide
assignment of a role with `tenant.admin`, or taking `tenant.admin` from the last such role, is 409
`role_assignment.last_admin`. If your hooks have a `UserDirectory` (section 20), an assignment counts only while it
makes anyone an admin: one for a group without members doesn't, nor one for a user your `get_user` no longer knows.

Continuing the example, with `Scheduler.bootstrap_owner`, which does what the command does, and a rule of your own on
top of the model:

```python
from open_scheduler.permissions import decide
from open_scheduler.schemas import Principal, RoleAssignmentIn

KNOWN_USERS = {"alice", "bob", "dana"}


class ModelHooks(MyHooks):
    def authorize(self, check: AuthCheck) -> bool:
        # A rule of your own first: bookings are only for users your app knows.
        if isinstance(check.target, BookingDraft) and check.target.booked_for not in {None, *KNOWN_USERS}:
            return False
        return decide(check)  # the user's permissions come with the check, from their role assignments


first = Scheduler("sqlite:///scheduler.db").bootstrap_owner("default", "alice")
print(first.presets_created, first.assigned)  # ('viewer', 'member', 'planner', 'approver', 'admin', 'owner') True

model = Scheduler("sqlite:///scheduler.db", ModelHooks())
bob = User(id="bob", display_name="Bob", groups=("staff",))  # your app says which groups a user is in
dana = User(id="dana", display_name="Dana")

with model.session(tenant_id="default", user=alice) as s:  # Alice is owner now
    roles = {role.preset: role.id for role in s.roles.presets()}  # the presets: all six exist already
    s.resources.update(bob_row.id, ResourcePatch(user_id="bob"))  # Bob's row is Bob
    s.role_assignments.create(
        RoleAssignmentIn(role_id=roles["member"], principal=Principal(kind="group", id="staff"), workspace_id=team.id)
    )
    s.role_assignments.create(
        RoleAssignmentIn(role_id=roles["viewer"], principal=Principal(kind="user", id="dana"), workspace_id=team.id)
    )
```

Bob is a member of Team through his group, so he may book for himself there, and Dana may only look. The timeline
says what the user may do: `actions` in the workspace (`book`, `admin`), and `allowed` for each booking (`update`,
`delete`, `cancel`, `approve`). Both come from your hook, so they follow your own rules too:

```python
with model.session(tenant_id="default", user=bob) as s:
    days_off = s.bookings.create(
        BookingIn(
            booking_type_id=vacation.id,
            start=datetime(2027, 2, 1, tzinfo=BERLIN),  # Monday and Tuesday
            end=datetime(2027, 2, 3, tzinfo=BERLIN),
            resources=[AllocationIn(resource_id=bob_row.id)],
        )
    )
    view = s.timeline(team.id, start=datetime(2027, 2, 1, tzinfo=BERLIN), end=datetime(2027, 2, 8, tzinfo=BERLIN))

print(days_off.status, days_off.booked_for)  # requested bob
print(view.actions, view.allowed[days_off.id])  # ['book'] ['update', 'delete', 'cancel']

with model.session(tenant_id="default", user=dana) as s:
    print([workspace.name for workspace in s.workspaces.list().items])  # ['Team']
    try:
        s.bookings.cancel(days_off.id)
    except Forbidden as error:
        print(error.code)  # forbidden

with model.session(tenant_id="default", user=alice) as s:
    late = s.bookings.create(
        BookingIn(
            booking_type_id=instrument_time.id,
            start=datetime(2026, 12, 16, 13, tzinfo=BERLIN),  # Wednesday 13:00 to 19:00
            end=datetime(2026, 12, 16, 19, tzinfo=BERLIN),
            resources=[AllocationIn(resource_id=microscope.id)],
            override_rules=True,  # save it although it breaks the type's rules
        )
    )
    try:
        s.bookings.create(
            BookingIn(
                booking_type_id=instrument_time.id,
                start=datetime(2026, 12, 17, 9, tzinfo=BERLIN),
                end=datetime(2026, 12, 17, 10, tzinfo=BERLIN),
                resources=[AllocationIn(resource_id=microscope.id)],
                booked_for="mallory",  # someone your app doesn't know: your rule refuses it
            )
        )
    except Forbidden as error:
        print(error.code)  # forbidden

print([warning.code for warning in late.warnings])  # ['booking.too_long', 'booking.outside_working_time']
print({warning.overridden for warning in late.warnings})  # {True}
```

**`override_rules`** asks your hook `booking.override` with the booking as it would be saved. Then the broken rules
that can be overridden don't refuse the booking: they come back as warnings marked `overridden`. Those are the type's
rules (duration, notice, advance booking, working time and overlap) and blocked periods. The grid, quotas and the
capacity check never give way, since other bookings rely on them. A plugin decides for its own findings
(`Finding.overridable`).

`<os-timeline>` follows `actions` and `allowed`: a bar the user may not change is read-only, the menu offers only what
the user may do, and drawing a new booking is off without `book`. The server still checks every change, and a change
it refuses snaps back with its message.

**The actions your hook is asked**, and what `decide()` needs for each. Every one needs `workspace.view` as well, except
those tenant-wide:

| Action | Asked | `decide()` allows it with |
|---|---|---|
| `tenant.admin` | for tenant-wide records: workspaces | `tenant.admin`, tenant-wide |
| `resource.write`, `resource_type.write`, `calendar.write` | to create, change or delete one, with a `Write`: the `op`, the record as stored (as the user may see it), the `body` and the keys that change (`changes`) | `tenant.admin`, tenant-wide |
| `file.write` | to upload a picture: asked twice, first with no record before a byte is read, then with an `Upload` (its content type, size and dimensions) once the bytes are checked | `tenant.admin`, tenant-wide |
| `node.write` | to change the workspace's tree, with a `Write` | `workspace.admin` |
| `booking_type.write` | to create, copy, change or delete a booking type, with a `Write` | `workspace.admin`, or `booking_type.manage:<kind>` for what a kind's manager may do (below) |
| `quota.write` | for a quota, its grants and allowance rows, recomputing it and carrying it over, with a `Write` that holds the types the quota counts | the same |
| `principals.search` | to search your directory for users and groups (`GET /v1/principals`) | `tenant.admin` tenant-wide, or `workspace.admin` in the workspace asked about |
| `workspace.view`, `workspace.admin` | to see the workspace and what's in it, and to change it | the permission of the same name |
| `workspace.book` | for the timeline's `actions`: may the user book here at all? | `booking.book_own` or `booking.book_any` |
| `workspace.book_others` | for the `actions` (section 16): may the UI offer booking for someone else? | `booking.book_any` |
| `workspace.approve` | for the `actions`: may the UI offer "Confirm now" and approving? | `booking.approve` or `booking.self_approve` |
| `workspace.override` | for the `actions`: may the UI offer "Save anyway"? | `booking.override_rules` |
| `booking.create`, `booking.update`, `booking.delete`, `booking.cancel` | for each write, with the booking (an update twice: as stored and as it would be saved) | `booking.book_any`, or `booking.book_own` and the booking is their own |
| `booking.approve` | to approve or decline, and to book `confirmed` where the type needs approval | `booking.approve` if they aren't involved, `booking.self_approve` if they are |
| `booking.override` | when a write sets `override_rules` | `booking.override_rules` |
| `role.write` | to create, change or delete a role, with the role as stored and as it would be saved | `tenant.admin` and every permission of the role |
| `role.assign` | to create or delete an assignment | `workspace.admin` in its workspace (`tenant.admin` for a tenant-wide one), and every permission of the role |
| `substitute.manage` | to create an approval substitute row, and to list or delete another user's (section 6), with the row as `target` | the row is the user's own, or `workspace.admin` and `booking.approve` in its workspace (`tenant.admin` for a row without one) |
| `<plugin>.<action>` | by a plugin, about what it names (section 13) | the plugin's own rule |

If your hook refuses actions it doesn't know, allow these, or admins lose resources, types, calendars, pictures, trees,
booking types and quotas: before M10 those writes asked `tenant.admin` and `workspace.admin`. A hook that calls
`decide()` needs nothing new. A plugin can widen these seven writes, `principals.search` and `resource.view_private`
for its own users (section 13).

**Managers of a kind.** A role may hold `booking_type.manage:<kind>`, for one `kind` of booking types (section 6); no
preset has one. In the workspace, its holder may change a type of the kind (its name, color, category, `archived`,
`default_amount`, `tentative` and `field_defs`, nothing else), copy the kind's prototype, set the `allowance` of a
quota that counts only types of the kind, and copy the kind's prototype quota onto one of them. Not the prototype
itself, not creating a type from nothing or deleting one, not grants, allowance rows, recomputing or carrying over.
`workspace.admin` holds every kind-scoped permission: it allows all they allow, and counts as holding them when a role
is written or given, so a workspace admin can give a role with `booking_type.manage:course`, and a holder of
`booking_type.manage:trip` alone can't.

`check.booking` holds `own` and `involved` on every `booking.*` action. If your hook refuses actions it doesn't know,
allow the new ones as later milestones add them, or users lose access: with M3's part B, every read of a booking asks
`booking.view`. The `workspace.*` actions that M5 added only tell the UI what to offer, so a hook that refuses them
hides those parts of the UI, and nothing more. Over HTTP, roles are at `/v1/roles` (`POST /v1/roles/presets` creates the missing presets, and
catches up the others with what plugins added, section 13) and assignments at `/v1/role-assignments`.

## 10. Privacy

Some bookings are nobody else's business: sick leave is health data under the GDPR. A booking type with
`privacy: "private"` shows its bookings only to the users involved in them (section 9) and to those allowed
`booking.view_private`. Everyone else who may view the workspace sees a block that says the type's `private_label`,
such as "Absent", or the UI's word for "Private" when it's empty. Types whose very names are sensitive should share a
label, since different labels tell the blocks apart.

A single field can be private too: `private: true` on its definition, on a booking type or a resource type. A
booking's private fields show to users allowed `booking.view_private` on it: in the ready-made model, those involved
and roles with that permission. A resource's private fields show to users allowed `resource.view_private`: tenant
admins and the user the resource is. Everyone else gets the record without them, as if they weren't set; `field_defs`
still list them, marked `private`. Continuing the example:

```python
from open_scheduler.engine.fields import FieldDef, FieldType

with model.session(tenant_id="default", user=alice) as s:
    sick_leave = s.booking_types.create(
        BookingTypeIn(
            workspace_id=team.id,
            name="Sick leave",
            granularity="day",
            privacy="private",  # only those involved, and `booking.view_private`, see its bookings
            private_label="Absent",  # what everyone else sees
            field_defs=[FieldDef(key="note", label="Note", type=FieldType.TEXT)],
        )
    )
    sick_day = s.bookings.create(
        BookingIn(
            booking_type_id=sick_leave.id,
            start=datetime(2027, 2, 4, tzinfo=BERLIN),  # Thursday
            end=datetime(2027, 2, 5, tzinfo=BERLIN),
            resources=[AllocationIn(resource_id=bob_row.id)],  # Bob's row, so it's for Bob
            fields={"note": "Doctor's note on file"},
        )
    )

with model.session(tenant_id="default", user=dana) as s:  # Dana may view Team, but she isn't involved
    week = s.timeline(team.id, start=datetime(2027, 2, 1, tzinfo=BERLIN), end=datetime(2027, 2, 8, tzinfo=BERLIN))
    [block] = week.private_bookings
    print(block.label, block.start == sick_day.start)  # Absent True
    print(sorted(block.model_dump()))  # ['end', 'id', 'label', 'resources', 'start']
    print(sick_day.id in {booking.id for booking in week.bookings})  # False
    try:
        s.bookings.get(sick_day.id)
    except Forbidden as error:  # 403 over HTTP
        print(error.code)  # forbidden

with model.session(tenant_id="default", user=bob) as s:  # his own sick day
    print(s.bookings.get(sick_day.id).fields)  # {'note': "Doctor's note on file"}
```

**Every read follows.** A booking the user may not view is left out of lists (`GET /v1/bookings`,
`GET /v1/series`) and is 403 on its own, its history included. On the timeline it's a block in `private_bookings`
with exactly `id`, `resources`, `start`, `end` and `label`; the block's `id` comes from the booking's, so it stays
the same across changes without telling when the booking was made. Where an answer names other bookings, in
conflicts, the `overlap` rule's findings and a series' skipped or rejected occurrences, it lists those the user may
view and counts the others: `private` in this workspace, `other_workspaces` elsewhere. A history's comments show to
the users involved and to those who may approve the booking. Other workspaces' bookings that block this tree's rows
come in `others`, with `other_booking_types` and `other_workspaces` to name them, when the user may view them, and
as load in `busy` when not.

**Writing what you can't see.** An update replaces `fields` as a whole. For a user who may not see the booking's
private fields, those keep their stored values, and sending one is 422 `field.private`. Every write asks
`booking.view` on the booking as stored and as it would be saved, so nobody changes a booking they can't see, or
makes one they couldn't see afterwards. Nor can a write show its writer private fields they can't see as stored:
booking it for themselves, or putting their own row on it, would make them involved, so it's 403 (in a dry run too)
for a planner or an admin, who may book for anyone. Answers to writes are redacted like reads.

**Quotas** that count a private type tell about private bookings through their numbers. So each subject's balance,
grants, allowances, dry-run usage and quota findings show only to the subject and to users allowed
`quota.view_private`. A refused booking still tells a planner that the subject has no room left, without the
numbers. When a plugin has a private type join or leave a quota as of a day (`counted_days`), that holds for the periods
with such days. With carry-over it holds for every later period too, since what is left goes on from each to the next;
without it, the later ones show, with two exceptions: once carry-over is turned off, they stay hidden for as long as a
carried grant is valid, and a grant you enter for one subject that lasts from such a period into later ones hides
theirs.

**Publishing** asks for more. Making a private type public, making a private field public, or removing a private
field (whose stored values would show if a public field took its key) asks `workspace.view_private` as well as
`workspace.admin`: an admin who can't see private data can't publish it. So does making a quota count no private
type, by changing its types or deleting the last private type it counts, since every subject's numbers would show, and
turning its carry-over off after a private type has left it.
Linking a row to a user (`user_id`) makes that user involved in the private bookings on it, so it asks
`workspace.view_private` tenant-wide, with the resource as it would be linked, as well as `tenant.admin`. A resource
type's fields need `tenant.admin`, whose holders see resources' private fields anyway.

The actions your hook is asked for privacy, and what `decide()` needs for each:

| Action | Asked | `decide()` allows it with |
|---|---|---|
| `booking.view` | for every read of a booking, and before every write to one | `workspace.view`, and the type is public, or they're involved, or `booking.view_private` |
| `booking.view_private` | for a booking's private fields | `workspace.view`, and they're involved or `booking.view_private` |
| `resource.view_private` | for a resource's private fields | `tenant.admin`, tenant-wide, or the resource is the user |
| `quota.view_private` | for one subject's numbers, in a quota that counts a private type | the subject is the user, or `workspace.view` and `booking.view_private` |
| `workspace.view_private` | to make private data public: a type or a field, a quota's types, a row's user (tenant-wide) | `workspace.view` and `booking.view_private` |

No preset short of `owner` has `booking.view_private`; give it with a role of your own, such as "HR". That includes
approving: the `approver` preset alone neither sees a private type's requests nor approves them.
Plugins receive everything, since they run inside your app.

`<os-timeline>` and `<os-calendar>` draw a private block as a read-only grey bar with its label, and another
workspace's booking as a read-only, faded bar whose tooltip names its workspace. Neither opens the editor or the menu.
Their colours come from `--os-private-color`, `--os-private-border-color`, `--os-private-text-color`,
`--os-other-opacity` (the faded bar's fill; its text doesn't fade, and reads at 4.5:1 or more in light and dark),
`--os-other-tint` (how much of its type's color that fill carries: `14%`; up to `22%` its text keeps 4.5:1) and
`--os-other-text-color`.

## 11. Events and live updates

Every change appends an event to the tenant's log, in the transaction that makes it: bookings and series created,
changed, approved, declined, cancelled or deleted; workspaces, their trees and types, resources, calendars, quotas,
roles and the rest created, changed or deleted. An event holds a `seq` that counts up by one in each tenant, who did
it, the record as the API showed it after the change (before it, for a deletion), and for a change, each changed
property's previous value. A write that fails appends nothing, and neither do a dry run and an update that changes
nothing. When a plugin wrote on the user's behalf (`session.as_plugin()`, section 13), the event keeps the user as
its actor and names the plugin in `via`; otherwise `via` is null.

**Reading the log.** `GET /v1/events?after=<seq>`, for `tenant.admin`, returns the events after a seq, in order, each
as the reader may see it (section 10). Keep the answer's `last_seq` and send it as the next `after`; you've caught up
when it comes back unchanged. Without `after` there are no events, only the log's `last_seq`: where a new reader
starts. Continuing the example:

```python
from datetime import timedelta

from open_scheduler.errors import EventsExpired

with model.session(tenant_id="default", user=alice) as s:  # the log is for `tenant.admin`
    cursor = s.events.list().last_seq  # a new reader starts at the end
    s.bookings.approve(days_off.id, "Enjoy!")
    page = s.events.list(after=cursor)
    [approved] = page.items
    print(approved.type, approved.actor, approved.comment)  # booking.approved alice Enjoy!
    print(approved.changes["status"], approved.data["status"])  # requested confirmed
    cursor = page.last_seq
    print(s.events.list(after=cursor).items)  # []
```

**Keeping events.** Events stay until something prunes them. `Scheduler.prune_events()` deletes those older than its
`event_retention` (30 days unless you pass another, at least an hour) in every tenant; `open-scheduler events prune
--retention 30d` runs it once on the database in `--url` or `OPEN_SCHEDULER_DATABASE_URL`, and the worker (section 12)
runs it daily. A reader whose position was pruned gets 410 `events.expired` and starts again from now; one that had caught up goes
on. Webhook deliveries (section 12) read their event when they're tried, so keep events longer than the retries take:
about three days, more if receivers answer with a long `Retry-After`. A delivery whose event was pruned fails without
an attempt. A scheduler whose clock runs a month ahead stands in for the month here; it prunes two tenants, `default` and
section 5's `imaging`:

```python
month_later = Scheduler(
    "sqlite:///scheduler.db",
    ModelHooks(),
    clock=lambda: datetime.now(UTC) + timedelta(days=31),
    event_retention=timedelta(days=30),
)
print(month_later.prune_events().tenants)  # 2

with month_later.session(tenant_id="default", user=alice) as s:
    print(s.events.list(after=cursor).items, s.events.list().last_seq == cursor)  # [] True
    try:
        s.events.list(after=cursor - 1)  # a reader that hadn't seen the last event
    except EventsExpired as error:  # 410 over HTTP
        print(error.code)  # events.expired
```

**Live updates.** `GET /v1/workspaces/{workspace_id}/stream`, for anyone who may view the workspace, keeps an open
timeline current. It's a stream of Server-Sent Events: each message holds the ops one event brings for that viewer,
and its `id` is the event's seq. The ops put a booking on the timeline (`booking`, with what the user may do with it
and the names of its people; a later `version` wins), a private block (`private`) or another workspace's booking (`other`); they take one off
(`booking_removed`, `private_removed`, `other_removed`); or they ask to load the timeline again (`reload`, with a
reason such as `busy`, when the load of other workspaces' bookings changed). `plugin` is a plugin's own event (section
13), which changes nothing on the timeline; `subscribe()` below hands it to `onPlugin`. Skip an op you don't know: a
newer server may send one. A viewer sees what the timeline would show them: that a block moved, not that a sick leave
was approved.

A client starts after the timeline's `last_seq`, which the timeline reads before anything else, and reconnects with
`Last-Event-ID`. A `ping` comes every 15 seconds. The stream ends with `restart` after 15 minutes
(`stream_max_age`), when the log no longer reaches back to where the client was or the client is more than 1,000 events
behind, and at an event it can't read (your
hook raised on it, or an older release wrote it; the server logs which): the client loads the timeline again and
reconnects after its `last_seq`, so changes to your hooks' rules reach open pages too. `forbidden` (the user
may no longer view the workspace) and `gone` (it was deleted) end it for good. About every minute the stream asks
again whether the user may view the workspace, in the groups it was opened with that your `get_user` still lists, so
someone you take out of a group stops getting the stream within a minute; if they may still view it, a `reload` has
the page load again as they now are. It never adds a group: one you add counts from the next reconnect.

`<os-timeline>` follows its workspace's stream while it's on a page: what others change shows at once, and a small
"Offline" mark shows while the connection is down. A bar the user drags, resizes, edits or approves keeps what they
see until they're done. `live="false"` turns it off. For a UI of your own, `@open-scheduler/core` has the same parts:
`subscribe()` reads the stream over `fetch`, so the headers from `getHeaders` go along, and reconnects with a growing
wait, also when the connection stays quiet for 45 seconds (`idle`), as one a proxy stalled does;
`TimelineController.apply()` turns a message into what to put in your view and what to take out:

```ts
import { createApiClient, subscribe, TimelineController } from '@open-scheduler/core';

const client = createApiClient({ baseUrl: '/scheduler' });
const timeline = new TimelineController({ client, workspaceId });
draw(await timeline.load(from, to));
const stop = new AbortController(); // stop.abort() ends it
void subscribe(
  client,
  workspaceId,
  {
    ops: (seq, ops) => update(timeline.apply(seq, ops)), // { put, remove, reload }
    status: (online) => showOffline(!online),
    resync: async () => {
      draw(await timeline.load(from, to));
      return timeline.lastSeq ?? 0;
    },
  },
  { after: timeline.lastSeq, signal: stop.signal },
);
```

**Several instances, and proxies.** A stream holds no database connection while it waits. On PostgreSQL with
psycopg 3 (the `postgres` extra), each instance listens on the channel `open_scheduler_events` with one connection of
its own, outside your pool, and every commit with events notifies them all. With another driver, or several processes
on one SQLite file, a stream finds other instances' changes within 10 seconds. Behind a proxy, don't buffer the stream
(it sends `X-Accel-Buffering: no` for nginx) and let an answer last 15 minutes. Each open timeline holds a connection,
and browsers allow six per host over HTTP/1.1: `<os-timeline>` lets its stream go while its tab is hidden and catches
up when it shows again, but serve pages that show several timelines over HTTP/2. A server waits for open connections
when it stops, and a stream lasts up to 15 minutes, so give it a limit: uvicorn's `--timeout-graceful-shutdown 5`
(`timeout_graceful_shutdown=5` in `uvicorn.run`), as the demo host does.

## 12. Webhooks and the worker

A webhook sends the tenant's events to a URL of yours as they happen, for another system to act on: a calendar sync,
a chat message, a payroll export. `POST /v1/webhooks`, for `tenant.admin`, takes the `url` (`http` or `https`),
`events` (patterns: `*`, the default, for all; `booking.*`; `booking.approved`), `workspace_ids` (empty: every
workspace, and the events of none, such as resources'), `include_private` and `active`. The answer holds the webhook's
`secret`. Keep it: only `POST /v1/webhooks/{id}/rotate-secret` shows a secret again, a new one.

`GET /v1/event-types` lists the kinds of events and each kind's actions (`[{"kind": "booking", "actions": ["created",
…]}]`), the active plugins' own (section 13) after the core's, for any signed-in user, so a form can offer them. `*`
covers the plugins' too. A pattern that names no kind or action there is refused with
`value.invalid` at `events.<i>`, its `reason` `unknown_pattern`.

Each message is the event as the log shows it (section 11), with the same `id`. Without `include_private`, a private
booking's events aren't sent at all, nor allowance and grant events that tell of a private booking type's days or whose
quota keeps balances to their own, nor what a plugin announced as private, and private fields and comments are left out
of the rest; `include_private` needs
`workspace.view_private` in every workspace the webhook reaches. A webhook's own events never hold its URL, which
often holds the receiver's token.

**Signatures.** Messages follow [Standard Webhooks](https://www.standardwebhooks.com/): `webhook-id` (the event's
id, the same on every attempt), `webhook-timestamp` (seconds since 1970) and `webhook-signature`, which is `v1,` and
the base64 of an HMAC-SHA256 of `<webhook-id>.<webhook-timestamp>.<body>`, keyed with the base64 after the secret's
`whsec_`. The standard's libraries check them in most languages, or a few lines do, as below. Check a message before
you act on it, refuse old timestamps (a replay), and skip an id you've seen: a message can come twice. Messages don't
come in order; order them by the event's `seq`.

**Delivery.** A change queues its deliveries in its own transaction, and the worker posts them, each within 15
seconds (`webhook_timeout`), one at a time for each webhook, so a receiver that doesn't answer holds up only its own
deliveries. A 2xx answer is a success, and 410 switches the webhook off. After anything else, a redirect or no answer,
the worker tries again after 5 seconds, 5 minutes, 30 minutes, then 2, 5, 10, 14, 20 and 24 hours, or at the answer's
`Retry-After` if that's later; then it gives up. Once 20 attempts in a row have failed, the first of them a day or
more before, the worker switches the webhook off (`active: false`, a `webhook.updated` event by `open-scheduler`):
switch it on again when the receiver is back. A tenant has at most 20 webhooks (422 `webhook.too_many`), and one
tenant's deliveries take at most half of the worker's threads, so receivers that never answer can't hold up another
tenant's. With the host's key (`OPEN_SCHEDULER_SECRET_KEY`), secrets are kept sealed with it. `GET /v1/webhooks/{id}/attempts` lists each try for 30 days, with
the status or the error and the start of the answer (`error` is in English; `error_code`, such as `webhook.timeout`, and
`error_params` say the same for a page in the reader's language), and `POST /v1/webhooks/{id}/ping` sends a
`webhook.ping` to try a receiver out, also while the webhook is off.

Deliveries go only to public addresses: the worker resolves the host, refuses private, loopback and other local
addresses, so that a webhook can't reach into your network, and connects to the address it checked. A receiver on
your own network needs `webhooks_allow_private_networks=True`, which `create_app` and `Scheduler` take, and so does
this example's, on this machine. Continuing the example:

```python
import base64
import hashlib
import hmac
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from open_scheduler.schemas import BookingPatch, WebhookIn

received: list[tuple[dict[str, str], bytes]] = []


class Receiver(BaseHTTPRequestHandler):  # the other system's endpoint
    def do_POST(self) -> None:
        body = self.rfile.read(int(self.headers["Content-Length"]))
        received.append(({name.lower(): value for name, value in self.headers.items()}, body))
        self.send_response(204)
        self.end_headers()

    def log_message(self, format: str, *args: object) -> None:
        pass  # quiet


receiver = ThreadingHTTPServer(("127.0.0.1", 0), Receiver)
threading.Thread(target=receiver.serve_forever, daemon=True).start()

delivering = Scheduler(  # without schedules (section 6), so it runs only this example's jobs
    "sqlite:///scheduler.db", ModelHooks(), webhooks_allow_private_networks=True, schedules=False
)
with delivering.session(tenant_id="default", user=alice) as s:  # webhooks are for `tenant.admin`
    url = f"http://127.0.0.1:{receiver.server_port}/scheduler-events"
    hook = s.webhooks.create(WebhookIn(url=url, events=["booking.*"]))
    secret = hook.secret  # whsec_…: keep it
    s.bookings.update(days_off.id, BookingPatch(description="Skiing"))
    s.bookings.update(sick_day.id, BookingPatch(fields={"note": "Back on Friday"}))  # private: not sent

print(delivering.run_due_jobs())  # JobsRun(done=1, retried=0, failed=0)
[(headers, body)] = received
message = json.loads(body)
print(message["type"], message["data"]["description"])  # booking.updated Skiing


def verified(secret: str, headers: dict[str, str], body: bytes, tolerance: int = 5 * 60) -> bool:
    """Whether `secret` signed the message (Standard Webhooks), at most `tolerance` seconds from now."""
    timestamp = headers.get("webhook-timestamp", "")
    if not timestamp.isdigit() or abs(time.time() - int(timestamp)) > tolerance:
        return False  # an old message may be a replay
    key = base64.b64decode(secret.removeprefix("whsec_"))
    signed = f"{headers.get('webhook-id', '')}.{timestamp}.".encode() + body
    expected = b"v1," + base64.b64encode(hmac.new(key, signed, hashlib.sha256).digest())
    return any(hmac.compare_digest(expected, given.encode()) for given in headers.get("webhook-signature", "").split())


print(verified(secret, headers, body), headers["webhook-id"] == message["id"])  # True True
print(verified(secret, headers, body.replace(b"Skiing", b"Hiking")))  # False

with delivering.session(tenant_id="default", user=alice) as s:
    [attempt] = s.webhooks.attempts(hook.id).items
    print(attempt.attempt, attempt.status_code, attempt.succeeded)  # 1 204 True
    s.webhooks.delete(hook.id)  # the receiver goes too
receiver.shutdown()
```

**The worker.** `create_app` starts a worker in your app's process at the first request: four threads that run the
jobs of every tenant, at once for the jobs that process queues, and every 5 seconds for the others'. To start it with
your app instead, so that deliveries don't wait for a request after a restart, call `scheduler_of(app).start_worker()`
at startup and `stop_worker()` at shutdown, as the demo host does. To run jobs in a process of their own, pass
`run_jobs=False` and run `open-scheduler worker` with the same plugins as your app (section 13), the database in
`--url` or `OPEN_SCHEDULER_DATABASE_URL` and the settings in `OPEN_SCHEDULER_EVENT_RETENTION`,
`OPEN_SCHEDULER_NOTICE_RETENTION`, `OPEN_SCHEDULER_WEBHOOK_TIMEOUT` and
`OPEN_SCHEDULER_WEBHOOKS_ALLOW_PRIVATE_NETWORKS`, and your app's key in `OPEN_SCHEDULER_SECRET_KEY` (or `_FILE`), which
opens the secrets it sealed; without it, a database with sealed secrets stops the worker at its start. It stops at
Ctrl+C or SIGTERM, after the jobs it runs (up to 30 seconds), and exits 1 when some still ran. It has no hooks, so it
leaves notices' jobs to a worker that has them (section 20). Workers on several processes and machines can run side by
side: each job runs on one of them at a time, and again after 5 minutes if that one died. Every day, the worker prunes
the events older than `event_retention`, the notices older than `notice_retention` (section 20), done jobs after 7 days,
failed ones and webhook attempts after 30.
`Scheduler.run_due_jobs()` runs what's due in the calling thread, as above, for tests and scripts. It, and the
worker, first queue the schedules' jobs (section 6), unless the `Scheduler` says `schedules=False`.

## 13. Plugins

A plugin adds features from outside the library: routes of its own, permissions and actions, jobs, handlers that act on
events, tables, types of custom fields, kinds of booking rules, and texts for its codes. It's an object (or a module)
with a name, the core versions it supports, and any of the hooks. `open_scheduler.plugins` holds what a plugin uses,
besides `open_scheduler.errors`, `schemas` and `hooks`. Pass plugins to `create_app()` and `Scheduler()` in
`plugins=[...]`, or install them as packages that register in the `open_scheduler.plugins` entry-point group, under the
plugin's name.

This one posts to a team chat. A route shares a booking there, for those who hold a permission the plugin adds and may
view the booking, and an event handler tells the chat about decisions. The chat is a list here, and the hooks take the
user from a header, which suits only an example: your app reads its own login, as in section 1. Continuing the
example:

```python
from dataclasses import replace
from uuid import UUID

from fastapi.testclient import TestClient

from open_scheduler.plugins import Action, EventHandler, Handling, Permission, PluginRoutes, Session, hookimpl, router

chat_messages: list[str] = []  # stands in for the chat service
chat_routes = router()  # signed in, as the core's routes


@chat_routes.post("/bookings/{booking_id}/share", status_code=204)
def share(session: Session, booking_id: UUID) -> None:
    booking = session.bookings.get(booking_id)  # 404 or 403, as GET /v1/bookings/{id} answers
    session.authorize("chat.share", booking)  # 403 unless your hook allows it
    chat_messages.append(f"{session.user.id} shared a booking: {booking.description}")


def may_share(check: AuthCheck) -> bool:
    """The rule of `chat.share`, which `decide()` applies: the permission, and may view the booking."""
    return "chat.share" in check.permissions and decide(replace(check, action="booking.view"))


def tell_the_chat(handling: Handling) -> None:
    event = handling.event  # as the log has it, private fields included: a handler is your own server code
    verb = "approved" if event.type == "booking.approved" else "declined"
    chat_messages.append(f"{event.actor} {verb} a booking")  # not event.comment: the core shows it to fewer people


class ChatPlugin:
    OPEN_SCHEDULER_NAME = "chat"  # its namespace
    OPEN_SCHEDULER_REQUIRES = ">=0.2.0.dev0,<0.3"  # the core versions it supports

    @hookimpl
    def api_routes(self) -> PluginRoutes:
        return PluginRoutes(router=chat_routes)  # under /v1/plugins/chat/

    @hookimpl
    def permissions(self) -> list[Permission]:
        return [Permission("chat.share", presets=("member", "planner", "approver", "admin"))]  # owner has them all

    @hookimpl
    def actions(self) -> list[Action]:
        return [Action("chat.share", may_share)]

    @hookimpl
    def event_handlers(self) -> list[EventHandler]:
        return [EventHandler("chat.decisions", tell_the_chat, events=("booking.approved", "booking.declined"))]


class HeaderHooks(ModelHooks):  # for this example only
    def get_current_user(self, request: Request) -> User | None:
        return {user.id: user for user in (alice, bob, dana)}.get(request.headers.get("x-example-user", ""))


chat = ChatPlugin()
api = create_app("sqlite:///scheduler.db", HeaderHooks(), plugins=[chat], run_jobs=False)
as_alice, as_bob, as_dana = ({"x-example-user": name} for name in ("alice", "bob", "dana"))
share_days_off = f"/v1/plugins/chat/bookings/{days_off.id}/share"

with TestClient(api) as client:
    plugins = {plugin["name"]: plugin for plugin in client.get("/v1/plugins", headers=as_dana).json()}
    print(plugins["chat"]["permissions"])  # ['chat.share']
    print(client.post(share_days_off, headers=as_bob).status_code)  # 403
    caught_up = {role["preset"]: role["gained"] for role in client.post("/v1/roles/presets", headers=as_alice).json()}
    print(caught_up["member"], caught_up["viewer"])  # ['chat.share'] []
    print(client.post(share_days_off, headers=as_bob).status_code)  # 204
    print(client.post(share_days_off, headers=as_dana).status_code)  # 403

print(chat_messages)  # ['bob shared a booking: Skiing']
```

Bob's first try is refused because Team's preset roles predate the plugin; Dana's because she's a viewer.

**Names.** A plugin's name (`OPEN_SCHEDULER_NAME`: a lowercase letter, then 1 to 31 lowercase letters or digits, without
underscores) is its namespace. Its permissions, actions, job kinds, handlers, event kinds, field types and rule kinds
are named `<name>.<thing>`, its tables `osp_<name>_<table>`, and its routes are under `/v1/plugins/<name>/`, in your
app's OpenAPI document under the tag `plugin:<name>`. The core's own namespaces, such as `booking` and `workspace`, and
the app's (`app`) are taken (`open_scheduler.plugins.RESERVED` lists them). Two plugins with one name stop startup, and
so does anything a plugin adds that breaks these rules, with the plugin's name in the error. `GET /v1/plugins` lists the
active plugins to any signed-in user, with their versions (`OPEN_SCHEDULER_VERSION`, by default an installed plugin's
distribution version) and what they add, so a UI can tell which features the server has. `field_types_without_settings`
and `rule_kinds_without_settings` name those that take no settings (a type without a model, or a model without fields):
the app doesn't ask for any there.

**Routes.** `router()` makes routes that are signed in like the core's: 401 without a user, JSON bodies only, and
problems for errors; a route made some other way stops startup. A route takes `Session`, the request's
`SchedulerSession`. Its services check permissions as always, `session.authorize(action, target)` raises 403 as they
do, and `session.read()` and `session.write()` give a SQLAlchemy session on the plugin's tables, with the tenant
filter, in a transaction. The services' calls inside your `session.write()` join it: they commit with your rows or
roll back with them, and their reads and checks see your changes. A service call that raises there leaves nothing
of what it did, so you can catch the error and carry on; to undo several calls and your own rows together when one
fails, run them in `session.savepoint()`, which rolls them back with their events.
Another session's calls inside yours raise `RuntimeError` at once, and so does a write inside `session.read()`.
`session.read()`, `session.write()` and the services block while the database works, so write routes that use them
as plain `def`: FastAPI runs those in its thread pool, while an `async def` route would hold up every other request.
Raise the errors in `open_scheduler.errors` (`NotFound`, `Forbidden`, `ValidationFailed`, `Conflict`, …) with codes
in your namespace. `public_router()` makes
routes without a user, a tenant or any of your hooks, for what a request proves by itself, such as a secret in its
URL. They take `Public`, and read with `scheduler.system_read()`, which has no tenant.

**Bigger bodies.** Requests are limited to 1 MiB of body (`MAX_BODY_BYTES` in service mode). A route that takes more,
such as an upload, says so in its routes' `body_limits`,
`PluginRoutes(body_limits={("POST", "/import"): 6 * 1024 * 1024})`: the method and the
path under the plugin's prefix, without `{…}` parameters, up to 20 MiB. The engine and the app apply them; a host
mounting the API itself adds `open_scheduler.server.plugin_limits(scheduler)` to its `BodyLimit` overrides.

**How a request signed in.** A host's hooks may have `request_credential`, which answers a request with
`Credential(kind, read_only)`, from `open_scheduler.hooks`: `kind` is `bearer` (an API token or a checked JWT),
`cookie` (a browser's session) or `other`. A plugin route reads it with `credential_of(request)`, from
`open_scheduler.plugins`, which answers None when the host doesn't say. The AI plugin's MCP route takes only `bearer`,
so a page a person has open can't be made to call it; the JWT adapter answers `bearer` for the tokens it checked.

**Permissions and actions.** A `Permission` names the presets that include it; `owner` includes every permission.
Roles accept the active plugins' permissions, and `GET /v1/roles/permissions` lists them with the core's. Preset roles
are data, so a tenant whose roles predate a plugin gets its permissions from `POST /v1/roles/presets`, for
`tenant.admin`. It creates the missing presets and catches up the others: each gets what its preset gained since it
was made or last caught up. A permission an admin took off a preset role stays off. It never removes a permission or
touches the tenant's own roles, and nothing catches up by itself. An `Action` holds the plugin's rule, which
`decide()` applies; your hook gets the check as for the core's actions, with the booking's facts when the target is a
booking. If your `authorize` doesn't call `decide()`, answer the plugin's actions yourself: refusing actions you don't
know stays safe.

**Widening a decision.** A plugin's `widen(check, held, read)` hook may allow what the core model refuses: `held` is
the user's permissions where the check is, and `read` a session in the check's tenant to look things up with, which
writes nothing. It's asked only for the actions in `WIDENABLE` (the seven targeted writes of section 9,
`principals.search` and `resource.view_private`), only after `decide()` refused, and only `True` allows: `None` and
`False` leave the refusal, and an exception or any other answer is logged and refuses. It runs inside `decide()`, so
your hook keeps the last word: one that refuses after `decide()` allowed still refuses. Look at what a write changes,
`changes` and `body`, not only at `record`: an update that moves a resource to another type has the old type in
`record` and the new one in `body`. Private fields stay with who may see them. A widened writer who may not see a
resource's private field gets 422 `field.private` for sending it, and making a private field public asks
`tenant.admin`, which nobody widens. A list asks `resource.view_private` once for each row with private fields, so
keep `widen` quick there. This plugin lets holders of `rooms.manage` change the resources of one resource type:

```python
import uuid

from sqlalchemy.orm import Session as ReadSession

from open_scheduler.hooks import Write
from open_scheduler.schemas import ResourceIn, ResourceOut, ResourcePatch


class RoomManagers:
    OPEN_SCHEDULER_NAME = "rooms"
    OPEN_SCHEDULER_REQUIRES = ">=0.2.0.dev0,<0.3"

    def __init__(self, resource_type_id: uuid.UUID) -> None:
        self.resource_type_id = resource_type_id

    @hookimpl
    def permissions(self) -> list[Permission]:
        return [Permission("rooms.manage", presets=("admin",))]

    @hookimpl
    def widen(self, check: AuthCheck, held: frozenset[str], read: ReadSession) -> bool | None:
        target = check.target
        if check.action != "resource.write" or "rooms.manage" not in held or not isinstance(target, Write):
            return None
        types: set[uuid.UUID | None] = set()
        if isinstance(target.record, ResourceOut):  # the resource as stored: an update's or a delete's
            types.add(target.record.resource_type_id)
        if isinstance(target.body, ResourceIn):  # a new resource
            types.add(target.body.resource_type_id)
        if isinstance(target.body, ResourcePatch) and "resource_type_id" in target.changes:  # moved to another type
            types.add(target.body.resource_type_id)
        return types == {self.resource_type_id}
```

**Keeping a record.** A plugin that needs a record of the tenant, such as a resource type its routes are built on,
can keep it with `protect(action, write, read)`. It's asked for each of the targeted writes above once the decision
allowed it, and also for writes no hook decides: inside `as_plugin()`, in a plugin's job, and in a host without hooks.
Raise a `SchedulerError` to refuse; its status and code reach the client, so someone who may not make the change
still gets 403. A guard never allows anything. One that raises anything else refuses the write with a 500, and the
error is logged. Compare `write.record` with `write.body`: `write.changes` names the properties that change, not what
changed inside them.

**Writing as your plugin.** A plugin's route acts as the signed-in user, so a write the user may not make is refused
even when the plugin decided they may: a plugin that lets someone tag their bookings may still need to change a record
they can't. `session.as_plugin()` writes as the plugin, in the caller's `session.write()`, after `authorize()`
allowed one of the plugin's own actions in that write: checks inside the block answer as for the plugin's jobs. A
route that only reads does the same in its `session.read()`, where nothing can be written, and so waits for nobody's
write. It works only on a session that serves the plugin's own route, not inside another `as_plugin()`, and is a
`RuntimeError` otherwise. Inside it, the services return what they return to the plugin's jobs, private values included,
so don't hand that to the user as it is. Records and events keep the user as their actor, and the events name the plugin
in `via`; the plugin's handlers skip events with its own `via`, as they skip its jobs' writes. Use it to keep derived
records in step, never to skip a check the user should face. A booking written with `override_rules` inside the block is
also saved over a capacity conflict, which comes back as an overridden warning: for a booking that has to stand beside
the others, such as an item out of service. Nobody else can do that, whatever their role, nor can the plugin's jobs.

**Jobs and handlers.** A write that appends an event queues a job for each handler whose `events` match it (patterns
as webhooks take them), in the same transaction. The worker runs it: in your app's process, in
`open-scheduler worker`, or in the calling thread with `run_due_jobs()`, as here. A script's `Scheduler` runs the
plugin too:

```python
chatting = Scheduler("sqlite:///scheduler.db", ModelHooks(), plugins=[chat], schedules=False)
with chatting.session(tenant_id="default", user=bob) as s:
    trip = s.bookings.create(
        BookingIn(
            booking_type_id=vacation.id,
            start=datetime(2027, 3, 1, tzinfo=BERLIN),  # Monday and Tuesday
            end=datetime(2027, 3, 3, tzinfo=BERLIN),
            resources=[AllocationIn(resource_id=bob_row.id)],
        )
    )
with chatting.session(tenant_id="default", user=alice) as s:
    s.bookings.decline(trip.id, "Release week")

print(len(chat_messages))  # 1
print(chatting.run_due_jobs())  # JobsRun(done=1, retried=0, failed=0)
print(chat_messages[-1])  # alice declined a booking
```

`handling.event` is the event as the log has it, private fields included: a handler is your own server code.
`handling.session` acts in the event's tenant as `plugin:<name>`, without your hooks, and its writes record that
actor. A handler hears an event at least once and may hear it twice, so make it idempotent; the event's `id` is
stable. A tenant's events reach a handler one at a time, in about the order they were written (`seq` gives the
log's), and a failed attempt is tried again on the webhooks' schedule. Without `include_private`, a handler doesn't
hear private bookings' events, as webhooks don't. A plugin doesn't hear its own writes, which stops the simplest loop,
but two plugins can still feed each other, each writing what the other hears: make sure yours don't. A plugin's own
`JobKind`s run the same way. `queue(s, kind, payload)` queues one inside a `session.write()`, so a write that rolls
back queues nothing; raising `Retry`, or anything else, fails the attempt, and `GiveUp` fails the job at once. An
attempt that fails only because a long write held SQLite doesn't count: the job runs again a minute later. A worker
has four threads for every tenant's jobs, so give a kind whose jobs take long a limit: `lane` runs a tenant's jobs in
one lane one at a time, and `max_running` lets at most that many of the kind's jobs run at once in the whole instance,
on every worker together. The others wait, the earliest due next, without using up attempts; a crashed worker's job
frees its place when its lease of 5 minutes ends. A job's `run` gets a `Running`: use its **`job`** (the tenant, the
payload, the attempt) and its **`session`** (the services, as `plugin:<name>`). Its `ctx` and `scheduler` are the
library's internals and may change in any 0.x release.

**Events of your own.** A plugin's own changes can go into the tenant's log too, and from there to the workspace's live
stream, to webhooks and to other plugins' handlers. `event_kinds()` declares them, each an `EventKind` with a name,
`<plugin>.<what_happened>`, and `sees`, which says who may hear of one. A write adds one with `session.announce(name,
workspace_id, subject_id, data)`, inside its `session.write()`; it commits or rolls back with the rest. Here people may
hear of a poll only if they're invited to it:

```python
from collections.abc import Mapping
from typing import Any

from open_scheduler.plugins import EventKind

invited: dict[uuid.UUID, set[str]] = {}  # stands in for a table of the plugin's


def sees_poll(
    read: ReadSession, user: User, permissions: frozenset[str], subject_id: uuid.UUID, data: Mapping[str, Any]
) -> bool:
    return "workspace.view" in permissions and user.id in invited.get(subject_id, set())


class PollsPlugin:
    OPEN_SCHEDULER_NAME = "polls"
    OPEN_SCHEDULER_REQUIRES = ">=0.2.0.dev0,<0.3"

    @hookimpl
    def event_kinds(self) -> list[EventKind]:
        return [EventKind("polls.answered", sees_poll)]


polling = Scheduler("sqlite:///scheduler.db", ModelHooks(), plugins=[PollsPlugin()], schedules=False)
poll = uuid.uuid4()
with polling.session(tenant_id="default", user=alice) as s:
    start = s.events.list().last_seq
    with s.write():  # with the plugin's own rows
        s.announce("polls.answered", team.id, poll, {"answers": 3}, private=True)
    print(s.events.list(after=start).items)  # []
    invited[poll] = {"alice"}
    [answered] = s.events.list(after=start).items
    print(answered.type, answered.data)  # polls.answered {'answers': 3}
```

- **Who hears of it.** `sees` gets a read session of the tenant, the viewer, their permissions in the workspace, the
  subject's id and the data. It's asked for every viewer of the stream and every reader of `GET /v1/events`, a tenant's
  admin and a host without hooks included, and for each event, as things are when it's read. Only `True` shows the
  event. If it raises, the event is hidden and the error logged; so it is if it writes, as the session is read-only.
  Read by primary key (`read.get(...)`): a record the session loaded costs the page's other events nothing. The subject
  may be deleted by then: say what follows from that. A hidden event still takes a `seq`, so a gap tells that something
  happened in the tenant, and nothing more.
- **Private.** A webhook and a handler have no viewer, so `sees` can't be asked. Pass `private=True` for whatever only
  some people may see: only those with `include_private` get it then. Notices never hear of a plugin's events.
- **The data** is for ids and numbers: texts of at most 255 characters, whole numbers, booleans and None, in at most
  1 KB. A page that hears of a change asks your routes for the rest, which check the reader again. Anything else is a
  `TypeError` or a `ValueError`, as is a kind no active plugin declares; outside a write it's a `RuntimeError`.
- **On a page**, the event is an op, `{"op": "plugin", "type": "polls.answered", "subject_id": "…", "data": {"answers":
  3}}`, which `subscribe()` of `@open-scheduler/core` hands to the `onPlugin` you give it beside `ops`.

**Tables.** A plugin keeps its data in tables of its own: models on the library's `Base` with the `Record` mixin, so the
tenant filter covers them, named `osp_<name>_…`. A table without the filter must say so with the `SystemTable` mixin,
and is read only through `system_read()`; startup stops for an `osp_<name>_` model that is neither, and for a plain
`Table` on the `Base`, which the filter, covering models, would miss. The `migrations()` hook returns the directory of
the plugin's Alembic revisions. The library supplies the environment, and each plugin has its own history, in
`osp_<name>_alembic_version`. `migrate(engine)` and `open-scheduler db upgrade` bring the core's tables up to date, then
each active plugin's. `migrate()` takes `plugins=` as `create_app()` does, and `schema_diff(engine, plugin=name)` checks
a plugin's models against its revisions in your tests. To write a revision, import the plugin's models, bring a
scratch database up to date with `migrate(engine, plugins=[your_plugin])`, and let Alembic compare the two in the
plugin's environment: inside `with migration_connection(engine) as connection:` (both from
`open_scheduler.storage.migrate`), call `alembic.command.revision(plugin_config(connection, name, directory),
message=..., autogenerate=True, rev_id="0002")`, where `directory` is what `migrations()` returns. Read the file it
writes and tidy it, as with any autogenerated revision. The demo host's plugin keeps comments on bookings:
[`plugin.py`](../examples/fastapi/src/demo_host/plugin.py) and its first revision,
[`plugin_migrations/0001_comments.py`](../examples/fastapi/src/demo_host/plugin_migrations/0001_comments.py).

Its key to the booking holds the tenant, as the core's own keys do, and cascades (`ON DELETE CASCADE`): the database
deletes a booking's comments with the booking, also when deleting a workspace deletes its bookings. A plain key would
make the core's deletes fail. On SQLite, keys need foreign keys on: the library turns them on in the engines it
creates, and section 1 shows how for your own (`PRAGMA foreign_keys`). A plugin without keys cleans up in handlers,
which must hear the record's `deleted` event and `workspace.deleted`: deleting a workspace appends only its own event.

**Field types.** `field_types()` returns `CustomFieldType(name, check, settings)`. A field definition names the type,
and its `settings`, a JSON object of at most 4 KiB, are checked against the type's Pydantic model (422, paths under
`field_defs.<i>.settings`); a type without a model takes none. Writes run `check(value, settings)` on each value that
isn't None, after the core's checks for unknown keys and required values and its cap (a value of a plugin's type is JSON
of at most 16 KiB, as metadata is), and answer its `(code, params)` with 422 at `fields.<key>`. Settings come from an
admin, so treat them as input: a regular expression from an admin can take ages, or gigabytes, to compile or to match,
which is why the ticket type below takes a project's key, and the demo's `demo.ticket` takes a pattern of its own that
one pass matches. A plugin whose own records have custom fields checks them with `validate_field_defs` and
`validate_values` of `open_scheduler.engine.fields`, which take the active types: `session.field_types`, by name and
read-only.

**Rule kinds.** `rule_kinds()` returns `RuleKind(name, params, check)`. A booking type's `rules` take
`{"kind": "plugin", "name": …, "on_violation": …, "params": {…}}` next to the core's; the params, at most 4 KiB, are
checked against the kind's model and stored as it gives them (as sent, if the model refuses its own output). `check`
gets a `RuleCheck`: the `BookingCheck` (`rule.booking`), the parsed `params`, whether the rule rejects, and its index in
the list. It runs with the type's other rules, in list order, whenever the core checks a booking of the type: on
creates, dry runs, each occurrence of a series, and updates that change the times, resources or amounts, the type, or
whom it's for. A rule sees no description or field values (a field type checks those), and an update of only those, or
of the status, runs no rule; nor do approving, declining and cancelling. As the core's rules do, use `stored` to look
only at what the change moves, so a booking made before the rule, or saved with `override_rules`, stays editable. Its
findings are rule findings: they reject or warn as the rule says, and `override_rules` can override them.

A rule limited to some resources (section 5) gives its kind `RuleCheck.resource_ids`: the booking's resources it
covers, all of them for a rule without limits. Check those; a finding at another resource is dropped. A kind that keeps
rows of its own reads them through `check.tables`: the write's session, filtered to the tenant, inside the write's
transaction (None in your own unit test without one). Only read with it. A kind may also give
`RuleKind(..., refused_resources=...)`: given a `RefusalCheck` (the workspace read, `tables`, the user and their groups,
the booking type, the parsed params, the rule's index, the `resource_ids` it covers, the time `now` and the workspace's
`time_zone`), it answers the ids of those resources the rule would refuse the user. The allowed-resources read, the booking form's marks and the free-time search
then cover the kind; a kind that fails there is logged and skipped, and the booking check still applies the rule.

A finding's params reach the person booking as they are, except for names the core reads: `booking_ids`, a list of
booking ids, is cut to the bookings that person may see, with the others counted in `private` and `other_workspaces`;
`resource_id`, one of the booking's resources, gains its `resource_name`; and a finding that names a `quota_id` with a
`subject` keeps only the quota's id, name and period when that person may not see the subject's numbers. So name other
bookings only under `booking_ids`, never by their title, owner or reason.

**Messages.** `messages()` returns texts for the plugin's own codes, by locale: keys in its namespace, each with an
English text, in ICU message syntax filled in from the params. A check may also return a core code, such as
`field.invalid_type` or `booking.too_long`, which has the core's text. `GET /v1/plugins?locale=de-AT` gives each
plugin's texts for a locale, falling back key by key to `de`, then to English. The app's role screens name a plugin's
permission by its text `<plugin>.permission.<rest>` (`tickets.permission.close` for `tickets.close`), with
`<plugin>.permission.<rest>.hint` as its sentence; without one, the permission's own name shows. The plugin itself is
called by `<plugin>.plugin.name` there, and on the app's page of plugins, which adds `<plugin>.plugin.about`, a sentence
on what it's for; without them it's called by its own name. (So don't name a notice kind `<plugin>.plugin`: its texts
would have the same keys.) Where an admin chooses a field's type or a plugin's rule, each is called by its text
`<type>.name` or `<kind>.name` (`tickets.ticket.name`), or else by its own name. Notice kinds have their names there
too, so give a type, a rule and a notice kind different names if they should read differently. Continuing the example:

```python
import re
from datetime import timedelta
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from open_scheduler.plugins import CustomFieldType, RuleCheck, RuleKind, RuleViolation
from open_scheduler.schemas import BookingPatch, PluginRuleIn

WEEKDAYS = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")


class TicketSettings(BaseModel):  # what an admin may set on a ticket field
    model_config = ConfigDict(extra="forbid")

    project: str = Field(default="OPS", pattern=r"^[A-Z]{2,10}$")


def check_ticket(value: object, settings: TicketSettings) -> tuple[str, dict[str, object]] | None:
    if isinstance(value, str) and re.fullmatch(f"{settings.project}-[0-9]{{1,9}}", value):
        return None
    return "tickets.ticket.invalid", {"project": settings.project}


class StartDays(BaseModel):  # a rule's params
    model_config = ConfigDict(extra="forbid")

    days: list[Literal["mon", "tue", "wed", "thu", "fri", "sat", "sun"]] = Field(min_length=1, max_length=7)


def starts_on(rule: RuleCheck) -> list[RuleViolation]:
    check = rule.booking
    new, old = check.candidate, check.stored
    if old is not None and (old.booking_type_id, old.start) == (new.booking_type_id, new.start):
        return []  # the change doesn't move the start
    if WEEKDAYS[new.start.astimezone(ZoneInfo(check.time_zone)).weekday()] in rule.params.days:
        return []
    return [RuleViolation("tickets.starts_on.outside", {"days": rule.params.days}, ("start",))]


class TicketsPlugin:
    OPEN_SCHEDULER_NAME = "tickets"
    OPEN_SCHEDULER_REQUIRES = ">=0.2.0.dev0,<0.3"

    @hookimpl
    def field_types(self) -> list[CustomFieldType]:
        return [CustomFieldType("tickets.ticket", check_ticket, TicketSettings)]

    @hookimpl
    def rule_kinds(self) -> list[RuleKind]:
        return [RuleKind("tickets.starts_on", StartDays, starts_on)]

    @hookimpl
    def messages(self) -> dict[str, dict[str, str]]:
        return {
            "en": {
                "tickets.ticket.invalid": "A ticket looks like {project}-123",
                "tickets.starts_on.outside": "Starts only on {days}",
            },
            "de": {"tickets.ticket.invalid": "Ein Ticket sieht so aus: {project}-123"},
        }


tickets = TicketsPlugin()
ticketing = Scheduler("sqlite:///scheduler.db", ModelHooks(), plugins=[chat, tickets])
friday = datetime(2027, 6, 4, 17, tzinfo=BERLIN)

with ticketing.session(tenant_id="default", user=alice) as s:
    on_call = s.booking_types.create(
        BookingTypeIn(
            workspace_id=team.id,
            name="On call",
            field_defs=[FieldDef(key="ticket", label="Ticket", type="tickets.ticket", settings={"project": "OPS"})],
            rules=[PluginRuleIn(kind="plugin", name="tickets.starts_on", params={"days": ["fri"]})],
        )
    )
    shift = s.bookings.create(
        BookingIn(
            booking_type_id=on_call.id,
            start=friday,
            end=friday + timedelta(days=2, hours=16),  # Monday morning
            resources=[AllocationIn(resource_id=bob_row.id)],
            fields={"ticket": "OPS-12"},
        )
    )
    try:
        s.bookings.update(shift.id, BookingPatch(fields={"ticket": "12"}))
    except ValidationFailed as error:
        print([(i.code, i.path) for i in error.issues])  # [('tickets.ticket.invalid', ('fields', 'ticket'))]
    try:
        s.bookings.update(shift.id, BookingPatch(start=friday + timedelta(days=1)))  # a Saturday
    except ValidationFailed as error:
        print([(i.code, dict(i.params)) for i in error.issues])  # [('tickets.starts_on.outside', {'days': ['fri']})]
    print(s.bookings.update(shift.id, BookingPatch(description="Handover at 9")).warnings)  # []

ticket_api = create_app("sqlite:///scheduler.db", HeaderHooks(), plugins=[chat, tickets], run_jobs=False)
with TestClient(ticket_api) as client:
    listed = client.get("/v1/plugins?locale=de-AT", headers=as_dana).json()
    german = {plugin["name"]: plugin["messages"] for plugin in listed}["tickets"]
    print(german["tickets.ticket.invalid"])  # Ein Ticket sieht so aus: {project}-123
    print(german["tickets.starts_on.outside"])  # Starts only on {days}

with model.session(tenant_id="default", user=alice) as s:  # a process without the plugin
    print(s.bookings.get(shift.id).fields)  # {'ticket': 'OPS-12'}
    try:
        s.bookings.update(shift.id, BookingPatch(end=friday + timedelta(days=3)))
    except ValidationFailed as error:
        print([(i.code, dict(i.params)) for i in error.issues])  # [('rule.unavailable', {'name': 'tickets.starts_on'})]
```

**When a plugin is gone,** or its new version refuses settings or params it took before, what it added stays and reads
as before. Its fields keep their definitions and values but are read-only: a write keeps the stored value, sending
another is 422 `field.type_unavailable`, and `required` isn't enforced. Its rules stay on their types, and a change that
runs the rules (times, resources or amounts, the type, or whom it's for) is `rule.unavailable`, rejecting or warning as
the rule says, which `override_rules` can override; a change that runs none, such as a new description, passes. An admin
can still edit such a type: a field definition or rule sent back as stored passes, while a new one naming the type or
kind is `field.unknown_type` or `rule.unknown_kind`. Its events stay in the log and show to nobody, as nothing can say
who may see them. What of them was queued for a webhook or a handler waits for a worker that has the plugin, and fails
after the usual attempts, about three days; the webhook's other messages don't wait for it. A webhook keeps a pattern
that names them, while another plugin's handler that names them stops startup. The demo host's plugin adds the field
type `demo.ticket` and the rule kind `demo.weekdays`, with English and German texts, in
[`plugin.py`](../examples/fastapi/src/demo_host/plugin.py).

**Every process.** A write queues jobs only for the handlers its process knows, and a worker claims only the kinds of
job it knows. A process started without a plugin silently queues no jobs for its handlers, and a job that no worker
knows waits until the daily prune fails it, after 30 days. So run the same plugins in every process: your app, your
scripts' `Scheduler`, and the commands. `open-scheduler db upgrade`, `db downgrade`, `roles bootstrap`,
`events prune` and `worker` load the built-in and installed plugins. They take `--plugin MODULE:ATTRIBUTE`
(repeatable; a module that is installed or in the current directory) and `--disable NAME`, or the comma-separated
`OPEN_SCHEDULER_PLUGINS` and `OPEN_SCHEDULER_DISABLED_PLUGINS`:

```bash
open-scheduler db upgrade --url sqlite:///scheduler.db --plugin my_app.plugins:chat
open-scheduler worker --url sqlite:///scheduler.db --plugin my_app.plugins:chat
```

**Switching plugins off.** `disabled_plugins=("chat",)`, on `create_app()`, `Scheduler()` and `migrate()`, switches
plugins off by name. An installed plugin is matched by its entry point's name, so one switched off isn't even
imported. A plugin given in `plugins=` with a built-in plugin's name replaces it, which is how you change a built-in
plugin's settings; M4's data export brings the first ones, `csv` and `ics`. A plugin can leave itself out: its
`unavailable(hooks)` hook returns the reason it can't run with your hooks, or None, and the library logs the reason
and starts without it.

**Removing a plugin** leaves its tables. Drop them first, while it's still installed:
`open-scheduler db downgrade --plugin <name> base`, with `--plugin MODULE:ATTRIBUTE` as well for a plugin you give in
code. Roles keep its permissions, which do nothing without it.

A plugin runs inside your app with all its rights: it can add routes without sign-in and read every tenant. So
install only trusted plugins. The plugin API, the hooks and `open_scheduler.plugins`, is experimental during 0.x, and
each plugin states the core versions it supports in `OPEN_SCHEDULER_REQUIRES`: startup fails if one doesn't support
the running version.

**UI plugins.** A plugin's browser half adds to `<os-timeline>` through a registry: `defaultRegistry`, from
`@open-scheduler/elements` or `@open-scheduler/core`. A page that loads the standalone bundle imports it from the
bundle's address instead, as the demo does, so that the page and the element share it: one registry per page. An
element takes another one, made with `createRegistry()`, in its `registry` property. A UI plugin is
`{ name, register(registry) }`, and `registry.use(plugin)` calls `register`. There, `registry.add(point, contribution)`
adds a contribution and returns a function that removes it; one with the `id` of another at the same point replaces it.
A contribution names its `plugin`, for the console, and may name in `requires` the server plugin it goes with: then it
shows only where `GET /v1/plugins` lists that plugin. If that request fails, the element keeps the plugins it had (none,
the first time) and asks again when it reloads, as `reload()` and a restarted stream do. The element follows the
registry, so a plugin can register before or after the element is on the page. The points:

| Point | Contribution | Shows |
|---|---|---|
| `messages` | `{ locale, entries }` | texts for its keys and codes, in a language such as `de` |
| `barText` | `render(ctx)`: a string, or null for none | a line under a booking's name on its bar; the first contribution with a text wins |
| `barName` | `render(ctx)`: a string, or null for none | a booking's name on its bar and calendar entry, in place of its type's; the first contribution with a text wins |
| `resourceNote` | `render(ctx)`: a string, or null for none; `ctx.resource` is the row's resource | a few words under a resource's name in the timeline's rows, e.g. that it is retired, and in the name's tooltip, which has them whole; the first contribution with a text wins |
| `tooltipLines` | `render(ctx)`: `[label, value]` pairs | lines in a booking's tooltip, each label in bold |
| `bookingActions` | `{ label, visible(ctx)?, run(ctx) }` | items in the booking menu, after the core's |
| `toolbarActions` | `{ label, visible(ctx)?, run(ctx) }` | buttons in the toolbar above the timeline, after its own controls (section 16) |
| `settingsPanels` | `{ scope, title, mount(element, context) }` | a panel in the host's settings screens, not in the element (below) |

**Text, not HTML.** What a contribution returns shows as text, so `<b>` reads as `<b>`, and a `label` is a message key,
which the element looks up in its language. A contribution that throws, or returns something its point doesn't take, is
skipped and logged once with `console.error`; so is an action whose `run` throws or rejects, and the user sees
"Something went wrong."

The `ctx` of a toolbar action holds the workspace (`workspaceId`, `workspace`), what the user may do there (`actions`:
`book`, `book_others`, `approve`, `override`, `admin`), the range shown (`range`, as the instants it starts and ends at:
the whole period the toolbar names, and what is on screen beyond it; `null` in the approvals inbox, which has none, so an
action about the range hides there with `visible: (ctx) => ctx.range !== null`, as "Export CSV" does), the element's API
`client` (openapi-fetch, signed in as the element is), the `translator` and `t(code, params)`, `toast(text, kind)`,
`dialog({ title, body, actions })`, which answers the id of the button that closed it or null, and `reload()`. A
booking's `ctx` also holds the `booking`, its `type`, what the user may do with it (`allowed`: `update`, `delete`,
`cancel`, `approve`, and `view_private` where its type has private fields), and `personName(id)`: the name the
element's read gave the person of a `created_by` or `booked_for`, or `''` for one it didn't name. The booking, the type
and the workspace are copies: changing them changes nothing. A dialog's `body` is text, which shows as paragraphs, or
nodes the plugin builds, such as a text box it reads once the dialog answers. Buttons among those nodes run the plugin's
handlers and never answer the dialog; Enter in a one-line field answers it with its primary action.

The texts come from the server plugins (`GET /v1/plugins?locale=`), then from the registry, and a key in the registry
wins. The registry's English texts also stand in where the language has none, but never in place of a text the core has
in that language: rewording a core text in English only leaves the German one as it is. A param that is a list, such as `days: ["sat", "sun"]`, reads as a list in the user's language ("Saturday and
Sunday", "Samstag und Sonntag"; joined with "or" for `field.invalid_option`). Each item reads as the text
`<code>.<param>.<item>` if there is one, such as `demo.weekdays.outside.days.sat`, or else as it is. With the `tickets`
and `chat` plugins above, this one shows a shift's ticket under its name and shares a booking in the chat from its menu:

```js
import { defaultRegistry } from '@open-scheduler/elements';

defaultRegistry.use({
  name: 'chat-ui',
  register(registry) {
    registry.add('messages', {
      id: 'chat-ui.en',
      plugin: 'chat-ui',
      locale: 'en',
      entries: {
        'chat-ui.share': 'Share in chat…',
        'chat-ui.ask': 'Post “{name}” to the team chat?',
        'chat-ui.back': 'Back',
        'chat-ui.post': 'Post',
        'chat-ui.shared': 'Shared.',
      },
    });
    registry.add('barText', {
      id: 'chat-ui.ticket',
      plugin: 'chat-ui',
      requires: 'tickets',
      render: (ctx) => ctx.booking.fields.ticket ?? null, // OPS-12
    });
    registry.add('bookingActions', {
      id: 'chat-ui.share',
      plugin: 'chat-ui',
      requires: 'chat',
      label: 'chat-ui.share',
      async run(ctx) {
        const answer = await ctx.dialog({
          title: ctx.t('chat-ui.share'),
          body: ctx.t('chat-ui.ask', { name: ctx.booking.description ?? '' }),
          actions: [
            { id: 'back', text: ctx.t('chat-ui.back') },
            { id: 'post', text: ctx.t('chat-ui.post'), primary: true },
          ],
        });
        if (answer !== 'post') return;
        const { response, error } = await ctx.client.POST('/v1/plugins/chat/bookings/{booking_id}/share', {
          params: { path: { booking_id: ctx.booking.id } },
        });
        if (response.ok) ctx.toast(ctx.t('chat-ui.shared'));
        else ctx.toast(ctx.translator.formatProblem(error), 'error');
      },
    });
  },
});
```

**A plugin's UI module.** A Python plugin can ship its browser half with it. Its `ui_module()` hook answers the path
of one ES module file inside its package, and the API serves that file at `GET /v1/plugins/<name>/ui.js`, as
`text/javascript` with an `ETag` and `Cache-Control: public, max-age=300`, **without asking any hook**: a browser's
`import()` can't send an `Authorization` header. So the module is world-readable, and holds no data and no secrets. It
is one self-contained file: a browser has no bare specifiers such as `@open-scheduler/core` without an import map, so
it imports nothing and gets what it needs. `GET /v1/plugins` gives each plugin's module in `ui`, a path under the API's
base, tagged with its digest (`/v1/plugins/notes/ui.js?v=…`), or null. The file must be a `.js` or `.mjs` file of at
most 1 MiB inside the plugin's regular package (one with an `__init__.py`; under a namespace package such as `acme`,
the first regular one, `acme.notes`), or startup stops with a `PluginError`. It is read once, at startup: restart the
server after editing it.

A page loads them after sign-in, since listing the plugins needs a user, with
`loadPluginUi({ client, registry, locale })` from `@open-scheduler/core` or `@open-scheduler/elements`. It imports
each module once per registry and calls its default export's `register(registry, context)`, where `context` is
`{ client, translator, locale }`. A module that fails to load or throws is in the answer's `failed` and warned about
on the console, and the page keeps working; calling it again, after a user switch or a change of language, adds
nothing twice. So `register` runs once, and its `context` stays the first call's, in the first call's language: a
contribution takes the translator and locale from the context it's given when it runs (a field editor's, a settings
panel's), never from the one `register` kept. The answer's `listed` is false when the plugins couldn't be listed (before sign-in, or offline), so the
page can try again later.

```js
import { createApiClient, defaultRegistry, loadPluginUi } from '@open-scheduler/elements';

const client = createApiClient({ baseUrl: '/scheduler' });
const { failed } = await loadPluginUi({ client, registry: defaultRegistry, locale: 'de' });
```

A host that wraps the API's mount in its own sign-in lets `/v1/plugins/*/ui.js` through without it, as it does
calendar feeds (section 14). An embedded host whose pages come from another origin than the API's adds CORS for these
modules itself, and the API's origin to its content security policy's `script-src`; an app that serves both from one
origin needs neither.

**Settings panels.** The point `settingsPanels` adds a panel to the host's settings screens instead of to an element:
the tenant's (`scope: 'tenant'`), a workspace's (`'workspace'`) or the user's own (`'user'`). Panels are an element and
a function, so any host can show them, with React or without:

```js
registry.add('settingsPanels', {
  id: 'notes.settings',
  plugin: 'notes',
  requires: 'notes',
  scope: 'tenant',
  title: 'notes.settings.title', // a message key, or a plain string
  mount(element, context) {
    // context: { client, translator, locale, workspaceId?, onReload? }; build the panel in element with textContent
    const note = document.createElement('p');
    note.textContent = context.translator.t('notes.settings.help');
    element.append(note);
    return () => {}; // called once, when the panel is unmounted
  },
});
```

A host lists the panels of a scope with `registry.list('settingsPanels', names)`, where `names` are the server's
active plugins (for `requires`), keeps those of its `scope`, and mounts each into a box of its own with
`mountSettingsPanel(registry, panel, element, context)`, which answers the function that unmounts it. A workspace's
panel gets the workspace in `context.workspaceId`. A panel saves through its plugin's own routes. One whose `mount`
throws is logged once and leaves its box empty.

A host that changes what a panel shows itself, beside the panel, gives `onReload(read)` in its context: the panel hands
it a function that reads its data again, and calls the function it answers at its cleanup. The host calls every `read` it
was handed after such a change. The calendar feeds' panel (section 14) does so; the hook is optional on both sides.

The demo host's UI plugin, [`src/demo_host/ui.js`](../examples/fastapi/src/demo_host/ui.js), is the UI module of its
server plugin. It shows each allocation's ticket on its bar and in its tooltip, lists and adds a booking's comments from
its menu, and adds a panel to the organization's settings, which the demo's settings page (`/demo/settings`) shows.

## 14. Exporting

Two built-in plugins send data out: `csv` exports bookings, resources and quota balances as CSV files, and `ics` serves
calendar feeds that calendar apps subscribe to. They come with the library and are on unless you switch them off
(`disabled_plugins=("csv", "ics")`), and `GET /v1/plugins` lists them. `ics` needs one more method on your hooks,
below.

**CSV.** Signed in, as the other routes are:

| Route | Rows |
|---|---|
| `GET /v1/plugins/csv/bookings?workspace_id&from&to` | one per booking and resource; `status`, `booking_type_id` and `resource_id` filter them |
| `POST /v1/plugins/csv/bookings?workspace_id&from&to` | the same for `{"resource_ids": [...]}` in the body (1 to 10,000), when they are too many for an address |
| `GET /v1/plugins/csv/resources?workspace_id` | one per resource in the workspace's tree; without `workspace_id`, every resource of the tenant |
| `GET /v1/plugins/csv/balances?quota_id&date` | one per subject of the quota, as `GET /v1/quotas/{id}/balances` gives them; the column titled "Used" is without what is only requested, which has its own (with `headers=keys`, `used` holds both, as there) |

Each also takes:

- `locale` (`en`, `de`) for the column titles and texts; a capacity unit is in that language too, if its resource type
  has it in it, and is always the one `capacity_unit` string with `headers=keys`
- `headers=labels` (the default: column titles in the language) or `headers=keys` (stable keys, for programs)
- `delimiter=semicolon`, which German spreadsheets expect (a comma by default)
- `decimal`: `point`, or `comma`, the default with semicolons, so a German spreadsheet reads `7,5` hours as a number
- `time_zone` for the times, the workspace's by default
- `guard`: on by default with `headers=labels`, a text cell that starts with `=`, `+`, `-`, `@`, a tab or a carriage
  return gets a leading `'`, so a spreadsheet doesn't run it as a formula. Output for programs (`headers=keys`) has it
  off, so their data arrives unchanged. A request a browser may have sent by itself (with cookies, or one another
  site or a link started, as `Sec-Fetch-Site` says) always gets it on, so a link can't fetch a signed-in user's
  file unguarded: a program turns it off with a token and no cookies.

A user exports what a list read gives them: bookings they may not view are left out, and so are the private fields
they may not see. A field's column is there all the same, empty. "Booked for" and "Created by" say the name of the
user's person row, else the one your `get_users` hook gives, asked for all of a page's people together, else the id;
the ids have columns of their own (`booked_for_id`, `created_by_id`). Files are UTF-8 with a byte-order mark, so
spreadsheets read them as UTF-8. More than 50,000 rows answers 422 `csv.too_many_rows` before anything is sent;
`CsvPlugin(max_rows=…)` changes the limit. Continuing the example:

```python
import csv
import io

exporting = create_app("sqlite:///scheduler.db", HeaderHooks(), run_jobs=False)  # csv and ics are built in
february = {"workspace_id": str(team.id), "from": "2027-02-01T00:00:00+01:00", "to": "2027-02-08T00:00:00+01:00"}


def rows(text: str) -> list[dict[str, str]]:
    return list(csv.DictReader(io.StringIO(text.removeprefix("\ufeff"))))  # after the byte-order mark


with TestClient(exporting) as client:
    answer = client.get("/v1/plugins/csv/bookings", params=february, headers=as_alice)
    print(answer.headers["content-type"])  # text/csv; charset=utf-8
    exported = rows(answer.text)
    print([row["Booking type"] for row in exported])  # ['Vacation', 'Sick leave']
    print(exported[1]["Start"], exported[1]["Note"])  # 2027-02-04 00:00 Back on Friday
    for_dana = client.get("/v1/plugins/csv/bookings", params={**february, "headers": "keys"}, headers=as_dana)
    print([(row["type"], row["start"]) for row in rows(for_dana.text)])  # [('Vacation', '2027-02-01 00:00')]
```

Dana, a viewer of Team, doesn't get Bob's sick day: she may not view it.

**Importing resources.** `POST /v1/plugins/csv/resources/import` takes back the resource export's file exported with
`headers=keys` (the import reads column keys, not titles), or any CSV of those columns, and creates and updates one type's resources:

- `csv`: the file as text (comma or semicolon; an Excel `sep=;` first line is understood), at most 5,000,000
  characters and 5,000 rows; the request's body may be up to 6 MiB, so a file mostly in non-Latin scripts reaches that
  first
- `resource_type_id`, and `match`: how a row finds its resource, `external_id` or the key of a `unique` field of the
  type (text compared ignoring case)
- `columns`: your file's headers mapped to the import's (`{"Number": "external_id", "Full name": "name"}`)
- `workspace_id`: the `path` column then places each resource in that workspace's tree, under the groups the path
  names (`Engineering / Backend`), making those it lacks; an empty path leaves a placed resource where it is. A path
  names at most 10 groups (`csv.path_too_deep`), an import makes at most 500 (`csv.too_many_groups`), and a tree is at
  most 20 levels deep (`node.too_deep`)
- `dry_run`: check every row and keep nothing

The columns are `external_id`, `name` (required), `path`, `capacity`, `description` and `field.<key>`; the export's
others (`resource_id`, `type`, `unit`, `calendar`, `user_id`) are read and left alone, as are `principals` and `image`
fields. Headers are trimmed and the fixed ones match ignoring case. Numbers take `.` or `,`, dates `2027-03-01` or
`01.03.2027`, booleans `true`/`false`, `yes`/`no`, `ja`/`nein` or `1`/`0`, selects an option's value or label (several
joined by `;`), and a `resource` field another row's key, an existing resource's, or an id. An empty cell clears its
value; a column the file doesn't have keeps what's stored; a cell the export guarded (`'=…`) loses the `'`.

Every row is checked as the caller, with `resource.write` (and `node.write` to place it), in one transaction: either
every row is kept, or none, when any row has an error. The answer is 200 either way: `applied`, and per row its number
(`row`, from 1 among the data rows), its `outcome` (`create`, `update`, `unchanged` or `error`), the `resource_id`, and
its `errors`, each a `code` such as `csv.duplicate_key`, `csv.row_length`, `csv.other_type` or a field's own, with the
`column` it's in. A resource whose matching value the caller may not read, such as a private field, counts as not
there, so the import tells nothing a create wouldn't. A file that can't be read, has too many rows or columns that
don't fit is 422 before any row. In a plugin, `open_scheduler.data_out.csv_import.import_resources(session, …)` does
the same inside your own write.

On PostgreSQL, imports of one type take turns, their dry runs too, and whoever books or edits a resource that an import
changes waits until it ends; the resources it leaves as they are stay free. A plugin that imports several types' files
in one write first calls `hold_for_import(session, [(type_id, csv), …])` of the same module, so that a booking of
resources from two of the files waits for the import, and never the two for each other.

A plugin that writes many rows of its own does it best together: `create_many` and `update_many` of
`session.resources`, and `create_many` and `move_many` of `session.nodes`, check each row as the single calls do and
take a few queries for all of them, so whoever waits for the write waits less.

**Calendar feeds.** A feed is a user's bookings as a calendar at a secret address, which Google Calendar, Outlook or
Apple Calendar subscribe to. Nobody signs in when they fetch it, so the address is the key. Its secret is shown once,
when the feed is made or rotated, and stored hashed; it reads that one feed and nothing else, and isn't a token for the
API. Signed in:

- `POST /v1/plugins/ics/feeds` makes one: `name`, `workspace_ids` (none means every workspace the owner may view),
  `mine` (only bookings the owner made, that are for them or on their row; on by default), `for_me` (only those that are
  for them or on their row, not what they made for others; off by default), `resource_ids`, `booking_type_ids`,
  `statuses`, `details`, `include_private` and `locale`
- `GET /v1/plugins/ics/feeds` lists your feeds; with `?all=true`, a tenant admin's lists everyone's
- `PATCH` and `DELETE /v1/plugins/ics/feeds/{id}` change and remove one, and `POST …/{id}/rotate` gives it a new
  address. The old address answers 404 at once. A tenant admin may delete anyone's feed, to revoke it.
- a host ends a person's addresses where it ends their other credentials, in its own write transaction:
  `IcsPlugin.revoke_addresses(session, user_id)` ends every feed address the user owns, in every tenant, and keeps
  the feeds (the app calls it on a password reset and when it disables an account). Where your user ids are unique only
  within a tenant, name it, `revoke_addresses(session, user_id, tenant_id="acme")`, or another tenant's user of the same
  id loses theirs too

A feed is busy/free by default: every booking is "Busy" and nothing else. With `details`, an event says its type and
resources, its description and the custom fields the owner may see, and a booking the owner may not view in detail is
its private block, as on the timeline. Private data stays home unless you allow it: a feed's events go to a third party,
the subscriber's calendar provider, and sick leave is health data. So even with `details`, a booking of a private type
is only its label and private fields are left out, unless the feed has `include_private`. That needs
`workspace.view_private` in each of the feed's workspaces, and `IcsPlugin(allow_private=True)`; by default it answers
422.

**`get_user`.** A feed is read as its owner is now, with their current groups and roles, long after they made it and
without a request from them. So `ics` needs one more method on your hooks, `get_user(tenant_id, user_id)`: the user as
`get_current_user` would give them, or None for one who's gone, whose feeds then answer 404. Without it, `ics` leaves
itself out: `GET /v1/plugins` doesn't list it and its routes aren't served. `AllowAll`, for scripts and tests, takes any
id as a user. Plugins ask through `scheduler.get_user(tenant_id, user_id)`. Continuing the example:

```python
from open_scheduler.data_out import IcsPlugin


class FeedHooks(HeaderHooks):  # for this example only, as HeaderHooks is
    def get_user(self, tenant_id: str, user_id: str) -> User | None:
        return {user.id: user for user in (alice, bob, dana)}.get(user_id)  # as your app knows them now


feeding = create_app(
    "sqlite:///scheduler.db",
    FeedHooks(),
    plugins=[IcsPlugin(past_days=7)],  # in place of the built-in, with a setting of its own
    run_jobs=False,
    clock=lambda: datetime(2027, 1, 25, tzinfo=BERLIN),  # fixed, so that this example's dates stay in the window
)


def summaries(calendar: str) -> list[str]:
    return [line.removeprefix("SUMMARY:") for line in calendar.splitlines() if line.startswith("SUMMARY:")]


with TestClient(feeding) as client:
    made = client.post("/v1/plugins/ics/feeds", json={"name": "Bob", "workspace_ids": [str(team.id)]}, headers=as_bob)
    feed = made.json()
    print(made.status_code, feed["path"].startswith("/v1/plugins/ics/f/"))  # 201 True
    print(summaries(client.get(feed["path"]).text))  # ['Busy', 'Busy', 'Busy']
    client.patch(f"/v1/plugins/ics/feeds/{feed['id']}", json={"details": True}, headers=as_bob)
    print(summaries(client.get(feed["path"]).text))  # ['Vacation: Bob', 'Absent', 'On call: Bob']
    print("url" in client.get(f"/v1/plugins/ics/feeds/{feed['id']}", headers=as_bob).json())  # False
    private = client.patch(f"/v1/plugins/ics/feeds/{feed['id']}", json={"include_private": True}, headers=as_bob)
    print(private.status_code, [error["code"] for error in private.json()["errors"]])  # 422 ['ics.private_not_allowed']
    rotated = client.post(f"/v1/plugins/ics/feeds/{feed['id']}/rotate", headers=as_bob).json()
    print(client.get(feed["path"]).status_code, client.get(rotated["path"]).status_code)  # 404 200
```

The feed shows Bob's bookings from 7 days back, so not his January vacation. His sick day is "Absent" even with
details, because the feed doesn't have `include_private`.

The defaults are `IcsPlugin(past_days=30, future_days=365, max_events=5_000, max_feeds_per_user=50,
allow_private=False)`: a feed shows the bookings from 30 days back to 365 ahead (at most 400 days together), and at most
5,000 of them, those nearest to now. Making or rotating a feed answers `url`, built from the request's own URL, and
`path`, relative to the API's mount, for a host behind a proxy that knows its public address better.

**Serving feeds.**

- If you wrap the mount in your own sign-in, such as a middleware that answers 401 without a session, let
  `/v1/plugins/ics/f/` through: calendar apps send no cookies. The rest of the mount still asks your hooks who the user
  is.
- Access logs record paths, and a feed's path is its key: keep your access logs private, or leave the paths under
  `/v1/plugins/ics/f/` out of them.
- Calendar apps refresh on their own schedule. A feed asks for every 15 minutes, but Google refreshes subscriptions
  every few hours and ignores that, so a change may take that long to show. A fetch answers with an `ETag` and
  `Cache-Control: private, max-age=300`, and a matching `If-None-Match` gets 304.

**In plugins.** A plugin that sends bookings elsewhere names a private block as the timeline and the feeds do:
`private_block_id(booking_id)`, from `open_scheduler.plugins`, is the block's id, which doesn't reveal the booking's.

**In the UI.** `@open-scheduler/elements` brings a UI plugin for each. "Export CSV" (`csv.export`) saves the bookings of
the period shown, all of it, in the view's language and time zone. "Subscribe" (`ics.subscribe`) makes a feed of the workspace
and shows its address once, with a copy button and a link that opens a calendar app. A page that runs it itself can have
its dialog start with everyone's bookings instead of one's own: `feed: { mine: false }` in the context. Each shows only where
`GET /v1/plugins` lists its server plugin. A toolbar action of yours with the same id takes the built-in's place:

```ts
import { defaultRegistry } from '@open-scheduler/core';

defaultRegistry.use({
  name: 'my-export',
  register(registry) {
    registry.add('toolbarActions', {
      id: 'csv.export', // in place of the built-in "Export CSV"
      plugin: 'my-export',
      requires: 'csv',
      label: 'ui.csv.export',
      run(ctx) {
        window.open(`/reports/bookings?workspace=${ctx.workspaceId}`); // a report page of your own
      },
    });
  },
});
```

"Export CSV" fetches the file through the element's API client, so cookies and sign-in by header both work. When the API
is on another origin, CORS hides the file's name in `Content-Disposition` unless the API's answers say
`Access-Control-Expose-Headers: Content-Disposition`; without it the file is saved as `bookings.csv`. To report a
refused or failed request as the built-ins do, `@open-scheduler/core` exports `problemFromResponse(response, body)` and
`networkProblem(error)`, whose problems the translator's `formatProblem` puts in words.

The `ics` UI plugin also adds a panel to the user's settings (`settingsPanels`, id `ics.feeds`, scope `user`): the
user's feeds, each with its workspaces, what it shows and when a calendar app last fetched it, and two buttons, each
asking first in the panel. "New address" rotates the feed: the old address stops working, and the new one shows once,
with the same copy button and link as "Subscribe". "Delete" removes the feed. The Open Scheduler app shows it beside an
organization's settings, with buttons under it that run `ics.subscribe`, yours if you replaced it, for the calendars the
person sees: `ctx.range` is null there. A host of its own mounts it as any panel (section 13). After making a feed beside
it, the host has it read its list again through `onReload`; each row's `data-row` is its feed's id.

A settings screen needn't load the timeline for these panels: `@open-scheduler/elements/plugins` exports `csvUi` and
`icsUi` without Bryntum or the elements, and registers nothing. Put them on the registry your settings read
(`registry.use(icsUi)`); the main entry puts the same plugins on the default registry when it loads.

A screen of your own that downloads the exports uses the helpers "Export CSV" does, from the same entry:
`csvQuery(locale)` gives the query's `locale`, and `delimiter: 'semicolon'` for German; `attachmentName(header)` reads
the file's name from a `Content-Disposition` (`filename*` first, else `filename`, else `undefined`); and
`saveDownload(blob, name)` saves a `Blob` under that name through an `<a download>` in the document.

## 15. Templates

A template is a workspace's setup as a JSON document: the workspace, its calendars, resource types, resources and tree,
booking types, quotas, blocked periods, roles, and a few sample bookings. Plugins ship them in packs, a tenant admin
makes a workspace from one in one request, and any workspace exports back into one.

**The format.** A document has `"format": 1`, a `name` and a `description`, `parameters`, and sections in the shapes of
the API's inputs: `workspace` (required), `calendars`, `resource_types`, `resources`, `tree`, `booking_types`, `quotas`
(each with optional `allowances`), `blocked_periods`, `assignments` (a preset role for a principal in the new
workspace) and `bookings`. Items name what they point at where the API takes ids (`type`, `calendar`, `parent`,
`booking_types`, `nodes`, and a booking type's and a `resource` field's `resource_types`, a rule's `resources`), and
workspace-scoped items take no `workspace_id`. A resource's `resource` field holds a `$ref` to another resource. In place of a value, an item may have:

- `{"$ref": "<ref>"}`: the id of another item of the document, which has that `ref`. Refs are unique in the document,
  and an item comes after what it names, but a booking type's overlap rule may name any type, itself included.
- `{"$param": "<key>"}`: a parameter's value. `parameters` are field definitions, so values are checked as custom
  fields are, and a missing optional one leaves the property out.
- **Localized text**, `{"en": "Room", "de": "Raum"}`, for any name, label, description, private label, category or
  resource type's capacity unit: applying picks the request's `locale`, then English, then the first one given. A
  capacity unit keeps all its languages instead, for each reader to see their own, and may have a singular in each
  ([section 5](#capacity-units)).
- `{"$relative": {"days": 1, "time": "10:00"}}`, for a time in `bookings` and `blocked_periods`: that time on the day
  `days` after the template is applied, in the workspace's zone (at the first moment the clocks show it).

A document is at most 1 MiB, with at most 1,000 items per section and 500 bookings. `metadata` is copied as it is.

**Packs.** A plugin's `templates()` hook returns `Template(name, document)`: the name `<plugin>.<template>`, and the
document as a dict or as a `Path` to a JSON file. Startup checks each one's structure, refs and parameters, so a broken
pack fails there; the rest is checked when it's applied.

**Applying.** `GET /v1/templates` lists the packs' templates for any signed-in user, with their `id`, `name`,
`description` and `parameters` in the `locale` asked for, and the `product` whose workspace a template makes (null for
the others); `GET /v1/templates/{id}` gives one. `POST /v1/templates/apply` takes
`template` (a pack's id, or a whole document), `parameters`, `locale`, `dry_run` and `samples`:

- It needs `tenant.admin`, and every permission doing the same by hand would, such as giving the roles.
- It makes everything in one write, through the same services as the routes, so every check they make applies: all of
  it is made, or on any error nothing is. Errors are 422 with paths into the document
  (`template.booking_types.2.rules.0.max`) or the parameters (`parameters.seats`); an error about a value a
  `$param` put into the document is the parameter's, at `parameters.<key>`.
- Sample bookings are best effort: each is made in a savepoint, and one that a rule or the capacity check rejects is
  left out with a warning (`left_out: true`); the others go on. A sample the template got wrong itself, such as a field
  value its type refuses, fails the apply. `samples: false` makes none.
- `dry_run: true` answers 200 with what it would make, and keeps nothing. Otherwise it's 201, with the new
  `workspace`, its `refs` (each ref's id) and the `warnings`.

`POST /v1/templates/describe` takes a whole document or an installed template's name as `template`, a `locale`, and
optionally `parameters`, and answers its `name`, `description` and `parameters` in that language, after the checks
`apply` makes (422 with paths into `template`; `reference.not_found` for a name no installed template has; a refused
value at `parameters.<key>`). It also answers `preview`, what applying it would make, as facts, not sentences, for a
screen to word in its own language: the workspace (name, time zone, views); the resource types (name, fields, how many
resources); the tree to three levels, then how many nodes are left out; the booking types (name, color, granularity,
approval stages, the quotas that count them, and each rule's `kind` and `settings`, a plugin's rule by its kind's
name); the quotas, blocked periods (a `$relative` time as the instant applying the template now would make, in the
workspace's zone) and role assignments; and how many sample bookings. With `parameters`, the preview
is the template as it would be made with them (its time zone, the names `$param` gives). Any signed-in user may ask,
and it reads and writes nothing of the tenant: a screen that takes a template file shows the file's parameters and
what it makes, before anyone applies it.

**Records the tenant shares.** Calendars, resource types and resources belong to the tenant, not to a workspace. An
item of those sections that names one of the tenant's records by `id` or `external_id` uses that record as it is,
without changing it or checking the item's other properties against it. Without a match, the record is made with a new
id, never with the `id` the item gives, and the `external_id` it gives. Matching reads within the tenant only: another
tenant's ids find nothing. A pack whose people have external ids, applied twice, makes one set of people. A calendar
used as it is though the item asks for another time zone or other holidays (a second pack applied with another
country) adds a `template.shared_kept` warning at the item: change that calendar if it should follow.

**Exporting.** `GET /v1/workspaces/{id}/template` gives a workspace's setup as a template, for `workspace.admin`: the
workspace, its booking types, quotas and blocked periods, the tree's groups, and the resource types and calendars its
resources use. With `resources=true`, the resources and their places in the tree too, with the fields the user may see;
`locale=de` writes every text as `{"de": …}` (a capacity unit in several languages keeps them). Never bookings, roles, quotas' allowances and grants (those are people's
data), or a resource's user. Without resources, a group under a resource's node takes its place, and a blocked period
on a resource's node is left out. Calendars, resource types and resources keep their `id` and `external_id`, so
applying the export in the same tenant uses them again; the workspace's own items get refs made from their names, and
no ids. That gives the round trip: applying an export gives a workspace whose export is the same. Continuing the
example, with a pack of one template:

```python
from open_scheduler.plugins import Template

WEEKDAYS = {day: [{"start": "08:00", "end": "18:00"}] for day in ("mon", "tue", "wed", "thu", "fri")}
MEETING_ROOMS = {
    "format": 1,
    "name": {"en": "Meeting rooms", "de": "Besprechungsräume"},
    "parameters": [
        {"key": "seats", "label": {"en": "Seats per room", "de": "Plätze pro Raum"}, "type": "number", "required": True}
    ],
    "workspace": {"name": {"en": "Meeting rooms", "de": "Besprechungsräume"}, "time_zone": "Europe/Berlin"},
    "calendars": [{"ref": "office", "name": "Office hours", "time_zone": "Europe/Berlin", "weeks": [{"days": WEEKDAYS}]}],
    "resource_types": [{"ref": "room", "external_id": "room", "name": "Room", "calendar": {"$ref": "office"}}],
    "resources": [
        {"ref": "room_a", "external_id": "room-a", "type": {"$ref": "room"}, "name": "Room A", "capacity": {"$param": "seats"}},
        {"ref": "room_b", "external_id": "room-b", "type": {"$ref": "room"}, "name": "Room B", "capacity": {"$param": "seats"}},
    ],
    "tree": [{"label": "Building A", "children": [{"resource": {"$ref": "room_a"}}, {"resource": {"$ref": "room_b"}}]}],
    "booking_types": [
        {"ref": "meeting", "name": "Meeting", "granularity": "minute", "minute_step": 30,
         "rules": [{"kind": "duration", "max": "PT4H"}, {"kind": "working_time"}]}
    ],
    "assignments": [{"preset": "member", "principal": {"kind": "everyone"}}],
    "bookings": [
        {"type": {"$ref": "meeting"}, "resources": [{"$ref": "room_a"}],
         "start": {"$relative": {"days": 1, "time": "10:00"}}, "end": {"$relative": {"days": 1, "time": "11:00"}}},
        {"type": {"$ref": "meeting"}, "resources": [{"$ref": "room_b"}],
         "start": {"$relative": {"days": 3, "time": "14:00"}}, "end": {"$relative": {"days": 3, "time": "15:30"}}},
    ],
}  # fmt: skip


class RoomsPlugin:
    OPEN_SCHEDULER_NAME = "rooms"
    OPEN_SCHEDULER_REQUIRES = ">=0.2.0.dev0,<0.3"

    @hookimpl
    def templates(self) -> list[Template]:
        return [Template("rooms.meeting_rooms", MEETING_ROOMS)]  # or a Path to a JSON file


templating = create_app(
    "sqlite:///scheduler.db",
    HeaderHooks(),
    plugins=[RoomsPlugin()],
    run_jobs=False,
    clock=lambda: datetime(2027, 2, 5, 12, tzinfo=BERLIN),  # a Friday: the first sample falls on Saturday
)
with_resources = {"resources": "true"}

with TestClient(templating) as client:
    templates = client.get("/v1/templates", params={"locale": "de"}, headers=as_alice).json()
    listed = next(t for t in templates if t["id"] == "rooms.meeting_rooms")  # beside any installed pack's
    print(listed["id"], listed["name"], [p["label"] for p in listed["parameters"]])  # rooms.meeting_rooms Besprechungsräume ['Plätze pro Raum']
    body = {"template": "rooms.meeting_rooms", "parameters": {"seats": 6}}
    dry = client.post("/v1/templates/apply", json={**body, "dry_run": True}, headers=as_alice)
    print(dry.status_code, dry.json()["workspace"]["name"])  # 200 Meeting rooms
    applied = client.post("/v1/templates/apply", json=body, headers=as_alice).json()
    print([(w["path"], w["code"], w["left_out"]) for w in applied["warnings"]])  # [(['template', 'bookings', 0], 'booking.outside_working_time', True)]
    rooms_id = applied["workspace"]["id"]
    week = {"from": "2027-02-08T00:00:00+01:00", "to": "2027-02-13T00:00:00+01:00"}
    timeline = client.get(f"/v1/workspaces/{rooms_id}/timeline", params=week, headers=as_alice).json()
    print([(b["start"], b["end"]) for b in timeline["bookings"]])  # [('2027-02-08T13:00:00Z', '2027-02-08T14:30:00Z')]
    exported = client.get(f"/v1/workspaces/{rooms_id}/template", params=with_resources, headers=as_alice).json()
    print([(r["ref"], r["id"] == applied["refs"][r["ref"]]) for r in exported["resources"]])  # [('room_a', True), ('room_b', True)]
    again = client.post("/v1/templates/apply", json={"template": exported}, headers=as_alice).json()
    copy = client.get(f"/v1/workspaces/{again['workspace']['id']}/template", params=with_resources, headers=as_alice)
    print(copy.json() == exported, again["refs"]["room_a"] == applied["refs"]["room_a"])  # True True
```

The first sample is left out: on Saturday the rooms' office hours have no time. The export carries the rooms' ids, so
applying it uses the same rooms, and the copy's export is the same document. In Python, `s.templates` has the same four:
`list(locale)`, `get(id)`, `apply(TemplateApplyIn(...))` and `export(workspace_id, resources=..., locale=...)`.


### Anchored dates and parameter defaults

A sample on "the current week's Wednesday" or a blocked period over "the coming turn of the year" can't be a fixed
number of days from today. `$relative` takes an `anchor`, `day`, `week`, `month` or `year`: the start of the current
one, in the workspace's zone, and then `years`, `months` and `days` from there (at most 10, 120 and 3,660 either way),
and the `time`. `"anchor": "week"` starts at the first day of the week of the apply request's `locale` (`en`: Sunday;
`de` and `en-GB`: Monday; `ar-EG`: Saturday), so `"days": 3` is a Wednesday in English and a Thursday in German, never
a weekend day. A month that's too short for the day lands on its last day.

A parameter may have a `"default"`, checked like any value: applying without the parameter uses it, and
`GET /v1/templates` and `POST /v1/templates/describe` give the template's `defaults` (`GET /v1/templates/{id}` gives
the document itself, with a `default` on each parameter), so a
form can show them filled in. A parameter sent as `null` is left out, default and all. Continuing the example, on the
same Friday:

```python
from typing import Any

ANCHORED = {
    "format": 1,
    "name": "Room checks",
    "parameters": [
        {"key": "time_zone", "label": "Time zone", "type": "text", "required": True, "default": "Europe/Berlin"}
    ],
    "workspace": {"name": "Room checks", "time_zone": {"$param": "time_zone"}},
    "booking_types": [{"ref": "check", "name": "Check"}],
    "blocked_periods": [
        {"name": "Weekly check", "booking_types": [{"$ref": "check"}],
         "start": {"$relative": {"anchor": "week", "days": 3, "time": "09:00"}},
         "end": {"$relative": {"anchor": "week", "days": 3, "time": "10:00"}}},
        {"name": "Turn of the year", "booking_types": [{"$ref": "check"}],
         "start": {"$relative": {"anchor": "year", "years": 1, "days": -8}},
         "end": {"$relative": {"anchor": "year", "years": 1, "days": 1}}},
    ],
}  # fmt: skip


def periods(answer: dict[str, Any]) -> list[tuple[str, str]]:
    query = {"workspace_id": answer["workspace"]["id"]}
    listed = client.get("/v1/blocked-periods", params=query, headers=as_alice).json()["items"]
    return [(p["start"], p["end"]) for p in listed]


with TestClient(templating) as client:
    described = client.post("/v1/templates/describe", json={"template": ANCHORED}, headers=as_alice).json()
    print(described["defaults"])  # {'time_zone': 'Europe/Berlin'}
    english = client.post("/v1/templates/apply", json={"template": ANCHORED, "locale": "en"}, headers=as_alice)
    print(periods(english.json()))  # [('2027-02-03T08:00:00Z', '2027-02-03T09:00:00Z'), ('2027-12-23T23:00:00Z', '2028-01-01T23:00:00Z')]
    german = client.post("/v1/templates/apply", json={"template": ANCHORED, "locale": "de"}, headers=as_alice)
    print(periods(german.json()))  # [('2027-02-04T08:00:00Z', '2027-02-04T09:00:00Z'), ('2027-12-23T23:00:00Z', '2028-01-01T23:00:00Z')]
```

The week's check falls on Wednesday in English and on Thursday in German; the turn of the year is the same in both.

### Products

A plugin can also offer **products**: complete systems an organization adds in one step, each a template plus a
wizard, roles, pages and its own notice texts. `session.products.activate(product_id, answers)` makes a product's
workspace (its `workspace.product` set, its external id `product:<id>`), its roles and its records in one write, and a
second call changes nothing. Writing one is in [the developer guide](developers/products.md).

## 16. The elements

The five elements (section 8) come in the same bundle and package. Each calls the API with the
browser's cookies, or with the headers its `getHeaders` property returns, e.g. `() => ({ Authorization: 'Bearer …' })`;
never put a token in an attribute. Each dispatches DOM events that bubble out of its shadow root.

### The booking form

`<os-booking-form>` edits one booking, new or existing, on any page:

```html
<os-booking-form api-base="/scheduler" workspace="WORKSPACE-ID" locale="de"></os-booking-form>
<os-booking-form api-base="/scheduler" workspace="WORKSPACE-ID" booking="BOOKING-ID"></os-booking-form>
```

`<os-timeline>` opens the same form in a dialog. A double click on a bar, Enter on a focused bar, or Edit in its menu,
opens that booking.
Drawing a bar, or a double click on an empty spot, opens a new booking with that resource and time; closing the form
without saving takes the drawn bar away again. While the form is open, live changes to its booking wait, and the
timeline's `os-booking-saved` and `os-booking-deleted` come from what the form saved.

| Attribute | Meaning | Default |
|---|---|---|
| `api-base` | where you mounted the API (required) | |
| `workspace` | the workspace's id (required) | |
| `booking` | the booking to open; without it, the form makes a new one | |
| `series` | a series to open instead (see "Repeating bookings" below) | |
| `booking-type` | a new booking's type | the workspace's first |
| `resources` | a new booking's resources: ids, separated by commas | none |
| `start` | a new booking's start: ISO 8601 with its offset, such as `2026-12-14T09:00:00+01:00` | now, on the type's grid |
| `end` | a new booking's end, likewise | an hour after the start, on the type's grid |
| `locale` | `en` or `de` | `en` |
| `time-zone` | the zone to show times of day in: an IANA name, or `local` for the browser's | the workspace's |
| `credentials` | `same-origin`, or `include` for an API on another origin that needs cookies | `same-origin` |

| Property | Meaning |
|---|---|
| `draft` | a partial booking to start a new one from, as the API spells it (`booking_type_id`, `resources`, `start`, `end`, `fields`, `description`, `booked_for`, `tentative`, and `rule`, an RFC 5545 rule the Repeat section opens with, in the workspace's zone); it wins over the attributes |
| `registry` | the UI registry whose field editors and texts the form uses (section 13); `defaultRegistry` unless set |
| `getHeaders` | extra request headers, as above |
| `readOnly` | show the booking without editing it, and without its status buttons |
| `edited` | read only: whether something was entered that closing the form would lose; a page with the form in a dialog of its own can ask before it closes it |
| `saving` | read only: whether what was entered is being sent; such a page keeps the form open until the answer |
| `context` | a view's controller and read, so the form doesn't read the workspace again; `<os-timeline>` sets it |

| Event | `detail` |
|---|---|
| `os-booking-saved` | `{ booking, warnings, created }`: Save, or a status button such as Approve; the form then shows the saved booking |
| `os-booking-deleted` | `{ id }` |
| `os-series-saved` | `{ series, created }`: a new series, a change to one (after a schedule change, `series` is the new series), or a series' status button; `series` holds its bookings and the dates it skipped |
| `os-series-deleted` | `{ id }`: the series and its dates that hadn't started are gone |
| `os-close` | `{}`: the user pressed Close; nothing was saved since the last `os-booking-saved`. In the dialog a view opens, that or Escape asks first when something was entered |
| `os-error` | `{ problem, message }`: the form couldn't load, e.g. the booking is gone |
| `os-draft-change` | `{ bookingType, resources }`: the booking type or the picked resources changed, and once when the form has loaded; a page shows what goes with them, such as `<os-balances>` for the one resource picked |

**A booking from a sentence.** With the AI plugin on (see [AI](ai.md#booking-from-a-sentence)),
`POST /v1/plugins/ai/bookings/propose` answers `{draft, labels, check, question, choices}`; its `draft` is the form's
`draft` as it is. A page of your own can put the two together:

```html
<!-- recipe: describe-it -->
<form id="describe"><input name="text" aria-label="Describe a booking" /> <button>Go</button></form>
<p id="asked"></p>
<os-booking-form api-base="/api" workspace="WORKSPACE-ID"></os-booking-form>
<script type="module">
  const form = document.querySelector('os-booking-form');
  document.querySelector('#describe').addEventListener('submit', async (event) => {
    event.preventDefault();
    const text = event.target.querySelector('input').value;
    const workspace_id = form.getAttribute('workspace');
    const response = await fetch('/api/v1/plugins/ai/bookings/propose', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ workspace_id, text, locale: 'en' }),
    });
    const answer = await response.json();
    if (answer.draft) form.draft = answer.draft;
    else document.querySelector('#asked').textContent = answer.question ?? answer.params?.text ?? answer.title;
  });
</script>
```

The form then checks the draft as it opens, as for any new booking; nothing is saved until the person saves it.

What the form shows follows the booking type and what the user may do:

- **When:** first and last day for a `day` type, morning or afternoon for a `half_day` type, and otherwise a date and
  a time on the type's grid, in the workspace's zone. A display zone other than the workspace's is named under the
  pickers.
- **For:** whom the booking is for, when the user may book for others.
- **The type's fields**, then the description. A private field shows on a new booking, since its maker is involved, and
  on an existing one only where `allowed` lists `view_private`; otherwise the form leaves the field alone and never
  sends it.
- **The check:** as the user edits, the form asks the server (a dry run) and shows conflicts, refusals under their
  fields, warnings, and what the booking would use of a quota, with what's left after it.
- **The buttons:** Save, or "Send request" where the type needs approval. "Confirm now" for those who may approve,
  "Save anyway" for those who may override rules, and Approve, Decline, Cancel booking and Delete as `allowed` says.
  When someone else changed the booking meanwhile, the form shows their version with the user's changes on top, to
  check and save again.

**Field editors.** The form edits the core field types (`text`, `number`, `boolean`, `date`, `select`, and
`principals` and `image`) itself. A `boolean` is a checkbox; a required one asks with two radio buttons, Yes and No,
neither picked at first, because "required" means it must be answered: the server takes `false` and refuses a missing
value or null with `field.required`. A UI plugin edits its own field type through the `fieldEditors` point: `create(field, context)` returns an editor with an
`element`, a JSON `value` the form reads and sets, `focus()`, `onChange(listener)`, and optionally `destroy()`. The
`context` holds the form's `locale`, `translator`, `t(code, params)` and `readOnly`. The last editor added for a type
is used; one that throws is skipped and logged, as at the other points. A field type without an editor shows its value
as JSON, with a note, and is read-only where its server plugin isn't installed.

```js
import { defaultRegistry } from '@open-scheduler/elements';

defaultRegistry.use({
  name: 'tickets',
  register(registry) {
    registry.add('fieldEditors', {
      id: 'tickets.ticket',
      plugin: 'tickets',
      requires: 'tickets',
      type: 'tickets.ticket',
      create(field, context) {
        const input = document.createElement('input');
        input.disabled = context.readOnly;
        input.addEventListener('input', () => { input.value = input.value.toUpperCase(); });
        return {
          element: input,
          get value() { return input.value === '' ? null : input.value; },
          set value(value) { input.value = typeof value === 'string' ? value : ''; },
          focus: () => input.focus(),
          onChange: (listener) => input.addEventListener('input', listener),
        };
      },
    });
  },
});
```

**Field values in a form of your own.** `@open-scheduler/elements/fields` has the form's field editors without Bryntum
or an element, for a screen that edits custom field values elsewhere, such as an admin's resource:
`buildField(field, { registry, serverPlugins, initial, context, document })` gives the field's `editor` (a plugin's from
the registry, else the core type's, else the JSON fallback), its `source`, a `note` for a missing editor or a plugin
that's off (then the editor is read-only), `read()` and `destroy()`. `CORE_FIELD_TYPES` lists the core types. A
`resource` field's editor is a choice of the resources its options' `resources` lists (each `{id, name,
resource_type_id}`) of the field's types; without them it shows the stored id, read-only. The Open Scheduler app's
admin screens use it.

**What the user may do.** `GET /v1/me` answers the user, as your `get_current_user` hook gives them, and whether they
are a tenant admin: `{"user": {"id": "bob", "display_name": "Bob", "groups": ["staff"]}, "tenant_admin": false,
"permissions": null}`, or 401 without a user. With `workspace_id`, `permissions` lists what the roles assigned to the user
give them in that workspace, the tenant-wide ones too (404 for a workspace they may not view). It doesn't ask your hook:
use `actions`, below, when your hook or a role map decides.
`GET /v1/workspaces` with `include=actions` adds `actions` to each page: a map from each workspace's id to what the user
may do there, from `book`, `book_others`, `approve`, `override` and `admin`; it asks your hook five times per workspace. The timeline read carries the same `actions`, the
`user`, and, in each booking's `allowed`, `view_private` where the type has private fields and the user may see them.
`actions` and `allowed` are hints for the UI, each asked of your `authorize` hook (section 9); every write is still checked as before.

### Repeating bookings

A new booking, and a series (section 7), show a **Repeat** section after the description:

| Choice | Rule |
|---|---|
| Doesn't repeat | none: a single booking |
| Daily, every N days | `FREQ=DAILY;INTERVAL=N` |
| Weekly on the days ticked, every N weeks | `FREQ=WEEKLY;INTERVAL=N;BYDAY=…` |
| Monthly on day D | `FREQ=MONTHLY;BYMONTHDAY=D` |
| Custom rule | the rule as text, for any rule section 7 accepts |

- **The end:** after a number of times (`COUNT`), or on a date (`UNTIL`, the last day in the series' zone). A series
  needs one. A new series' days are in the workspace's zone, as the server reads them.
- **If some dates collide:** "Don't save" (`on_conflict: fail`, the default) refuses the whole series; "Skip those
  dates" (`skip`) saves the others.
- **The check** is a dry run of the series. It lists the dates the series would make, each skipped date with its
  reason, and each warning once; after a `series.rejected`, each refused date with its reason. Save makes the series
  with `POST /v1/series`.
- **A series** opens with the `series` attribute, or from one of its bookings with "Edit the series". Its type can't
  change. The form sends only what changed, with `PATCH /v1/series/{id}`. A change to the fields, the description, the
  resources or "For" changes every date that hasn't started. A change to the schedule (the rule, the times, the
  dates) ends the series before its next date and starts a new series there with the new schedule: the form says so
  before you save, and then holds the new series. A rule the choices can't show stays as text, and is sent back only
  if you edit it.
- **The buttons** follow what the series read with `include=allowed` says (the timeline read's `series_allowed` when
  the server doesn't say): Approve and Decline, "Cancel the series", and "Delete the series", which asks first and
  deletes the dates that haven't started.
- **A series that has begun** shows its first date, so the form says under the times that changed times need a start
  in the future: the dates that have started stay as they are.
- **A booking of a series** opens on its own, with a note that it's part of a series: a change there changes that date
  only (section 7).

`<os-timeline>` reads its range again after the form saves or deletes a series, and dispatches the form's
`os-series-saved` and `os-series-deleted` itself.

### Views, filtering and grouping

`<os-timeline>`'s toolbar starts with its own controls: Today, Back and Forward, the period's title, the view, "Group
by", and the Filter button. The plugins' buttons follow (section 13). A page with controls of its own sets
`controls="off"` and drives the element through the attributes, properties and events below, which work either way.

**Views.**

| `view` | Shows | Ticks |
|---|---|---|
| `day` | one day | hours |
| `week` | one week, from the locale's first day | days; where the seven nearly fit, they share the width |
| `month` | one month | days |
| `year` | the twelve months of a year | days, at least 3 px wide; in a narrow element the view scrolls |

- **Back and Forward** move by the view's length, and **Today** moves to the period that holds today in the zone
  shown (the `time-zone` attribute's, or the workspace's).
- **Where a week or a month opens:** on its first day, if the day it was opened for (`date`, or today) is on screen
  then. Where the period is wider than the element, it opens as many days later as that day needs to be on screen, and
  today beside it where both fit. Back and Forward always open on the first day. Another view picked in the toolbar
  opens for the same day, or for the first day on screen once the user has scrolled. Until then, the period is placed
  again as the element's width changes.
- **A week's seven days** share the width where they would nearly fit, down to three quarters of a day's usual width, so
  that none is just off the screen, but never narrower than their names in the page's text size. In less room they keep
  their usual width, and the rest of the week is a scroll away.
- **A year wider than the element** opens on 1 January; "Today" shows today in it.
- **The title** names the period: "Wednesday, December 16, 2026", "Week 50, 2026", "December 2026", "2026". A week
  is numbered as the time axis's header numbers it: it starts on the locale's first day, belongs to the year of its
  fourth day, and week 1 is the first with four days in the year. With German's Monday weeks that is ISO 8601, so
  28 December 2026 to 3 January 2027 is "Woche 53, 2026".
- **Scrolling:** the day, week and month views scroll on without end, and the title follows what's visible. The year
  view doesn't: Back and Forward move by a year, so a read never asks for more than its limit of 400 days.
- **Zooming** is the browser's: the wheel with Ctrl and a trackpad's pinch do over the timeline what they do elsewhere.
- **Leaving the year view** for another opens the period of the day the year was opened around (the month shown before,
  the page's `date`, or today after "Today"), if it's in the year shown; else today's, or the year's first.
- **The attributes** `view` and `date` set where the element starts, and changing either moves it there. The element
  doesn't change its own attributes as the user moves; it dispatches `os-view-change` once the move settles, with the
  `view`, the `date` its period is taken from (`YYYY-MM-DD`, as the `date` attribute takes it), that whole period as
  `start` and `end` (the day, week, month or year the title names, after a move and after a scroll alike), what's on
  screen as `visibleStart` and `visibleEnd` (midnight, where a day ends at the edge), the `groupBy`, and the
  utilization strip's mode (`off`, `percent` or `left`). What's on screen may be a part of the period, or reach past
  it: a page that loads data of its own beside the timeline reads it for that range too. The first render isn't a
  change. Attributes that name the view and the day already shown change nothing, so a page may copy each event back
  into `view` and `date` without undoing the user's scroll. The demo page keeps `view` and `date` in its address this
  way, so a reload comes back to the same place.

**Filtering.** The Filter button shows how many parts of the filter are in use and opens a panel with a search box,
one list for each `select` field of the workspace's resources that isn't private (with "None" for resources without a
value), the workspace's booking types with their colours, "Only mine", and "Clear". The `filter` property reads and
sets the same filter as plain data:

```ts
interface Filter {
  text?: string;                      // resource names and booking descriptions, ignoring case and accents
  fields?: Record<string, string[]>;  // a resource field's key and the values to keep; "" keeps resources without one
  bookingTypes?: string[];            // the ids of the workspace's types to show; absent means all
  mine?: boolean;                     // only the user's bookings, and the rows they're on
}
```

- **A row** shows when it matches every part. For `text`, its name matches, or it holds a booking whose description
  matches; it then shows all its bookings. For `fields`, its value is among the chosen values (a text field matches
  when it contains one). For `mine`, it holds a booking the user is involved in: booked for them, made by them, or on
  their own resource (section 9).
- **A group row** shows while a row inside it does.
- **A booking** shows when its type is among `bookingTypes` and, with `mine`, when the user is involved in it. Busy
  blocks, private blocks and other workspaces' bookings belong to none of the types: they show wherever their row does.
- **Changes** that arrive while a filter is set, live or from the user, are filtered too: a booking moved onto a
  hidden row brings the row in, and a resource renamed into the search shows. A drop onto a row that the filter would
  then hide saves first; the filter applies after it.
- **Another workspace** keeps the text, "Only mine", and the fields and types it has too; it drops the rest, which
  would hide everything for a reason the panel can't show.
- **The page keeps it.** The element doesn't store the filter: `os-filter-change` reports each change the user makes,
  and what another workspace dropped, and a page that wants to keep the filter keeps it. A value that isn't a filter
  counts as none, and a property set before the element is defined applies once it is.

```js
const timeline = document.querySelector('os-timeline');
timeline.filter = JSON.parse(sessionStorage.getItem('timeline-filter') ?? '{}');
timeline.addEventListener('os-filter-change', (event) => {
  sessionStorage.setItem('timeline-filter', JSON.stringify(event.detail.filter));
});
```

**Grouping.** "Group by" offers "Workspace tree" (the default), one entry for each `select` field of the workspace's
resources that isn't private, and "None".

- **By a field**, the rows form a tree of their own: one group per option of the field, in the field's order, then
  "No <label>" (such as "No Department") for resources without a value. Empty groups don't show, and each resource
  appears once.
- **None** lists the workspace's resources by name.
- **Drops:** a drop onto a resource's row goes to that resource in any grouping, and a drop onto a group row is
  refused, as in the tree.
- **Expand all and Collapse all** act on the current grouping. Each grouping keeps its own expanded and collapsed
  groups for as long as the element lives. A search or a filter by field opens the collapsed groups that hold what it
  finds, also when the grouping changes under it.
- **The `groupBy` property** reads and sets the grouping: `tree`, `none` or a field's key. A key that no field has,
  or a private field's, shows the tree, with one warning in the console. Another grouping takes the rows from the
  last read; it doesn't ask the server again.

**The workspace's views.** A workspace's `views` says where its elements start, set by `workspace.admin` (the app's
"Views" section) or a template: `default` (`timeline`, `calendar` or `list`: for the host, since an element doesn't
switch to another), `range` (`day`, `week`, `month` or `year`), `group_by` (as `groupBy`), `utilization` (`off`,
`percent` or `left`) and `host`, an object of the host's own that the library keeps as it is; at most 4 KiB. A PATCH
replaces the whole object, so send `host` back with it. Reads give every key, null where the element keeps its own
default.

- **What wins:** an element's own attribute, then the workspace's `views` from its first read, then the element's
  default. `<os-timeline>` takes `range` as its `view`, `group_by` and `utilization`; `<os-calendar>` takes `range`
  (a narrow screen's agenda and a view the page or the user picked stay); `<os-list>` takes none.
- **One more read:** without a `view` attribute the first read is the month's; when `views.range` is another, the
  element reads its range once more.
- **The user's pick stays:** a later read with other `views` changes only what the user hasn't picked in the toolbar.

```python
from open_scheduler.schemas import WorkspaceViews

with scheduler.session(tenant_id="default", user=alice) as s:
    s.workspaces.update(loans.id, WorkspacePatch(views=WorkspaceViews(range="week", utilization="left")))
    shown = s.workspaces.get(loans.id).views

print(shown.model_dump(exclude_none=True))  # {'range': 'week', 'utilization': 'left'}
```

**Handover on screen.** A booking that's out has a solid left edge (`os-checked-out`); an overdue one is striped red
(`os-overdue`), and the timeline draws its tail from its end up to now, titled "Overdue since …", repainted on the
clock and never a bar of its own. The calendar marks overdue bookings as of its last read and draws no tail. The
booking menu and the form offer "Check out" (from a day before the start, by the page's clock) and "Return" when the
read's `actions` have them; the menu sends at once, and the form, before the end, offers "End the booking now"
(`release`). `<os-list>` adds a "Handover" column when one of the workspace's types hands over, and `status="overdue"`
lists the loans still out past their end at any date, as the inbox lists requests: up to 1,000, with no window to move
(it reads `GET /v1/bookings?overdue=true`).

### Utilization

With the `utilization` attribute, `<os-timeline>` draws a strip, usually 14 px high, at the bottom of each resource's
row: how much of the resource's capacity its bookings use, one cell a day in the day, week and month views and a week
(from the locale's first day) in the year view. It's off by default, since only some workspaces want it.

- **Turning it on:** the attribute, unless its value is `false` or `off`. "Utilization" in the toolbar
  (`aria-pressed`) and the `utilization` property turn it on or off until the attribute changes again, and
  `os-view-change` reports the change. The demo page turns it on in Projects and keeps the toggle's choice in its
  address.
- **What a cell counts:** the bookings of every workspace of the tenant that use the resource's shared capacity, while
  it works (its calendar's working time) and isn't wholly away. Bookings whose type blocks `everywhere`, such as
  vacations, count as time away: a cell of a day the resource is away is hatched and reads "Away". Other workspaces'
  `shared` bookings count as time away too, as their busy blocks do, so a cell doesn't tell an absence there from an
  allocation; only the workspace's own `shared` bookings are booked. Requested bookings
  count, as they do for conflicts; cancelled and declined ones don't. A booking that blocks only its own workspace,
  such as an on-call shift, counts for nothing.
- **Colours:** up to 80 % booked is calm, up to 100 % full, and above 100 % red; away is hatched grey, and a day off
  draws nothing. Hosts recolor them through `--os-utilization-calm`, `--os-utilization-full`, `--os-utilization-over`
  and `--os-utilization-away` (and the text through `--os-utilization-text-color` and
  `--os-utilization-over-text-color`), which reach into the shadow root.
- **Without colour:** a full cell also has a line along its top, and one above 100 % a line along its top and its
  bottom, in `--os-utilization-text-color` (else the theme's text colour), also in the year view. Every cell is an
  image to a screen reader, named by its row, its day or week and its percentage, in the element's language: "Alice,
  Wed, Dec 16: 120% booked, over capacity", "Bob, Thu, Dec 24: Away", and with the units left where the cell shows
  them.
- **The text:** a cell shows its percentage, in the locale's format, when it's at least 36 px wide. In a text larger than
  16 px the strip is higher and the percentages are larger, as far as the cell is wide enough for them. Hovering anywhere
  over the row's free space names the cell under the pointer: "Alice, Wed, Dec 16: 120 of 100 % booked (120%)", the
  average load while she's there against what she has, in the resource's unit; "Bob, Thu, Dec 24: Away"; in the year
  view "Bob, week 51: …". A cell names the workspace's day or week, also when the timeline shows another zone. Each
  cell is a `.os-u` element with its level as a class (`os-u-calm`, `os-u-full`, `os-u-over`, `os-u-away`) and
  `data-start` (its first day in the workspace's zone, `YYYY-MM-DD`), `data-state` and `data-ratio`, for a page's own
  tests.
- **Group rows** show their group's strip across the row: the share booked of what its people have, added up over the
  ones the filter shows, so filtering or grouping by a field changes it. A group of resources in different units adds
  their shares, which is why its hover names only the percentage.
- **The bars** end 18 px above the row's bottom while the strip shows (Bryntum's `resourceMargin`), so the strip sits
  under them; without it they get their usual 10 px back.
- **Units left:** `utilization="left"` (or the workspace's `views.utilization: "left"`) writes, for a resource that
  holds a whole number of things, the fewest left at once in each cell: "3 of 5" (the read's `peak`, the most units
  out at once, booked or away). A resource whose capacity is time or a share, or not whole, keeps the percentage, and
  a group row shows its units left only when all its members do. The toggle switches between off and the mode set,
  and `os-view-change`'s `utilization` names the mode (`off`, `percent` or `left`).
- **Fresh numbers:** the strip reads the API for the window the bars were loaded for, when it's turned on, after each
  load, and 500 ms after the last of a burst of changes to the bookings, made here, by the server's refusal or live
  from elsewhere. An answer for a window or step that has moved on is dropped (its request is aborted), and nothing is
  read while the strip is off. A read that fails is tried once more after 3 s, with the cells kept meanwhile; if that
  fails too, the strip goes, with an error message and `os-error`, until the next change or load.

### Balances

`<os-balances>` shows the quota balances of one subject in a workspace (section 6): a card per quota the reader may
see, with what's left, the period, the allowance (and "13 days of 25 days" when pro-rated), what was added or taken
away by grants, what's used, what's requested beside it, and what expires when. (The API's `used` holds the requested
part too; the card's "Used" doesn't, so its numbers add up.) Below them are the subject's bridge days for the next
twelve months, leaving out those already booked.

```html
<os-balances api-base="/scheduler" workspace="…" resource="…" locale="de" theme="auto"></os-balances>
```

- **Whose:** `resource` names a resource for `per: "resource"` quotas; quotas `per: "user"` show the signed-in user's
  own (`GET /v1/me`), and `per: "workspace"` ones the workspace's. A quota the reader may not see (`balances: "own"`,
  a private type) is left out, and with nothing to show the element is `hidden`.
- **`limit`** (default 4) is how many cards show before **Show all**; only those are read until then. The subject's own
  come first, then the workspace's, so a hundred project budgets don't push a page's timeline off the screen.
- **`date`** (`YYYY-MM-DD`, default today) picks the period and starts the bridge days' year.
- **`live`** (on unless `false` or `off`) reads again 500 ms after the last of a burst of quota or booking changes from
  the server's stream (section 11), which it lets go while its tab is hidden and follows again, after one read, when it
  shows; **`bridge-days`** (on unless `false` or `off`) shows the suggestions, read in the
  workspace's zone.
- It has the other elements' `locale`, `theme`, `credentials`, `getHeaders` and `registry` (its texts only), and their narrow layout: one column
  under 600 px. A failed read shows a line and dispatches `os-error` with `{ problem, message }`; `reload()` reads again.

The Open Scheduler app shows it on a workspace's page for the person's own resource, and beside the new-booking form
for the one resource it books, from the form's `os-draft-change`.

### The calendar

`<os-calendar>` shows one workspace's bookings on Bryntum Calendar Community. For a borrower, pick the one resource
they want to book:

```html
<os-calendar api-base="/scheduler" workspace="WORKSPACE-ID" locale="de" resources="RESOURCE-ID"></os-calendar>
```

| Attribute | Meaning | Default |
|---|---|---|
| `api-base`, `workspace`, `locale`, `credentials` | as on `<os-timeline>` (section 8) | |
| `view` | `day`, `week`, `month`, `year` or `agenda` (a month as a list of days) | `week`, or `agenda` when the element is under 600 px wide at its first render |
| `date` | a day of the period to show first, `YYYY-MM-DD` | today, in the zone shown |
| `resources` | the ids of the resources whose bookings show, comma-separated | all of the workspace's |
| `time-zone` | as on `<os-timeline>` | the workspace's |
| `controls` | the toolbar's navigation, resource picker and filter; `false` or `off` hides them | on |
| `live` | follow the workspace's changes as they happen; `false` or `off` turns it off | on |
| `confirm-moves` | as on `<os-timeline>`: a dragged or resized entry moves only after a question | off |
| `deletable` | as on `<os-timeline>`, and the Delete key with it | on |

- **What shows:** each booking once, however many of the picked resources it has, in its type's colour, and a
  private block with its label. With exactly one resource picked, its busy blocks and other workspaces' bookings on it
  show too, read-only, as on the timeline: a borrower sees whether the microscope is free. With several picked they
  don't, since they would pile up. The `filter` property and the Filter button work as on the timeline.
- **The toolbar** is the timeline's: Today, Back and Forward, the period's title, the view, then "Resources", which
  picks resources from the workspace's tree with a search box and "All resources", and the Filter, then the plugins'
  buttons. Calendar's own toolbar and sidebar don't show.
- **Weeks** start on the locale's first day: Sunday in English, Monday in German.
- **All-day entries:** while the calendar shows the workspace's zone, a `day` type's bookings are all-day entries, and
  so are half days and any other entry that runs from midnight to midnight. In another zone they show their times.
- **Editing** works as on the timeline: a drag or a resize waits for the server, and the entry snaps back with the
  server's message when it refuses. Times snap to the type's grid. Drawing opens the booking form with the drawn
  times, and with the picked resource when exactly one is picked; so does a double click on an empty spot. A double
  click or Enter on a booking opens it. The booking menu and tooltip are the timeline's, with the plugins' items and
  lines. Calendar's own editor, and the Edit and Delete buttons of its tooltip, are off: every change goes through
  the API.
- **Events:** the timeline's booking events (`os-booking-saved` and the others), `os-filter-change`,
  `os-view-change` with the `view` among the five, `start` and `end` for the period the title names and `visibleStart`
  and `visibleEnd` for what the calendar draws (a month's whole weeks), and `os-resources-change` with `resources`, the ids picked (empty
  for all). The element doesn't change its own attributes; the demo's calendar page keeps the view, the date and the
  resources in its address from these events. Another workspace keeps the picked resources it has too, and reports
  the rest gone with `os-resources-change`.
- **Properties:** `getHeaders`, `registry` and `filter`, as on the timeline.

### The list and the approvals inbox

`<os-list>` shows one workspace's bookings as a list on Bryntum Grid Community, one row per booking, or its requests to
approve:

```html
<os-list api-base="/scheduler" workspace="WORKSPACE-ID" from="2026-12-01" to="2026-12-31"></os-list>
<os-list api-base="/scheduler" workspace="WORKSPACE-ID" status="requested"></os-list>
```

Who's away today, the app's "Today" view: one day, sorted by type and then resource, and without `time-zone`, so the
list shows the workspace's zone and reads its days there:

```html
<os-list api-base="/scheduler" workspace="WORKSPACE-ID" from="2027-03-10" to="2027-03-10"
         sort="typeName,resources"></os-list>
```

| Attribute | Meaning | Default |
|---|---|---|
| `api-base`, `workspace`, `locale`, `credentials`, `time-zone`, `live` | as on `<os-calendar>` | |
| `controls` | the toolbar's navigation and filter; `false` or `off` hides them | on |
| `from` | the window's first day, `YYYY-MM-DD` | today |
| `to` | the window's last day, included | 90 days in all; at most 400 |
| `status` | `requested`: the approvals inbox; `confirmed`: only confirmed bookings | requested and confirmed |
| `mine` | present: only the user's bookings (booked for them, made by them, or on their own resource) | absent |
| `sort` | column ids the rows sort by, each ascending, comma-separated (the `sort` property takes an array); ids that aren't a column are skipped | `start` |

- **The columns:** Status, Type, Resources (with the amount when it isn't the whole capacity), Start, End (a day
  type's is its last day) and For; Created by, Description and one column per custom field are hidden at first. The
  header's menu has Columns, which shows and hides them.
- **The window:** Back and Forward move it by its length, and Today to today. Each move dispatches `os-view-change`
  with `view: 'list'` and the window's `date`, `start` and `end`; a list has no `visibleStart` or `visibleEnd`.
- **Rows:** private bookings are rows with their label and times only. Busy blocks and other workspaces' bookings
  aren't listed: they aren't this workspace's bookings.
- **Sorting and filtering:** a click on a header sorts by its column (by Start at first, or by `sort`). The row of fields under the
  headers, Grid's FilterBar, filters each column. The Filter button and the `filter` property work as on the
  timeline: a row shows when its booking would show there. All of them apply together, also to rows that change
  live.
- **Acting on a row:** its menu (a right click) is the timeline's booking menu: Edit, Approve, Decline, Cancel,
  Delete and the plugins' items. A double click or Enter opens the booking form. Cells aren't editable: every change
  goes through the API.
- **Live:** rows appear, change and leave as changes come in. A row whose menu or form is open keeps what the user
  sees until they're done.
- **The approvals inbox:** with `status="requested"` the list shows the workspace's requests at any date, with no
  window and no navigation. It reads them with
  `GET /v1/bookings?workspace_id=…&status=requested&include=allowed,users`, page by page, up to 1,000 rows, and says
  "Showing the first 1,000 requests." when there are more. Approve and Decline in a row's menu ask for an optional
  comment; the row then leaves.
- **Names:** For and Created by show the names your `get_user` hook gives (section 14). Without it they show ids.
- **Properties:** `getHeaders`, `registry` and `filter`, as on the timeline. The events are the timeline's, with
  `os-view-change` as above.

Bryntum's own texts (its menus and FilterBar) follow one language per page: an English list next to a German timeline
shows them in the language applied last. Our own texts follow each element's `locale`.

### Language and region

Every element's `locale` takes a BCP 47 tag: `en`, `en-US`, `en-GB`, `de`, `de-AT`, `fr`, and so on. `en_GB` and
`de-at` are read as `en-GB` and `de-AT`; a missing or broken tag is `en`.

- **Texts:** German for any German tag, English for every other, so `fr` shows English texts. Other languages are to
  come from translators.
- **Formats:** dates, times and numbers follow the whole tag, through the browser's `Intl`: `fr` writes French dates,
  `en-GB` puts the day before the month and `en-US` the month first, and `ar-EG` writes Arabic digits. Dates are always
  in the Gregorian calendar, as the views' days and weeks are: `th-TH` writes 2027, not the Buddhist year. The words
  inside a text follow the text's language: counts ("1 booking", "0 bookings"), units ("2 days"), durations and lists
  ("a, b and c") are English in an English text for `fr`, `ru` or `ja` too, with the tag's digits.
- **The first day of the week** follows the tag's region: Sunday for `en` (whose region is the US), `en-US`, `en-IN`
  and `pt-BR`; Monday for `en-GB`, `de`, `de-AT` and `fr`; Saturday for `ar-EG`. A tag without a region takes the one
  it usually means. The day applies to every view, the form's date pickers, the year view's weeks and the utilization
  strip's weeks. The browser's `Intl` says it where it can; elsewhere (Firefox) a table from CLDR's data does.
- **Bryntum's own texts** (its date picker, its built-in menu items such as a column's menu, the FilterBar) come from
  Bryntum's locales: German for German tags; British English for every other tag that writes the day before the month,
  such as `en-GB`, `en-IN`, `fr` or `pt-BR`, so a typed date keeps the region's order; US English for the rest, such
  as `en-US` and `ja`. Bryntum keeps one language per page: with two languages on one
  page, its texts show in the language applied last. Each element's own texts, formats and first day of the week stay
  its own.
- **Changing `locale`** on a shown element switches its texts, formats and first day of the week at once.
- **Checking a page's texts:** `locale="en-XA"` is a pseudo-locale for tests. Every text of the elements comes
  wrapped in `⟦…⟧`, with English formats, so a text that shows without the brackets wasn't written through the message
  files. Names from your data, dates and numbers come as they are. The project's own end-to-end tests tour every
  element in `en-XA` this way, and in `de` to find English left among the German.

### Themes

`theme` takes three values on every element: `light` (the default), `dark`, and `auto`, which follows the system's
light or dark setting (`prefers-color-scheme`) and switches when it does. The elements use Bryntum's Svalbard theme:
`svalbard-light.css`, `svalbard-dark.css`, or `svalbard.css` for `auto`. The files come with the elements; each is
parsed once per page, when an element first shows it, and two elements on one page can show two themes. Changing
`theme` repaints at once, and a form open in a view's sheet changes with its view. In the dark theme an element
paints its own background.

Our own colors (private blocks, pending stripes, the utilization strip, the toolbar and the form) have dark values
too. They're CSS custom properties, set on the element's `:host`, so a rule of your page on the element wins over
them. Give both values with `light-dark()` when the element may show either theme:

```css
os-timeline {
  --os-surface: light-dark(#fffdf5, #202020);
  --os-toolbar-background: light-dark(#fdf6e3, #1b1b1b);
}
```

The general ones are `--os-background`, `--os-text`, `--os-text-muted`, `--os-surface`, `--os-surface-hover`,
`--os-line`, `--os-toolbar-background`, `--os-toolbar-line`, `--os-error-text` and `--os-warning-text`. The shading's
are in section 8, and the utilization strip's above. The primary buttons are painted in `--os-form-accent`.

**Corners, controls and bars** are your page's too, with the properties below. Each is optional: one you don't set
leaves its parts as they are.

| Property | Without it | What it sets |
|---|---|---|
| `--os-radius` | 4 to 8 px, by part; Bryntum's own in its parts | The corners of buttons, fields, the form's lists, menus, tooltips, panels, dialogs, messages and `<os-balances>`' cards. A length with its unit: `0px`, not `0` |
| `--os-control-height` | 32 px (28 px for the filter panel's search); Bryntum's own in its date, time and filter fields | The height of buttons, pickers and fields. A length with its unit. With it, a list of choices has the elements' own arrow in place of the browser's, so Safari on a Mac gives it this height and these corners too |
| `--os-control-border` | `--os-line`; Bryntum's own in its fields | The color of the lines around buttons, pickers, fields and the form's lists |
| `--os-button-border` | `--os-control-border` | The color of the lines around buttons alone, where they should be quieter than the fields: a field has only its line to say where it is |
| `--os-field` | `--os-surface`; Bryntum's own in its fields, none in the form's lists | The ground of fields, of the toolbar's pickers and of the form's lists |
| `--os-ground` | white; `#1a1a1a` in the dark | What the rows, the days and their heads lie on, in the timeline, the calendar and the list, where every other row is a shade off it, as a month's weekends are |
| `--os-accent` | Bryntum's blue, `#1e88e5`, in its parts; the browser's in ours | The color of what is chosen or in use: today in the calendar, the day picked in a date field, a ticked box, a button that is on, the line around the field you're in |
| `--os-accent-text` | `#fff` | The text on the primary buttons, which `--os-form-accent` paints |
| `--os-label-size` | the form's own size | The size of the names over the booking form's fields |
| `--os-label-weight` | 600 | Their weight |
| `--os-row-height` | 60 px on the timeline, 45 px in the list | The height of a row, and of the bars with it. A length with its unit. Without it, a timeline whose text is larger than 16 px has higher rows (3.75 times the text). A long name takes two lines where the row has room for them: 40 px on a narrow screen, else twice the page's line height; in a lower row it has one. A bar with a project under its name has two as well, which needs 52 px, or 60 px with the utilization strip |
| `--os-bar-radius` | 0.5em on the timeline, 5 px in the calendar | The corners of a booking's bar |
| `--os-bar-tint` | 14 % (dark: 20 %) on the timeline; the calendar's own shades | How much of its type's color a bar carries, as a percentage with its sign (`16%`); under the pointer it carries 16 points more. Up to 38 %, names read at 4.5:1 or more, in both themes: from 22 % on, set the next one too. Selected bars keep their own, and so do those of other workspaces (`--os-other-tint`, section 10) |
| `--os-bar-tint-hover` | 16 points more than `--os-bar-tint` | How much of its type's color a bar carries under the pointer; with `--os-bar-tint` |
| `--os-bar-edge` | none; 4 px on the calendar's day and week blocks | The width of an edge in the type's color at a bar's start. Not on a private or busy bar, one from another workspace, or a loan that's out, which has its own |
| `--os-bar-reach` | none | On the timeline, the least width a bar answers the pointer over, in pixels (`24px`): an hour is 4 px of a week, unless `--os-day-width` widens it. The ground beside a narrower bar is then the bar's too, up to half way to the next one; the bar itself stays as wide as its time, and is drawn in its type's full color, as one exactly that wide is, so keep it to `24px` or less: wider bars have room for a name |
| `--os-bar-name-position` | `static` | `sticky` keeps a bar's name in view on the timeline when the bar's start is scrolled away |
| `--os-day-step` | off-time at its hours | `1` draws the timeline's off-time in whole days in a month and a year, where an hour is a pixel or two: weekends, holidays and other days without a working hour, from line to line. Blocked periods keep their times |
| `--os-day-width` | 100 px in a week, 40 px in a month | On the timeline, the least width of a day in a week and a month, in pixels (`288px` draws an hour 12 px wide). A week's may be up to a quarter narrower, where all seven are on screen then. The days that don't fit are a scroll away: the view opens far enough on for today, or for the day in `date`, and for the week after it. Read as a view opens, so a change shows with the next one |
| `--os-form-head` | `flex` | `none` leaves out the title in `<os-booking-form>`, for a dialog of yours that has one |

```css
os-timeline,
os-list {
  --os-radius: 8px;
  --os-control-height: 36px;
  --os-control-border: light-dark(#cdd1d9, #3b3f4a);
  --os-row-height: 48px;
  --os-bar-tint: 16%;
  --os-bar-edge: 3px;
  --os-bar-reach: 24px;
  --os-bar-name-position: sticky;
}
```

Fields the elements leave to the browser (the filter panel's search, a comment, a plugin's fields in a dialog) take
the corners, height, border and ground from these too, and stay the browser's without them. A form that a view opens
takes everything its view was given: these, the general colors above, and light or dark. Set on an
`<os-booking-form>` of your own, they hold for that form.

### Phones and touch

The elements lay themselves out for their own width, not the window's: under 600 px an element is narrow, also in a
narrow column of a wide page. Crossing 600 px either way lays it out again, and closes the "⋯" panel if it's open.

A wider element folds its toolbar to keep it in one row. What the row has no room for moves into a "⋯" menu at its end,
in this order: the plugins' buttons, all of them, then, on a timeline, "Expand all" and "Collapse all", then
"Utilization". They come back as the element gets wider. The other controls stay. Where they're still too long, "Group by"
is no longer written before its field, though screen readers read it, a long choice in it is cut short, and the title
may take more than one line. Below about 700 px, they may still take more than one row; a calendar's and a list's take one
or two on a phone, and on a small one a third while something is picked or filtered. In an element narrower than 330 px,
the buttons of such rows and their text are smaller.

In any width, a name longer than the timeline's name column goes on in a second line before it is cut; its tooltip has
all of it. Where a plugin says something under a name (`resourceNote`), the name has the second line only in a row that
holds both. A text larger than 16 px makes the rows higher, the name column wider, up to 40% of the element, and the
utilization strip and its percentages larger.

What a narrow element does:

- **Timeline:** the name column is 120 px wide, instead of 260 px. The toolbar is one row: Today, Back and Forward, the
  period shown, and a "⋯" button whose panel holds every other control and the plugins' buttons; Escape, a click outside
  or any action in it closes it. In a text so large that the period has no room beside the buttons, it has a row of its
  own, with the "⋯" button. The view picker leaves out the year view, unless it's the view shown. Bars stay at least
  32 px high.
- **Booking form:** one column. Opened from a narrow view, its sheet covers the element (on a phone, about the whole
  screen) instead of floating in the middle.
- **Calendar:** starts in the agenda when it's under 600 px wide at its first render (see "The calendar" above).
- **List:** shows Status, Type, Start and Resources, and offers the rest in the column picker. Widening brings back
  the columns it hid.

On a touch screen:

- **A tap** on a booking (a bar, a calendar entry or a list row) opens it in the form, as a double click does, or in
  its read-only view for someone who may only look. A tap on an empty spot does nothing.
- **Tap and hold** is Bryntum's own: holding a booking for 700 ms opens the booking menu, and holding it for 200 ms,
  then moving, drags it. The drag waits for the server as a mouse drag does. Moving at once scrolls.

## 17. React

`@open-scheduler/react` puts the elements in React 18 or newer, as components:

| Component | Element | Import from |
|---|---|---|
| `Timeline` | `<os-timeline>` | `@open-scheduler/react` |
| `BookingList` | `<os-list>` | `@open-scheduler/react` |
| `BookingForm` | `<os-booking-form>` | `@open-scheduler/react` |
| `Calendar` | `<os-calendar>` | `@open-scheduler/react/calendar`, which needs `@bryntum/calendar-community` |
| `Balances` | `<os-balances>` | `@open-scheduler/react` |

```tsx
import { BookingForm, Timeline } from '@open-scheduler/react';

export function Plan({ workspace }: { workspace: string }) {
  return (
    <Timeline
      apiBase="/scheduler"
      workspace={workspace}
      locale="de"
      theme="auto"
      onBookingSaved={(event) => console.log('saved', event.detail.booking.id)}
      style={{ height: 600 }}
    />
  );
}
```

- **Install:** `@open-scheduler/react`, which brings `@open-scheduler/elements`, and Bryntum's Community packages,
  which are peer dependencies as for the elements, so the page keeps one copy of Bryntum. The components wrap our
  elements, not Bryntum's widgets, so Bryntum's own React wrappers aren't needed: they would bypass the API.
- **Attributes** are props in camelCase: `apiBase` is `api-base`, `timeZone` is `time-zone`, `bookingType` is
  `booking-type`. A value is written as text, so `live={false}` writes `live="false"`, which reads as off. A prop that
  goes away, or becomes `undefined` or `null`, removes its attribute.
- **Properties** take objects: `registry`, `getHeaders` and `filter`; also `groupBy` on `Timeline`, and `draft`,
  `context` and `readOnly` on `BookingForm`. A property is set when its prop changes (`Object.is`), not on every
  render: keep an object prop the same object while it means the same (a constant, state or `useMemo`), or each
  render applies it again. `getHeaders` may be a new function each render; the element gets one that calls the
  latest. A prop that goes away resets the property once; while it's `undefined` or `null`, the element keeps its own.
- **Events:** `on<Name>` hears `os-<name>`. Each gets the `CustomEvent`, with its `detail` typed. A new callback on
  every render is fine: the element keeps one listener, which calls the latest. Which component has which:
  - All but `Balances`: `onBookingSaved`, `onBookingDeleted`, `onSeriesSaved`, `onSeriesDeleted` and `onError`.
  - `Timeline`, `Calendar` and `BookingList`: `onBookingRejected`, `onOpenBooking`, `onViewChange`, `onFilterChange`,
    `onLiveChange` and `onLoaded`.
  - `Timeline` and `Calendar`: `onNewBooking`, `onMoveBooking` and `onBookingClick`.
  - `Timeline` alone: `onOpenResource`. `Calendar` alone: `onResourcesChange`.
  - `BookingForm` alone: `onClose` and `onDraftChange`.
  - `Balances`: `onLoaded` and `onError`.
- **`ref`** gives the element, for its methods and properties. `id`, `className` and `style` go on the element.
- **Server rendering:** a component renders the bare tag, `<os-timeline></os-timeline>`, on the server and in the
  first render in the browser, so hydration matches. In the browser it then sets the attributes, properties and
  listeners, and imports the element, which needs a browser. Each module starts with `'use client'`, for the Next.js
  App Router and other frameworks with React Server Components.

[`examples/react`](../examples/react) is a small Vite app with the timeline and a "New booking" dialog. Run
`just demo`, then `just react-demo` in a second terminal, and open <http://127.0.0.1:5173>.

## 18. Service mode: tokens from your identity provider

A backend in another language (Java, .NET, Node, PHP, Go) runs Open Scheduler as a service of its own and calls its
REST API: the engine, `open-scheduler serve` or its image (below). Its users sign in with your identity
provider, such as Keycloak, Auth0 or Microsoft Entra ID, and the API checks the provider's access token on each request.
`open_scheduler.identity.JwtHooks` are the hooks that do this, and a Python app can mount them like any others. They
need the `jwt` extra: `pip install 'open-scheduler[jwt]'`.

Here a backend signs its own tokens with a secret. Groups in the token map to roles, and the users the engine has seen
are remembered so that reads and calendar feeds can name them:

```python
import time

import jwt
from fastapi.testclient import TestClient

from open_scheduler.api import create_app
from open_scheduler.identity import JwtHooks, JwtSettings, KnownUsers, RoleMap

SIGNING_SECRET = "change-me-to-32-or-more-random-bytes!"  # in production: from your secret store

service_hooks = JwtHooks(
    JwtSettings(issuer="https://app.example.com", audience=("open-scheduler",), secret=SIGNING_SECRET),
    roles=RoleMap({"scheduler-admins": "owner", "*": "member"}),
    users=KnownUsers("sqlite:///scheduler.db"),
)
service = create_app("sqlite:///scheduler.db", service_hooks)


def token_for(user_id: str, *groups: str) -> str:
    now = int(time.time())
    claims = {"iss": "https://app.example.com", "aud": "open-scheduler", "sub": user_id, "name": user_id.title()}
    claims |= {"groups": list(groups), "iat": now, "exp": now + 300}
    return jwt.encode(claims, SIGNING_SECRET, algorithm="HS256")


client = TestClient(service)
me = client.get("/v1/me", headers={"Authorization": f"Bearer {token_for('dana', 'scheduler-admins')}"}).json()
print(me["user"]["display_name"], me["tenant_admin"])  # Dana True
refused = client.get("/v1/me", headers={"Authorization": "Bearer not-a-token"})
print(refused.status_code, refused.headers["WWW-Authenticate"].split(", ")[1])  # 401 error="invalid_token"
```

**Tokens.** The token comes in `Authorization: Bearer <token>`. It must be signed with an allowed algorithm (never
`none`), its `iss` must equal `issuer` character for character, its `aud` must hold one of `audience`, and `exp`, `nbf`
and `iat` are checked with a leeway of 30 seconds (`leeway`, at most 5 minutes). The issuer and the audience are both
required: a provider whose access tokens carry no usable `aud` is set up with `any_audience=True` and `required_claims`,
such as `{"azp": "scheduler-web"}` or `{"scope": "scheduler"}`; `scope` and Microsoft Entra's `scp` are read as
space-separated lists. A token stays valid until its `exp`: the engine keeps no list of revoked tokens, so
a stolen token works until then. Keep access tokens short-lived (5 to 60 minutes, as providers do by default).

**Keys** come from one place: the issuer's discovery document (the default), `jwks_url`, `public_keys` (PEM, one or
more keys to a text) or `secret` (at least 32 bytes for HS256, 48 for HS384 and 64 for HS512; `base64:` before the
text if it's base64). A key ring of your own, such as two secrets while one replaces the other, goes in
`JwtHooks(settings, keys=...)` with `custom_keys=True` and the `algorithms` its keys sign with. Fetched keys are kept and
fetched again when a token names an unknown `kid`, at most every 30 seconds. While no keys can be had, the API answers
503 with `Retry-After: 30`, so clients wait instead of asking the user to sign in again. `http` URLs are refused unless
`jwks_allow_http=True`, which allows them only to hosts on your own network, such as `http://keycloak:8080` in a
compose file. Proxies come from `HTTPS_PROXY` and `NO_PROXY`.

**Refusals.** A request without a token, or with one that is refused, gets 401 with `WWW-Authenticate:
Bearer realm="open-scheduler"`. For a refused token it adds `error="invalid_token"` and why, such as `the token has
expired` or `the token is for another audience`: a client refreshes its token on `invalid_token`, and asks the user to
sign in on a plain 401. Refusals are logged at `info` with the token's `kid`, `iss` and `sub`, never the token: ten a
minute one by one, then how many more there were.

**Claims.** `user_claim` (default `sub`) is the user's id, the first of `name_claims` (default `name`, then
`preferred_username`) their name, and `groups_claim` (default `groups`) their groups: a list, or one string. A claim
name with dots that no claim has is read as a path, as `realm_access.roles`; a path can't reach a key that holds a dot
itself. `open_scheduler.identity.claim_value(claims, path)` reads a claim the same way, without PyJWT, for a host's own
tokens. A control character in the id, a group or the tenant refuses the token; in the name, which is only shown, it
becomes a space. The tenant is `tenant` (default
`"default"`), or each token's `tenant_claim` for an engine shared by several organizations. Settings for some
providers (the keys come from each one's discovery document):

```python
from open_scheduler.identity import JwtSettings

keycloak = JwtSettings(
    issuer="https://login.example.com/realms/acme",
    audience=("open-scheduler",),  # an "audience" mapper on the client puts it into access tokens
    groups_claim="realm_access.roles",  # the realm's roles; a "groups" mapper gives the groups instead
)
auth0 = JwtSettings(
    issuer="https://acme.eu.auth0.com/",  # with the trailing slash, as Auth0 writes it
    audience=("https://scheduler.example.com/api",),  # the API's identifier
    groups_claim="https://scheduler.example.com/roles",  # an Action adds the roles under a namespaced claim
)
entra = JwtSettings(
    issuer="https://login.microsoftonline.com/00000000-0000-0000-0000-000000000000/v2.0",
    audience=("11111111-1111-1111-1111-111111111111",),  # the API's application (client) id
    user_claim="oid",  # the same user in every application; sub differs per application
    groups_claim="roles",  # app roles: past 200 groups, a token lists no groups at all
)
print(keycloak.key_source, auth0.key_source, entra.key_source)  # discovery discovery discovery
```

**Roles.** `RoleMap` maps a group to a preset's name (`viewer`, `member`, `planner`, `approver`, `admin`, `owner`,
section 9) or to a list of permissions; the group `*` is every signed-in user. A user holds the permissions of each of
their groups in the map, tenant-wide, without any role assignment, so the identity provider's admin group can set up an
empty tenant at once, and nobody needs `roles bootstrap`. A preset here means its permissions as the library defines
them, with the plugins' permissions that name it, not the tenant's role of that name, which the tenant may have
changed. Mapped permissions add to those of role assignments, but they aren't assignments: the last tenant admin
(section 9) is counted among the assignments alone, and `GET /v1/role-assignments` shows only those. `create_app`
binds the map to its plugins, and a name in it that doesn't exist stops it from starting.

**Users seen.** The engine has no user directory of its own. `KnownUsers` remembers each user's name and groups from
their newest token, so reads name people and calendar feeds (section 14) read as their owner. Their groups count for 24
hours after they were last seen, as long as a token of the day could still be in use, and the user for 90 days
(`groups_max_age`, `max_age`). Without `users`, the hooks have no `get_user`: reads show ids, the `ics` plugin leaves
itself out, and there are no quotas per group (section 6). With them, a limit counts by the groups of the person's
newest token, however old it is, as long as the engine remembers them: the 24 hours are there so that old groups give
nobody a right, and a limit only takes something away. A new booking for someone the engine has never seen, or has
forgotten, counts in no group.

**Substitutes** (section 6) stand in through a permission stage only with `get_user`, which asks whether the user they
stand in for holds the permission. Without it, they act on field stages only, and a row's substitute isn't checked for
`workspace.view` (`substitute.no_view`), since the engine can't ask as them.

**When someone leaves**, `DELETE /v1/users?id=<user id>` (`tenant.admin`) removes them: first what the library keeps of
them (section 21: their role assignments, their place among notices' recipients, and their calendar feeds, which are
deleted, not paused), then the engine's memory of them. Their bookings stay. It's 409 `role_assignment.last_admin` when
they hold the last tenant-wide admin assignment, and 403 when you couldn't unassign one of their roles, with nothing
removed. Their next request records them again with what the token says, so stop the identity provider from issuing
them tokens too. If that request goes to another engine of the same database, the engine remembers having recorded them
and may take up to 5 minutes to record them again.

**Live updates.** A live stream ends when its token stops passing (its `exp` plus the leeway), with `restart`, and the
elements reconnect with a fresh token from `getHeaders`.

**Your own hooks.** `JwtHooks` can be subclassed, for example to add a rule to `authorize`; given `users`, the
subclass has the user lookups too. `RoleMap` and `KnownUsers` don't need tokens: a host can use them in its own hooks.
These optional hook methods are found by their names, so any host may add them:

| Method | Used for | Without it |
|---|---|---|
| `challenge(request) -> str \| None` | the `WWW-Authenticate` of a 401 | no header |
| `credentials_expire_at(request) -> datetime \| None` | when a live stream ends | streams end at their maximum age |
| `get_users(tenant_id, user_ids) -> Mapping[str, User]` | naming many people in one call | one `get_user` per person |
| `last_known_groups(tenant_id, user_id) -> Collection[str] \| None` | counting quotas per group (section 6) | the groups of `get_user` |
| `forget_user(tenant_id, user_id) -> bool` | `DELETE /v1/users` | it answers 404 `user.not_found` |
| `bind_scheduler(scheduler) -> None` | binding a `RoleMap`, or anything that needs the plugins | nothing |
| `request_claims(request) -> Mapping[str, object]` | what `authorize` reads as `check.claims` (experimental) | `check.claims` is empty |

**A rule on a claim** (experimental: it may change in any 0.x release). `JwtHooks` gives `authorize` the checked
token's claims as `check.claims`, so a subclass can decide on one that no setting maps:

```python
from open_scheduler.hooks import AuthCheck


class StrictHooks(JwtHooks):
    """Administering the tenant takes a sign-in with a second factor, as the provider's `acr` claim says."""

    def authorize(self, check: AuthCheck) -> bool:
        if check.action == "tenant.admin" and check.claims.get("acr") != "mfa":
            return False
        return super().authorize(check)


strict_hooks = StrictHooks(
    JwtSettings(issuer="https://app.example.com", audience=("open-scheduler",), secret=SIGNING_SECRET),
    roles=RoleMap({"scheduler-admins": "owner"}),
)
strict = TestClient(create_app("sqlite:///scheduler.db", strict_hooks))


def administers(**more: str) -> bool:
    claims = jwt.decode(token_for("dana", "scheduler-admins"), options={"verify_signature": False})
    bearer = jwt.encode(claims | more, SIGNING_SECRET, algorithm="HS256")
    return strict.get("/v1/me", headers={"Authorization": f"Bearer {bearer}"}).json()["tenant_admin"]


print(administers())  # False
print(administers(acr="mfa"))  # True
```

The claims are read-only (a list is a tuple, and `claim_value(check.claims, "realm_access.roles")` reads a nested one),
and only ever those of a token that passed, never a refused one's; the token itself isn't among them. The library shows
them in no log, repr or answer: keep them out of yours, since they may be personal data. **`check.claims` is empty**
when the library asks without a request (who gets a notice, a calendar feed, a job) and when it asks about someone
other than the caller (whom a substitute stands in for). So allow on a claim, as above, and never refuse on one
("refuse contractors"), or the rule lets those checks through; and a rule on `booking.view` keeps bookings out of
people's notices and calendar feeds.

The other hooks, without tokens:

```python
from open_scheduler.hooks import AuthCheck, User
from open_scheduler.identity import KnownUsers, RoleMap

company_roles = RoleMap({"hr": "approver", "*": "member"})
seen_users = KnownUsers("sqlite:///scheduler.db")


class DirectoryHooks:
    def get_tenant_id(self, request) -> str:
        return "default"

    def get_current_user(self, request) -> User | None:
        user_id = request.session.get("user_id")
        if not user_id:
            return None
        user = User(id=user_id, groups=tuple(request.session.get("groups", ())))
        seen_users.record("default", user, issued_at=None)  # cheap: written again only after 5 minutes or a change
        return user

    def authorize(self, check: AuthCheck) -> bool:
        return company_roles.decide(check)

    def bind_scheduler(self, scheduler) -> None:
        company_roles.bind_scheduler(scheduler)

    def get_user(self, tenant_id: str, user_id: str) -> User | None:
        return seen_users.get(tenant_id, user_id)


directory_app = create_app("sqlite:///scheduler.db", DirectoryHooks())
print("booking.approve" in company_roles.permissions_for(User(id="erin", groups=("hr",))))  # True
```

### The engine: `open-scheduler serve`

The engine is the library's API run as a service of its own, for a backend in any language: `JwtHooks` built from
environment variables, the built-in plugins, `/healthz`, `/readyz` and `/openapi.json`, CORS, a limit on request
bodies, and the jobs. It needs the `jwt` and `server` extras, or the image (below).

```sh
pip install 'open-scheduler[jwt,server]'
export OPEN_SCHEDULER_DATABASE_URL=sqlite:///scheduler.db
export OPEN_SCHEDULER_JWT_ISSUER=https://login.example.com/realms/acme
export OPEN_SCHEDULER_JWT_AUDIENCE=open-scheduler
open-scheduler serve --check   # every setting, secrets masked, and every problem; serves and migrates nothing
open-scheduler serve           # migrates, says what it serves, answers on 127.0.0.1:8080
```

At its start `serve` builds the app, migrates the database (under a lock on PostgreSQL, so engines that start together
take turns) and logs what it serves: never the database URL nor a secret. `OPEN_SCHEDULER_MIGRATE=false` leaves
migrating to a job of your own (`open-scheduler db upgrade`) and refuses to start on a database that isn't up to date.
`--host`, `--port`, `--plugin` and `--disable` override their variables. One process serves; for more, run more
engines on one PostgreSQL database, whose `LISTEN`/`NOTIFY` carries each change to every engine's live streams. One
SQLite file takes one engine.

**Settings** are environment variables, each starting with `OPEN_SCHEDULER_`. An empty value counts as unset. A value
wrapped in quotes is refused, since `docker run --env-file` keeps quotes as part of the value: write such files without
them (`OPEN_SCHEDULER_ROLE_MAP={"scheduler-admins": "owner"}`). `DATABASE_URL`, `JWT_PUBLIC_KEYS` and `JWT_SECRET` may come
from a file instead, a Docker or Kubernetes secret: `OPEN_SCHEDULER_JWT_SECRET_FILE=/run/secrets/jwt-secret`. A name the
engine doesn't know stops it when it's one or two letters from a setting (`OPEN_SCHEDULER_JWT_AUDIANCE`) or starts with
`OPEN_SCHEDULER_JWT_`; any other is a warning, since a plugin may read settings of its own. Kubernetes' service links
for a Service named `open-scheduler` are skipped, except `OPEN_SCHEDULER_PORT`, which the engine reads: set
`enableServiceLinks: false` in the pod's spec, or name the Service otherwise.

| Variable | Default | |
|---|---|---|
| `DATABASE_URL` | required | `postgresql+psycopg://user:password@host/db` or `sqlite:///path.db`; `_FILE` too |
| `DATABASE_URL_DEFAULT` | none | used when neither `DATABASE_URL` nor its `_FILE` is set (the image sets it) |
| `JWT_ISSUER` | required | the tokens' `iss`, compared exactly |
| `JWT_AUDIENCE` | required | the `aud` values to accept, separated by commas |
| `JWT_ANY_AUDIENCE`, `JWT_REQUIRED_CLAIMS` | `false`, none | no audience check, and then claims each token must hold, as JSON: `{"azp": "scheduler-web"}` |
| `JWT_JWKS_URL`, `JWT_PUBLIC_KEYS`, `JWT_SECRET` | the issuer's discovery document | where the keys come from: at most one; the keys and the secret may come from `_FILE` |
| `JWT_JWKS_ALLOW_HTTP` | `false` | an `http` JWKS URL on your own network |
| `JWT_ALGORITHMS` | those the keys allow | separated by commas |
| `JWT_LEEWAY` | `30s` | for `exp`, `nbf` and `iat`: seconds or minutes, at most `5m` |
| `JWT_USER_CLAIM`, `JWT_NAME_CLAIMS`, `JWT_GROUPS_CLAIM` | `sub`; `name,preferred_username`; `groups` | claim names, or paths with dots |
| `TENANT`, `JWT_TENANT_CLAIM` | `default`, none | one tenant, or each token's tenant from a claim |
| `ROLE_MAP` | none | JSON: a group to a preset or a list of permissions |
| `KNOWN_USERS`, `KNOWN_USER_MAX_AGE` | `true`, `90d` | users seen; `0` keeps them |
| `HOST`, `PORT` | `127.0.0.1` (the image: `0.0.0.0`), `8080` | |
| `PUBLIC_URL` | none | the URL clients reach the engine at |
| `ROOT_PATH` | none | a path the proxy strips, when there is no public URL |
| `FORWARDED_ALLOW_IPS` | `127.0.0.1` | proxies whose `X-Forwarded-Proto` and `X-Forwarded-For` count; `*` for any |
| `CORS_ORIGINS`, `CORS_HEADERS` | none | origins whose pages may call the engine; more request headers to allow |
| `MAX_BODY_BYTES` | `1048576` | at least `1024`; larger bodies get 413 `request.too_large` |
| `MIGRATE`, `RUN_JOBS` | `true`, `true` | migrate at the start; run the jobs in this process |
| `EVENT_RETENTION`, `WEBHOOK_TIMEOUT`, `WEBHOOKS_ALLOW_PRIVATE_NETWORKS` | `30d`, `15s`, `false` | as for `open-scheduler worker` (section 12) |
| `NOTICE_RETENTION` | `90d` | how long notices are kept (section 20) |
| `STREAM_MAX_AGE` | `15m` | live streams restart after it |
| `PLUGINS`, `DISABLED_PLUGINS` | none | as `--plugin` and `--disable` (section 13) |
| `SERVE_OPENAPI` | `true` | `/openapi.json` |
| `LOG_LEVEL`, `ACCESS_LOG` | `info`, `false` | `debug`, `info`, `warning` or `error`; a line per request |
| `SECRET_KEY`, `SECRET_KEY_OLD` | none | the key (at least 32 bytes; `_FILE` too) that seals secrets plugins store, such as AI keys; the old one while rotating |

**Sealed secrets.** Plugins that store secrets, such as the AI plugin's keys, seal them with
`OPEN_SCHEDULER_SECRET_KEY`, which needs the `secrets` extra (`pip install 'open-scheduler[jwt,server,secrets]'`). The
database records the key's fingerprint, and the engine refuses another key. To rotate, move the key to
`OPEN_SCHEDULER_SECRET_KEY_OLD`, set the new one as `OPEN_SCHEDULER_SECRET_KEY`, and run
`open-scheduler rotate-secrets --url <database>`, which re-seals every plugin's secrets in one transaction; afterwards
the old key can go. Without a key, the engine runs, and a plugin refuses to store a secret. An embedded host gives its
own key to `create_app` as `secret_key=` (and `secret_key_old=` while rotating). The AI's settings are
[their own page](ai.md).

Flags take `true`, `false`, `1`, `0`, `yes`, `no`, `on` or `off`; durations a number and a unit (`30s`, `15m`, `2h`,
`30d`). The providers' settings of section 18 as variables, for Keycloak:

```sh
OPEN_SCHEDULER_JWT_ISSUER=https://login.example.com/realms/acme
OPEN_SCHEDULER_JWT_AUDIENCE=open-scheduler
OPEN_SCHEDULER_JWT_GROUPS_CLAIM=realm_access.roles
OPEN_SCHEDULER_ROLE_MAP={"scheduler-admins": "owner", "*": "member"}
```

For Microsoft Entra ID, `JWT_USER_CLAIM=oid` and `JWT_GROUPS_CLAIM=roles`; for Auth0, the issuer with its trailing
slash and the namespaced roles claim; for a backend that signs its own tokens, `JWT_PUBLIC_KEYS` (or its JWKS URL),
its issuer and the audience it writes.

**The public URL and proxies.** TLS is the proxy's job: put the engine behind one in production. A calendar feed's
`url` (section 14) is built from the request, so set `OPEN_SCHEDULER_PUBLIC_URL` to the address clients use, such as
`https://example.com/scheduler`: the engine then answers as if every request came there, and a proxy that strips
`/scheduler` needs nothing else. Without a public URL, `ROOT_PATH` is the path the proxy strips, and the engine takes
the scheme from `X-Forwarded-Proto` when the request comes from `FORWARDED_ALLOW_IPS`. It never reads
`X-Forwarded-Host`: a proxy passes the `Host` header on (nginx: `proxy_set_header Host $host;`), or you set the public
URL.

**CORS.** A page on another origin that calls the engine (UI only, below) needs its origin in
`OPEN_SCHEDULER_CORS_ORIGINS`, as `https://app.example.com` (scheme, host and a port that isn't the default; no path).
`*` allows every origin: keep it for development, since a page on any site could then call the engine with a token it
got hold of. The engine reads tokens, never cookies, so CORS allows no credentials.

**The access log** is off: a calendar feed's secret is in its URL (section 14), and an access log keeps every URL.
`OPEN_SCHEDULER_ACCESS_LOG=true` turns it on; then treat the log as you treat the feeds.

**Upgrades,** in this order: back up the database; start one engine of the new version (it migrates under the lock),
or run its `open-scheduler db upgrade`; then replace the others. Engines of the older version keep serving meanwhile:
`/readyz` counts a database a newer engine migrated as ready, since migrations within a minor version only add. An
older engine refuses to start on it, saying so. The same plugins and the same plugin settings go to every process,
engines, workers and `db upgrade` alike (section 13).

**Stopping.** `SIGTERM` and `SIGINT` end the live streams at once with `restart`, so their clients reconnect to another
engine; then the engine waits up to 30 seconds for the other requests and up to 30 seconds for the running jobs, and
exits 0. Give it that long: `stop_grace_period: 75s` in compose, `terminationGracePeriodSeconds: 75` in Kubernetes
(`docker stop` waits 10 seconds unless told `-t 75`). Requests that take longer are cut off, such as those that wait for
a database which no longer answers; a second `SIGINT` (Ctrl+C) meanwhile cuts them and the jobs off at once. The log
counts them. A worker stops the same way; a second signal ends its wait. Where jobs still ran, the exit code is 1; the
log names them, and each runs again within 5 minutes. A job cut off right after it sent a webhook sends it again then,
with the same `webhook-id`. A stop before the engine serves, or during `db upgrade`, says so in one line and exits 1
too: no migration is half applied, and the next start or `db upgrade` goes on from there.

**The image,** `deploy/engine/Dockerfile` (its README covers running it): `ENTRYPOINT ["tini", "-s", "--",
"open-scheduler"]` and `CMD ["serve"]`, so `worker`, `db upgrade` and `roles bootstrap` run from it too; uid 10001;
SQLite in `/data` unless `OPEN_SCHEDULER_DATABASE_URL` says otherwise; port 8080 on every address. It has no PostgreSQL
driver: psycopg is LGPL-3.0, and the project never bundles it. Build with `--build-arg EXTRAS=jwt,server,postgres`, or
install it in an image of your own, with your plugins:

```dockerfile
FROM ghcr.io/open-scheduler-hq/open-scheduler-engine:<version>  # or your build of it: open-scheduler-engine:dev
USER root
RUN pip install --no-cache-dir 'psycopg[binary]>=3.2' acme-scheduler-rooms
USER 10001:10001
ENV OPEN_SCHEDULER_PLUGINS=acme_rooms:plugin
```

**Probes.** `GET /healthz` answers 200 while the process runs; `GET /readyz` answers 200 when the database answers
and is up to date, and 503 with the kind of wait otherwise ("the database isn't up to date"; the log names which
migrations are behind). Neither needs a token.

```yaml
livenessProbe:
  httpGet: { path: /healthz, port: 8080 }
readinessProbe:
  httpGet: { path: /readyz, port: 8080 }
  periodSeconds: 10
```

**UI only.** A page anywhere shows the elements against the engine: `api-base` is the engine's URL, its origin is in
`CORS_ORIGINS`, and `getHeaders` gives the token, which the page asks its own backend for and keeps in memory (never in
`localStorage` or a URL). `examples/plain-html` does it with no framework (`just engine`, then `just plain-html`):

```html
<script type="module" src="/os-elements.js"></script>
<os-timeline api-base="https://scheduler.example.com" workspace="…"></os-timeline>
<script type="module">
  let cached;
  async function token() {
    if (!cached || cached.expiresAt - Date.now() < 5_000) {
      const { token, expires_in } = await (await fetch('/token')).json(); // your backend, with its session cookie
      cached = { token, expiresAt: Date.now() + expires_in * 1000 };
    }
    return cached.token;
  }
  document.querySelector('os-timeline').getHeaders = async () => ({ Authorization: `Bearer ${await token()}` });
</script>
```

A stream ends when its token does; the element opens another with a fresh token, and tries a reconnect that gets 401
a few times (`unauthorizedRetries`, 3 by default for a client with `getHeaders`), so a token that just expired doesn't
end it.

**Under another ASGI server,** or in a Python host that wants the engine's extras, `create_server` builds the same app
from settings: `read_settings` reads them from a mapping such as `os.environ`. It neither migrates nor connects;
`serve` runs `prepare_database` first. Under another server, `HOST`, `PORT`, `FORWARDED_ALLOW_IPS`, `LOG_LEVEL`,
`ACCESS_LOG` and `ROOT_PATH` without a public URL are that server's to set, and live streams end at its graceful
timeout or their `STREAM_MAX_AGE`, since only `serve` ends them at once. Here the backend of the first example signs the
tokens:

```python
from open_scheduler.server.app import create_server, server_state
from open_scheduler.server.database import prepare_database
from open_scheduler.server.settings import read_settings

engine_settings = read_settings(
    {
        "OPEN_SCHEDULER_DATABASE_URL": "sqlite:///engine.db",
        "OPEN_SCHEDULER_JWT_ISSUER": "https://app.example.com",
        "OPEN_SCHEDULER_JWT_AUDIENCE": "open-scheduler",
        "OPEN_SCHEDULER_JWT_SECRET": SIGNING_SECRET,
        "OPEN_SCHEDULER_ROLE_MAP": '{"scheduler-admins": "owner", "*": "member"}',
        "OPEN_SCHEDULER_CORS_ORIGINS": "https://app.example.com",
        "OPEN_SCHEDULER_RUN_JOBS": "false",  # no jobs in this example; notices need one process with true
    }
).settings
engine_app = create_server(engine_settings)
engine_state = server_state(engine_app)
prepare_database(engine_state.database, engine_state.migrations, migrate=True)  # what serve does at its start

with TestClient(engine_app) as engine_client:
    print(engine_client.get("/readyz").json())  # {'status': 'ready'}
    dana = {"Authorization": f"Bearer {token_for('dana', 'scheduler-admins')}"}
    print(engine_client.get("/v1/me", headers=dana).json()["tenant_admin"])  # True
    preflight = engine_client.options(
        "/v1/workspaces",
        headers={
            "Origin": "https://app.example.com",
            "Access-Control-Request-Method": "PATCH",
            "Access-Control-Request-Headers": "authorization, if-match",
        },
    )
    print(preflight.headers["access-control-allow-origin"])  # https://app.example.com
```

`create_server(settings, hooks=...)` takes hooks of your own instead of `JwtHooks`, or a function given the engine's
`Database` that makes them, for hooks that read it. Read their settings with `read_settings(environ, own_hooks=True)`:
then no `JWT_*`, `TENANT`, `ROLE_MAP` or `KNOWN_USERS*` variable is needed, and one that's set is refused rather than
ignored. `keys=` takes a key ring of your own, with settings read by `read_settings(environ, own_keys=True)`, which
then need no key variable; `plugins=` adds plugin objects.

### A backend in another language: the Spring Boot example

[`examples/spring-boot`](../examples/spring-boot/README.md) is a Spring Boot 4 app (Java 21) that uses the engine
through its REST API only, as a backend in Java, .NET, Node, PHP or Go would. `docker compose up --build` in its folder
builds and starts both, or run `just spring-boot` to start them without Docker. It shows the whole contract:

- **Its own login, its own tokens.** Spring Security signs people in. For the signed-in user, the app signs an RS256
  token lasting 5 minutes: `iss` the app's URL, `aud` `open-scheduler`, `sub`, `name`, and `groups` from the user's
  roles. It serves the public key at `/.well-known/jwks.json`. The `kid` is the key's RFC 7638 thumbprint, so a new
  key never reuses an old one, and the engine fetches the JWKS again when it meets a `kid` it doesn't know. The engine
  is configured with `JWT_JWKS_URL` (and `JWT_JWKS_ALLOW_HTTP=true` on the compose network only), `JWT_ISSUER`,
  `JWT_AUDIENCE` and `ROLE_MAP` `{"scheduler-admins": "owner", "staff": "member"}`. No user is created in the engine
  beforehand: it learns each user from their first token.
- **Setup through the API.** Once the app serves, so that its JWKS answers the engine's first fetch, the app creates
  its workspace with a token of its own (`sub` `spring-app`). It finds each thing by its `external_id` before
  creating it, so a restart creates nothing twice.
- **Webhooks, checked by hand.** The app finds its webhook by `external_id`, then creates it or rotates its secret,
  which it keeps in memory only. It checks each delivery's Standard Webhooks signature with `javax.crypto` alone: the
  HMAC-SHA256 of `<webhook-id>.<webhook-timestamp>.<body>`, compared in constant time, and the timestamp within 5
  minutes. The engine refuses private addresses for webhooks unless `WEBHOOKS_ALLOW_PRIVATE_NETWORKS=true`, which the
  compose network needs.
- **The page** shows `<os-timeline>` with `api-base` set to the engine's public URL. The engine lists the app's origin
  in `CORS_ORIGINS`, and the page's `getHeaders` asks the app for a token, as above.

With other ports, every URL must follow them: the engine compares the issuer and the browser's origin exactly. The
example's compose file derives them all from `APP_PORT` and `ENGINE_PORT`. `just e2e-service` runs it under compose in
Chromium.

## 19. Django and Flask

Django and Flask apps mount the API as they mount anything else, and their own login signs people in to it: the hooks
read the app's session cookie. Two whole examples show how, with their tests: [`examples/django`](../examples/django/README.md)
(Django 5.2 under uvicorn) and [`examples/flask`](../examples/flask/README.md) (Flask 3 under waitress). `just django`
and `just flask` run them on http://127.0.0.1:8000. Each keeps its own tables and Open Scheduler's in one SQLite file;
ours keep their prefix and their own migration history. The code below is quoted from them.

### Django

**Mounting.** uvicorn serves one ASGI app (`scheduler_site/site.py`): a dispatcher of a few lines in front of Django's
ASGI handler and Open Scheduler's API, where `PREFIX` is `"/scheduler"`:

```py
        root: str = scope.get("root_path", "")
        path: str = scope["path"]
        route = path[len(root) :] if root and path.startswith(root) else path
        if route == PREFIX or route.startswith(f"{PREFIX}/"):
            await self.api({**scope, "root_path": root + PREFIX}, receive, send)
        elif route.startswith("/elements/"):
            await self.elements(scope, receive, send)
        else:
            await self.django(scope, receive, send)
```

The API gets `root_path` grown by `/scheduler`, as Starlette's `Mount` does, so the URLs it makes (a calendar feed's)
hold the mount. The dispatcher also answers the lifespan, which Django's handler refuses: at the start it starts Open
Scheduler's worker, and at the end it calls `hub.close()`, so that open live streams end with `restart` and browsers
reconnect to the next server. uvicorn waits for open connections before the lifespan's end, so the example's `serve`
calls `hub.close()` first when it stops; plain `uvicorn scheduler_site.asgi:application` would wait for them, for up
to 15 minutes. `manage.py runserver` doesn't serve the API: use `uv run serve`.

**The hooks** (`scheduler_site/hooks.py`) hand Django's session cookie to `django.contrib.auth.get_user`, as Django's
own request handling does, so a changed password, or a user deactivated or deleted, signs the session out at the next
request:

```py
        key = request.cookies.get(settings.SESSION_COOKIE_NAME)
        if not key:
            return None
        django_request = HttpRequest()
        django_request.COOKIES = dict(request.cookies)
        django_request.session = _session_store()(key)
        with _connections():
            user = get_user(django_request)
            return _as_user(cast("AbstractUser", user)) if user.is_authenticated else None
```

The hooks run in a threadpool, outside Django's request cycle, so `_connections()` calls `close_old_connections()`
before and after, as Django does around each request. `_session_store()` is the session engine's store with a
`cycle_key` that does nothing: for a session made before the secret key changed (`SECRET_KEY_FALLBACKS`), `get_user`
would give the session a new key, but a hook can't send the browser a cookie; the next page Django serves renews it.
Superusers get the group `django:superusers`, which `RoleMap({"django:superusers": "owner", "*": "member"})` makes the
tenant's owners; a Django group of that name is dropped, so it gives nothing. `get_user` and `get_users` read Django's
active users, for calendar feeds and for people's names in lists.

**Plain http and proxies.** Outside debug, the session and CSRF cookies are `Secure`: set `DJANGO_DEBUG=1` to try the
example over `http://127.0.0.1` (Chrome keeps such cookies there anyway, but not every browser or HTTP client does).
Behind a proxy, start `uv run serve --forwarded-allow-ips <the proxy's address>` and set `DJANGO_ALLOWED_HOSTS` and
`DJANGO_CSRF_TRUSTED_ORIGINS`; add `--root-path` if the proxy serves the site under a path.

### Flask

**Mounting.** A WSGI app can't run an ASGI app by itself: a2wsgi's adapter runs it, and werkzeug's
`DispatcherMiddleware` sends `/scheduler` to it (`scheduler_app/__init__.py`):

```py
    engine = create_engine(url)  # the app's own, for its `users` table
    hooks = FlaskHooks(app, engine)
    api = create_scheduler_api(url, hooks, run_jobs=run_jobs)
    app.extensions.update(open_scheduler=api, example_users=engine, example_hooks=hooks)
    register_commands(app)
    app.wsgi_app = DispatcherMiddleware(app.wsgi_app, {PREFIX: mount_asgi(api)})  # pyright: ignore[reportAttributeAccessIssue]
```

`DispatcherMiddleware` sets `SCRIPT_NAME`, which a2wsgi passes on as `root_path`, so the URLs the API makes hold the
mount. WSGI has no startup event: with `run_jobs`, Open Scheduler's worker starts at the API's first request.

**`mount_asgi`** (`scheduler_app/mount.py`) is a2wsgi's `ASGIMiddleware` and one thing it lacks. When a browser goes
away, the server closes the response and its thread is free again; but a2wsgi 1.10 leaves the API's task waiting to
send, so the live stream would never end: it would stay in the hub, and its task would wait, for good. `mount_asgi`
cancels the task when a response is closed, or dropped, before its end; a response that ended is left alone.

**The hooks** (`scheduler_app/hooks.py`) open Flask's session cookie with the app's own session interface, so its key,
salt and lifetime apply:

```py
        cookie = request.headers.get("cookie")
        if not cookie:
            return None
        session = self.app.session_interface.open_session(self.app, flask.Request({"HTTP_COOKIE": cookie}))
        row = signed_in(self.app, self.engine, session) if session is not None else None
        return as_user(row) if row is not None else None
```

Flask's session is a signed cookie, with no record on the server to end. So at login the example keeps the username
and an HMAC of the user's password hash in the session, and `signed_in` accepts the session only while that matches an
active user's: a new password, or a user deactivated or deleted, signs it out at the next request, as in Django. With
`SECRET_KEY_FALLBACKS` (Flask 3.1), sessions made with an old key stay signed in. The example's admins get the group
`flask:admins`, owners through `RoleMap`. The login and logout forms carry a CSRF token kept in the session.

**One thread per open timeline.** Under WSGI a request holds a thread until it ends, and a live stream lasts up to 15
minutes: each open timeline holds one of waitress's threads. The example's `serve` starts 32 (`--threads`); with more
open timelines than that, new pages wait. Waitress keeps reading a busy connection (`channel_request_lookahead`), so a
closed tab is seen at once and frees its thread at its stream's next ping, within 15 seconds. A stop (Ctrl+C or
SIGTERM) ends the open streams first, with `restart`. Set `FLASK_DEBUG=1` over plain http (the session cookie is
otherwise `Secure`), and behind a proxy start `uv run serve --trusted-proxy <the proxy's address>`, adding
`--url-prefix` if it serves the site under a path.

**Cookies, in both.** The session cookie is HTTP-only and `SameSite=Lax`, and the API takes JSON bodies only: that is
what keeps other sites from booking in a user's name (section 1). The pages call the API on the same origin, so the
cookie signs their requests, with no token in the page.

## 20. Notifications

Every write that changes a booking or a series can tell people about it: a **notice**. The core makes them in a job of
its own, `notices.make`, one per write, in the same transaction as the write's events, and delivers each through every
**channel**: the **inbox** is the core's own, and plugins add others, such as email.

| Notice | Who hears | Email by default |
|---|---|---|
| `booking.requested`, `series.requested` | those who may approve it | yes |
| `booking.approved`, `.declined`, `series.approved`, `.declined` | its people: the creator, whom it's for, the users its resources are | yes |
| `booking.cancelled`, `series.cancelled` | its people; a cancelled request, its approvers too | yes |
| `booking.booked_for_you`, `series.booked_for_you` | its people, when someone else made it | yes |
| `booking.changed`, `series.changed` | its people, when it moves, or its resources, type or status change | no |
| `booking.deleted`, `series.deleted` | its people | no |

The one who acted never hears about it. A series acted on as a whole makes one notice, not one per occurrence; a
schedule change, which ends a series and starts a new one, is one `series.changed`. One occurrence acted on alone makes
its own. Disable the built-in plugin `notices` (`disabled_plugins=["notices"]`) to declare kinds of your own instead.

**Who may hear is the host's to say.** Each candidate is checked through your hooks, as the API checks them: they must
be able to see the booking (or approve it, for requests). Notices need **`get_user`**: hooks without it make no notices,
and `create_app` warns `notices are off` at startup. So writes through the CLI and a bare `open-scheduler worker`, which
have no hooks, make none; jobs a plugin runs in a process with your hooks do. **Notices' jobs run only in a worker
whose hooks have `get_user`**: with `run_jobs=False`, `open-scheduler worker` leaves them and logs `notice jobs wait`,
so run `Scheduler(db, hooks, plugins=...).run_worker()` in a process of your own with your hooks and plugins instead.
The engine's notices need `RUN_JOBS=true` on at least one engine process. Roles given to groups or to everyone reach
people only through a **`UserDirectory`** (`group_members(tenant_id, group)`, `all_users(tenant_id)`); without one,
`create_app` warns that they reach no one. **`PermissionHolders`** (`permission_holders(tenant_id, workspace_id,
permission)`) adds people whom your own rules allow. A notice goes to at most 1,000 people, the first by id.

**What a recipient sees is read again at delivery**, as they may see it then: the booking as its `GET` gives it to
them, its private block when they may view the workspace but not the booking, as the timeline shows it (sick leave
stays "Busy" in an email; a series shows its first active occurrence), or ids only when it's gone or no longer active. The comment goes only to those the API shows comments to, the type's name
only with the booking itself.

**A deletion's notice** still says what was deleted: its type and its dates (a series' first), though the booking is
gone and the level is `ids`. Since nobody can be asked about it later, that is decided when the notice is made: only
people who could see the booking as it was deleted are told, and each one's row in the inbox keeps the type's name and
the dates, nothing else; with them the notice shows its kind's own values as it made them (whose booking it was). Of a
private type it keeps the private label instead of the name, and a type made private afterwards shows its label too.
The notices made before the deletion get the same then, for those of their recipients who could see the booking as it
was deleted, checked the same way, so they still say what they said; the others read ids only. A name the values held
goes once its resource is deleted or anonymized: the title says "someone" (or the notice's own word) instead. Who may
no longer view
the workspace reads only that a booking was deleted. What was kept goes with the notice, after `notice_retention`, and
when the person is purged (section 21).

**Channels** are plugins: `notification_channels()` returns `NotificationChannel(name, deliver, retries)`, named
`<plugin>.<channel>`. `deliver` gets a `Delivery` per notice and recipient, as a job of its own (`notices.<channel>`),
so one slow channel holds up no other: the notice's `tenant_id` (to link into it, and to read your own data for that
tenant), the recipient (`User`), the `level` (`full`, `private` or `ids`), the `subject`, the workspace's and the
actor's names, the `comment`, and `texts(locale, time_zone)`, the notice's title and lines in English or German. Their
times are in `time_zone`, or the workspace's when it's None; a booking of a `day` or `half_day` type is always written in
the workspace's zone, and one from midnight to midnight as its days, the last one included. It may raise `Retry` or
`GiveUp`, as job kinds do.

**Kinds of your own:** `notice_kinds()` returns `NoticeKind(name, events, make, email_default, values)`; `make` gets
the event and the other events of its write and returns `NoticeDraft`s naming the subject and the audiences
(`"people"`, `"approvers"`, user ids). Its texts are `<name>.title` and `<name>.line.<n>` in the plugin's `messages()`,
with `{actor}`, `{workspace}`, `{type}`, `{start}`, `{end}`, `{comment}` and its own `values`; startup refuses a kind
without an English title. A draft's `values` show to every recipient who may view the booking, whether or not they may
see its private fields, so never put a private field's value in them. `date_values` names the values that hold an ISO
date and `user_values` those that hold a user's id: each reader gets the day in their language, and the name.

**Reminders:** a plugin's job, or its route inside `as_plugin()`, calls `session.bookings.remind(id)`, which changes
nothing and emits `booking.reminded` for a kind of yours. For what isn't a booking, `session.workspaces.remind(id, about)`
emits `workspace.reminded`. `about` (1 to 255 characters, such as the id of a row of yours) reaches only the plugins'
notice kinds, as `NoticeContext.about`; no API, stream or webhook shows it, though webhooks on `workspace.*` get the
event. The kind drafts `NoticeDraft("workspace", workspace_id, audiences, values=...)`, whose audiences are user ids, who
must be allowed `workspace.view`, and `"admins"`, the holders of `workspace.admin`.

**Preferences** are the host's: **`NotificationPreferences`** (`notice_channels(tenant_id, user_id, kind)`) answers
which channels a person wants, `"inbox"` among them, or `None` for all. Without it, everyone gets every channel.

**The inbox:** `GET /v1/notices?unread&after&limit&locale&time_zone` lists the caller's notices, newest first, each
with its texts and its subject as they may see it now; `GET /v1/notices/count` gives `{"unread": n}`; `POST
/v1/notices/read` takes `{"ids": [...]}` or `{"all": true}`. Notices are kept for `notice_retention` (90 days by
default; `create_app(notice_retention=...)`); the worker prunes them daily, and `open-scheduler events prune` with
`--notice-retention` or `OPEN_SCHEDULER_NOTICE_RETENTION`.

**In service mode** the engine's token hooks have `get_user` when they keep the users they've seen (`KNOWN_USERS`, on by
default), so notices work there; they have no `UserDirectory`, so roles given to groups reach no one by notice.

## 21. Building an app on the library

The Open Scheduler app is built on the library the way your app would be, and the library has three things for apps
like it: commands of their own on `open-scheduler`, the engine's server in pieces, and purging a user.

**Commands of your own.** An installed package adds commands to `open-scheduler` through the entry-point group
`open_scheduler.cli`: in its `pyproject.toml`, `[project.entry-points."open_scheduler.cli"]` with
`myapp = "myapp.cli:extend"`. The entry point names a function that gets a `CliCommands` and adds commands to it, each
as words separated by a space (`myapp hello`); a group is made for each word before the last. A command takes `--url`,
`--plugin` and `--disable` as the library's commands do (`database=False` and `plugins=False` leave them out), and its
`run(args, context)` answers the exit code. Its `context` is a `CommandContext`: the database URL, the plugins and the
names switched off, and the command's own parser, for usage errors. An extension that can't be loaded, raises, or
names a command that is taken is skipped whole, with a warning, and the library's commands keep working. Extensions
are imported at every invocation, even `open-scheduler --help`, so import lightly: the heavy imports go inside `run`.
Where they take long, make them in a function that you give as `load`, too: it's called right before `run`, while Ctrl+C
still ends the process at once.

```python
import argparse

from open_scheduler.cli import CliCommands, CommandContext


def hello(args: argparse.Namespace, context: CommandContext) -> int:
    from open_scheduler.storage import Database  # a heavy import, made only when the command runs

    Database(context.url or "sqlite:///scheduler.db").engine.dispose()
    print(f"hello, {args.name}")
    return 0


def extend(commands: CliCommands) -> None:
    commands.group("myapp", help="My app's commands")
    commands.add(
        "myapp hello",
        help="Greets someone",
        run=hello,
        arguments=lambda parser: parser.add_argument("name"),
    )


extend(CliCommands())  # what `open-scheduler` does with each extension
```

**The server in pieces.** What the engine (section 18) is made of is public in `open_scheduler.server`, for an app
that builds its own server. None of it needs uvicorn.

| Name | Does |
|---|---|
| `BodyLimit(app, limit)` | at most `limit` bytes of body: 413 `request.too_large`, before the app reads a `Content-Length` over it |
| `PublicUrl(app, url)` | every request as if it came to `url`: its scheme, host and root path, from which absolute URLs are built; put it first |
| `cors_middleware(origins, extra_headers=())` | `StrictCors` as the engine sets it up: an origin that isn't listed gets no CORS header at all; put it before `BodyLimit`, so that a 413 carries them too |
| `CompressedReads(app)` | GZip for the answers to GET of 1 KB and more, except the event stream and pictures; put it around the API: `Mount("/scheduler", app=CompressedReads(api))` |
| `GetOnlyRoute(endpoint)` | a route that answers GET and HEAD, and 405 with `Allow: GET, HEAD` otherwise |
| `ReadinessProbe(database, plugins, extra=())` | `/readyz`'s check, awaited: None when the database answers and no migration history is behind, otherwise why; one check at a time, in a thread |
| `worker_lifespan(scheduler, *, run_jobs=True)` | a lifespan that runs the scheduler's worker while the app does, and ends its streams and stops it at the end |
| `prepare_database(database, plugins, *, migrate, extra=())` | migrates the database, or checks that it's up to date, under the engine's PostgreSQL advisory lock (`MIGRATION_LOCK`); `DatabaseNotReady` says why it can't start |
| `readiness(database, plugins, extra=())` | the probe's answer, without the thread |
| `MigrationHistory(name, version_table, config)` | an Alembic history of the app's own, with a version table of its own: `extra` migrates it after the library's and the plugins', under the same lock, and the probe checks it |
| `read_settings(environ, *, own_keys=False, own_hooks=False)` | the engine's settings (`EngineSettings`) from the `OPEN_SCHEDULER_*` variables, with warnings about names it doesn't know; `SettingsError` lists every problem at once. `own_hooks`: your hooks check the users, so the token settings are refused |
| `origin_of(url)` | the origin a browser sends for an http(s) URL (`scheme://host[:port]`, lowercased, no default port), as the engine's CORS compares them; `ValueError` for anything else, `null` included |
| `database_problems(url)` | what `serve --check` reports about a database URL: a driver that isn't installed, a URL SQLAlchemy can't read |
| `masked_url(url)` | the URL with its password as `***`, for a log line |

**Problems.** The library answers every error as `application/problem+json` (RFC 9457) with a `code` and `params`.
SQLite lets one write in at a time: a write that waited half a minute for a longer one, such as a large import, or a
few seconds while twenty others wait already, is refused with 503 `database.busy` and `Retry-After: 60`. The refused
write kept nothing, so a client can send it again.
On PostgreSQL two writes can each wait for a row the other one holds, and the database then ends one of them: it's
refused with 503 `database.conflict` and `Retry-After: 1`. It kept nothing either, so a client can send it again;
nothing sends it again by itself.
An app that adds routes of its own can answer the same way with `open_scheduler.api.problems`:
`problem_response(status, code, detail, params=None, *, errors=None, headers=None)` builds one (it also takes the
`conflicts` and `occurrences` of the library's own 409s),
`validation_problem(items, detail)` is the 422 `validation_failed` with its `errors` items (`{"code", "path",
"params"}`), and `install_problem_handlers(app)` makes a FastAPI app of yours answer the library's errors and its own
invalid bodies as the library's API does. The Open Scheduler app answers its own routes this way.

**Values in errors.** `Database(url)` keeps the values a failed statement was given out of its error's text and the
engine's log, as `Database(url, hide_parameters=True)` would: a failed insert then can't carry a webhook's secret, or
an app's password hash, into a log through the error. On PostgreSQL it also drops the server's own DETAIL and CONTEXT,
which show a row's values (`Key (v)=(…) already exists`), and keeps the server's first line, the SQLSTATE and the
constraint's name. `hide_parameters=False` shows them all, to debug a statement. It applies to the engine `Database`
makes from a URL; a host passing its own engine sets `hide_parameters` on it and calls
`open_scheduler.storage.db.hide_server_detail(engine)`.

**The SQLite file's mode.** The engine `Database` makes from a URL keeps a SQLite file to its owner: a new one is made
0600 before SQLite opens it (its `-wal` and `-shm` get the same mode), and one others may read is set to 0600. A host
passing its own engine calls `open_scheduler.storage.db.keep_sqlite_file_private(url)` before it connects.

`MigrationHistory`'s `config(connection)` answers the history's Alembic `Config`, with the connection (None to read
its scripts only) in `config.attributes["connection"]` for its `env.py`. Here is an app's own server around the API,
with its readiness check and the worker:

```python
from starlette.applications import Starlette
from starlette.middleware import Middleware
from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Mount, Route
from starlette.testclient import TestClient

from open_scheduler.api import scheduler_of
from open_scheduler.plugins import Plugins
from open_scheduler.server import (
    BodyLimit,
    GetOnlyRoute,
    PublicUrl,
    ReadinessProbe,
    cors_middleware,
    prepare_database,
    worker_lifespan,
)
from open_scheduler.storage import Database

database = Database("sqlite:///scheduler.db")
prepare_database(database, Plugins(), migrate=True)  # at start: one engine at a time migrates
app_api = create_app(database, ModelHooks(), run_jobs=False)  # the lifespan runs the worker
probe = ReadinessProbe(database, Plugins())


async def readyz(request: Request) -> Response:
    reason = await probe()
    return JSONResponse({"ready": reason is None, "reason": reason}, status_code=200 if reason is None else 503)


app = Starlette(
    routes=[Route("/readyz", GetOnlyRoute(readyz)), Mount("/scheduler", app=app_api)],
    middleware=[
        Middleware(PublicUrl, url="https://scheduler.example.com"),
        cors_middleware(["https://app.example.com"]),
        Middleware(BodyLimit, limit=1_000_000),
    ],
    lifespan=lambda app: worker_lifespan(scheduler_of(app_api)),
)
with TestClient(app) as client:
    print(client.get("/readyz").json())  # {'ready': True, 'reason': None}
    print(client.post("/readyz").status_code)  # 405
```

**Purging a user.** When someone leaves, or an account is deleted, `Scheduler.purge_user(tenant_id, user_id)` removes
what the library keeps of them, in one write: their role assignments (as a principal; a group's stay), their place
among notices' recipients, with the notices no one else got, and what each plugin keeps of them: the `ics` plugin
deletes their calendar feeds. It leaves their bookings, since others' history and quotas depend on them, and the event
log, quotas and resources; each assignment goes with its ordinary `role_assignment.deleted` event. It refuses with
`LastAdmin` (409 `role_assignment.last_admin`) when no tenant-wide admin assignment would be left, and removes
nothing. It answers a `PurgeReport`: how many `role_assignments` and `notices` went, and each plugin's count in
`plugins`. Only running plugins purge: `skipped` names those that would but are switched off or left out, so with the
`ics` plugin disabled the user's feeds and their secrets stay until it runs again and the purge is repeated. An
installed plugin that is switched off is never imported, so it can't be named there.

```python
from open_scheduler.errors import LastAdmin

library = Scheduler("sqlite:///scheduler.db")
report = library.purge_user("default", "dana")
print(report.role_assignments, report.plugins)  # 1 {'ics': 0}
try:
    library.purge_user("default", "alice")
except LastAdmin as error:
    print(error.code)  # role_assignment.last_admin
```

`Scheduler.purge_user` acts as the library and asks no hook, for your own code, such as a command. In a session,
`s.purge_user(user_id)` acts as the session's user: it needs `tenant.admin`, and `role.assign` on each of the user's
assignments, so one they couldn't unassign is a 403 with nothing removed. `DELETE /v1/users?id=` (section 18) calls
it, and then your hooks' `forget_user`, when they have one. A plugin removes what it keeps of a user with the hook
`purge_user(context, user_id)`: `context` is a `PurgeContext` with the `tenant_id`, the purge's `session` (the tenant
filter is on; flush, never commit) and `now`. It answers how many rows went, or None for none. Raising rolls the whole
purge back, and the error reaches the caller.

When a purge comes after your own delete and may fail, note it in your delete's write and repeat it until it has worked.
`Scheduler.purge_user(tenant_id, user_id, only_if=due)` helps with that: `due(session)` is asked first in the purge's
write, and nothing is purged when it answers `False`. On `session.connection()` it can lock and delete your note, when
your tables are in the same database: the note goes with the purge or stays with it. So a repeat takes nothing away from
someone who came back meanwhile, when you delete the note before you give them anything.

When your app deletes a group, `Scheduler.purge_group(tenant_id, group_id)` takes it out of every resource's
`principals` fields, as the library, and answers how many resources changed. A field it alone filled keeps the entry
that matches no one, as a purged user's does. It takes the group out of the quotas per group too, with what they kept of
it; one left without groups stays, and limits nobody. Without it, a field stage would wait for a group nobody is in
instead of falling back to the holders of `booking.approve`. It's for embedded hosts only for now: the REST API has no
route for it, so in service mode a group your directory deletes stays in those fields until someone edits the resources.

**Deleting a tenant.** `Scheduler.delete_tenant(tenant_id)` deletes every row of the tenant: each running plugin's
first (the hook `purge_tenant(context, tenant_id)`), then every library table's, in one write, and after it commits
the bytes of the tenant's files. A file the store fails to delete gets a `files.delete` job that tries again. It asks
no hook: deciding who may is yours (the Open Scheduler app lets an instance admin or the organization's owner, who
types its name to confirm). It answers a `TenantDeleteReport`: per table how many `rows` went, `files` and
`files_failed`, each plugin's count in `plugins`, and in `skipped` the plugins that would purge but are switched off,
whose rows stay. Rows of your own tables with a foreign key to the tenant's must go first: the database refuses the
delete otherwise, and nothing of it is done. A plugin that raises rolls the whole delete back. On PostgreSQL, a write of
the tenant at the same moment can get in its way: the delete is then rolled back and runs again by itself, so a plugin's
`purge_tenant` must change nothing but the database, and its `purge_user` too. Running it again finds nothing; a job of
the tenant that was running meanwhile finishes without writing its outcome back. What another write that ends after the
delete adds stays, such as an event: end the tenant's sessions first, and run it again later (the app does so every hour
for a day). `Scheduler.owner_ids(tenant_id)` gives the users given the tenant's preset `owner` role tenant-wide,
directly. A plugin's `purge_tenant` gets the same `PurgeContext` as `purge_user`, and filters on `tenant_id` in each of
its statements itself: the tenant filter covers ORM reads of tenant models, not `delete(...)` statements nor
`SystemTable` models.

**Who is given a permission.** `Scheduler.principals(tenant_id, permission, workspace_id=None)` answers the
principals (`users`, `groups`, and whether `everyone`) of the assignments of roles holding `permission`: tenant-wide
ones, and with a workspace that workspace's too. It asks no hook and never names the library's own ids, so your code
can count people with its own directory, for example to refuse a change that would leave nobody holding
`tenant.admin` (the library's `LastAdmin` counts assignments, not people). `Scheduler.holders` gives the people of a
workspace, through your hooks.

## The REST API

- [`openapi.json`](../openapi.json) is the contract, and CI checks that it matches the code. `@open-scheduler/core`
  has a typed client generated from it.
- Everything is under `/v1`: workspaces, resource types, resources, the tree (`/v1/workspaces/{id}/nodes`), booking
  types, bookings, series, calendars (with `/v1/calendars/{id}/working-time`), blocked periods, quotas, roles, role
  assignments, the event log, webhooks, removing a user (`DELETE /v1/users?id=`, section 18 and 21), the active
  plugins (`/v1/plugins`, with their routes under
  `/v1/plugins/<name>/`) and the timeline (`/v1/workspaces/{id}/timeline?from=&to=&locale=`), which also
  holds each row's non-working time and what the user may do.
- JSON uses snake_case. Times need an offset (`2026-12-14T09:00:00+01:00`) and come back in UTC
  (`2026-12-14T08:00:00Z`).
- Errors are [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) problems with a stable `code` and `params`, such as
  `booking.conflict`. `@open-scheduler/core` turns them into English or German messages. A `value.invalid` item says
  why in its `params`' `reason`, such as `duplicate_key`, `missing_base_week` or `unknown_pattern`; core's texts have
  a sentence for each reason a form meets, and name the value's path for any other.
- Every booking has a `version`, which is also its `ETag`. Send `If-Match: "3"` with a `PATCH` or `DELETE` to change it
  only if nobody else has in the meantime; otherwise the answer is 412 `booking.stale`. Series work the same way.
- `?dry_run=true` checks a write and keeps nothing: `POST /v1/bookings?dry_run=true`,
  `PATCH /v1/bookings/{id}?dry_run=true`, `POST /v1/series?dry_run=true` and `PATCH /v1/series/{id}?dry_run=true`
  answer what the write would, as 200 and without an `ETag`.
- The timeline read's `allowed` says what the user may do with each booking in it, and `series_allowed` what they may
  do with each series that has a booking in it: `update`, `delete`, `cancel` and `approve`, each asked of your
  `authorize` hook on the series' template. `GET /v1/series/{id}?include=allowed` answers the same for one series, in
  its `allowed`, with `view_private` when the user sees its private fields.
- `GET /v1/workspaces/{id}/utilization?from=&to=&step=&week_start=` gives, for each resource of the workspace's tree,
  in the tree's order, how much of its capacity its bookings use in each bucket of the window (at most 400 days).
  `step` is `day` (the default), `week` or `month` in the workspace's zone, and weeks start on `week_start` (1 for
  Monday, the default, to 7 for Sunday). Each bucket's `state` is `off` (no working time), `away` or `working`. Its
  `present` hours are the working time the resource isn't wholly away; `available` and `booked` are the hours weighted
  by the share of its capacity left after time away (types that block `everywhere`, in any workspace, and other
  workspaces' `shared` ones, so they don't tell an absence from an allocation) and the share this workspace's
  `shared` bookings use; types that block only their own workspace count for nothing;
  `ratio` is `booked ÷ available`, above 1 when it's over-allocated. Being shares,
  they add up across resources with different units. It needs `workspace.view`, and shows no booking.
- `GET /v1/bookings` lists a workspace's bookings in a window, by status, by `external_id` or by series. With
  `include=allowed,users` the page adds `allowed`, what the user may do with each of its bookings (as in the
  timeline read), and `users`: `{id, display_name}` for the bookings' creators and the people they're for, from your
  `get_user` hook (section 14). The timeline read carries `users` too. Without the hook `users` is empty, and the
  elements show ids. An unknown `include` value is 422.
- Without `workspace_id`, `GET /v1/bookings` reads across workspaces, and needs `mine=true` or `approvable=true`
  (otherwise 422 on `workspace_id`). `mine` gives the bookings the user made, is booked for, or that use the resource
  that is their row (the booking's people, as notices count them, section 20), in every workspace they may view, and
  needs a window or a `status`. `approvable` gives the requested bookings they may approve, in every workspace where
  they hold `workspace.approve`, leaving out those they couldn't see once confirmed; it needs no window. Both are
  paged as the workspace's list is, and with `workspace_id` they narrow that workspace's list. `GET /v1/series` takes
  the same flags; an approvable series has a requested occurrence still to come.
- `GET /v1/holidays/countries` lists the countries whose public holidays the library knows, as `{code}`, and
  `GET /v1/holidays/countries/{code}` one of them with its `categories`, its `languages` (as BCP 47 tags, `en-US`) and
  its `regions`, each `{code, name}`, named as the holiday library names it ("Bayern", "British Columbia"), or by its
  code where the library has no name. Countries carry no name: name them in the user's language with
  `new Intl.DisplayNames(locale, { type: 'region' }).of(code)`. Both need a signed-in user and read no tenant data;
  an unknown code is 404 `holidays.unknown_country`. A calendar's `holidays` (section 4) take these codes.

The overall design is in [`CLAUDE.md`](../CLAUDE.md); M1's details are in
[its spec](specs/2026-12-02-m1-walking-skeleton.md), M2's in [its spec](specs/2026-12-02-m2-rules-engine.md),
M3's in [its spec](specs/2026-12-03-m3-permissions-events.md), M4's in
[its spec](specs/2026-12-03-m4-plugins-data-out.md), M5's in [its spec](specs/2026-12-05-m5-ui-depth.md), M6's
in [its spec](specs/2026-12-05-m6-service-mode.md), and M7's in [its spec](specs/2026-12-06-m7-app.md).

## Working on Open Scheduler

| Command | What it does |
|---|---|
| `just setup` | install everything |
| `just lint` | ruff, pyright, Biome and the TypeScript checks |
| `just test` | the Python tests on SQLite, the demo host's tests and the JS unit tests (the time-zone ones under four process zones) |
| `just test-pg` | the Python tests on SQLite and on a throwaway PostgreSQL in Docker |
| `just test-lowest` | the Python tests on SQLite with the lowest versions the packages allow, in a throwaway copy |
| `just e2e` | the end-to-end tests in Chromium, and those for touch and phones in WebKit too |
| `just gen-client` | regenerate `openapi.json` and the TypeScript types |
| `just bump-version <version>` | set every package's version, the chart's and the locks ([releasing](developers/releasing.md)) |
| `just dists` | build what a release publishes into `dist/` (sdists, wheels, npm tarballs, the chart) and check it |
| `just demo` | the demo on <http://127.0.0.1:8000> |
| `just react-demo` | the React example on <http://127.0.0.1:5173>, against `just demo` |
| `just app` | the app on fresh data: open <http://localhost:5173>, which reloads on every change to `js/app-web` ([the web app](self-hosting.md#the-web-app)) |
| `just e2e-app` | build the web app and run its end-to-end tests |

What a change to the web app's pages needs is in [the web app's look](developers/web-app.md).

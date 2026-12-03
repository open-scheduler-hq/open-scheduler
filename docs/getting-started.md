# Getting started

Open Scheduler is a scheduling engine you build into your own app: a Python library with a REST API that you mount
next to your own routes, and a timeline web component, `<os-timeline>`, for your pages. This guide shows the three
ways to use the library, how to say when resources work and what bookings may do, and how to put the timeline on a
page.

> **Status:** M2 under way: M1's walking skeleton, plus calendars, time zones, booking rules and blocked periods.
> Nothing is on PyPI or npm yet, so install from a checkout of this repository. Names and APIs may still change before
> 0.1.0.

## Try the demo first

You need [uv](https://docs.astral.sh/uv/), Node 24 or newer, [pnpm](https://pnpm.io/) 10 and
[just](https://just.systems/):

```sh
just setup   # Python and JS dependencies, and the Chromium that the end-to-end tests drive
just demo    # sample data on http://127.0.0.1:8000
```

The demo host, [`examples/fastapi`](../examples/fastapi), is a small app built the way this guide describes.

## Install

Python 3.11 or newer, with SQLite or PostgreSQL 15 or newer:

```sh
pip install -e path/to/open-scheduler/python/open-scheduler               # SQLite
pip install -e "path/to/open-scheduler/python/open-scheduler[postgres]"   # PostgreSQL too (psycopg 3)
```

With uv: `uv add --editable path/to/open-scheduler/python/open-scheduler`.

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

## 1. Mount the API in your app

Your app keeps its own login. It answers three questions through *hooks*: which tenant a request belongs to, who is
calling, and whether they may do what they ask.

```python
from fastapi import FastAPI, Request

from open_scheduler.api import create_app
from open_scheduler.hooks import AuthCheck, User

ADMINS = {"alice"}


class MyHooks:
    def get_tenant_id(self, request: Request) -> str:
        return "default"  # an app with a single tenant uses one fixed id

    def get_current_user(self, request: Request) -> User | None:
        user_id = request.session.get("user_id")  # set by your login, e.g. with Starlette's SessionMiddleware
        return User(id=user_id) if user_id else None  # None: the API answers 401

    def authorize(self, check: AuthCheck) -> bool:
        # check.action: tenant.admin, workspace.view, workspace.admin, booking.create, booking.update,
        # booking.delete, booking.approve or booking.cancel. check.target: the record, or the booking as it would be
        # saved.
        return check.action != "tenant.admin" or check.user.id in ADMINS


app = FastAPI()
app.mount("/scheduler", create_app("sqlite:///scheduler.db", MyHooks()))
```

The API is now at `/scheduler/v1/…`, for example `GET /scheduler/v1/workspaces`. Starlette mounts it the same way;
examples for Django (ASGI routing) and Flask (an adapter) come later.

Tenants are kept apart: every query on the library's tables is filtered by the tenant your hook returns, and another
tenant's records answer 404, as if they didn't exist.

**Cookies:** set your login's session cookie to `SameSite=Lax` or stricter. Starlette's `SessionMiddleware` does so by
default. The API takes only `application/json` bodies (anything else gets 415), and together with such cookies that
stops other sites from sending forms to it in your users' names (CSRF).

**Your own engine:** `create_app` also takes your SQLAlchemy engine instead of a URL, so both share one connection
pool. On SQLite, turn on foreign keys for that engine. SQLite leaves them off, and the library turns them on only in
engines it creates itself, because it never adds listeners to yours. The library's foreign keys include the tenant, so
they're a second guard between tenants.

```python
from sqlalchemy import create_engine, event

engine = create_engine("sqlite:///scheduler.db")


@event.listens_for(engine, "connect")
def turn_on_foreign_keys(dbapi_connection, connection_record):
    dbapi_connection.execute("PRAGMA foreign_keys = ON")


with engine.connect() as connection:
    print(connection.exec_driver_sql("PRAGMA foreign_keys").scalar())  # 1
```

**Plugins** add booking rules through the `validate_booking` hook. Packages that register in the
`open_scheduler.plugins` entry-point group load automatically. Pass `plugins=[...]` to `create_app` to add your own in
code, or `load_entry_points=False` to load none. Each plugin states the core versions it supports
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
resource). A broken rule refuses the booking (`on_violation: "reject"`, the default) or saves it with a warning
(`"warn"`). Continuing the example:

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

## 6. Approvals and quotas

A booking type with `approval: "required"` takes new bookings as `requested`. A request counts against capacity and
quotas while it waits, and someone allowed `booking.approve` confirms or declines it. Who that is, is your `authorize`
hook's call: its target carries `created_by`, so a host can refuse self-approval. Each status change goes into the
booking's history, with an optional comment. Continuing the example:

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

Usage is stored when a booking is written, by the calendars of that moment. After someone's calendar or the
workspace's zone changes, recompute their usage from a date on: `s.quotas.recompute(...)`, or
`POST /v1/quotas/{id}/recompute` with `{"subject", "from"}`. Recompute too after creating a quota, or adding a type to
one, while people are booking: a booking saved at that very moment can miss it.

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
bookings. The element waits for the server before it accepts a change; if the server refuses, the bar goes back and
the reason is shown.

Each row is shaded where its resource doesn't work, and hatched where a blocked period closes it; hovering shows the
holiday's, exception's or blocked period's name. A line marks the current time. A drag snaps to the grid of the
booking's type, and bookings of `day` types show and edit whole days.

`just build` writes a standalone bundle, with Bryntum Scheduler Community inside, to
`js/elements/dist/standalone/os-elements.js`. Serve that file from your app and load it with a script tag:

```html
<script type="module" src="/static/os-elements.js"></script>

<os-timeline api-base="/scheduler" workspace="WORKSPACE-ID" locale="de" view="week" date="2026-12-14"></os-timeline>
```

An app with its own bundler imports the package instead, once it's on npm: `import '@open-scheduler/elements';`
defines the element. Bryntum's Community packages (`@bryntum/core-community`, `@bryntum/grid-community` and
`@bryntum/scheduler-community`, 8.0.2) are peer dependencies, so the app keeps a single copy of Bryntum.

| Attribute | Meaning | Default |
|---|---|---|
| `api-base` | where you mounted the API (required) | |
| `workspace` | the workspace's id (required) | |
| `locale` | `en` or `de` (`de-AT` and other German variants count as German) | `en` |
| `view` | `week` or `month` | `month` |
| `date` | the first day to show, `YYYY-MM-DD` | today |
| `time-zone` | the zone to show times in: an IANA name such as `America/New_York`, or `local` for the browser's | the workspace's |
| `credentials` | `same-origin`, or `include` for an API on another origin that needs cookies | `same-origin` |

The element calls the API with the browser's cookies, so your hooks see the user's own session. It never puts tokens
in URLs or in `localStorage`. It's 600 px high unless your CSS says otherwise, e.g. `os-timeline { height: 80vh; }`.
The shading takes its colours from `--os-non-working-color`, `--os-holiday-color`, `--os-blocked-color` and
`--os-now-color`.

Bryntum lays out its time axis in the browser's own zone. When the zone shown is another one, on the days the
browser's clocks change one hour of the zone shown is missing or shown twice.

It dispatches DOM events that bubble out of its shadow root:

| Event | `detail` |
|---|---|
| `os-booking-saved` | `{ booking, warnings, created }`: the server saved it; `warnings` holds e.g. `booking.over_capacity` |
| `os-booking-deleted` | `{ id }` |
| `os-booking-rejected` | `{ problem, message }`: the server (or the element) refused a change, and the bar went back |
| `os-error` | `{ problem, message }`: something else failed, such as loading the timeline |

```js
document.querySelector('os-timeline').addEventListener('os-booking-saved', (event) => {
  console.log(event.detail.created ? 'created' : 'changed', event.detail.booking.id);
});
```

## The REST API

- [`openapi.json`](../openapi.json) is the contract, and CI checks that it matches the code. `@open-scheduler/core`
  has a typed client generated from it.
- Everything is under `/v1`: workspaces, resource types, resources, the tree (`/v1/workspaces/{id}/nodes`), booking
  types, bookings, series, calendars (with `/v1/calendars/{id}/working-time`), blocked periods, quotas and the
  timeline (`/v1/workspaces/{id}/timeline?from=&to=&locale=`), which also holds each row's non-working time.
- JSON uses snake_case. Times need an offset (`2026-12-14T09:00:00+01:00`) and come back in UTC
  (`2026-12-14T08:00:00Z`).
- Errors are [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) problems with a stable `code` and `params`, such as
  `booking.conflict`. `@open-scheduler/core` turns them into English or German messages.
- Every booking has a `version`, which is also its `ETag`. Send `If-Match: "3"` with a `PATCH` or `DELETE` to change it
  only if nobody else has in the meantime; otherwise the answer is 412 `booking.stale`.

The overall design is in [`CLAUDE.md`](../CLAUDE.md); M1's details are in
[its spec](specs/2026-12-02-m1-walking-skeleton.md), and M2's in [its spec](specs/2026-12-02-m2-rules-engine.md).

## Working on Open Scheduler

| Command | What it does |
|---|---|
| `just setup` | install everything |
| `just lint` | ruff, pyright, Biome and the TypeScript checks |
| `just test` | the Python tests on SQLite, the demo host's tests and the JS unit tests (the time-zone ones under four process zones) |
| `just test-pg` | the Python tests on SQLite and on a throwaway PostgreSQL in Docker |
| `just e2e` | the end-to-end tests in Chromium |
| `just gen-client` | regenerate `openapi.json` and the TypeScript types |
| `just demo` | the demo on <http://127.0.0.1:8000> |

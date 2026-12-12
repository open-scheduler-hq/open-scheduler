# FastAPI demo host

A small app that hosts Open Scheduler the way your own app would: it mounts the API, answers the three host hooks
and puts `<os-timeline>` on a page. It also loads sample data that shows every capacity rule, calendars with
holidays, booking rules, approvals, a vacation quota, roles that say who may do what, and a webhook to an inbox page
of its own. A plugin of its own adds comments on bookings, as a plugin of yours would add a feature, and a UI plugin
shows them on the timeline.

> **Not secure.** The demo login is a list of users to pick from, without a password, so the server listens on
> 127.0.0.1 only. Webhooks may deliver to private addresses, so that the inbox on 127.0.0.1 gets them. Don't expose
> it, and don't copy the login into a real app.

## Run it

From the repository root, with [uv](https://docs.astral.sh/uv/), Node 24 or newer, pnpm and
[just](https://just.systems/):

```sh
just demo         # or: just demo 8001
```

It builds `<os-timeline>`, loads the sample data into a fresh `examples/fastapi/demo.db` and serves
<http://127.0.0.1:8000>, with the booking form on its own at <http://127.0.0.1:8000/demo/form>, the calendar at
<http://127.0.0.1:8000/demo/calendar>, the bookings list at <http://127.0.0.1:8000/demo/list>, the approvals at
<http://127.0.0.1:8000/demo/approvals>, the plugins' settings panels at <http://127.0.0.1:8000/demo/settings> and the
webhook inbox at <http://127.0.0.1:8000/demo/inbox>. Each page links to the others. Pick a user to sign in. The page keeps its state in the address, e.g.
`/?workspace=…&locale=de&view=month&date=2026-12-14&zone=local`.

The two commands behind it, from this folder:

```sh
uv run demo-seed --fresh --db demo.db [--today 2026-12-16] \
  [--inbox-url http://127.0.0.1:8000/demo/inbox]               # sample data, around today or the given day
uv run demo-host --db demo.db --port 8000                     # serve it (needs `just build` first)
```

`demo-host --stream-max-age 10` lets each timeline's stream run 10 seconds instead of 15 minutes before the page loads
the timeline again, to see that happen. Ctrl+C stops the server within about 10 seconds, even with timelines open: up
to 5 for the open requests, then up to 5 for the worker's jobs.

Both run the demo's plugin, and `demo-host` runs the worker in its own process. Open Scheduler's own commands load it
with `--plugin`, as every process of a deployment must run the same plugins; a worker of its own, say, next to the
host:

```sh
uv run open-scheduler db upgrade --url sqlite:///demo.db --plugin demo_host.plugin:plugin
uv run open-scheduler worker --url sqlite:///demo.db --plugin demo_host.plugin:plugin
```

## What's where

| File | Shows how to |
|---|---|
| [`src/demo_host/hooks.py`](src/demo_host/hooks.py) | answer the host hooks: the tenant (`default`), the signed-in user with their groups, and `authorize` with the ready-made permission model, `decide()` |
| [`src/demo_host/app.py`](src/demo_host/app.py) | mount the API at `/scheduler` next to the host's own routes and session cookie; run the worker from the host's start; receive webhooks at `/demo/inbox` |
| [`src/demo_host/inbox.py`](src/demo_host/inbox.py) | check a webhook's signature with `hmac` (Standard Webhooks), refusing old timestamps |
| [`src/demo_host/plugin.py`](src/demo_host/plugin.py) | write a plugin: a table with a key to the booking that cascades, routes under `/v1/plugins/demo/`, a permission in the presets, an action with its rule, an event handler that the worker runs, a type of custom field with settings, a kind of booking rule, English and German texts for its codes, and a template |
| [`src/demo_host/plugin_migrations/`](src/demo_host/plugin_migrations/) | the plugin's own migration history, in the library's Alembic environment |
| [`src/demo_host/templates/meeting_rooms.json`](src/demo_host/templates/meeting_rooms.json) | write a template (the guide's ["Templates"](../../docs/getting-started.md#15-templates)): a workspace with its calendar, a resource type, two rooms in a group, a booking type with rules, a role for everyone and two sample meetings, in English and German, with a parameter for the rooms' seats; the plugin's `templates()` gives it |
| [`src/demo_host/seed.py`](src/demo_host/seed.py) | create calendars, resource types, resources, workspaces, trees, booking types with rules and fields (the plugin's among them, when it's active), a blocked period, a quota with an allowance and a grant, bookings and a repeating series with `Scheduler`, without HTTP; give the preset roles to the demo's users and link the people's rows to them; make a request in Bob's name, with a webhook to the inbox just before it; and make Meeting rooms from the plugin's template, as if at noon on `--today` |
| [`static/index.html`](static/index.html) | put `<os-timeline>` on a plain page: its attributes, a workspace picker, English/German, a time-zone picker, its DOM events |
| [`static/form.html`](static/form.html) | put `<os-booking-form>` on a plain page: a workspace picker from `GET /v1/workspaces?include=actions`, a new booking or the booking or series the address names (`?booking=…`, `?series=…`), English/German, its DOM events |
| [`static/calendar.html`](static/calendar.html) | put `<os-calendar>` on a plain page: its attributes, Lab equipment with Microscope 1 picked at first, English/German, a time-zone picker, the view, the date and the picked resources kept in the address from its DOM events |
| [`static/list.html`](static/list.html) | put `<os-list>` on a plain page: a workspace picker, the window's days, the status and "Only mine" as attributes, English/German, its DOM events |
| [`static/approvals.html`](static/approvals.html) | put `<os-list status="requested">` on a plain page: Vacation's requests for whoever may approve them |
| [`src/demo_host/ui.js`](src/demo_host/ui.js) | write a UI plugin and ship it with the server plugin (`ui_module()`, M7 spec §3.1): for `<os-timeline>`, a line under a bar's name and in its tooltip, an item in the booking menu that opens a dialog and calls the plugin's routes; for `<os-booking-form>`, an editor for the plugin's field type `demo.ticket`; a panel of the organization's settings; texts in English and German. The API serves it at `/scheduler/v1/plugins/demo/ui.js`, and every page loads it with `loadPluginUi` after sign-in, unless its address says `?ui-plugins=off` |
| [`static/settings.html`](static/settings.html) | show the plugins' settings panels of one scope (the organization's, a workspace's, or the user's own), each mounted with `mountSettingsPanel` |
| [`static/inbox.html`](static/inbox.html) | show what a webhook delivered, newest first |

## The sample data

Every workspace keeps Berlin time (`Europe/Berlin`).

| Workspace | Tree | Booking types |
|---|---|---|
| Lab equipment | Erlangen → Lab A → Microscope 1, Microscope 2; Erlangen → Laptops (capacity 10) | Booking (`shared`, amount 1, `reject`; 30-minute steps, 30 minutes to 8 hours, within working time); Maintenance (`everywhere`, `reject`) |
| Vacation | Engineering → Alice, Bob; Design → Chris | Vacation (`everywhere`, `warn`; half days, no two at once for one person; needs approval); Sick leave (`everywhere`, `warn`; whole days; private, labelled "Absent", with a private note) |
| Projects | Engineering → Alice, Bob; Design → Chris, Designer (open) | Allocation (`shared`, amount 50 %, `warn`; whole days; a Ticket field of the plugin's type `demo.ticket`) |
| On-call | Alice, Bob | On-call (`workspace`, `warn`; Saturday and Sunday only, the plugin's rule `demo.weekdays`) |
| Meeting rooms | Building A → Room A, Room B (8 seats each) | Meeting (`shared`, `reject`; 30-minute steps, at most 4 hours, within office hours) |

| Calendar | Hours | Used by |
|---|---|---|
| Germany (Bavaria) | Monday to Friday 9:00–17:00; Bavaria's public holidays; Christmas Eve and New Year's Eve 9:00–12:00 | people |
| Lab hours | inherits from Germany (Bavaria); Monday to Friday 8:00–18:00 | devices |
| Part-time (Mon–Wed) | inherits from Germany (Bavaria); Monday to Wednesday 9:00–17:00 | Chris |
| Office hours | Monday to Friday 8:00–18:00 | rooms |

The Vacation workspace has a blocked period, the year-end closing (December 28 to 31), which warns about vacations.

Meeting rooms comes from the demo plugin's template `demo.meeting_rooms`, applied with 8 seats a room. Its two sample
meetings lie in the week after the seed's day, 9 and 10 days after the week's first day: 10:00 to 11:00 in Room A and
14:00 to 15:30 in Room B, on Tuesday and Wednesday where weeks start on Sunday (`en`, as the seed applies it). So
they're on working days whatever the weekday of the seed. One that didn't land on a working day would be left out: the
template's rules apply to its samples as to any booking, and the seed says so.

Who may do what comes from the preset roles (see [the guide's "Permissions"
section](../../docs/getting-started.md#9-permissions)):

| User | Role |
|---|---|
| Alice | `owner`, tenant-wide: everything, everywhere |
| Bob | `member` in Vacation (through the group `staff`), Lab equipment and On-call: books for himself |
| Chris | `member` in Vacation (through `staff`); `viewer` in Lab equipment and Projects |
| Dana | `viewer` in Lab equipment and Projects |
| everyone | `viewer` in On-call; `member` in Meeting rooms |

Alice's, Bob's and Chris's rows are linked to their users, so a vacation on Bob's row is his own. "Designer (open)" is
an open role, a person-type resource with a role and no department or user. Vacations need
approval, which only Alice gives here: nobody approves their own; the sample's own vacations are confirmed. The quota "Annual leave" allows 25 working days of vacation a year per person. Chris works part-time and
gets 15; Alice carries 3 days over into the next year, to take by the end of March. Three weeks on, Bob has asked for
a week off, and his request waits for Alice.

A microscopy training repeats every Thursday from 14:00 to 16:00 on Microscope 1, for 10 weeks from the sample's first:
a series, made with `on_conflict: skip`, so the weeks when the lab is closed then (it closes at noon on Christmas Eve
and New Year's Eve) are left out. The seed says which weeks it skipped.

The bookings lie in the current week and the next. When a public holiday or a half day would close the lab on one of
its sample days, they move on a week; the seed says which Monday they start on. Things to try:

- **Lab equipment:** move Microscope 1's Tuesday booking onto Wednesday, where the microscope kit (Microscope 1 with
  2 laptops) has it: the bar snaps back with the reason. Drag it into the evening instead: the lab is closed, and the
  bar snaps back. Nights, weekends and holidays are shaded; hover over one to see its name. Microscope 2 is in
  maintenance on Thursday. Next Tuesday afternoon all 10 laptops are out, so an 11th is refused.
- **Projects:** Alice is on two projects at 60 % each from Wednesday to Friday, which was saved with a warning. Next
  week her vacation shows on her row: as a faded bar from the Vacation workspace to Alice and Chris, who may view
  Vacation, and as a grey busy block to Dana, who sees that Alice is away, not why.
- **Vacation:** vacations move in half days. Drop Chris's vacation on Alice's row: she's on vacation already, so it
  snaps back. Drag one into the year-end closing: it's saved, with a warning.
- **On-call:** shifts run from Saturday to Monday midnight. An on-call shift doesn't use anyone's project capacity,
  but Alice's next weekend falls in her week of vacation, which was saved with a warning. The plugin's rule allows
  shifts on Saturday and Sunday only: signed in as Bob, drag his shift onto a Tuesday, and it snaps back: "On-call
  shifts only on Saturday and Sunday". The timeline reads the plugin's texts from `GET /scheduler/v1/plugins`, so the
  text shows without the UI plugin too, and in German.
- **Approvals:** in the Vacation workspace, go three weeks on. Bob's request is hatched, and its tooltip says it's
  waiting for approval. Signed in as Alice, right-click it and pick Approve or Decline, with a comment if you like:
  approved, it turns solid; declined, it leaves the timeline. Signed in as Bob, the menu offers no Approve or Decline:
  he can't approve his own request. Cancel takes a request or a vacation off the timeline.
- **Privacy:** Bob is off sick on Thursday, a private "Sick leave" with a private note. Signed in as Chris, the
  Vacation workspace shows a grey "Absent" block on Bob's row that opens nothing, and
  `GET /scheduler/v1/bookings/{id}` is 403 for him; in Projects, Bob's sick day is a busy block. Signed in as Alice,
  who may see private data, it's "Sick leave", and the API shows the note.
- **Permissions:** sign in as Dana. She sees Lab equipment, Projects and On-call, but not Vacation; her bars can't be
  moved, and drawing does nothing. Sign in as Bob and drag his request onto Alice's row: it would be hers, so it snaps
  back with the permission message.
- **Series:** on Thursday afternoon, Microscope 1's microscopy training has a ↻ before its name, and its tooltip says
  it's part of a repeating series. Drag one week's session to Friday: only that one moves, and it stays part of the
  series. `GET /scheduler/v1/series?workspace_id=…` lists the series, and `GET /scheduler/v1/bookings?series_id=…` its
  sessions; [the guide's "Series" section](../../docs/getting-started.md#7-series) shows how to change or cancel
  all of them at once.
- **Quotas, over HTTP:** sign in with `curl`, find the quota, and read its balances on a day: each person's
  allowance, grants, usage (requests included) and what's left. In January of the next year, Alice has her 25 days
  and the 3 carried over, which expire on March 31.

  ```sh
  curl -c cookies.txt -H 'Content-Type: application/json' -d '{"user": "alice"}' http://127.0.0.1:8000/demo/login
  curl -b cookies.txt http://127.0.0.1:8000/scheduler/v1/workspaces                  # the Vacation workspace's id
  curl -b cookies.txt 'http://127.0.0.1:8000/scheduler/v1/quotas?workspace_id=…'      # the quota's id
  curl -b cookies.txt 'http://127.0.0.1:8000/scheduler/v1/quotas/…/balances?date=…'   # a day, such as 2027-01-15
  ```

  A dry run checks a booking without saving it, and says what it would use of each quota. With the Vacation type's
  id (`GET /scheduler/v1/booking-types?workspace_id=…`) and Alice's (`GET /scheduler/v1/resources`), a week in
  February uses 5 of her days:

  ```sh
  curl -b cookies.txt -H 'Content-Type: application/json' 'http://127.0.0.1:8000/scheduler/v1/bookings?dry_run=true' \
    -d '{"booking_type_id": "…", "resources": [{"resource_id": "…"}],
         "start": "2027-02-01T00:00:00+01:00", "end": "2027-02-06T00:00:00+01:00"}'
  ```
- **Live updates:** open the Vacation workspace in two browsers, or in a normal and a private window, signed in as
  Alice in one and Chris in the other. As Alice, move Bob's sick leave: Chris's "Absent" block follows. Approve Bob's
  request: in Chris's window it turns solid. While a window's connection is down, an "Offline" mark shows in its
  corner, and what changed meanwhile shows once it's back. A window in a hidden tab lets its connection go, and
  catches up when it shows again.
- **The event log, over HTTP:** signed in as Alice with `curl` (see above), `GET /scheduler/v1/events` gives the log's
  `last_seq`. Change something, then `GET /scheduler/v1/events?after=<that seq>` lists what changed, who changed it
  and what each changed property was before.
- **Webhooks:** open the inbox, from the link at the top of the page. The sample's webhook was made just before Bob's
  request, so the inbox starts with that request, a `booking.created` with a valid signature, after the webhook's own
  creation. The host gave the webhook a new secret when it started, and keeps it in memory to check each message.
  Change something on the timeline: its event shows in the inbox within seconds, with its headers. Bob's sick leave
  sends nothing, since the webhook doesn't have `include_private`. Signed in as Alice with `curl`,
  `GET /scheduler/v1/webhooks` lists the webhook, `GET /scheduler/v1/webhooks/{id}/attempts` each try at delivering
  to it, and `POST /scheduler/v1/webhooks/{id}/ping` sends it a `webhook.ping`.
- **The plugin:** signed in with `curl` (see above), `GET /scheduler/v1/plugins` lists it. As Bob, comment on a
  booking in Lab equipment, where he's a member, with a booking's id from `GET /scheduler/v1/bookings`:

  ```sh
  curl -b cookies.txt -H 'Content-Type: application/json' -d '{"text": "Please leave the 40x objective in"}' \
    http://127.0.0.1:8000/scheduler/v1/plugins/demo/bookings/…/comments
  ```

  Dana, a viewer there, reads the comments (`GET` the same address) but may not add one: 403. As Alice, approve or
  decline Bob's request: within seconds the plugin comments on it, "alice approved this booking". Not with her
  comment: everyone who may see the booking reads the plugin's comments, and the core shows a decision's comment only
  to those involved and to approvers, in the booking's history. Deleting a booking deletes its comments.

  The plugin also adds a type of custom field and a kind of booking rule, with texts for their codes in English and
  German: `GET /scheduler/v1/plugins?locale=de` lists them. Each allocation in Projects has its project's ticket, such
  as `APO-7`, in a field of the type `demo.ticket`: the timeline shows it through the UI plugin. The field's pattern is a
  setting an admin writes, such as `A+-9+` (capital letters, a dash, digits): not a regular expression, which an admin
  could make slow or huge, but a pattern of the plugin's own that one pass matches. Signed in as Alice, saving `12` as
  an allocation's ticket answers 422 with the plugin's code, `demo.ticket.invalid`, at `fields.ticket`.
- **The booking form:** double-click a bar, or pick Edit in its menu, and the booking opens in a form over the
  timeline; draw on an empty spot, or double-click one, and a new booking does. The form checks what you enter as you
  go, with a dry run: signed in as Bob, draw two days of vacation on his row, and it says how many days of "Annual
  leave" they use and how many are left; the button reads "Send request", since Alice approves vacations. In Lab
  equipment, pick Microscope 1 and Microscope 2 at a time one of them is booked: the conflict shows before you save.
  Signed in as Alice, book a vacation for Chris with "Confirm now" ticked, and it's saved confirmed. Signed in as Dana,
  a bar opens read-only, with only Close. Close or Escape leaves a drawn booking unsaved.
- **The form on its own:** "Booking form", at the top of the page, opens `<os-booking-form>` on a page of its own, in
  the same workspace. The workspaces where you may only view are marked "(view only)". In Projects, book Bob with a
  ticket: the UI plugin's editor upper-cases what you type, and its pattern is the field's own, so `APO` is refused
  under the field ("A ticket looks like ABC-123") before you save, and `APO-12` is saved. The address then names the
  booking, so reloading opens it again. With `?ui-plugins=off`, the ticket shows as JSON text (`"APO-12"`), with a note
  that its editor isn't installed, and saving keeps it as it was.
- **Repeating bookings:** signed in as Bob, draw a booking on Microscope 1 in Lab equipment and pick Weekly in its
  Repeat section: the form lists the dates it would make, and names any that collide with a booking already there, with
  the reason. "Don't save" refuses the whole series; "Skip those dates" saves the rest, and the timeline shows them.
  Signed in as Alice, double-click a date of the microscopy training: it opens on its own, with a note that it's part of
  a series, and a change there changes that date only. "Edit the series" opens the series: a new description changes
  every date that hasn't started; ticking another weekday says, before you save, that the series ends and a new one
  starts with the new schedule. Signed in as Dana, the series opens read-only. On the form's own page, `?series=…` opens
  a series.
- **The UI plugin:** in Projects, each allocation's ticket shows under its name and in its tooltip. Right-click a
  booking and pick "Comments…": a dialog lists its comments and adds one. Chris, a viewer there, reads them, but adding
  one is refused with the server's reason. Open the page with `?ui-plugins=off` to see the timeline without it: no
  tickets and no "Comments…", but the plugin rule's text still shows, since it comes from the server. The settings page
  shows the plugin's panel under the organization's settings. The toolbar's
  "Export CSV" and "Subscribe" stay too: they come with the elements, and show because the server has the built-in
  plugins `csv` and `ics`.
- **Export CSV:** "Export CSV", above the timeline, saves the bookings of the range on screen: one row per booking and
  resource, the workspace's custom fields as columns, the times as the timeline shows them, in the page's language (in
  German with semicolons, which German spreadsheets read). Signed in as Chris, the Vacation workspace's export for
  December leaves out Bob's sick leave, which he may not see; Alice's has it, with its note. Over HTTP,
  `GET /scheduler/v1/plugins/csv/bookings?workspace_id=…&from=…&to=…` gives the same file, and `…/csv/resources` and
  `…/csv/balances?quota_id=…` give the resources and a quota's balances.
- **Calendar feeds:** "Subscribe" makes a calendar feed of the workspace, with a name, "Only my bookings" and "Show
  details" (off, every booking just says "Busy"). Its address is shown once, with "Copy" and a link that opens a
  calendar app. Anyone with the address reads the feed without signing in, so keep it secret. A calendar service on
  the internet can't reach 127.0.0.1, so read it with `curl` here. Signed in with `curl`,
  `GET /scheduler/v1/plugins/ics/feeds` lists your feeds; `PATCH …/feeds/{id}` changes one;
  `POST …/feeds/{id}/rotate` gives it a new address, after which the old one is 404; `DELETE` removes it. Alice, a
  tenant admin, lists everyone's with `?all=true`. A private booking shows as a busy block (or its label, with
  details): the demo host doesn't let feeds carry private data (`IcsPlugin(allow_private=True)` would).
- **Templates:** signed in with `curl` as Alice, `GET /scheduler/v1/templates?locale=de` lists the plugin's template,
  "Besprechungsräume", with its parameter "Plätze pro Raum". `POST /scheduler/v1/templates/apply` with
  `{"template": "demo.meeting_rooms", "parameters": {"seats": 4}, "dry_run": true}` answers what it would make, and
  keeps nothing; without `dry_run` it makes another "Meeting rooms", with the same rooms and calendar, which it finds
  by their `external_id`. `GET /scheduler/v1/workspaces/{id}/template?resources=true` exports a workspace as a
  template: Vacation's, applied again, gives a copy with the same booking types, quota, tree and people, and no
  bookings.
- **Views and navigation:** the toolbar's view picker has Day, Week, Month and Year. Today, ‹ and › move by the
  view's length, and the title names the period ("Week 51, 2026"). Lab equipment's day view shows hours; Vacation's
  year view shows the twelve months, the year-end closing and everyone's vacations at a glance. The page's address
  follows, so a reload comes back to the same place, and the event log below the timeline lists each
  `os-view-change`.
- **Filtering:** in Projects, "Filter" opens a panel: tick Engineering under Department and only Alice and Bob stay,
  under their group; "None" keeps the open role. Untick Allocation and the allocations go, but Bob's sick day, from
  another workspace, stays on his row. "Only mine" keeps Alice's own row and bookings. The button counts what's in use,
  "Clear" undoes it all, and the event log lists each `os-filter-change`. In Lab equipment, search for "microscopy":
  only Microscope 1 stays, since it holds the training.
- **Grouping:** in Projects, "Group by" Department regroups the people: Engineering, Design, and "No Department" for
  the open role. "None" lists everyone by name. "Collapse all" and "Expand all" act on the grouping shown, and each
  grouping keeps its own.
- **The calendar:** "Calendar" opens `<os-calendar>` on Lab equipment, with Microscope 1 picked, so a borrower sees
  its week: the imaging session, the kit it shares with two laptops (shown once) and the training. "Resources" picks
  others, or "All resources". Signed in as Bob, draw an hour on Tuesday: the form opens with Microscope 1 and the
  times. Drag a booking onto Saturday and it snaps back with the reason; drag it to a free hour and it's saved. Month,
  Year and Agenda are in the view picker, and a page under 600 px wide starts as the agenda. In Projects, pick Alice
  alone and go to the next week: her family visit, a Vacation booking, shows read-only, and to Dana, who may not see
  Vacation, as "Busy"; pick Bob as well and it goes. In Vacation, vacations are all-day entries; pick New York and they show their times.
- **The bookings list:** "Bookings list" opens `<os-list>` on today and the next 89 days, or the days the address
  names (`?from=2026-12-14&to=2026-12-27`). Click a header to sort; type "Microscope" in the field under Resources to
  keep the microscopes' rows. The header's menu has Columns: in Projects, show Ticket. Right-click a row for the
  booking menu, or double-click it for the form. The status picker and "Only mine" set `status` and `mine`.
- **Approvals:** "Approvals" opens Vacation's requests, at any date, as Alice sees them: Bob's skiing among them.
  Approve one from its menu, with a comment, and the row goes; a list of Vacation open in another window shows it
  confirmed at once. Signed in as Bob, ask for days off on the timeline, and they show in Alice's approvals at once.
- **Utilization:** Projects shows a strip at the bottom of each person's row, one cell a day, with the share of their
  capacity that's booked: Alice's reads 60 % on Monday and Tuesday, then 120 % in red from Wednesday to Friday. Bob is
  off sick on Thursday, a hatched cell, and next week he takes Thursday and Friday off, so that week reads 50 % over the
  days he's there. Hover over a cell's day for its numbers, such as "Alice, Wed, Dec 16: 120 of 100 % booked (120%)".
  Engineering's row adds up its people: 85 % on Wednesday, when Alice is at 120 % and Bob at 50 %. In the year view each
  cell is a week. "Utilization" in the toolbar turns the strip off or on, in any workspace, and the address keeps the
  choice; filter to Alice alone and Engineering's row reads hers.
- Switch to German: the messages, the holiday names and Bryntum's own texts change language.
- Pick another time zone: the bars move to that zone's times. A line marks the current time.

## Tests

```sh
uv run pytest
```

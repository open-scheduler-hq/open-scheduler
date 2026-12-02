# FastAPI demo host

A small app that hosts Open Scheduler the way your own app would: it mounts the API, answers the three host hooks
and puts `<os-timeline>` on a page. It also loads sample data that shows every capacity rule, calendars with
holidays, and booking rules.

> **Not secure.** The demo login is a list of users to pick from, without a password, so the server listens on
> 127.0.0.1 only. Don't expose it, and don't copy the login into a real app.

## Run it

From the repository root, with [uv](https://docs.astral.sh/uv/), Node 24 or newer, pnpm and
[just](https://just.systems/):

```sh
just demo         # or: just demo 8001
```

It builds `<os-timeline>`, loads the sample data into a fresh `examples/fastapi/demo.db` and serves
<http://127.0.0.1:8000>. Pick a user to sign in. The page keeps its state in the address, e.g.
`/?workspace=…&locale=de&view=month&date=2026-12-14&zone=local`.

The two commands behind it, from this folder:

```sh
uv run demo-seed --fresh --db demo.db [--today 2026-12-16]   # sample data, around today or the given day
uv run demo-host --db demo.db --port 8000                     # serve it (needs `just build` first)
```

## What's where

| File | Shows how to |
|---|---|
| [`src/demo_host/hooks.py`](src/demo_host/hooks.py) | answer the host hooks: the tenant (`default`), the signed-in user, and `authorize` (everything allowed) |
| [`src/demo_host/app.py`](src/demo_host/app.py) | mount the API at `/scheduler` next to the host's own routes and session cookie |
| [`src/demo_host/seed.py`](src/demo_host/seed.py) | create calendars, resource types, resources, workspaces, trees, booking types with rules, a blocked period and bookings with `Scheduler`, without HTTP |
| [`static/index.html`](static/index.html) | put `<os-timeline>` on a plain page: its attributes, a workspace picker, English/German, a time-zone picker, its DOM events |

## The sample data

Every workspace keeps Berlin time (`Europe/Berlin`).

| Workspace | Tree | Booking types |
|---|---|---|
| Lab equipment | Erlangen → Lab A → Microscope 1, Microscope 2; Erlangen → Laptops (capacity 10) | Booking (`shared`, amount 1, `reject`; 30-minute steps, 30 minutes to 8 hours, within working time); Maintenance (`everywhere`, `reject`) |
| Vacation | Engineering → Alice, Bob; Design → Chris | Vacation (`everywhere`, `warn`; half days, no two at once for one person) |
| Projects | Alice, Bob, Chris | Allocation (`shared`, amount 50 %, `warn`; whole days) |
| On-call | Alice, Bob | On-call (`workspace`, `warn`) |

| Calendar | Hours | Used by |
|---|---|---|
| Germany (Bavaria) | Monday to Friday 9:00–17:00; Bavaria's public holidays; Christmas Eve and New Year's Eve 9:00–12:00 | people |
| Lab hours | inherits from Germany (Bavaria); Monday to Friday 8:00–18:00 | devices |
| Part-time (Mon–Wed) | inherits from Germany (Bavaria); Monday to Wednesday 9:00–17:00 | Chris |

The Vacation workspace has a blocked period, the year-end closing (December 28 to 31), which warns about vacations.

The bookings lie in the current week and the next. When a public holiday or a half day would close the lab on one of
its sample days, they move on a week; the seed says which Monday they start on. Things to try:

- **Lab equipment:** move Microscope 1's Tuesday booking onto Wednesday, where the microscope kit (Microscope 1 with
  2 laptops) has it: the bar snaps back with the reason. Drag it into the evening instead: the lab is closed, and the
  bar snaps back. Nights, weekends and holidays are shaded; hover over one to see its name. Microscope 2 is in
  maintenance on Thursday. Next Tuesday afternoon all 10 laptops are out, so an 11th is refused.
- **Projects:** Alice is on two projects at 60 % each from Wednesday to Friday, which was saved with a warning. Next
  week her vacation shows as a grey busy block: other workspaces see that she's away, not why.
- **Vacation:** vacations move in half days. Drop Chris's vacation on Alice's row: she's on vacation already, so it
  snaps back. Drag one into the year-end closing: it's saved, with a warning.
- **On-call:** an on-call shift doesn't use anyone's project capacity, but Alice's next weekend starts while she's
  still on vacation, which was saved with a warning.
- Switch to German: the messages, the holiday names and Bryntum's own texts change language.
- Pick another time zone: the bars move to that zone's times. A line marks the current time.

## Tests

```sh
uv run pytest
```

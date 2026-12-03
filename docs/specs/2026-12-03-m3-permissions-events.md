# M3: Permissions, privacy and events

> **Status:** spec (2026-12-03), written under the owner's go-ahead for the whole roadmap; an independent review
> follows before part A starts (§14). Part of the [v1 roadmap](../roadmap.md). It builds on
> [M1](2026-12-02-m1-walking-skeleton.md) and [M2](2026-12-02-m2-rules-engine.md) and doesn't repeat them; the overall
> design is in [`CLAUDE.md`](../../CLAUDE.md).

## 1. Goal and scope

M3 answers three questions: who may do what, who may see what, and who hears about what. The `authorize` hook stays
the one place where a host decides permissions. M3 gives that hook the facts it needs, and ships a ready-made model
behind it: roles that are assigned per workspace to users, groups or everyone. Bookings can be private. Every change
becomes a domain event, written in the same transaction as the change, and those events feed live timelines, signed
webhooks and plugins.

### 1.1 In scope

- **Who a booking is for:** `booked_for`, resources that are users (`user_id`), and the two facts derived from them:
  a booking is a user's *own*, and a user is *involved* in it.
- **A ready-made permission model:** a fixed list of permissions, roles as named sets of them (with presets), and
  role assignments per workspace or tenant-wide, to a user, a group or everyone. The `decide()` function answers the
  hook from them. Hosts may use it, combine it with their own rules, or ignore it.
- **The hook grows:** `AuthCheck` gains the workspace, the booking facts and the permissions from role assignments.
  New actions: `booking.view`, `booking.override`, `resource.view_private`.
- **Admins around rules:** `override_rules` turns the rejections of a type's rules and of blocked periods into
  warnings, for users allowed `booking.override`.
- **Privacy:** private booking types (others see a labelled block only), private fields, a check of visibility on
  every read, and other workspaces' bookings in detail for users allowed to see them.
- **Domain events:** an event log with a gapless order per tenant, one event per change, and the API to read it.
- **Live updates:** a stream per workspace (Server-Sent Events) that sends each viewer what changed in their view, as
  they may see it. With several instances on PostgreSQL, LISTEN/NOTIFY spreads the news. `@open-scheduler/core` and
  `<os-timeline>` apply it.
- **Jobs and webhooks:** a job table run by an in-process worker or by `open-scheduler worker`; webhook subscriptions
  signed per Standard Webhooks, with retries and a log of attempts; the `on_event` plugin hook.

### 1.2 Out of scope

| Not in M3 | Comes in |
|---|---|
| Email, notification preferences, channel plugins | M4 (the channel hook), M7 (email) |
| Plugins that add permissions or actions | M4 |
| Admin screens for roles and assignments; permission hints in a booking form | M5, M7 |
| Accounts, login, groups as managed objects (the host or the identity provider owns users and groups) | M6 (JWT claims), M7 (app) |
| Two-stage approval, substitute approvers, qualified-user lists per item | M8 |
| Assignments limited to a subtree or to some booking types; a log of who read what; works-council reports | later (premium candidates) |

### 1.3 Four parts

M3 ships in four parts, in this order. Each part has its own plan, its own review of the whole branch and its own
merge into `main`.

| Part | Delivers |
|---|---|
| **A: who and permissions** | `booked_for` and resources that are users (§2), the hook's new facts, the permission model, `decide()`, `override_rules` (§3); on the timeline: which actions each booking allows (§3.7) |
| **B: privacy** | private types and fields, `booking.view` on every read, other workspaces' bookings in detail (§4); on the timeline: other workspaces' and private bookings (§4.5) |
| **C: events and live updates** | the event log and its API (§5), the stream per workspace and LISTEN/NOTIFY (§6); live timelines in `core` and `<os-timeline>` |
| **D: jobs and webhooks** | the job table and worker (§7.1–7.2), webhooks (§7.3–7.7), the `on_event` hook (§5.5), pruning (§5.4) |

### 1.4 Done when

Part A, in the demo (`just demo`):

1. The demo assigns roles from the presets. Alice administers everything. Bob and Chris, as the group `staff`, are
   members of Vacation. Bob is also a member of Lab equipment and On-call. Chris and a new user, Dana, are viewers of
   Lab equipment and Projects. Dana doesn't see the Vacation workspace at all. Dana's bars can't be dragged. Approve
   and decline show only for Alice.
2. Bob books his own vacation as a request. Dragging a vacation onto Alice's row as Bob snaps back with the
   message for a refused permission.
3. The getting-started guide shows presets, assignments to a user and to a group, `decide()` combined with a host
   rule, and an admin booking a microscope outside working hours with `override_rules`: saved, with the overridden
   warning.

Part B:

4. Bob has a day of sick leave, a private type labelled "Absent". Chris sees an "Absent" block on Bob's row, without
   the type or the note; `GET /v1/bookings/{id}` is 403 for him. Alice sees "Sick leave" and the note.
5. On the Projects timeline, Bob sees Alice's vacation as a bar from the Vacation workspace. Dana, who can't see that
   workspace, sees the busy shading there.

Part C:

6. Alice and Chris have the Vacation timeline open in two windows. Alice moves Bob's sick leave, and Chris's "Absent"
   block follows within two seconds. Alice approves a request, and Chris's window shows it confirmed.
7. The guide reads the event log after a cursor.

Part D:

8. A webhook to the demo's inbox (`/demo/inbox`) receives Bob's request as a signed `booking.created`, and the guide
   verifies the signature. A receiver that fails twice gets the event on the third attempt, and the webhook's attempts
   list shows all three.

Every part: all tests and CI checks pass, on SQLite and PostgreSQL.

## 2. Who a booking is for (part A)

### 2.1 `booked_for`

A booking gains `booked_for`: the id of the user the booking is for, as the host knows it (a string of up to 255
characters, like `created_by`). It defaults to the creator. The library doesn't check that the user exists; a host can
refuse unknown users in `authorize`, which sees it in the draft.

- `BookingIn`, `BookingPatch`, `BookingOut`, `BookingDraft`, `SeriesIn`, `SeriesPatch` and `SeriesOut` gain it. A
  series passes it to its occurrences; a template change can change it (M2 §7.4).
- **Quotas `per: user` charge `booked_for`** instead of the creator (M2 §6.1). The migration sets `booked_for` to
  `created_by` on every stored booking and series, so stored usage stays right.
- Changing `booked_for` runs the check, as a change of resources does, and needs approval again where the type needs
  approval (M2 §5.2): approving Bob's request isn't approving Alice's.

### 2.2 Resources that are users

A resource gains `user_id`: the user it is, for rows that are people. It's optional, unique per tenant (a user is at
most one resource), and set by tenant admins like every resource property. `GET /v1/resources?user_id=` finds a user's
row.

### 2.3 Own and involved

From these, the service derives two facts about a booking and a user:

- **Own:** the booking is booked for the user, and none of its resources is another user. Bob's vacation on his own
  row is his own; a vacation on Alice's row isn't, whoever it's booked for. A microscope booking is the own booking of
  the user it's booked for.
- **Involved:** the user created the booking, it's booked for them, or one of its resources is them.

`own` governs booking for oneself (§3.3). `involved` governs seeing private details (§4.1). A booking whose
`booked_for` is empty is nobody's own.

## 3. Permissions (part A)

### 3.1 The hook

`authorize(check: AuthCheck) -> bool` stays. `AuthCheck` gains three fields, so a host's rules don't need to query
anything:

| Field | Holds |
|---|---|
| `workspace_id` | the workspace the action is in: the target's own workspace, or the workspace itself; None for tenant-wide actions |
| `booking` | for booking targets (stored bookings, drafts, series templates): `BookingFacts(own, involved, private)`; otherwise None. `private` arrives with part B and is False until then |
| `permissions` | the permissions that role assignments give the user in `workspace_id` (or tenant-wide, when it's None); empty when the tenant assigns no roles |

`User` gains `groups`: the groups the host says the user belongs to (strings), used by role assignments to a group.

New actions:

| Action | Target | Asked |
|---|---|---|
| `booking.view` (part B) | the stored booking, the draft, or the series template | before showing a booking in full, and before and after every write to one (§4.2) |
| `booking.override` | the draft | when a request sets `override_rules` (§3.6) |
| `resource.view_private` (part B) | the resource | before showing its private fields (§4.1) |

M1's and M2's actions keep their meaning. Every action unknown to `decide()` is refused by it.

### 3.2 Permissions, roles and assignments

**Permissions** are a fixed list in M3:

| Permission | Allows |
|---|---|
| `tenant.admin` | `tenant.admin`: workspaces, resource types, resources, calendars, roles, tenant-wide assignments, webhooks, the event log |
| `workspace.view` | `workspace.view`: the workspace, its tree, types, bookings (as §4 allows) and timeline |
| `workspace.admin` | `workspace.admin`: changing the workspace, its tree, types, rules, blocked periods, quotas and its own assignments |
| `booking.book_own` | creating, changing, cancelling and deleting your own bookings (§2.3) |
| `booking.book_any` | the same for any booking |
| `booking.approve` | approving and declining requests that aren't your own, and booking `confirmed` where the type needs approval |
| `booking.approve_own` | the same for your own |
| `booking.view_private` | seeing private bookings and private fields in full (§4) |
| `booking.override_rules` | `override_rules` (§3.6) |

A **role** is a named set of permissions (`os_role`: name, unique per tenant; description; `permissions`; metadata;
external id; version). Roles are data: an admin can change one, and everyone it's assigned to changes with it.

**Presets.** `POST /v1/roles/presets` creates any of these roles that the tenant doesn't have yet (by the `preset`
column, unique per tenant), and leaves existing ones as they are:

| Preset | Permissions |
|---|---|
| `viewer` | `workspace.view` |
| `member` | `workspace.view`, `booking.book_own` |
| `planner` | `workspace.view`, `booking.book_own`, `booking.book_any` |
| `approver` | `workspace.view`, `booking.book_own`, `booking.approve`, `booking.view_private` |
| `admin` | every permission but `tenant.admin` |
| `owner` | every permission |

A **role assignment** (`os_role_assignment`) gives a role to a principal, in a workspace or tenant-wide (`workspace_id`
empty):

- the principal is `{"kind": "user", "id": "alice"}`, `{"kind": "group", "id": "hr"}` or `{"kind": "everyone"}` (every
  signed-in user of the tenant);
- a tenant-wide assignment applies in every workspace, and is the only place `tenant.admin` counts;
- the same role, principal and scope can be assigned once (409 `role_assignment.exists`);
- deleting a workspace deletes its assignments; a role can't be deleted while assigned (409 `role.in_use`).

A user's **permissions in a workspace** are the union of the permissions of every role assigned to them, to one of
their groups or to everyone, in that workspace or tenant-wide. Assignments only add. The service reads a user's
assignments once per session (one request) and keeps them for its checks.

### 3.3 `decide()`

`open_scheduler.permissions.decide(check) -> bool` answers from `check.permissions` and `check.booking` alone:

| Action | Allowed when the user has |
|---|---|
| `tenant.admin`, `workspace.view`, `workspace.admin` | the permission of the same name |
| `booking.view` | `workspace.view`, and the booking isn't private, or the user is involved, or `booking.view_private` |
| `booking.create`, `.update`, `.delete`, `.cancel` | `booking.book_any`, or `booking.book_own` and the booking is their own |
| `booking.approve` | `booking.approve` and the booking isn't their own, or `booking.approve_own` |
| `booking.override` | `booking.override_rules` |
| `resource.view_private` | `tenant.admin`, or the resource is the user (`user_id`) |
| anything else | nothing: refused |

`booking.update` is asked twice, as in M1, with the stored booking and with the draft, so a member can't move their
own booking onto someone else's row. A host that uses the model writes `return decide(check)`, or combines it:

```python
def authorize(self, check: AuthCheck) -> bool:
    if check.action == "booking.create" and is_frozen(check.target):  # a host rule on top
        return False
    return decide(check)
```

### 3.4 Order of checks

M1's order (M1 §4.7) stays. Part B adds the view check (§4.2) right after the record is found and before the action's
own check, so a user who can't see a booking gets 403 whatever they try.

### 3.5 Reading and writing roles and assignments

- Roles: any signed-in user can read them; writing needs `tenant.admin`. A role's `permissions` must come from the
  list (`value.invalid` at `permissions/<index>`, with the allowed values).
- Assignments in a workspace: reading and writing need `workspace.admin` there. Tenant-wide ones need `tenant.admin`.
- `GET /v1/me?workspace_id=` returns the current user (with groups) and their permissions there from assignments, or
  tenant-wide without `workspace_id`. A UI can use it to hide what the user can't do. It reflects only role
  assignments, not a host's own rules.

### 3.6 Booking around rules

`BookingIn`, `BookingPatch`, `SeriesIn` and `SeriesPatch` gain `override_rules` (default false). With it, the service
asks `booking.override` with the draft (403 if refused). Then the rejecting findings that are **overridable** don't
reject: they're saved as warnings marked `overridden: true`.

- `Finding` gains `overridable` (default false). The built-in rules set it for the booking type's `rules` list
  (duration, notice, advance, working time, overlap) and for blocked periods. Granularity, quotas and the capacity
  check never set it: they keep the grid, the allowances and the physical limits that other bookings rely on.
- A plugin decides for its own findings.
- `override_rules` on a series applies to each occurrence.

### 3.7 The timeline: what each booking allows

`TimelineOut` gains `allowed`: for each booking it lists, the actions the user may take on it, among `update`,
`delete`, `cancel` and `approve` (which covers declining). It's computed with the hook, so it follows a host's own
rules too. `<os-timeline>` makes a bar read-only without `update`, and shows each menu item only when its action is
allowed and the status fits. Creating isn't listed: a drag-create that the server refuses snaps back with the 403
message, as every refusal does.

### 3.8 Storage (migration 0005)

`os_role` and `os_role_assignment`; `user_id` on `os_resource` (unique per tenant, when set); `booked_for` on
`os_booking` and `os_booking_series`, filled from `created_by`. Each later part has its own migration: B adds
`privacy` and `private_label` to `os_booking_type` (0006), C the event log (0007), D jobs and webhooks (0008).

## 4. Privacy (part B)

### 4.1 Private types and private fields

- A booking type gains `privacy`: `public` (the default) or `private`, and `private_label`, the text that users who
  can't see the booking are shown instead (for example "Absent"; empty means the UI's word for "Private").
- A field definition gains `private` (default false), on booking types and on resource types.
- **Who sees what:**
  - A booking of a private type shows in full only to users allowed `booking.view` on it. The ready-made model allows
    involved users and users with `booking.view_private`.
  - A private field of a booking shows only to users who could see a private booking of that type in full.
  - A private field of a resource shows only to users allowed `resource.view_private`: tenant admins and the user the
    resource is, in the ready-made model.
  - `description`, `metadata` and `external_id` of a public booking stay visible to everyone who may view it, as in
    M1. They're hidden with the rest of a private booking.

### 4.2 Viewing before acting

`booking.view` becomes part of every path that touches a stored booking:

- Reading one (`GET /v1/bookings/{id}`, its history) needs it: 403 otherwise.
- Every write to a stored booking (update, delete, approve, decline, cancel, and the series writes that touch it)
  asks it on the stored booking before the action's own check, and on the result before saving. Nobody changes what
  they can't see, and nobody makes a booking they couldn't see afterwards.
- Creating asks it on the draft. Creators are involved, so the ready-made model always allows it.

### 4.3 Every read

| Read | A booking the user may view | A booking they may not |
|---|---|---|
| `GET /v1/bookings` (lists) | listed, private fields as §4.1 | left out; a page can hold fewer than `limit` items, and its `next_cursor` still goes on |
| `GET /v1/bookings/{id}`, `/history` | shown | 403 |
| Series (`GET /v1/series`, `/{id}`): the template as the target | shown | left out of lists; 403 |
| The timeline, this workspace | in `bookings` | in `private_bookings` (§4.5) |
| The timeline, other workspaces | in `others` (§4.5) | in `busy`, as in M1 |
| Conflicts (M1 §5.6) and the `overlap` rule's ids | in `booking_ids` | counted in a new `private` count, or in `other_workspaces` as in M1 |
| History comments (M2 §5.3) | shown to involved users and to users allowed `booking.approve` on it | hidden |
| Quota balances (M2 §6.5) | as in M2 | a quota that counts a private type shows each subject's balance only to the subject (the resource's user, or the user for `per: user`) and to users with `booking.view_private`; others get 403 |

Events follow the same rules (§6.2). Plugins receive everything, since they run inside the host.

### 4.4 Redacting fields

Outputs leave a private field out of `fields`, as if it weren't set; `field_defs` still list it, marked `private`.
Nothing else changes shape: every model keeps its fields and types.

### 4.5 The timeline

`TimelineOut` gains four lists:

| Field | Holds |
|---|---|
| `private_bookings` | this workspace's requested and confirmed bookings in the window that the user may not view: `id`, `resources` (with amounts), `start`, `end` and `label` (the type's `private_label`) |
| `others` | other workspaces' bookings that `busy` counts (types that block `everywhere` or `shared`, on resources of this tree) and that the user may view, in full |
| `other_booking_types`, `other_workspaces` | the types and workspaces of `others`, for names and colours |

`busy` keeps M1's meaning, minus the bookings now listed in `others`: the user sees each booking once, either in
detail or as load. In `<os-timeline>`, private bookings are read-only bars with their label, and other workspaces'
bookings are read-only bars with the workspace's name in the tooltip.

## 5. Events (parts C and D)

### 5.1 The log

Every write appends its events to `os_event`, in the same transaction:

| Column | Holds |
|---|---|
| `id` | a UUIDv7, the event's identity (webhooks use it as `webhook-id`) |
| `seq` | the event's position in its tenant's log: gapless and in commit order |
| `type` | `<kind>.<action>` (§5.2) |
| `occurred_at`, `actor` | when, and which user (None for the worker) |
| `workspace_id` | the subject's workspace, or None |
| `subject_kind`, `subject_id` | what changed |
| `data` | the subject's API output after the change, in full (before it, for `deleted`) |
| `changes` | for updates: each changed property with its previous value |
| `facts` | what filtering needs without another query: for bookings, the resource ids before and after, the type's `blocks` and `privacy` before and after, and the users its resources are |

**Order.** Right before commit, the transaction takes its tenant's row in `os_event_counter` and raises its `seq` by
its number of events. That row stays locked until the commit, so the next writer in the tenant waits for it, and
`seq` follows commit order with no gaps. This is the last lock a write takes, and it's held only for the end of the
transaction. Dry runs write no events.

### 5.2 Event types

One change makes one event. Kinds and actions:

| Kind | Actions |
|---|---|
| `workspace`, `node`, `resource_type`, `resource`, `booking_type`, `calendar`, `blocked_period`, `quota`, `quota_allowance`, `quota_grant`, `role`, `role_assignment`, `webhook` | `created`, `updated`, `deleted` |
| `booking` | `created`, `updated`, `deleted`, `approved`, `declined`, `cancelled` |
| `series` | `created`, `updated`, `deleted`, plus one event per occurrence it changes |

- A booking's events carry its `status`. `changes.status` says what it was, so "now waits for approval" is a
  `created` or `updated` booking whose status is `requested` and wasn't before.
- A schedule change of a series (M2 §7.4) is `series.updated` for the old series and `series.created` for the new
  one, plus the events of the occurrences.
- The status actions' events carry the comment in `data.comment`.
- A test lists every write route of the OpenAPI document and checks that each one appends its event.

### 5.3 Reading the log

`GET /v1/events?after=<seq>&limit=` (tenant admins) returns the events after `seq` in order, in full, with
`last_seq`. Without `after`, it returns no events and the current `last_seq`, so a new reader starts from now. An
`after` older than what's kept is 410 `events.expired`.

### 5.4 Keeping events (part D)

Events are kept 30 days by default (`event_retention`). Part D's worker deletes older ones daily. Until then, they
stay.

### 5.5 Plugins: `on_event` (part D)

`on_event(event: Event)` is a new plugin hook. It runs in the worker, after the commit, once per event and in `seq`
order for each tenant. A failure is retried with the job's backoff (§7.1), so a plugin sees an event at least once and
should be idempotent; `event.id` is stable. A plugin gets each event in full. When no plugin implements the hook, no
jobs are queued for it.

## 6. Live updates (part C)

### 6.1 The stream

`GET /v1/workspaces/{id}/stream` (needs `workspace.view`) is a Server-Sent Events stream of what changes in that
workspace's timeline, for the user who opened it:

| Message | Data | The client |
|---|---|---|
| `booking` | a requested or confirmed `BookingOut` of this workspace that the user may view, with `cause`: the event's type | puts it in `bookings` |
| `booking_removed` | `{id}`, and `cause` if the user may view the booking | removes it from `bookings` (deleted, declined, cancelled, or no longer viewable) |
| `private` | a private booking (§4.5) | puts it in `private_bookings` |
| `private_removed` | `{id}` | removes it from `private_bookings` |
| `other` | another workspace's booking the user may view | puts it in `others` |
| `other_removed` | `{id}` | removes it from `others` |
| `reload` | `{reason}`, and for busy changes `resource_ids`, `start`, `end` | loads the timeline again, at most once per second |
| `forbidden` | none | stops: the user lost `workspace.view` |

Each message's `id` is the event's `seq`. Every 15 seconds a comment keeps the connection alive.

### 6.2 What a viewer gets

For each event, the stream works out the messages for its user:

- **A booking of this workspace:** if it's requested or confirmed after the change, `booking` when the user may
  view it and `private` when they may not. If it was in one list before the change and isn't in it now (it moved to
  the other list, or left the timeline), a removal from that list comes first. The service works out "before" from
  the event's `data` and `changes`.
- **A booking of another workspace:** only if, before or after the change, its type blocks `everywhere` or `shared`
  and it uses a resource of this tree. `other` if, after the change, it's requested or confirmed, still counts here
  and the user may view it; `other_removed` if it was shown before and isn't now; and `reload` (with its resources
  and times) whenever `busy` counts it before or after.
- **This workspace, its tree, its booking types, its blocked periods, the resources of its tree, any calendar, any
  booking type of another workspace:** `reload`.
- **Roles and role assignments:** the stream reads the user's assignments again, sends `forbidden` and closes if
  `workspace.view` is gone, and sends `reload` otherwise.
- Anything else: nothing.

Visibility uses the hook, called with the event's data and facts. A stream never queries a booking again for this.

### 6.3 Several instances

An instance reads each new event once and shares it among its streams. It learns of new events this way:

- **Its own writes:** in memory, right after the commit.
- **Other instances' writes, on PostgreSQL:** each write calls `pg_notify('open_scheduler_events', <tenant>)` in its
  transaction. A listener per instance (one connection, `LISTEN`) wakes the tenant's streams, which read the new rows
  by `seq`.
- **No notification at all** (SQLite with a second process): every stream also checks for new events every 5
  seconds.

Nothing is lost: the log is the truth, and streams read it by `seq`.

### 6.4 Resuming and limits

- A client that reconnects sends `Last-Event-ID`, and the stream goes on after that `seq`. If the events after it have
  been deleted (§5.4), the stream starts with `reload`.
- A stream ends after 15 minutes (`stream_max_age`), and the client reconnects. That way a stream gets the host's
  permissions afresh, including rules the host keeps outside role assignments.
- The stream is the library's first `async` endpoint (M1 §4.5): database reads run in worker threads.

### 6.5 `core` and `<os-timeline>`

- `@open-scheduler/core` gains `subscribe(client, workspaceId, handlers)`: SSE over `fetch` (so token hosts can send
  headers), with reconnects, `Last-Event-ID` and backoff. Its timeline sync applies the messages to the Bryntum
  stores, and keeps a booking being dragged until the drop.
- `<os-timeline>` subscribes while it's on a page (attribute `live`, on by default) and shows a small "offline" mark
  when the stream is down.

## 7. Jobs and webhooks (part D)

### 7.1 Jobs

`os_job` holds work for later: `kind`, `payload`, `run_at`, `attempts`, `max_attempts`, `status` (`queued`,
`running`, `done`, `failed`), `last_error`, and a lease (`locked_until`).

- Jobs are queued in the transaction that causes them, so a rolled-back write queues nothing.
- A worker claims due jobs (`FOR UPDATE SKIP LOCKED` on PostgreSQL), runs each in its tenant's context, and marks it
  done. A failure is retried after 30 seconds, 2 minutes, 10 minutes, 1 hour, 6 hours and 24 hours, then marked
  failed. A job whose lease ran out (a crashed worker) is claimed again.
- Done jobs are deleted after 7 days, failed ones after 30.

### 7.2 The worker

- `create_app(..., run_jobs=True)` (the default) starts one worker thread on the first request, since a mounted app
  doesn't get the host's startup events. `Scheduler.start_worker()` and `stop_worker()` start and stop it directly.
- `open-scheduler worker` runs workers as their own process; hosts that use it pass `run_jobs=False` to the API.
- Daily maintenance jobs prune events (§5.4), jobs and webhook attempts.

### 7.3 Webhooks

`os_webhook` (tenant admins only): `url`, `events` (patterns such as `booking.*`; `*` alone matches everything; the
default), `workspace_ids` (empty means every workspace), `include_private` (default false), `active`, description,
metadata, external id. Each event that matches an active webhook queues one delivery job in the event's transaction.

### 7.4 Payloads and signatures

- The body is the event as `GET /v1/events` shows it, except that without `include_private` a private booking's event
  carries only what §4.5 shows of it.
- Signatures follow [Standard Webhooks](https://www.standardwebhooks.com/): `webhook-id` (the event's id, the same on
  every attempt), `webhook-timestamp` (Unix seconds), and `webhook-signature: v1,<base64 HMAC-SHA256 of
  "<id>.<timestamp>.<body>">` with the webhook's secret. Their libraries verify it in most languages.
- The secret (`whsec_` and 32 random bytes in base64) is returned once, on create and on
  `POST /v1/webhooks/{id}/rotate-secret`. After a rotation, the old secret signs too for 24 hours, as a second
  signature in the same header.

### 7.5 Delivery

- A delivery is a POST with a 10-second timeout. Redirects aren't followed.
- A 2xx answer is a success. 410 deactivates the webhook. Anything else, or no answer, is retried as §7.1 says.
- Deliveries aren't ordered; receivers order by the event's `seq`.
- Each attempt is logged in `os_webhook_attempt`: time, duration, status code or error, and the first 1 KiB of the
  answer. `GET /v1/webhooks/{id}/attempts` lists them, newest first; they're kept 30 days.
- `POST /v1/webhooks/{id}/ping` queues a delivery of a `webhook.ping` message to that webhook alone. It isn't a
  change, so it isn't in the log, and its `seq` is the log's current one.

### 7.6 Network safety

Webhook URLs are `http` or `https`. A delivery is refused if the host resolves to a loopback, private, link-local,
multicast or reserved address, unless `webhooks_allow_private_networks=True` (the demo and the tests set it). The
check runs on the address actually connected to, so DNS can't be swapped between the check and the request.

### 7.7 Settings

`create_app()` and `Scheduler()` take `run_jobs`, `event_retention`, `stream_max_age`,
`webhooks_allow_private_networks` and `webhook_timeout`. The CLI's `worker` reads the same settings from the
environment (`OPEN_SCHEDULER_*`).

## 8. API summary

| Part | Endpoints and fields |
|---|---|
| A | `GET /v1/me`; `GET`, `POST /v1/roles`, `POST /v1/roles/presets`, `GET`, `PATCH`, `DELETE /v1/roles/{id}`; `GET`, `POST /v1/role-assignments` (filters `workspace_id`, `tenant_wide`, `role_id`, `principal_kind`, `principal_id`), `GET`, `DELETE /v1/role-assignments/{id}`; `booked_for` and `override_rules` on bookings and series; `user_id` on resources and `GET /v1/resources?user_id=`; `overridden` on warnings; `allowed` on the timeline |
| B | `privacy` and `private_label` on booking types; `private` on field definitions; `private_bookings`, `others`, `other_booking_types`, `other_workspaces` on the timeline; `private` in conflicts |
| C | `GET /v1/events`; `GET /v1/workspaces/{id}/stream` |
| D | `GET`, `POST /v1/webhooks`, `GET`, `PATCH`, `DELETE /v1/webhooks/{id}`, `POST /v1/webhooks/{id}/rotate-secret`, `/ping`, `GET /v1/webhooks/{id}/attempts`; the `open-scheduler worker` command |

New codes, with English and German messages: `role.in_use`, `role_assignment.exists`, `events.expired`,
`webhook.url_invalid`. Every new route joins the tenant-isolation test.

## 9. Demo data

- (A) The presets. Alice: `owner`, tenant-wide. Group `staff` (Bob and Chris): `member` in Vacation. Bob: `member` in
  Lab equipment and On-call. Chris and Dana: `viewer` in Lab equipment and Projects. Everyone: `viewer` in On-call.
  The people's rows are linked to their users. The demo login lists Dana. The demo's hooks answer with `decide()`.
- (B) A private type "Sick leave" in Vacation, labelled "Absent", with a private field "Note"; Bob has a day of it.
- (D) The demo host has an inbox page (`/demo/inbox`) and a webhook to it, so deliveries can be watched.

## 10. Testing

- **Engine and permissions, with Hypothesis:** `decide()` against a plain table of every action, permission set and
  booking fact; adding a permission never takes an allowed action away; own and involved against brute force on
  random bookings, resource links and users.
- **Privacy sweep:** private values hold a marker string. For a user who may not see them, no response of any read
  route, no timeline, stream message, conflict or warning carries the marker. Like the tenant-isolation test, it lists
  every route from the OpenAPI document, so a new route can't skip it.
- **Events:** every write route appends its event (§5.2). On PostgreSQL, concurrent writers in one tenant get gapless
  `seq`s in commit order.
- **Live updates:** for random sequences of changes and random viewers, applying the stream's messages to the
  timeline read before them gives the timeline read after them (on small cases). A stream on one instance gets
  events written through another (PostgreSQL). Streams of one tenant never see another's events.
- **Jobs and webhooks:** the retry schedule; two workers never run one job twice (PostgreSQL); signatures against
  the Standard Webhooks test vectors; private addresses refused; a local receiver that fails twice gets the third
  attempt.
- **TypeScript:** the mapping of `allowed`, `private_bookings` and `others`; the stream client's parser, reconnects
  and `Last-Event-ID`.
- **End to end:** read-only bars and menus for Dana (A); the "Absent" block and the other workspace's bar (B); two
  pages kept in step (C).

## 11. Docs

- `docs/getting-started.md` gains runnable sections: permissions (A), privacy (B), events and live updates (C),
  webhooks and the worker (D).
- `docs/bryntum.md` records what the work finds (read-only events, styling private and other workspaces' bars).
- The M1 and M2 specs' notes that point to M3 are updated as the parts land.

## 12. Risks

| Risk | Mitigation |
|---|---|
| A read path forgets privacy | Visibility is checked in one service module, and the privacy sweep covers every route (§10). |
| The hook is called for every booking of a timeline and every event of a stream | The ready-made model answers from memory; the docs ask hosts to keep `authorize` free of I/O, or to cache. |
| The event counter makes a tenant's writes take turns at commit | It's the last lock, held for the end of the transaction only; the PostgreSQL concurrency test measures it. |
| Many open streams | An instance reads each event once and shares it; streams end after 15 minutes. |
| Webhooks used to reach internal services | Private addresses refused by default, checked on the connected address (§7.6). |
| A mounted API gets no startup events | The worker starts on the first request, or explicitly (§7.2). |

## 13. Decisions

Made while writing this spec (2026-12-03), under the owner's go-ahead for the whole roadmap:

- **One hook, more facts.** The host's `authorize` stays the only decision point. The ready-made model is a function
  over `AuthCheck`, so hosts can combine it with their own rules.
- **Role assignments**, not "grants": quota grants already use that word (M2 §6.3).
- **Roles are data** with presets. Permissions are a fixed list until plugins can add some (M4). Groups come from
  the host, on `User`.
- **`booked_for` defaults to the creator.** A booking is someone's own only if no other user's row is in it.
- **Private is per type**, with a label, plus private fields; a per-booking setting can come later.
- **Seeing comes first:** every action on a booking asks `booking.view` before and after, so permissions never
  reveal what privacy hides.
- **One event per change, in the transaction**, with a gapless `seq` per tenant from a counter row taken last.
- **Streams send view updates, not raw events.** A viewer learns that a block moved, not that a sick leave was
  approved.
- **Jobs in a table**, run by an in-process or separate worker, with no other infrastructure; webhooks follow
  Standard Webhooks.
- **`override_rules` covers a type's rules and blocked periods** only: never quotas, the capacity check or the grid.

## 14. Review

The independent review's findings, and how they were settled, are recorded here before part A starts.

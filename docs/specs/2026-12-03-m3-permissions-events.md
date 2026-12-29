# M3: Permissions, privacy and events

> **Status:** spec (2026-12-03), settled after an independent review (§13), under the owner's go-ahead for the whole
> roadmap. Part of the [v1 roadmap](../roadmap.md). It builds on [M1](2026-12-02-m1-walking-skeleton.md) and
> [M2](2026-12-02-m2-rules-engine.md) and doesn't repeat them; the overall design is in
> [`CLAUDE.md`](../../CLAUDE.md).

## 1. Goal and scope

M3 answers three questions: who may do what, who may see what, and who hears about what. The `authorize` hook stays
the one place where a host decides permissions. M3 gives that hook the facts it needs, and ships a ready-made model
behind it: roles assigned per workspace or tenant-wide, to users, groups or everyone. Bookings can be private. Every
change becomes a domain event, written in the same transaction as the change, and the events feed live timelines and
signed webhooks.

### 1.1 In scope

- **Who a booking is for:** `booked_for`, resources that are users (`user_id`), and two facts derived from them: a
  booking is a user's *own*, and a user is *involved* in it.
- **A ready-made permission model:** a fixed list of permissions, roles as named sets of them (with presets), and
  role assignments per workspace or tenant-wide, to a user, a group or everyone. `decide()` answers the hook from
  them; hosts use it, combine it with their own rules, or ignore it. A command creates a tenant's first owner.
- **The hook grows:** `AuthCheck` gains the workspace, facts about the booking, and the permissions from role
  assignments. New actions cover viewing, booking around rules and managing roles.
- **Booking around rules:** `override_rules` turns the rejections of a type's rules and of blocked periods into
  warnings, for users allowed `booking.override`.
- **Privacy:** private booking types (others see a labelled block), private fields, visibility checked on every read
  and before every write, and other workspaces' bookings in detail for users allowed to see them.
- **Domain events:** an event log in a gapless order per tenant, one event per changed record, read through the API
  and pruned after a retention period.
- **Live updates:** a stream per workspace (Server-Sent Events) that sends each viewer what changed in their view, as
  they may see it. Several instances on PostgreSQL wake each other with LISTEN/NOTIFY. `@open-scheduler/core` and
  `<os-timeline>` apply it.
- **Jobs and webhooks:** a job table run by an in-process worker or by `open-scheduler worker`; webhooks signed per
  Standard Webhooks, with retries and a log of attempts.

### 1.2 Out of scope

| Not in M3 | Comes in |
|---|---|
| The `on_event` plugin hook, email, notification preferences, channel plugins | M4 (hooks), M7 (email) |
| Plugins that add permissions or actions | M4 |
| `GET /v1/me`, admin screens for roles and assignments, permission hints in a booking form | M5, M7 |
| Accounts, login, groups as managed objects (the host or the identity provider owns users and groups) | M6 (JWT claims), M7 (app) |
| Two-stage approval, substitute approvers, qualified-user lists per item | M8 |
| Signing with two secrets during a rotation; turning off a webhook that fails for days | later |
| Assignments limited to a subtree or to some booking types; a log of who read what; works-council reports | later (premium candidates) |

Resources stay readable by every signed-in user of the tenant, as in M1 (§2.1).

### 1.3 Four parts

M3 ships in four parts, in this order. Each part has its own plan, its own review of the whole branch and its own
merge into `main`.

| Part | Delivers |
|---|---|
| **A: who and permissions** | resources that are users and `booked_for` (§2); the hook's new facts, the permission model, `decide()`, the first owner, `override_rules` (§3); on the timeline, what the user may do (§3.8) |
| **B: privacy** | private types and fields, viewing before acting, every read checked, quotas that count private types (§4); on the timeline, other workspaces' bookings and private blocks (§4.7) |
| **C: events and live updates** | the event log, its API and pruning (§5); the stream per workspace and LISTEN/NOTIFY (§6); live timelines in `core` and `<os-timeline>` |
| **D: jobs and webhooks** | the job table and the worker (§7.1–7.2), webhooks (§7.3–7.7), daily pruning by the worker |

### 1.4 Done when

Part A, in the demo (`just demo`):

1. The demo assigns roles from the presets (§9). Alice owns the tenant. Bob and Chris, as the group `staff`, are
   members of Vacation. Dana doesn't see the Vacation workspace. As Dana, the bars on the Projects timeline can't be
   dragged, and nothing can be drawn on it. Approve and decline show only for Alice.
2. Bob books his own vacation, which becomes a request. Dragging it onto Alice's row snaps back with the message for
   a refused permission.
3. The guide creates a tenant's first owner, assigns presets to a user and to a group, combines `decide()` with a
   host rule, and books a microscope outside working hours with `override_rules`: saved, with the overridden warning.

Part B:

4. Bob has a day of sick leave, a private type labelled "Absent". On the Vacation timeline, Chris sees an "Absent"
   block on Bob's row, without the type or the note, and `GET /v1/bookings/{id}` is 403 for him. Alice sees
   "Sick leave" and the note.
5. On the Projects timeline, Chris sees Alice's vacation as a bar from the Vacation workspace. Dana, who can't see
   that workspace, sees the busy shading there.

Part C:

6. Alice and Chris have the Vacation timeline open in two windows. Alice moves Bob's sick leave, and Chris's "Absent"
   block follows within two seconds. Alice approves a request, and Chris's window shows it confirmed.
7. The guide reads the event log after a cursor, and prunes it.

Part D:

8. A webhook to the demo's inbox (`/demo/inbox`) receives Bob's request as a signed `booking.created`, and the guide
   verifies the signature. In the tests, with a fixed clock, a receiver that fails twice gets the event on the third
   attempt, and the webhook's attempts list shows all three.

Every part: all tests and CI checks pass, on SQLite and PostgreSQL.

## 2. Who a booking is for (part A)

### 2.1 Resources that are users

A resource gains `user_id`: the user it is, as the host knows them (up to 255 characters), for rows that are people.
It's optional and unique per tenant (a user is at most one resource), and tenant admins set it like every resource
property. `GET /v1/resources?user_id=` finds a user's row.

Resources, `user_id` included, stay readable by every signed-in user of the tenant, as in M1. Sensitive data about a
resource belongs in a private field (§4.1), not in `metadata`.

### 2.2 `booked_for`

A booking gains `booked_for`: the user the booking is for (a string of up to 255 characters, like `created_by`), or
null for nobody.

- **Default.** When a create doesn't send `booked_for`, it's the user of the booking's only resource that is a user;
  without such a resource, or with several, it's the creator. Alice entering a vacation on Bob's row books it for
  Bob; a microscope booking is for its creator. Without a resource that is a user, a booking on a person who has no
  account (a type that holds `people`, §2.3) is for nobody: that person isn't its creator (changed 2026-12-27).
- **Null** means for nobody: a maintenance block, a placeholder. It's nobody's own, and `per: user` quotas don't
  count it.
- **It follows the row.** An update that changes the resources and doesn't send `booked_for` keeps the stored one,
  unless the stored one is the user of the booking's only user resource. Then it becomes the user of the only user
  resource after the change, if there is exactly one. Dragging Bob's vacation onto Alice's row makes it Alice's.
  Moved to a resource that is nobody's user (a colleague without an account), it's for nobody: Bob can't read the
  colleague's sick leave as his own. From there, moved to a user's row, it's that user's (changed 2026-12-21, M10).
- The library doesn't check that the user exists; a host can refuse unknown users in `authorize`, which sees
  `booked_for` in the draft.
- `BookingIn`, `BookingPatch`, `BookingOut`, `BookingDraft`, `SeriesIn`, `SeriesPatch`, `SeriesOut` and the rules'
  `BookingSpec` gain it. A series passes it to its occurrences, with the same default and the same rule on changes.
- **Quotas `per: user` count `booked_for`** instead of the creator (M2 §6.1). The migration sets `booked_for` to
  `created_by` on every stored booking and series, so stored usage stays right.
- **Changing `booked_for` adds no time** to check (M2 §4.3): the rules that look at the booking's time don't run for
  it. It moves the booking's `per: user` usage from the old user to the new one, which the quota check sees (M2
  §6.4), and it needs approval again where the type needs approval (M2 §5.2): approving Bob's request isn't
  approving Alice's.

### 2.3 Own and involved

From these, the service derives two facts about a booking (as stored, or as it would be saved) and the user:

- **Own:** the booking is booked for the user, and none of its resources is another user. Bob's vacation on his own
  row is his own; a vacation on Alice's row isn't, whoever it's booked for. A microscope booking is the own booking
  of the user it's booked for.
- **Involved:** the user created the booking, it's booked for them, or one of its resources is them.

Booking for oneself needs `own` (§3.3). Approving needs the user not to be involved, unless they may approve their
own (§3.3). Seeing private details needs being involved or a permission (§4.1).

A person's row that isn't linked to a user counts as nobody, so a member's booking on it is their own. Admins link
people's rows to their users before giving them `member`; the guide says so. A resource type can say its rows are
people (`people`): then a row of it without a user is someone else, so a booking on it is nobody's own, and a
person's `active_until` shows only to users who may see their private fields (changed 2026-12-22, M10).

## 3. Permissions (part A)

### 3.1 The hook

`authorize(check: AuthCheck) -> bool` stays. `AuthCheck` gains three fields, so a host's rules don't need to query
anything:

| Field | Holds |
|---|---|
| `workspace_id` | the workspace the action is in: the target's workspace, or the workspace itself; None for tenant-wide actions |
| `booking` | for booking targets (stored bookings, drafts, series templates): `BookingFacts(own, involved, private)`, where `private` says the type is private (part B; False until then); otherwise None |
| `permissions` | the permissions role assignments give the user in `workspace_id`, or tenant-wide when it's None (§3.2); empty when the tenant assigns no roles |

`User` gains `groups`: the groups the host says the user belongs to, used by assignments to a group.

New actions; M1's and M2's keep their meaning:

| Action | Target | Asked |
|---|---|---|
| `workspace.book` | the workspace | for the timeline's `actions` (§3.8): may the user book here at all? Each booking is still checked |
| `booking.override` | the draft | when a request sets `override_rules` (§3.7) |
| `role.write` | the role, as stored and as it would be saved | creating, changing and deleting a role (§3.6) |
| `role.assign` | the assignment, with its role | creating and deleting an assignment (§3.6) |
| `booking.view` (part B) | the stored booking, the draft or the series template | before showing a booking, and before and after every write to one (§4.2) |
| `booking.view_private` (part B) | the same | before showing a booking's private fields (§4.1) |
| `workspace.view_private` (part B) | the workspace | before making private data public (§4.8), and for webhooks that include private data (§7.3) |
| `quota.view_private` (part B) | `QuotaSubject(quota, subject, user_id)` | before showing a subject's numbers that tell about a private type's bookings (§4.5) |
| `resource.view_private` (part B) | the resource | before showing its private fields (§4.1) |

A host whose `authorize` refuses actions it doesn't know must allow these as each part lands, or users lose access:
from part B on, every read of a booking asks `booking.view`.

### 3.2 Permissions, roles and assignments

**Permissions** are a fixed list in M3:

| Permission | Allows |
|---|---|
| `tenant.admin` | the action `tenant.admin`: workspaces, resource types, resources, calendars, roles, tenant-wide assignments, webhooks, the event log. It counts only tenant-wide |
| `workspace.view` | the workspace, its tree, types, bookings (as §4 allows) and timeline |
| `workspace.admin` | changing the workspace, its tree, types, rules, blocked periods, quotas and its assignments |
| `booking.book_own` | creating, changing, cancelling and deleting your own bookings (§2.3) |
| `booking.book_any` | the same for any booking |
| `booking.approve` | approving and declining requests you aren't involved in, and booking `confirmed` where the type needs approval |
| `booking.self_approve` | the same for bookings you're involved in |
| `booking.view_private` | seeing private bookings, private fields and private quota numbers in full (§4) |
| `booking.override_rules` | `override_rules` (§3.7) |

A **role** is a named set of permissions (`os_role`: `name`, unique per tenant; `description`; `permissions`;
`preset`; `metadata`; `external_id`). Roles are data: change one, and everyone it's assigned to changes with it.

**Presets.** `POST /v1/roles/presets` creates those of these roles the tenant doesn't have yet (by `preset`, unique
per tenant) and leaves the others alone:

| Preset | Permissions |
|---|---|
| `viewer` | `workspace.view` |
| `member` | `workspace.view`, `booking.book_own` |
| `planner` | `member`'s, and `booking.book_any` |
| `approver` | `member`'s, and `booking.approve` |
| `admin` | every permission but `tenant.admin` and `booking.view_private` |
| `owner` | every permission |

No preset short of `owner` sees private data; a tenant gives that through a role of its own, such as "HR".

A **role assignment** (`os_role_assignment`) gives a role to a principal, in one workspace or tenant-wide
(`workspace_id` null):

- the principal is `{"kind": "user", "id": "alice"}`, `{"kind": "group", "id": "hr"}` or `{"kind": "everyone"}`
  (every signed-in user of the tenant);
- a tenant-wide assignment applies in every workspace;
- a role, principal and scope can be assigned once (409 `role_assignment.exists`); assignments have no PATCH, since
  those three are all they are;
- deleting a workspace deletes its assignments; a role can't be deleted while assigned (409 `role.in_use`).

A user's **permissions in a workspace** are the union of the permissions of every role assigned to them, to one of
their groups or to everyone, in that workspace or tenant-wide; tenant-wide, only tenant-wide assignments count.
Assignments only add. Each operation (each service call) reads the user's assignments once and keeps them for its
checks.

### 3.3 `decide()`

`open_scheduler.permissions.decide(check) -> bool` answers from the check alone:

| Action | Allowed when the user has |
|---|---|
| `tenant.admin`, `workspace.view`, `workspace.admin` | the permission of the same name |
| `workspace.book` | `workspace.view`, and `booking.book_own` or `booking.book_any` |
| `booking.create`, `.update`, `.delete`, `.cancel` | `workspace.view`, and `booking.book_any`, or `booking.book_own` and the booking is their own |
| `booking.approve` | `workspace.view`, and `booking.approve` and they aren't involved, or `booking.self_approve` |
| `booking.override` | `workspace.view` and `booking.override_rules` |
| `role.write` | `tenant.admin`, and every permission of the role |
| `role.assign` | `workspace.admin` in the assignment's workspace, or `tenant.admin` for a tenant-wide one; and every permission of the role, in that scope |
| `booking.view` | `workspace.view`, and the booking isn't private, or they're involved, or `booking.view_private` |
| `booking.view_private`, `workspace.view_private` | `workspace.view`, and they're involved (bookings only) or `booking.view_private` |
| `quota.view_private` | the subject is the user (`user_id`), or `workspace.view` and `booking.view_private` |
| `resource.view_private` | `tenant.admin`, or the resource is the user (`user_id`) |
| anything else | nothing: refused |

`booking.update` is asked twice, as in M1, with the stored booking and with the draft, so a member can't move their
own booking onto someone else's row. `role.write` is asked with the role as stored and as it would be saved, so
nobody adds or removes a permission they don't hold. A host that uses the model writes `return decide(check)`, or
combines it:

```python
def authorize(self, check: AuthCheck) -> bool:
    if check.action == "booking.create" and is_frozen(check.target):  # a host rule on top
        return False
    return decide(check)
```

### 3.4 The first owner, and keeping one

Under `decide()`, a tenant without assignments allows nobody anything. Two ways in, both outside the hook:

- `open-scheduler roles bootstrap --url <database-url> --tenant acme --user alice` creates the presets the tenant
  lacks and assigns `owner` to the user, tenant-wide. Running it again changes nothing. It's also the way back in
  when no owner is left. `--url` falls back to the `OPEN_SCHEDULER_DATABASE_URL` environment variable. It gives
  the `owner` role back `tenant.admin` if it lost it and leaves its other permissions as the tenant set them; it
  says which ones the role lacks, and `--reset-owner-role` gives it every permission back (nobody can put back a
  permission they don't hold, so an owner who took one off the role by mistake couldn't otherwise undo it).
- A `Scheduler` without hooks allows everything (M1), so a host's setup code can do the same through the service.

Once a tenant has a tenant-wide assignment of a role with `tenant.admin`, it keeps one: deleting the last such
assignment, or removing `tenant.admin` from the last such role, is 409 `role_assignment.last_admin`.

### 3.5 Order of checks

M1's order (M1 §4.7) stays. Part B adds the view check (§4.2) right after the record is found and before the
action's own check, so a user who can't see a booking gets 403 whatever they try.

### 3.6 Reading and writing roles and assignments

- Roles: every signed-in user may read them. Creating, changing and deleting one asks `role.write`, with the stored
  role and with the role as it would be saved. A role's `permissions` must come from the list (`value.invalid` at
  `permissions/<index>`, with the allowed values).
- Assignments: `GET /v1/role-assignments?workspace_id=` lists a workspace's assignments and needs `workspace.admin`
  there. Without `workspace_id`, it needs `tenant.admin` and lists every assignment, or only the tenant-wide ones
  with `tenant_wide=true`. Further filters: `role_id`, `principal_kind`, `principal_id`. Creating and deleting an
  assignment asks `role.assign`.

### 3.7 Booking around rules

`BookingIn`, `BookingPatch`, `SeriesIn` and `SeriesPatch` gain `override_rules` (default false). With it, the service
asks `booking.override` with the draft (403 if refused). Then the rejecting findings that are **overridable** don't
reject: they're returned as warnings, each marked `overridden: true`, and the booking's event records their codes
(§5.1).

- `Finding` gains `overridable` (default false). The built-in rules set it for the booking type's `rules` list
  (duration, notice, advance, working time, overlap) and for blocked periods. Granularity, quotas and the capacity
  check never set it: they keep the grid, the allowances and the physical limits that other bookings rely on.
- A plugin decides for its own findings.
- On a series, `override_rules` applies to each occurrence.

### 3.8 The timeline: what the user may do

`TimelineOut` gains:

- `actions`: what the user may do in the workspace, among `book` (`workspace.book`) and `admin` (`workspace.admin`);
- `allowed`: for each booking it lists, the actions the user may take on it, among `update`, `delete`, `cancel` and
  `approve` (it covers declining). Every listed booking is active, so it's asked about all four, `approve` too: an edit
  can send a confirmed booking back for approval, and the UI checks the status itself.

Both come from the hook, so they follow a host's own rules too. `<os-timeline>` makes a bar read-only without
`update`, shows each menu item only when its action is allowed and the status fits, and turns off drawing new
bookings without `book`. A change the server refuses still snaps back with the 403 message.

### 3.9 Storage (migration 0005)

`os_role` and `os_role_assignment`, unique on tenant, role, principal and workspace, where a missing workspace or
principal id counts as one value (partial unique indexes, on both databases); `user_id` on `os_resource`, unique per
tenant when set; `booked_for` on `os_booking` and `os_booking_series`, filled from `created_by`. Each later part has
its own migration: B the privacy columns (0006), C the event log (0007), D jobs and webhooks (0008).

## 4. Privacy (part B)

### 4.1 Private types and private fields

- A booking type gains `privacy`: `public` (the default) or `private`, and `private_label`, the text shown to users
  who can't see the booking (for example "Absent"; empty means the UI's word for "Private"). Different labels tell
  viewers which private type a block is, so types whose very names are sensitive should share a label.
- A field definition gains `private` (default false), on booking types and on resource types.
- **Who sees what:**
  - A booking is shown to users allowed `booking.view` on it. For a private type, the ready-made model allows
    involved users and users with `booking.view_private`; others see a block (§4.7).
  - A booking's private fields are shown to users allowed `booking.view_private` on it. The service asks only when
    the type has private fields.
  - A resource's private fields are shown to users allowed `resource.view_private`: tenant admins and the user the
    resource is, in the ready-made model.
  - `description`, `metadata` and `external_id` of a booking are shown with the booking, as in M1, and hidden with
    the rest of a private one.

### 4.2 Viewing before acting

`booking.view` becomes part of every path that touches a stored booking:

- Reading one (`GET /v1/bookings/{id}`, its history) needs it: 403 otherwise.
- Every write to a stored booking (update, delete, approve, decline, cancel, and the series writes that touch it)
  asks it on the stored booking before the action's own check, and on the result before saving. Nobody changes what
  they can't see, and nobody makes a booking they couldn't see afterwards.
- Creating asks it on the draft. Creators are involved, so the ready-made model always allows it.
- Dry runs ask the same as the writes they rehearse.
- A write may not show its writer private fields they can't see as stored: when `booking.view_private` is refused on
  the stored booking (or series template, or occurrence) and would be allowed on the result, as after booking it for
  themselves or putting their own row on it, it's 403. Decided from the type's field definitions, whatever is
  stored (part B's review).

### 4.3 Writing fields you can't see

`fields` is replaced as a whole (M1 §5.1). For a user not allowed `booking.view_private` on the stored booking, its
private keys keep their stored values, and sending one is 422 `field.private` at `fields/<key>`, on a series'
template change and schedule change alike. Answers to writes are redacted like reads (§4.6).

### 4.4 Every read

| Read | A booking the user may view | A booking they may not |
|---|---|---|
| Lists (`GET /v1/bookings`, `GET /v1/series`; for a series, the template is the target) | listed | left out; a page still holds up to `limit` viewable items |
| `GET /v1/bookings/{id}`, `/history`, `GET /v1/series/{id}` | shown | 403 |
| The timeline, this workspace | in `bookings` | in `private_bookings` (§4.7) |
| The timeline, other workspaces | in `others` (§4.7) | in `busy`, as in M1 |
| Ids in conflicts (M1 §5.6), in the `overlap` rule's findings, and in a series' `rejected` and `skipped` occurrences | listed, whatever its workspace | counted: in `private` if it's in the caller's workspace, in `other_workspaces` if not |
| History comments (M2 §5.3) | shown to involved users and to users allowed `booking.approve` on it | hidden with the history |

Quotas follow §4.5; the event log, streams and webhooks follow §5.3, §6.3 and §7.4. Plugins receive everything,
since they run inside the host.

### 4.5 Quotas that count a private type

A quota that counts a private type tells about private bookings through every number it keeps per subject. For such a
quota, the service asks `quota.view_private` with `QuotaSubject(quota, subject, user_id)`, where `user_id` is the user
the subject is: the subject itself for `per: user`, the resource's `user_id` for `per: resource`, none for
`per: workspace`. Without it:

- balances leave the subject out, and naming it with `subject=` is 403;
- the subject's grants and allowances are left out of lists, and reading one is 403;
- a quota finding about the subject keeps only `quota_id`, `name` and the period, without the numbers;
- a dry run's `usage` leaves the subject out.

A rejection still tells the user that the subject has no room left. Only users who may book for the subject can learn
that.

**A private type that counts on some days only** (added 2026-12-29). A type can join or leave a quota as of a day (M2
§6.1), and then only the numbers that tell of a private type's days are asked about. The answer comes from the quota,
its types' privacy as it is now, and its grants. No booking is looked at, so hiding a number doesn't tell whether there
was a private booking.
- **A period's numbers** (its balance, a finding, a line of a dry run) tell when a private type counts on one of its
  days.
- **With carry-over, every later period's numbers tell too.** What was carried over is used first. So the more was left
  of one period, the more is left of the next one's own days, even when the carried part itself has long run out, and
  so on from period to period. A later period also tells when nothing was carried into it: if it showed, it would say
  that nothing was left. That holds for the whole quota, whoever has something carried over, since that depends on
  what they booked.
- **Without carry-over, the later periods show.** If the quota used to carry over, they show after the last period in
  which something carried over is valid.
- **A grant that somebody entered** can be valid in more than one period, and then holds a rest as well: when it's
  valid in a period that tells, the later ones it's valid in tell too, but only the numbers of the subject it was
  entered for.
- **A grant itself** tells when a private type counts on a day it's valid on. A carry-over also tells when the period it
  comes from does.
- **An own allowance** tells when a private type counts in the current period or later. It says nothing of what was
  used.
- **Carrying a period over by hand** (M8 §4.2) works for every admin, but its answer has no counts when the period's
  numbers tell and `workspace.view_private` is refused: a grant is made only for who had something left. The grants and
  their events are hidden as well. The log's position isn't: `seq` counts every event (§5.1), so `last_seq` moves on by
  the grants a run wrote, by hand or by the hour. **An admin who may change a person's own allowance can work out from
  it what that person used**, private bookings included: they set the allowance, carry the period over, and see by how
  much the position moved. It's accepted because dry runs already tell the same admin that number if they may book for the
  person (above: a rejection says that the subject has no room left). It's new only for a role that may change quotas
  but not book for others, so give `quota.write` only to people who may know it.
- **Lists** leave out the grants that tell. Naming a subject whose allowance may not be seen is 403.
- **Counting again** for a subject (`recompute`) goes by the days from its `from` on.
- **An event** keeps what its grant or allowance told when it was written.

### 4.6 Redacting fields

Outputs leave a private field out of `fields`, as if it weren't set; `field_defs` still list it, marked `private`.
Nothing else changes shape: every model keeps its properties and types.

### 4.7 The timeline

`TimelineOut` gains:

| Field | Holds |
|---|---|
| `private_bookings` | this workspace's requested and confirmed bookings in the window that the user may not view, each with exactly `id`, `resources` (with amounts), `start`, `end` and `label`. The `id` is derived from the booking's id (a name-based UUID), so it stays the same across changes but doesn't show when the booking was made |
| `others` | other workspaces' bookings that `busy` counts (types that block `everywhere` or `shared`, on resources of this tree) and that the user may view, redacted like any booking |
| `other_booking_types` | the types of `others`, with only `id`, `workspace_id`, `name` and `color` |
| `other_workspaces` | the workspaces of `others`, with only `id` and `name` |

`busy` keeps M1's meaning, minus the bookings now in `others`: the user sees each booking once, either in detail or as
load. In `<os-timeline>`, private bookings are read-only bars with their label, and other workspaces' bookings are
read-only bars with the workspace's name in the tooltip.

### 4.8 Making private data public

Changing a booking type's `privacy` from `private` to `public`, or a booking type's field from private to not, asks
`workspace.view_private` as well as `workspace.admin`: an admin who can't see private data can't publish it. So
does removing a private field (adding it back as public would show the stored values), making a quota count no private
type on days on which it counts one, by changing its types or deleting that type (every subject's numbers would show,
§4.5), turning a quota's `carry_over` off when only that hides its later periods (one that then shows would say that
nobody had anything left; it goes by the settings, so the refusal doesn't say so either), and
linking a resource to a user (`user_id`), who becomes involved in the private bookings on it: that one is asked
tenant-wide, with the resource as it would be linked, as well as `tenant.admin` (part B's review). A resource type's
fields need `tenant.admin`, whose holders may see resources' private fields anyway.

## 5. Events (part C)

### 5.1 The log

Every write appends its events to `os_event`, in the same transaction:

| Column | Holds |
|---|---|
| `id` | a UUIDv7, the event's identity (webhooks send it as `webhook-id`) |
| `seq` | its position in its tenant's log: gapless and in commit order |
| `type` | `<kind>.<action>` (§5.2) |
| `occurred_at`, `actor` | when, and the user of the session that made the change |
| `workspace_id` | the subject's workspace, or null |
| `subject_kind`, `subject_id` | what changed |
| `data` | the subject's API output after the change, in full; before it, for `deleted` |
| `changes` | for updates and status actions: each changed property with its previous value |
| `comment` | the comment of an approval, a decline or a cancellation |
| `overridden` | the codes of the findings that `override_rules` let through (§3.7) |
| `facts` | what filtering needs without another query: for bookings, before and after the change, the resource ids, the type's `blocks` and `privacy`, the keys of its private fields, and the users the resources are; for resources, the keys of private fields. It's internal and never leaves the server |

**Order.** Right before commit, a transaction with events takes its tenant's row of `os_event_counter` (`tenant_id`,
`last_seq`, `pruned_through`) and raises `last_seq` by its number of events, in one statement
(`INSERT … ON CONFLICT DO UPDATE`, with `RETURNING` on PostgreSQL; SQLite, which has `RETURNING` only since 3.35,
reads the row back in the same transaction). The row stays locked until the commit, so the
tenant's next writer waits, and `seq` follows commit order with no gaps. It's the last lock a write takes, held only
for the end of the transaction, so it adds no cycle to M2's lock order (M2 §8.3). `os_event_counter` is a system
table: it has no automatic tenant filter, and only this statement and pruning (§5.4) touch it. Dry runs write no
events.

### 5.2 Which writes append what

One changed record makes one event:

| Kind | Actions |
|---|---|
| `workspace`, `node`, `resource_type`, `resource`, `calendar`, `booking_type`, `blocked_period`, `quota`, `quota_allowance`, `quota_grant`, `role`, `role_assignment`, `webhook` | `created`, `updated`, `deleted` |
| `booking` | `created`, `updated`, `deleted`, `approved`, `declined`, `cancelled` |
| `series` | `created`, `updated`, `deleted`, `approved`, `declined`, `cancelled`, each followed by one `booking` event per occurrence the write creates, changes or deletes |

- An update that changes nothing appends nothing.
- A delete that removes other records with it appends only its own `deleted` event, and consumers treat the others
  as gone: deleting a workspace removes its tree, types, blocked periods, bookings, series, quotas and assignments;
  deleting a node removes its subtree; deleting a quota removes its allowances and grants.
- A schedule change of a series (M2 §7.4) is `series.updated` for the old series, `series.created` for the new one,
  and the occurrences' events.
- A booking's events carry its `status`, and `changes.status` says what it was, so "now waits for approval" is a
  `created` or `updated` booking whose status is `requested` and wasn't before.
- No event: dry runs, recomputing quota usage (`POST /v1/quotas/{id}/recompute`), webhook pings (§7.5).
  `POST /v1/roles/presets` appends a `role.created` per role it creates. Rotating a webhook's secret is
  `webhook.updated`; no event holds the secret.
- A test holds a table from every write route of the OpenAPI document to the events it appends, possibly none. A
  route missing from the table fails it.

### 5.3 Reading the log

`GET /v1/events?after=<seq>&limit=` needs `tenant.admin`. It returns the events after `seq`, in order, as the reader
may see them, each like the record's own read: a booking event only if `booking.view` allows the booking after the
change (before it, for `deleted`); private fields only with `booking.view_private` or `resource.view_private`; the
comment as history comments are shown. It also returns `last_seq`, the last seq it looked at, which the next call
passes as `after`, so events the reader may not see are skipped once.

Without `after`, it returns no events and the current `last_seq`, so a new reader starts from now. An `after` below
`pruned_through`, or above the log's last seq (a restored database), is 410 `events.expired`: the reader must start
again.

### 5.4 Keeping events

Events are kept 30 days by default (`event_retention`, at least one hour). `Scheduler.prune_events()` and
`open-scheduler events prune <database-url>` delete older ones in every tenant and raise each tenant's
`pruned_through`; part D's worker runs it daily. Until something prunes, events stay: deleting a booking doesn't
remove its earlier events, which hold its data. Hosts that must erase someone's data prune with a shorter retention.

## 6. Live updates (part C)

### 6.1 Where a client starts

`TimelineOut` gains `last_seq`: the log's last seq, read before everything else the timeline reads, so the timeline
includes at least the events up to it. A client opens the stream after it, and ignores every change whose seq isn't
above the `last_seq` of the timeline it holds, after every reload too.

### 6.2 The stream

`GET /v1/workspaces/{id}/stream?after=<seq>` (needs `workspace.view`) is a Server-Sent Events stream of what changes
in that workspace's timeline, for the user who opened it. Each event of the log that changes something for this user
is one message: its `id` is the event's seq, and its data is `{"ops": [...]}`, applied in order:

| Op | Holds | The client |
|---|---|---|
| `booking` | a requested or confirmed `BookingOut` of this workspace that the user may view, with its `allowed`, and since 2026-12-29 `users`, the names of its people (M5 §12.5) | puts it in `bookings`, unless it holds a later version |
| `booking_removed` | `id` | removes it from `bookings` |
| `private` | a private block (§4.7) | puts it in `private_bookings` |
| `private_removed` | `id` (the block's) | removes it from `private_bookings` |
| `other` | another workspace's booking the user may view | puts it in `others`, unless it holds a later version |
| `other_removed` | `id` | removes it from `others` |
| `reload` | `reason` | loads the timeline again (at most once a second) and goes on |

The stream ends with one of these messages:

| Message | Meaning |
|---|---|
| `restart` | load the timeline again and reconnect after its `last_seq`: the stream reached `stream_max_age`, `after` had expired (§6.5), or the stream couldn't look at an event (the host's hook raised, or an older release wrote data the models can't read any more; it's logged) |
| `forbidden` | the user lost `workspace.view` |
| `gone` | the workspace was deleted |

Every 15 seconds the stream sends a `ping` message whose `id` is the last seq it has looked at, so a reconnect
doesn't look at the same events again.

### 6.3 What a viewer gets

For each event, the stream works out how its subject looked to this user before and after the change, from the
event's `data`, `changes` and `facts` and the hook; it never queries a booking again for this. It sends the ops that
turn the first into the second, and nothing when they're the same: a viewer learns that a block moved, not that a
sick leave was approved or its note edited.

- **A booking of this workspace:** before and after, it's in `bookings` (active, and the user may view it), in
  `private_bookings` (active, and they may not), or in neither. The removal from the list it left comes before the
  addition to the list it joined.
- **A booking of another workspace:** only if, before or after, its type blocks `everywhere` or `shared` and it uses
  a resource of this tree. It's in `others` when active and the user may view it. Otherwise, when active, it counts
  in `busy`, and the stream sends `reload` only when its share of `busy` changed: it started or stopped counting, or
  its times, resources, amounts or type's blocking changed.
- **This workspace, its tree, its booking types and blocked periods, any resource type, the resources of its tree,
  any calendar, another workspace's booking type:** `reload`.
- **Roles and role assignments:** the stream reads the user's assignments again; `forbidden` if `workspace.view` is
  gone, `reload` otherwise.
- **The deletion of this workspace:** `gone`. Of another workspace: `reload`.
- Anything else: nothing.

### 6.4 Several instances

An instance reads each new event once per tenant and shares it among its streams. It learns of new events:

- **from its own writes:** in memory, right after the commit;
- **from other instances' writes, on PostgreSQL:** after each commit with events, the writer sends
  `NOTIFY open_scheduler_events` with the tenant and the seq its log reached (`{"tenant": "<tenant>", "seq": <seq>}`),
  outside the transaction, so commits don't wait for PostgreSQL's notification lock. A listener per instance, on its
  own connection outside the host's pool and reconnecting when it drops, wakes the tenant's streams. It hears the
  instance's own commits too, and skips payloads that aren't notices. An instance reads only for a seq past what it
  has read, so hearing of a commit twice costs no read;
- **always:** every 5 seconds, per instance and tenant with open streams, a check for new events. It covers SQLite
  with several processes, a lost notification, and connection poolers that drop `LISTEN`.

Nothing is lost: the log is the truth, and streams read it by seq. A stream holds no database connection between
reads. Its reads and hook calls run on a small thread pool of their own, so streams don't take the threads that
serve the API.

### 6.5 Resuming and limits

- A client reconnects with `Last-Event-ID` (or `after`), and the stream goes on after it. An `after` below
  `pruned_through` or above the log's last seq has expired: the stream sends `restart`.
- An event's facts are what was true when it happened. While the stream catches up on the log, an op that shows a
  booking (`booking`, `private`, `other`) goes out only when it's the op the booking gives as it is now, with its facts
  now; otherwise `reload` (`reason` `booking`). So a replay from an old `after` never shows a booking deleted before
  the user could view it, one of a type made private since, or an older version of one (changed 2026-12-22).
- A stream ends with `restart` after 15 minutes (`stream_max_age`). The client loads the timeline again, so changes
  to a host's own rules reach open timelines within that time.
- About every minute (a tenth either side) a stream asks again whether its user may view the workspace, with their
  role assignments read again. A check only narrows: of the groups the stream was opened with, it keeps those the
  host's `get_user` still lists (unknown to the host: no access), and never adds one, so a group added, or a newer
  token's broader groups, wait for a reconnect. A host without `get_user` gets `authorize` asked again as the user
  opened it. A user who may not any more gets `forbidden`, so a group's members, which change outside the log, reach
  open streams within a minute; one who still may with fewer groups gets `reload` (`group`), as after a role event,
  so the page holds nothing the narrower user can't see. A `get_user` that raises is logged and asked again at the
  next check; it denies nothing (changed 2026-12-23).
- The stream is the library's first `async` endpoint (M1 §4.5).

### 6.6 `core` and `<os-timeline>`

- `@open-scheduler/core` gains `subscribe(client, workspaceId, handlers)`: SSE over `fetch` (so token hosts can send
  headers), with reconnects, `Last-Event-ID` and backoff. Its timeline sync applies the ops to the Bryntum stores, and
  keeps a booking being dragged until the drop.
- `<os-timeline>` subscribes while it's on a page (attribute `live`, on by default) and shows a small "offline" mark
  while the stream is down.

## 7. Jobs and webhooks (part D)

### 7.1 Jobs

`os_job` holds work for later: `tenant_id`, `kind`, `lane`, `payload`, `run_at`, `attempts`, `status` (`queued`,
`running`, `done`, `failed`), `last_error`, `locked_until`. It's a system table, like the event counter: workers claim
the jobs of every tenant through a session without a tenant, and each job runs in a session of its own tenant.

- Jobs are queued in the transaction that causes them, so a rolled-back write queues nothing.
- A worker claims due jobs (`FOR UPDATE SKIP LOCKED` on PostgreSQL) and holds each for a lease of 5 minutes. A job
  whose lease ran out (a crashed worker) is claimed again, so a job runs at least once, and never twice at the same
  time.
- A kind may put its jobs in lanes: a tenant's jobs in one lane run one at a time, the earliest due first. A job that
  fails comes due again after the lane's jobs due before it.
- A failed job runs again on its kind's schedule, then is marked `failed`. One refused only because another write held
  SQLite's one write lock too long runs again a minute later whatever its kind, and that uses up no attempt, 60 times
  at most.
- Done jobs are deleted after 7 days, failed ones after 30.

### 7.2 The worker

- `create_app(..., run_jobs=True)` (the default) starts the worker on the first request, since a mounted app doesn't
  get the host's startup events. A host that wants jobs to run right after a restart calls
  `Scheduler.start_worker()` at startup; `stop_worker()` stops it.
- `Scheduler.run_worker()` runs a worker and keeps the calling thread until stopped, and `open-scheduler worker` (with
  `--url` or `OPEN_SCHEDULER_DATABASE_URL`, as the other commands) runs one as its own process; hosts that use either
  pass `run_jobs=False` to the API.
- A worker runs jobs on a small pool (4 threads). A webhook's deliveries and pings share a lane (§7.1), so a receiver
  that doesn't answer holds one thread at a time until the timeout, and the others go on with other webhooks'
  deliveries. It wakes at once for jobs its own process queues, and checks for others every 5 seconds.
- `Scheduler.run_due_jobs()` runs the jobs that are due by the scheduler's clock, once, and returns; tests and the
  demo use it.
- Every day, the worker prunes events (§5.4), done and failed jobs, and webhook attempts, in every tenant with
  events.

### 7.3 Webhooks

`os_webhook` (tenant admins only) holds `url`; `events`, patterns such as `booking.*` (`*`, the default, matches
all); `workspace_ids`; `include_private` (default false); `active`; `description`; `metadata`; and `external_id`.
With `workspace_ids` empty, a webhook gets every event, including those of no workspace; otherwise only those
workspaces' events, ignoring ids of deleted workspaces. Turning `include_private` on asks `workspace.view_private`
for each workspace the webhook covers (every workspace, when it covers all).

Each event that matches an active webhook queues one delivery job in the event's transaction.

### 7.4 Payloads and signatures

- The body is the event as `GET /v1/events` shows it (§5.3) to a reader who may see everything, except without
  `include_private`: then the events of a booking that is private before or after the change, and those of the
  allowances and grants that tell of a private type's days (§4.5), aren't delivered at all, and private fields (of
  bookings and of resources) and comments are left out of the rest. The message is built when the attempt runs, from
  the webhook as it is then. Webhooks' own events never hold their `url`, which often holds the receiver's token; an
  update that changed only the URL isn't delivered. An attempt records `private` when its message held anything a
  webhook without `include_private` wouldn't get.
- Signatures follow [Standard Webhooks](https://www.standardwebhooks.com/): `webhook-id` (the event's id, the same
  on every attempt; a ping has its own), `webhook-timestamp` (the attempt's time, in Unix seconds), and
  `webhook-signature: v1,<signature>`, where the signature is the base64 HMAC-SHA256 of `<id>.<timestamp>.<body>`
  over the exact bytes sent. Each attempt is signed again, since receivers refuse old timestamps. The tests check the
  signatures with the standard's reference library.
- The secret is `whsec_` followed by the base64 of 32 random bytes; the HMAC key is those bytes. It's returned once,
  on create and on `POST /v1/webhooks/{id}/rotate-secret`, and never again: no event and no read holds it. After a
  rotation, the new secret signs at once; deliveries a receiver refuses before it switches come again on retry.

### 7.5 Delivery

- A delivery is a POST of JSON, with a deadline of 15 seconds for the whole request. Redirects aren't followed; they
  count as failures.
- A 2xx answer is a success. 410 deactivates the webhook. Anything else, or no answer, fails the attempt, and the
  delivery is tried again after 5 seconds, 5 minutes, 30 minutes, 2 hours, 5 hours, 10 hours, 14 hours, 20 hours
  and 24 hours (the standard's example schedule, about three days), each up to 10% later at random, or later still
  if the answer has a `Retry-After`.
- Deliveries aren't ordered; receivers order by the event's `seq`.
- Each attempt is logged in `os_webhook_attempt`: time, duration, status code or error, and the first 1 KiB of the
  answer (no more is read). `GET /v1/webhooks/{id}/attempts` lists them, newest first; they're kept 30 days.
- `POST /v1/webhooks/{id}/ping` queues a delivery of a `webhook.ping` message to that webhook alone:
  `{"id", "type": "webhook.ping", "occurred_at", "webhook_id"}`, signed with its own id. It isn't a change, so it
  isn't in the log, and it's tried once, also while the webhook is off.

### 7.6 Network safety

- Webhook URLs are `http` or `https`, with no user name or password in them (422 `webhook.url_invalid`).
- Deliveries use the standard library's HTTP client, which ignores proxy settings. The worker resolves the host,
  refuses the delivery unless every address it would use is global, and connects to the address it checked (with the
  host name for TLS and the `Host` header), so a DNS answer can't change between the check and the request. An
  address is global when Python's `ipaddress` says so, after unwrapping IPv4 addresses carried inside IPv6 ones
  (IPv4-mapped, NAT64, 6to4, Teredo); multicast never is, and other IPv6 addresses must also be global unicast
  (`2000::/3`), since some Python versions call deprecated and newer special ranges global. Attempt errors never name
  the address.
- `webhooks_allow_private_networks=True` turns the address check off; the demo and the tests set it.

### 7.7 Settings

`create_app()` and `Scheduler()` take `event_retention`, `stream_max_age`, `webhooks_allow_private_networks` and
`webhook_timeout` (positive and at most a minute, so a delivery ends well inside its job's lease); `create_app()` also
takes `run_jobs`, since a `Scheduler` never starts a worker by itself. The `worker` and `events prune` commands read
the same settings from the environment (`OPEN_SCHEDULER_*`).

## 8. API summary

| Part | Endpoints and fields |
|---|---|
| A | `GET`, `POST /v1/roles`, `POST /v1/roles/presets`, `GET`, `PATCH`, `DELETE /v1/roles/{id}`; `GET`, `POST /v1/role-assignments`, `GET`, `DELETE /v1/role-assignments/{id}`; `booked_for` and `override_rules` on bookings and series; `user_id` on resources and `GET /v1/resources?user_id=`; `overridden` on warnings; `actions` and `allowed` on the timeline; `open-scheduler roles bootstrap` |
| B | `privacy` and `private_label` on booking types; `private` on field definitions; `private_bookings`, `others`, `other_booking_types`, `other_workspaces` on the timeline; `private` in conflicts |
| C | `GET /v1/events`; `GET /v1/workspaces/{id}/stream`; `last_seq` on the timeline; `open-scheduler events prune` |
| D | `GET`, `POST /v1/webhooks`, `GET`, `PATCH`, `DELETE /v1/webhooks/{id}`, `POST /v1/webhooks/{id}/rotate-secret`, `/ping`, `GET /v1/webhooks/{id}/attempts`; `open-scheduler worker` |

New codes, with English and German messages: `role.in_use`, `role_assignment.exists`, `role_assignment.last_admin`
(A); `field.private` (B); `events.expired` (C); `webhook.url_invalid` (D). Every new route joins the
tenant-isolation test.

## 9. Demo data

- (A) The presets, and four users: Alice, Bob, Chris and Dana (new). Alice: `owner`, tenant-wide. Group `staff` (Bob
  and Chris): `member` in Vacation. Bob: `member` in Lab equipment and On-call. Chris and Dana: `viewer` in Lab
  equipment and Projects. Everyone: `viewer` in On-call. The people's rows are linked to their users. The demo's
  hooks answer with `decide()`, and the demo login lists Dana.
- (B) A private type "Sick leave" in Vacation, labelled "Absent", with a private field "Note"; Bob has a day of it.
- (D) An inbox page (`/demo/inbox`) and a webhook to it, so deliveries can be watched.

## 10. Testing

- **Permissions, with Hypothesis:** `decide()` against a plain table of every action, permission set and booking
  fact; adding a permission never takes an allowed action away; own and involved against brute force on random
  bookings, resource links and users; nobody approves a booking they're involved in without `booking.self_approve`;
  nobody assigns or changes a role with a permission they don't hold.
- **Privacy sweep:** private values hold a marker string. For a user who may not see them, no answer of any route
  carries the marker: reads, write answers, 409 and 422 bodies, dry-run `usage`, a series' `rejected` occurrences,
  balances, the timeline, stream messages, the event log and webhook bodies. Like the tenant-isolation test, it
  lists every route from the OpenAPI document, so a new route can't skip it. Structural checks cover what a marker
  can't: `private_bookings` items hold exactly their five keys, and approving a private booking, or editing its note,
  sends a non-viewer no message at all. A second marker checks that no answer holds a webhook secret, except the
  answers to create and rotate.
- **Events:** every write route appends the events its row of the table says (§5.2). On PostgreSQL, with concurrent
  writers in one tenant, a concurrent reader of `seq > last` never sees a seq below one it has already seen, and the
  seqs in the end are 1 to N.
- **Live updates:** for random sequences of changes and random viewers, on small cases: applying the stream's ops,
  from the `last_seq` of a timeline, to that timeline gives the timeline read afterwards, for the window and the
  active statuses. A stream on one instance gets events written through another (PostgreSQL). A stream never sees
  another tenant's events.
- **Jobs and webhooks:** the retry schedule with a fixed clock; two workers on PostgreSQL never run one job at the
  same time; a job of one tenant never runs in another's session or reaches another's webhook; signatures checked
  with the standard's library; private addresses refused, IPv4 inside IPv6 included; a local receiver that fails
  twice gets the third attempt.
- **TypeScript:** the mapping of `actions`, `allowed`, `private_bookings` and `others`; the stream client's parser,
  reconnects, `Last-Event-ID`, and ignoring changes up to the timeline's `last_seq`.
- **End to end:** read-only bars, menus and no drawing for Dana (A); the "Absent" block and the other workspace's bar
  (B); two pages kept in step (C).

## 11. Docs

- `docs/getting-started.md` gains runnable sections: permissions and the first owner (A), privacy (B), events and
  live updates (C), webhooks and the worker (D). The permissions section says to link people's rows to their users
  before assigning `member`, and lists the actions a host's `authorize` must know.
- `docs/bryntum.md` records what the work finds (read-only events, menu items per event, styling private and other
  workspaces' bars).
- The M1 and M2 specs' notes that point to M3 are updated as the parts land.

## 12. Risks

| Risk | Mitigation |
|---|---|
| A read path forgets privacy | Visibility is decided in one service module, and the privacy sweep covers every route and answer (§10). |
| The hook is called for every booking of a timeline and every event of every stream | The ready-made model answers from memory; the docs ask hosts to keep `authorize` free of I/O, or to cache. |
| The event counter makes a tenant's writes take turns at commit | It's the last lock, held for the end of the transaction only; the PostgreSQL concurrency test measures it. |
| `NOTIFY` makes PostgreSQL commits take turns across the whole database | It's sent after the commit, in a statement of its own. |
| Many open streams | An instance reads each event once per tenant and shares it; streams hold no connection while waiting and end after 15 minutes. |
| Webhooks used to reach internal services | Only global addresses, checked on the address connected to; no proxies, no redirects (§7.6). |
| A mounted API gets no startup events | The worker starts on the first request, or explicitly (§7.2). |
| The event log keeps deleted private data until pruned | Retention is a setting, with a command; the docs say so (§5.4). |

## 13. Decisions

Made while writing this spec (2026-12-03), under the owner's go-ahead for the whole roadmap:

- **One hook, more facts.** The host's `authorize` stays the only decision point. The ready-made model is a function
  over `AuthCheck`, so hosts can combine it with their own rules.
- **Role assignments**, not "grants": quota grants already use that word (M2 §6.3).
- **Roles are data** with presets. Permissions are a fixed list until plugins can add some (M4). Groups come from
  the host, on `User`.
- **Private is per type**, with a label, plus private fields; a per-booking setting can come later.
- **Seeing comes first:** every action on a booking asks `booking.view` before and after, so permissions never
  reveal what privacy hides.
- **One event per changed record, in the transaction**, with a gapless `seq` per tenant from a counter row taken
  last.
- **Streams send changes to the view, not raw events.**
- **Jobs in a table**, run by an in-process or separate worker, with no other infrastructure; webhooks follow
  Standard Webhooks.
- **`override_rules` covers a type's rules and blocked periods** only: never quotas, the capacity check or the grid.

Settled after the independent review (2026-12-03). The owner can overturn any of these:

- **Approving depends on involvement, not ownership** (§3.3): `booking.approve` covers bookings the user isn't
  involved in, and `booking.self_approve` the rest, so nobody approves their own request by booking it for someone
  else.
- **`booked_for` defaults to the user of the booking's only person row**, else the creator, but nobody for a person
  without an account, and follows the row on moves; null means for nobody; changing it re-checks quotas and approval,
  not time (§2.2).
- **Managing roles can't raise anyone's rights:** `role.write` and `role.assign` need every permission of the role
  (§3.3). A command creates the first owner, and the last tenant admin can't be removed (§3.4).
- **No preset short of `owner` sees private data;** `approver` and `admin` don't (§3.2).
- **Private fields have their own action,** `booking.view_private`. Fields a user can't see keep their values when
  they write (§4.3), and making private data public needs `workspace.view_private` (§4.8).
- **Quotas that count a private type** show each subject's numbers only to the subject and to users allowed
  `quota.view_private`: in balances, grants, allowances, findings and dry runs (§4.5).
- **Ids in conflicts follow viewing,** not workspaces (§4.4). Private blocks get name-based ids, and other
  workspaces and their types show only names and colours (§4.7).
- **Live updates start from the timeline's `last_seq`,** carry one message per event, send nothing when the view
  doesn't change, and reload rather than show the times of a busy change (§6).
- **Webhooks skip private bookings' events** unless `include_private`, which needs `workspace.view_private`. Every
  attempt is signed again, deliveries follow the standard's retry schedule, and only global addresses are reached
  (§7).
- **System tables** hold the event counter and the jobs, outside the automatic tenant filter, each reached by one
  reviewed path (§5.1, §7.1).
- **Pruning ships with the log,** in part C (§5.4).
- **Moved out of M3:** the `on_event` plugin hook (M4, where plugins get their hooks); `GET /v1/me` (M5, with the
  screens that need it, since the timeline's `actions` and `allowed` cover `<os-timeline>`); and signing with two
  secrets during a rotation (later).

Settled after CI caught a feed reading twice for one commit (2026-12-03):

- **Notices carry the seq the log reached** (§6.4), and the in-process commit listeners get it too. A feed reads only
  for a seq past what it has read, so an instance hearing its own commit again from PostgreSQL reads nothing more.

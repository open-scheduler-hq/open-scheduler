# M8: Templates

> **Status:** spec (2026-12-08), under the owner's go-ahead for the whole roadmap, revised after its independent
> review. Part of the [v1 roadmap](../roadmap.md). It builds on [M1](2026-12-02-m1-walking-skeleton.md) to
> [M7](2026-12-06-m7-app.md) and doesn't repeat them. The overall design is in [`CLAUDE.md`](../../CLAUDE.md) (§2's
> template table, §4.1, §4.5 and §4.6 for this milestone).

## 1. Goal and scope

M1–M7 built a configurable scheduling core and an app on it. M8 ships the three v1 templates, **vacation and
absence**, **equipment booking** and **project staffing**, as a pack a team picks at setup and has running, with sample
data, in minutes.

A template is configuration, not code (M4 §13). Where a template needs behaviour the core lacks, the core gains it as a
**general feature that any workspace can use**, and the template only switches it on. Some examples:

- "at most two of the team away" is a rule kind about any group of resources;
- a line manager approving leave and a lab head approving a microscope are the same "approvers named on the resource";
- an equipment check-out is a handover any booking type may ask for.

Flexibility and genericity come first (CLAUDE.md §1), so no feature here knows about vacations, devices or projects.

The earlier milestones sent these here:
- M2 §1.2: pro-rating, a yearly carry-over, two-stage approval, substitute approvers, "max N away", bridge days and an
  equipment lifecycle;
- M3 §1.2: qualified-user lists;
- M4 §1.2: the template packs;
- M5 §1.2: the balances element;
- M7 §1.2: file storage and images.

### 1.1 In scope

- **Fields and rules across resources** (§2):
  - a `principals` field type for users and groups, on resources;
  - several values for `select`;
  - read access for plugins' rule kinds;
  - two built-in rule kinds: `concurrent` ("at most N at once") and `allowed_users` ("only these people").
- **Approval** (§3): stages, approvers named on the resource, and substitutes while an approver is away.
- **Quotas over time** (§4):
  - schedules for periodic jobs;
  - carry-over with a cap and an expiry;
  - pro-rating;
  - a quota weighted by a booking's share;
  - balances only their owners see;
  - bridge days;
  - `<os-balances>`.
- **Handover and views** (§5): check-out, return and overdue; workspace view settings, among them "units left" on the
  utilization strip.
- **Files and a resource's page** (§6): file storage with an `image` field; a resource's page with its QR code.
- **Staffing** (§7): tentative bookings, booking-type categories, and archived types.
- **The packs** (§8):
  - `open-scheduler-templates` with the three templates in English and German;
  - the template format's anchored dates;
  - the app's setup offering the templates with sample data;
  - the Today view;
  - an end-to-end test per template.

### 1.2 Out of scope

| Not in M8 | Comes in |
|---|---|
| Booking links that don't need a login; Snipe-IT and CSV import | later (differentiators after v1) |
| Quotas per group (one allowance shared by a group's members) | later: a member of two groups makes "whose quota" a policy question with no generic answer yet (§14.9). *Added 2026-12-29: §14.9 has the answer, and they are built* |
| Booking types only some people may book ("maintenance: admins only") | later, with assignments limited to booking types (M3 §1.2, a premium candidate) |
| Making a suggested bridge-day booking in one click | later; M8 suggests, and the person books as usual |
| Automatic substitutes (whoever is in when the approver is away) | later; M8's substitutes are named (§3.3) |
| An overdue item blocking the next booking | later; M8 reports it (§5.1) |
| Re-encoding uploads, thumbnails, other file types, attachments on bookings, pictures in templates | later; M8 has images on resources only (§6.1) |
| `principals` fields on bookings | later; M8 has them on resources, where people pickers are admin screens (§2.1) |
| On-call rotations | a community template, after v1 (CLAUDE.local strategy) |
| AI workspace setup, natural-language booking, the MCP server | M9 |

### 1.3 Seven parts

M8 ships in seven parts, in this order. Each part has its own plan, its own review of the whole change and its own
merge into `main`. No part depends on a later one.

| Part | Delivers |
|---|---|
| **A: fields and rules across resources** | `principals`, `select` with `multiple`, the principal hook, `RuleCheck.read`, `concurrent`, `allowed_users`, their editors and filters (§2) |
| **B: approval** | stages, approvers from a field, substitutes, notices and the screens for them (§3) |
| **C: quotas over time** | schedules, carry-over, pro-rating, `weight: "share"`, balances' privacy, bridge days, `<os-balances>`, the admin screens for them (§4) |
| **D: handover and views** | check-out, return, overdue, `views`, peak load in utilization (§5) |
| **E: files and a resource's page** | files, `image`, the resource page and QR codes (§6) |
| **F: staffing** | tentative bookings, categories, archived types, tentative load in utilization (§7) |
| **G: the packs** | `open-scheduler-templates`, anchored dates, the three templates, the app's setup and image, the Today view, end-to-end tests, docs (§8) |

### 1.4 Done when

Part A:

1. **"At most N at once".**
   - A booking type with `{"kind": "concurrent", "max": 2, "scope": "group"}` warns when a third person of the same
     team books leave over a day two others are away, without naming them.
   - With `on_violation: reject` it refuses the booking.
   - Two rejecting writes at once never both pass, on PostgreSQL.
2. **"Only these people".**
   - A microscope whose `qualified` field names Alice and the group "imaging" can be booked by Alice and by any member
     of "imaging", and by no one else, through `{"kind": "allowed_users", "field": "qualified"}`.
   - The admin's resource form edits the field with a people picker.

Part B:

3. **Two-stage approval.**
   - A vacation type has two stages:
     - "team lead": approvers named in the person's `manager` field;
     - "HR": holders of `booking.approve`.
   - Bob's request goes through both. The team lead approving notifies HR, HR approving confirms the request, and either
     declining ends it.
   - While the team lead has named a substitute for this week, the substitute may approve stage one, and the history
     says on whose behalf.
   - Neither the team lead nor the substitute sees a private field of the booking without `booking.view_private`.

Part C:

4. **Carry-over and pro-rating.** A quota of 30 days a year with carry-over (at most 5, expiring after three months)
   and pro-rating (full months, five-day reference) gives:
   - Bob, who used 26 days in 2027: 4 days valid until 2028-03-31. The schedule makes them within an hour of
     2028-01-01 in the workspace's zone, without anyone asking. The grant is updated when a December booking is
     declined in January.
   - Carol, who joined on 2027-07-01 and works three days a week: 30 × 6/12 × 3/5 = 9 days for 2027.
   - Dave, who joined on 2027-07-02: 30 × 5/12 = 12.5, rounded up to 13 days ("half or more up").
5. **`<os-balances>`.**
   - It shows a person's allowance, used, requested, left and expiring days per quota, and the year's bridge days in
     their calendar.
   - It works in English and German and on a phone.
   - With the quota's `balances: "own"`, a colleague's balance isn't readable.

Part D:

6. **Handover.**
   - A booking of a type with `handover: "staff"` is checked out and returned by someone holding `booking.handover`.
   - One not returned by its end shows as overdue on the timeline and in the list, and makes one `booking.overdue`
     notice.
   - A consumable workspace with `views.utilization: "left"` shows "3 of 5" left where two of five laptops are out at
     once.

Part E:

7. **Images and QR codes.**
   - A resource's `image` field takes a PNG upload, which the timeline's resource tooltip and the resource's page show,
     in the app and in a page using a bearer token.
   - These are refused: an SVG, an HTML file renamed `.png`, and a 6 MiB file (over the 5 MiB default).
   - The workspace's QR sheet prints one code per resource, each opening that resource's page.

Part F:

8. **Tentative bookings.** A staffing booking saved as tentative:
   - shows hatched on the timeline and the calendar;
   - is TENTATIVE in calendar feeds;
   - counts in the utilization strip as its own, lighter share.

   A project's type archived after it ends disappears from the form and the filter and stays on past bookings.

Part G:

9. **The sample workspaces.**
   - `docker compose up` in `deploy/compose`, then the setup screen with "Start with the sample workspaces", gives an
     organization with a vacation, an equipment and a staffing workspace.
   - They are in the setup's language, each with sample people, resources and bookings.
   - The people of the vacation and staffing workspaces are the same resources, so leave lowers staffing capacity.
10. **End-to-end tests.** In Chromium, the end-to-end test of each template's main flow (§8.5) passes, in English and
    once in German.

Every part: all tests and CI checks pass, on SQLite and PostgreSQL.

## 2. Fields and rules across resources (part A, library)

### 2.1 `principals` fields

A new core field type, `principals`, holds users and groups. Its value is a list of
`{"kind": "user" | "group", "id": "<id>"}`, at most 100, without duplicates. It's valid on resources and resource
types' field definitions; a booking type's field definitions refuse it (`field.type_not_allowed`).

- Values are the host's ids, as role assignments' principals are (M3 §3.2).
  - The library doesn't check that they exist: a removed user in a field matches no one.
  - `purge_user` removes the user from every resource's `principals` values in the tenant. Bookings keep nothing of
    this type, so they're untouched, as M7 §3.6 keeps them.
  - *Amended in part A:* a value the removal would empty keeps `{"kind": "user", "id": "open-scheduler:purged"}`,
    which matches no one: an empty field lets anyone book under `allowed_users`' default `if_empty: "anyone"`, and a
    purge must not open a resource. `open-scheduler:` user ids are the library's own (`reserved_user_id`).
- **Reads keep the stored shape** (M3 §4.6). Names come beside them, in the reads' `users` map (M5 §12.5) and a new
  `groups` map, filled with `include=users`. Group names come from the new hook's `get_groups`.
  - *Amended in part A:* the timeline's `users` also names the users its resources' `principals` values hold, and its
    `groups` names the groups. `GET /v1/resources?include=users` answers a page with `items`, `next_cursor`, `users`
    and `groups`, as the bookings' page does. A private field the reader can't see adds no names.
- A `private` field is left out at the reader's level, like other private fields (M3 §4.1).
- The CSV export writes names joined by `; `. The timeline's filter (M5 §8) matches a resource whose field contains
  any picked principal.

**Finding people.** A new optional host hook, `PrincipalSearch` (named `Principals` before part A), has two methods:
- `search_principals(tenant_id, query, kinds, limit) -> Sequence[Principal]`, where a `Principal` is kind, id and name;
- `get_groups(tenant_id, ids) -> Mapping[str, str]`, giving names.

`GET /v1/principals?query=&kind=user|group&limit=` answers it:
- for users who hold `workspace.admin` in some workspace, or `tenant.admin`, since the pickers are admin screens and
  the member directory isn't for everyone (M7 §6.4);
- with a query of at least 2 characters and at most 20 results, each an id and a name only;
- with 501 `principals.unsupported` without the hook.

*Amended in part A:* the same route also **names** principals: `?principal=user:<id>&principal=group:<id>` (at most
50) answers their names, with the same permission and the same 501. One the hook can't name comes back with its id as
name and `known: false`. The field editor asks for the names of a stored value this way, 50 at a time.

The app implements the hook with the organization's members and groups. `@open-scheduler/elements` gets the
`principals` field editor: a search box with chips, through that route.

### 2.2 `select` with several values

A `select` field definition gains `multiple: true`. Its value is then a list of option values, without duplicates.

- A required field needs at least one value.
- The filter matches any picked option, and the CSV joins labels with `; `.
- The editor is a list of checkboxes, or a chip input past ten options.
- This gives skills and tags.
- *Amended in part A:* a definition change that changes the **shape** of the values a key holds is refused while
  values are stored (`field.shape_change`, at the definition's `multiple` or `type`): turning `multiple` on or off, or
  changing the type to or from `principals`. A key removed and added back counts the same. Other type changes stay
  allowed, as before, so every reader tolerates a value of the wrong shape: the timeline and the CSV show it as stored,
  and the rules and the filter treat it as no value. `multiple` on anything but a `select` is `value.invalid`
  (`reason: multiple_only_for_select`).

### 2.3 Rules that read beyond the booking

`RuleCheck` gains `read`, a read-only view of the booking's workspace for plugins' rule kinds. It works inside the
write's transaction, so under the write's locks, and offers:

- `resources(ids)`: each resource with its type, capacity, calendar id, user and fields;
- `nodes()`: the workspace's tree, as nodes with a parent and a label or a resource;
- `bookings(start, end, *, resource_ids=None, booking_type_ids=None)`: the workspace's active bookings overlapping
  the window, at most 10,000;
- `user_groups(user_id)`: the groups of the booking's user.
  - When that user is the caller, they come from `current_user`.
  - Otherwise they come from `get_user(...).groups` (M3's `UserLookup`), and are empty without it.
- *Amended in part A:* `resource_types()`: each resource type's field definitions, so a kind can tell a field's
  type and its options' labels.

*Amended in part A:* the view is the Protocol `WorkspaceRead` in `open_scheduler.plugins`, with its row types and
`ReadLimitExceeded`. A write makes one view (a series' occurrences share it), which keeps the tree, the types and
users' groups once read. A check made without a view (a plugin's own unit test) gives the built-in kinds below
`rule.unavailable`, as a plugin kind whose plugin is off does. The cap is the `Scheduler`'s `rule_read_limit`
(10,000).

The view never writes, and it's filtered by tenant like every query. Bookings in other workspaces aren't visible to it:
a rule about a workspace stays in it.

**Past the cap.** A kind that asks for more than the cap gets `ReadLimitExceeded`. Unless the kind catches it, the
library turns it into the finding `rule.read_limit`, rejecting when the rule rejects, and logs the kind's name.

The built-in kinds below use the same view, which keeps it honest.

### 2.4 `concurrent`: at most N at once

```json
{"kind": "concurrent", "max": 2, "scope": "group", "booking_type_ids": ["…"], "on_violation": "warn"}
```

At no moment may more than `max` resources **in the same scope** have an active booking of one of `booking_type_ids`,
the candidate included. In templates the list is `booking_types`, refs, as the `overlap` rule has it (M2 §4.2), and the
default is the rule's own type.

**Scope.** `scope` is one of:
- `"workspace"`: every resource in the workspace's tree;
- `"group"`: every resource in the subtree of the candidate's resource's parent node (its team). For a resource at the
  top of the tree, that's every resource at the top of the tree.
- `{"field": "<key>"}`: the resources whose field shares a value with the candidate's resource. A `select` with
  `multiple` counts each shared value as its own scope.

**Counting.**
- A candidate with several resources checks each.
- A resource counts once, however many bookings it has.
- Requested bookings count, so two people can't both ask for the last slot without a warning.
- `max` is 0–1,000.

**When it runs.**
- It runs on a create, and on an update that adds time, changes resources or type, or makes a booking active again. It
  checks only the added moments, as `overlap` does (M2 §4.3).
- It doesn't run when the tree, a field or `max` changes: those are admin actions, and a limit lowered under today's
  bookings warns on the next booking, not on the old ones.

**The finding**, `booking.concurrent_limit`, gives the limit, the first moment it's exceeded, and the scope's name.
- The scope's name is the group's label, or, for a field scope, the field's label and value unless the field is
  private.
- It **never names who else is away**, since a reason may be private (M3 §4).

**Locking.** A write of a booking whose old or new type has a rejecting `concurrent` rule takes the workspace's lock
first (M2 §8.3's order: `lock_workspaces`), before the series, booking, quota and resource locks. Two such writes in one
workspace are therefore serialized and can't both pass. A warning takes no lock. Series writes take the same lock.

### 2.5 `allowed_users`: only these people

```json
{"kind": "allowed_users", "field": "qualified", "if_empty": "anyone", "on_violation": "reject"}
```

The booking's user must be named in the `principals` field `field` of every resource of the booking that has the field.
- The booking's user is the `user` it's for, or its creator when it's for nobody.
- Being named means as a user, or through one of their groups (§2.3's `user_groups`).
- `if_empty` says what an empty field means: `"anyone"` (the default) or `"no_one"`.

The finding, `booking.not_allowed_user`, has the resource's path in the booking.

- It runs on a create, and when the resources, the type or the user change. Changing only the times doesn't re-check
  it, as M3 §2.2's checks of who it's for.
- Like every rule, it's overridable with `booking.override_rules`.
- *Amended in part A:* the booking form changes type and user without reading the timeline again, so "allowed" is a
  read of its own, not `include=allowed`: `GET /v1/workspaces/{id}/allowed-resources?booking_type_id=&user=`
  (default user: the caller) answers `{"refused": [{"resource_id", "rule_index", "reject", "overridable"}]}` for the
  tree's resources that the type's `allowed_users` rules (warning or rejecting) would refuse the user. It needs
  `workspace.view`, and `workspace.book_others` for another user. The rule and this read call the same function, so
  they can't disagree. The form **marks** such resources with the reason and never turns them off, so someone with
  `booking.override_rules` can still pick one.

### 2.6 Screens

The admin screens (M7 §10):
- edit the new field type and option;
- edit the two rule kinds in the booking type editor, with type and scope pickers.

The timeline's filter panel shows `principals` and multiple `select` fields among the resources' fields.

## 3. Approval (part B, library)

### 3.1 Stages

A booking type's `approval` stays `"none"` or `"required"`. A required one may list `approval_stages`, in order, at
most five:

```json
"approval_stages": [
  {"key": "lead", "label": "Team lead", "approvers": {"field": "manager"}},
  {"key": "hr", "label": "HR", "approvers": {"permission": "booking.approve"}}
]
```

Without stages, a type has one implicit stage, `{"key": "approval", "approvers": {"permission": "booking.approve"}}`,
which is M2's behaviour exactly.

**Moving through the stages.**
- A request stays `requested` through its stages. `approval_stage`, the current stage's key, is in every read of it,
  and null when it isn't requested.
- `POST /v1/bookings/{id}/approve` approves **the current stage**: the last one confirms the booking, and an earlier
  one moves it on.
- `POST /v1/bookings/{id}/decline` declines it at any stage. Whoever may approve the current stage may decline.
- Cancelling is as before.

**Escalation.** `workspace.admin` may approve or decline at any stage, so a request never waits on a person who is gone.

**History.** Each step is a history row (M2 §5.3). The status-change table gains `stage` and `on_behalf_of` columns,
which the history read shows.
- *Amended in part B:* a stage approval that doesn't confirm is a row with status `requested` and the `stage` done; a
  restart at the first stage adds no row (its event records it). The history read's `include=users` names the people
  who acted and those a substitute acted for, so a UI can say "Carol approved Team lead" and "for Dana".

**Series.** A series (M2 §7) has the stage of its earliest pending occurrence. Approving the series approves that stage
of every pending occurrence at it, so occurrences acted on alone may be ahead and catch up.

**Other cases.**
- A change that needs approval again (M2 §5.2) starts again at the first stage.
- **Confirming directly:** a creator who may approve every stage may save the booking as `confirmed`, as today.
- Changing a type's stages leaves pending requests at the stage of the same key, or at the first stage when their key
  is gone.
- *Amended in part B:* a type's stages are stored whatever `approval` is, and used only while it's `required`, so an
  admin can turn approval off and on without losing them. A changed request that needs approval again restarts at the
  first stage, whichever stage it was at.

### 3.2 Who approves a stage

A stage's `approvers` is one of:

- `{"permission": "<name>"}`: holders of the permission in the workspace, through the host's `authorize`, as M3's
  `booking.approve`. It may be core's permission or a plugin's (M4 §5).
- `{"field": "<key>"}`: the principals in that `principals` field on any of the booking's resources.
  - If none of the booking's resources has a current principal in the field other than people involved in the
    booking, the stage falls back to `{"permission": "booking.approve"}`. A request therefore never waits on a field
    that names only its own requester.

**The host keeps the last word.** The library works out, for each booking and user, a new fact,
`BookingFacts.stage_approver`. It's true when the user may act on the current stage through its field, or as a
substitute (§3.3). `authorize` gets the fact with the `booking.approve` action.
- The ready-made `decide()` allows `booking.approve` when the stage's permission is held or the fact is true, and
  still requires `workspace.view` in the workspace.
- A host with its own `authorize` sees the fact and decides.
- *Amended in part B:* the facts are two, beside M3's: `stage_approver` as above, and `stage_permission`, the
  permission whose holders approve the stage (None when the field names someone not involved); `escalation` says
  whether `workspace.admin` approves any stage, False when the library asks as the user a substitute stands in for.
  `workspace.approve` (M7 §3.5) is true for someone who approves some stage of the workspace's types through a field,
  so the inbox finds field approvers.
- **Involved users** (M3 §2.3: the creator, the user it's for, or a resource who is them) never approve through a field
  or as a substitute. Only `booking.self_approve` lets someone approve their own booking, as today.

**What a field approver sees.** They see the bookings they may approve the way a holder of `booking.approve` sees
them: the booking, its comments (M2 §5.3), but **not private details** without `booking.view_private` (M3 §4).

**The inbox.** The approvals inbox and `workspace.approve` (M7 §3.5) take field approvers and substitutes into account:
`approvable=true` lists the requests whose current stage the user may act on. Notices for a stage (M7 §2.4) go to its
approvers.

### 3.3 Substitutes

A substitute approves for someone who's away. An `approval_substitutes` row has:
- `user_id` and `substitute_id`;
- an optional `workspace_id` (none: every workspace of the tenant);
- `start` and `end` dates, both included, in each workspace's zone;
- a note.

**What a substitute may do.**
- While a row is current, the substitute may act on the stages the user may act on, through a field or the stage's
  permission, within its workspace, on bookings the substitute isn't involved in.
- A substitute must hold `workspace.view` there.
- Substitution never carries `booking.view_private`, `booking.self_approve` or admin rights, and isn't transitive: a
  substitute's substitute gets nothing.
- Acting for someone through a permission needs `get_user` for that user (M3's `UserLookup`). Without it, only field
  stages are substituted. The guide says so for service mode.
- The history and the notice say "for <user>".

*Amended in part B:* in the app, a member names a substitute by the colleague's **exact email**: the app's
`POST /api/app/v1/organization/member-lookup` takes the address in its body and answers an enabled member's id and
name, or 404, throttled per user (`OPEN_SCHEDULER_THROTTLE_LOOKUPS`). Admins pick people with the people picker.

**Managing the rows.** `GET`, `POST` and `DELETE /v1/approval-substitutes`:
- A user manages their own rows.
- Someone else may manage a user's rows if they hold `booking.approve` and `workspace.admin` in the row's workspace, or
  `tenant.admin` for a row without one. This keeps M3 §3.3's rule that one gives only what one holds.
- These are refused: a row for longer than a year, a row naming oneself as substitute, and a substitute without
  `workspace.view`.
- Creating and deleting a row are events (`approval_substitute.created`, `.deleted`), so webhooks and audits see them.
- Notices for a stage go to the current substitutes of its approvers too.
- `purge_user` removes the rows naming the user, on either side.

### 3.4 Events and notices

- `booking.stage_approved` and `series.stage_approved` are new event types, with the stage done and the next one.
  Their notice goes to the next stage's approvers and to the booking's user.
- `booking.approved` stays the final step, so webhooks and integrations that wait for it don't change.
- `booking.requested`'s notice goes to the first stage's approvers only.

### 3.5 Screens

- The booking form, the timeline's tooltip and menu, the calendar and the list show "Waiting for: Team lead (1 of 2)",
  and the approve button approves the current stage.
- The admin booking type editor edits stages.
- The app's account settings gain "Substitutes": who approves for me while I'm away, with dates. Workspace and
  organization admins see the substitutes in their scope.

## 4. Quotas over time (part C, library)

### 4.1 Schedules

Periodic work, which carry-over and overdue need, gets a general mechanism. A plugin's new `schedules()` hook returns
`Schedule(name, job_kind, every)`, where `every` is an interval from `"PT5M"` to `"P1D"`. The library's own schedules
use the same hook.

- **Queuing.** The job table gains a nullable, unique `key`. When the worker (M3 §7) runs due jobs, in-process or
  alone, `run_due_jobs()` first queues each schedule's job for the current slot, keyed `schedule:<name>:<slot start>`.
  With several workers and instances, only one insert wins. A slot missed while nothing ran isn't queued: the next run
  queues the current one. So a schedule's work must be **state-based**: it makes sure things are as they should be now,
  and never assumes it ran at every slot.
- **Tenants.** A schedule's job is a system job: it has the reserved tenant `""` (no tenant may be empty) and runs
  without a tenant context. Its kind gets `tenants_with(model)`, the tenants that have rows of a table. It queues a
  per-tenant job for each, which runs in that tenant as any job does, so one tenant's failure doesn't stop the others.
- **Switching off.** `OPEN_SCHEDULER_SCHEDULES=off` (`schedules=False` in `create_app`) switches them all off, for hosts
  that run their own cron. Such hosts call `POST /v1/schedules/{name}/run`; for a tenant admin it runs only their
  tenant's part.
- *Amended in part C:* there's no job with the tenant `""`. The worker fans out when it queues: one job per tenant,
  each keyed `schedule:<name>:<slot>:<tenant>`, inserted together, so several workers queue each once. `every` must
  divide a day, and slots line up with midnight UTC. The library's own schedule is declared beside its job kinds, as
  plugins declare theirs through `schedules()`, and its tenants are those with a quota that carries over. The route is
  for `tenant.admin` only, and always runs the caller's tenant (202, the job's id); `false` works as `off`.

### 4.2 Carry-over

A quota with a period (every period but `none`) gains `carry_over`:
`{"max": <amount or null>, "expires_after": "<ISO 8601 period or null>"}`.

**The grant.** For each subject, the carry-over of the period that ended is one grant:
- **What's left of the buckets that end with that period**: the period's allowance and any grant whose `valid_until`
  is that period's last day, minus what usage took from them, as M2 §6.3 assigns usage to buckets.
  - Grants that last beyond the period, whether open-ended corrections or earlier carry-overs without an expiry, aren't
    carried again: they stay valid on their own.
- Capped at `max`.
- Valid from the new period's first day until `expires_after` later (its last day is the day before), or without an
  end.
- It has a `carried_from` date (the first day of the period it comes from), a new grant column, with a unique
  constraint on (quota, subject, `carried_from`).
- Its note is in the tenant's default language ("Carried over from 2027").

**Keeping it right.** It's state-based. The hourly `quotas.carry_over` schedule makes sure every quota's current
period has its subjects' carry-over grants from the period before, in each workspace's zone, so a new year gets them
within an hour of midnight.
- It **updates** each grant while the grant is still valid, so a December booking declined in January corrects it.
- It writes a grant only when there's something to carry. One that later drops to nothing is kept at 0.
- Carry-over grants can't be edited or deleted through the grants routes (409 `grant.carried_over`). An admin adjusts
  with another grant.
- `POST /v1/quotas/{id}/carry-over` with a `period` reruns it at once, for `workspace.admin`.

**Using it.** Carried-over days are used before the new allowance, because they expire first, which M2 §6.3's buckets
already do. The balance's `expiring` shows them.

*Amended in part C:*
- The schedule leaves out a period that ended before the quota was set up, and resources created after the period ended;
  for `per: user`, users whose resources in the tree were all created after it, unless they have a booking, a grant or
  an allowance in the quota. The run-now route's `force` includes them; a grant that exists is always kept right.
  Without `period`, the route carries the period before the current one. It answers `{"created", "updated",
  "unchanged"}`; it's 409 `quota.no_carry_over` for a quota without carry-over and 422 `period_not_ended` for a period
  that hasn't ended.
- **Who left before the next period begins carries nothing over,** also with `force`: a resource whose `active_until` is
  before its first day and, for `per: user`, the user of such a resource. A grant they have already stays as it is.
- The answer's counts are null when they'd tell about private bookings the caller may not see (M3 §4.5).
- **Who booked nothing carries over like everybody else.** The subjects are every resource in the workspace's tree
  (`per: resource`), the quota's groups, or the workspace. For `per: user` they are the users of the resources in the
  tree, and every user with a booking, a grant or an allowance in the quota. A user who is none of these isn't known
  to the library: their rest is carried over within the hour after their first booking. Whom no run has carried over for
  yet gets, at the next hourly run, a grant out of the last period and out of each older one that the quota still has a
  valid carry-over of.
- Carried grants are locked (409 `grant.carried_over`) only while the quota carries over; once it stops, they're
  ordinary grants. While any exist, the quota's `period` and `year_start_month` can't change (422, reason `carried`),
  since the grants belong to its periods.
- The note's language is the `TenantLocale` hook's (the app gives the organization's), else
  `OPEN_SCHEDULER_LOCALE`, else English. It names the year only for calendar years; other periods name their first
  and last day.

### 4.3 Pro-rating

A quota with `per: "resource"` gains `pro_rate`:

```json
"pro_rate": {"start_field": "joined", "end_field": "left", "by": "full_months", "part_time_days": 5, "round": "half_or_more_up"}
```

A subject's allowance for a period is the allowance (the quota's, or the subject's own, M2 §6.3) times two shares.

**The employed share** is the part of the period between the resource's `start_field` and `end_field` dates. These are
`date` fields, and either may be empty. `by` is one of:
- `"full_months"`: the calendar months of the period wholly inside the employment, over the period's months. This is
  BUrlG §5's rule.
- `"months_15"`: months in which one joins on or before the 15th, or leaves on or after the 15th, count whole; others
  don't.
- `"days"`: days employed over the period's days.

**The part-time share**, if `part_time_days` is set:
- the working days per week in the resource's calendar, in the week pattern current on the first day of the period or
  of the employment, whichever is later;
- divided by `part_time_days`;
- at most 1.

**Rounding.** `round` is one of:
- `"none"`;
- `"up_half_day"`;
- `"half_up_half_day"`: to the nearest half day, halves up;
- `"half_or_more_up"`: a fraction of at least half a day rounds up to a whole day, and a smaller one stays as it is.
  This is BUrlG §5(2).
- `"up_day"`.

**Turning it off and showing it.** A subject's allowance row (M2 §6.3) may say `"pro_rate": false` to take its amount
as it is. Balances show `allowance` (pro-rated) and `allowance_full`. The admin quota screen previews a person's
pro-rated allowance.

*Amended in part C:*
- `pro_rate` is refused with `period: "none"`, and the month rules need a period of whole months (a year, quarter or
  month).
- Allowance rows that existed before part C were migrated to `"pro_rate": false`, so turning pro-rating on changes no
  one's agreed amount by surprise.
- A field key the resource's type doesn't have, or an empty or invalid date, is no bound.
- The admin screen's preview is its balances' "Only" picker, once the quota's settings are saved.

### 4.4 Weighted by share

A quota in `hours` or `working_hours` gains `weight`, set when it's made and never changed afterwards, like its unit
(M2 §6.1). It's one of:
- `"time"`: the default, as today;
- `"share"`: each resource's time, times the booking's amount on it, divided by the resource's capacity. Half of a
  person's capacity over a week of 40 working hours uses 20 hours.

With `per: "workspace"`, `time` counts the booking's time once, while any resource works (M2 §6.2). `share` adds up
each resource's share instead, so two people half-time for a week use 40 hours. With one booking type, that's a
project's hour budget (§7.3).

### 4.5 Balances' privacy

A quota gains `balances`: `"everyone"` (the default, as M3 §4.5 has it today) or `"own"`.

- An `own` quota's balances are readable by:
  - the subject's own user (the resource's user, or the user for `per: "user"`);
  - `workspace.admin`;
  - holders of `booking.view_private`.
- A quota that counts a private type stays private as M3 §4.5 says, whatever this says.
- Approvers see what a booking leaves through the booking's own check, as the form shows it (M5 §4.5), not through the
  balances read.
- *Amended in part C:* the own rule also covers the quota's grants and allowances, their events, the live stream
  and webhooks, which deliver an `own` quota's grant and allowance events only with `include_private`. Reading a
  balance (`quota.view_balance`) needs `workspace.view` as well. A booking's own quota findings and usage stay visible
  to whoever books it.

### 4.6 Bridge days

`GET /v1/workspaces/{id}/bridge-days?resource=&from=&to=&max_days=2` suggests short stretches of working days, at most
`max_days` (1–3). Taking a stretch must:
- join days off that include at least one **holiday or calendar exception** (not only a weekend);
- give at least twice as many days off in a row as it costs.

**Example:** a Thursday holiday makes the Friday a suggestion, 1 day for 4 off. An ordinary Friday isn't one.

**Each suggestion** has the dates to take, the run of days off it gives, and the names of the holidays in it. The
suggestions come from the resource's calendar, holidays and exceptions, in the window, which is at most a year.

**Access.** The route needs `workspace.view` and that the resource is in the workspace. It doesn't look at bookings:
it's a fact about the calendar. The balances element leaves out suggestions the person has already booked.

*Amended in part C:* the window defaults to the workspace's current year; `locale=` names the holidays in a language
the holiday library has. A resource outside the workspace's tree is 404, and a window that ends before it starts or
spans more than 366 days is 422 `bridge.window`.

### 4.7 `<os-balances>`

A new element in `@open-scheduler/elements`, and `Balances` in `@open-scheduler/react`. It shows one row per quota the
reader may see, for a workspace and a subject: a resource, or the signed-in user for `per: "user"` quotas.

**Each row** has:
- the allowance, and the full allowance when pro-rated;
- used;
- requested (planned);
- left;
- what expires, and when.

Below the rows are the year's bridge days (§4.6).

**Behaviour.**
- It reads `GET /v1/quotas` and the balances route (M2 §6.5).
- `date` picks the period.
- It follows live updates (M3 §5).
- It has the elements' locales, themes and narrow layout (M5 §16.1).

**In the app,** it appears on a workspace's page for the signed-in person's own resource when the workspace has quotas,
and in the booking form's side panel.

*Amended in part C:*
- The live stream says `reload` with the reason `quota` when a quota, grant or allowance of the workspace changes;
  the element reads again on any message, 500 ms after the last of a burst, and lets the stream go while its tab is
  hidden, as the views do.
- The bridge days are the twelve months from `date` (or today). Booked days are read around each suggestion, in the
  workspace's zone; there's no `time-zone` attribute.
- The "side panel" is the app's new-booking dialog: `<os-booking-form>` dispatches `os-draft-change` with its type and
  picked resources, and the app shows `<os-balances>` beside it for the one resource it books.

## 5. Handover and views (part D, library)

### 5.1 Handover

A booking type gains `handover`: `"none"` (the default), `"staff"` or `"self"`. With anything but `"none"`, its
bookings have a handover state, apart from their approval status. M2 §15 decided that the approval status is only
about approval.

**Checking out and returning.**
- `POST /v1/bookings/{id}/check-out` and `/return` each take an optional `comment` and `at`. `at` defaults to now. It
  can't be in the future, and a return can't be before its check-out.
- Check-out needs the booking `confirmed`, not returned, and starting at most a day away. Return needs it checked out.
- The action `booking.handover` goes through `authorize`.
  - The new core permission `booking.handover` allows it; it's in the `approver` and `admin` presets, caught up as M4
    §5.2 catches up presets.
  - Under `"self"`, so does the new fact `BookingFacts.own` being true: the booking is for the user and none of its
    resources is someone else (M3 §2.3). `"self"` suits a lab without a desk.

**Reads** carry `checked_out_at`, `checked_out_by`, `returned_at`, `returned_by` and `overdue` (checked out, not
returned, and past its end).

**Returning early.** A return before the end may say `release: true`. That ends the booking at the return, rounded up
to the type's grid. It's exempt from the type's rules and from approval again: the item came back early, and nothing
about the booking is new.

**Bookings in use.**
- A checked-out booking can't be cancelled, deleted, or have its start or resources changed (`booking.checked_out`).
  Return it first.
- Its end may move later, through the usual checks.
- A series write leaves checked-out and returned occurrences as they are, as it leaves started ones (M2 §7).

**Events.** `booking.checked_out`, `booking.returned` and `booking.overdue`.
- The library's `bookings.overdue` schedule runs every 5 minutes and emits `booking.overdue` once per booking.
- Its notice goes to the booking's user, its creator, and the holders of `booking.handover` in the workspace.
- An overdue booking **doesn't** extend into the next one (§1.2). It shows and notifies, and the next person sees it.

**On screen.**
- The timeline and the calendar mark bars that are checked out (a solid edge) and overdue (a red stripe from the end
  up to now).
- The list has a "Handover" column and an "Overdue" filter.
- The booking form and the menu have "Check out" and "Return".

*Amended in part D:*
- **`overdue` is read with a clock.** A read route sets it from the request's time; event data is built without one
  (`overdue` false) and the flag isn't counted as a change, so a clock passing an end is never an update. A live client
  derives the state from `checked_out_at`, `returned_at`, `end` and its own clock.
- **`own` isn't new:** the fact exists since M3 §2.3. `"self"` adds `BookingFacts.handover_self` (the type says
  `"self"`); the ready-made model allows the action when that and `own` are both true, or with `booking.handover`, and
  always with `workspace.view`.
- **Release's rounding:** the return's time rounded up to the type's grid in the workspace's zone (`any` keeps it),
  then clamped to at least one grid step after the start (a minute for `any`) and at most the current end, so an
  off-grid end never grows. A return before the start keeps that shortest booking. On or after the end, `release` is
  ignored.
- **While it's out,** decline, a change of the type, the amounts or `booked_for`, and moving the end earlier are
  refused too. Moving the end later is refused with `params.reason: "needs_approval"` when the change would need
  approval again, since a loan that's out can't wait for a decision.
- **Series:** an occurrence that was checked out counts as started wherever a series write asks; a rescheduled
  series lists its date in `excluded`, so the new series doesn't book it twice.
- **Overdue outside the window:** the timeline read also brings, for full rows, loans still out that ended before
  its window when the window starts before now, so a loan due ten days ago has its tail today; `GET /v1/bookings`
  gains `overdue=true`, which the list's "Overdue" filter reads across all dates.
- **Busy-only and private reads** carry none of the handover fields, and get no tail or column: a tail would tell a
  colleague an item is late.
- **Handover comments** show to those who see a booking's comments and to holders of `booking.handover`.
- **The calendar has no clock:** it marks overdue events (red stripes on the event) as of its last read and draws no
  tail.

### 5.2 View settings

A workspace gains `views`, at most 4 KiB: the defaults its elements start with. `workspace.admin` and templates set it,
and an element's own attributes override it.

```json
"views": {"default": "timeline", "range": "month", "group_by": "tree", "utilization": "left", "host": {"today": true}}
```

- `default`: `timeline`, `calendar` or `list`.
- `range`: `day`, `week`, `month` or `year`.
- `group_by`: as the timeline's `groupBy` (M5 §9).
- `utilization`: one of:
  - `off`;
  - `percent`, M5's strip;
  - `left`, which writes each cell's fewest remaining units ("3 of 5") for quantities.
- `host`: an object the library keeps as it is, for the host's own view settings (the app's Today view, §8.4).

`utilization: left` needs each cell's peak load: the utilization read gains `peak` per cell, the most units in use at
once. The timeline read carries `views`, so an element needs no second request.

*Amended in part D:*
- **A second read when the range differs.** Without a `view` attribute an element's first read is the month's; when
  `views.range` is another, it reads its range once more. The "no second request" holds only for the default range.
  A later read with other `views` changes only the settings the user hasn't picked in the toolbar.
- **`peak` counts away units too:** the most units in use at once in the cell's working time, booked or away (a
  booking blocking `everywhere`, such as maintenance), so two laptops in repair leave "3 of 5"; null where nothing
  works.
- **Which rows say "left":** a whole-number capacity whose unit isn't time or a share; others keep the percentage, and
  a group row shows units left only when all its members do. The toggle switches between off and the mode set, and
  `os-view-change` names the mode.
- **The app:** the type editor's "Handover", the workspace's "Views" section (which sends `host` back as it was), the
  workspace page's start at `views.default` (a narrow screen keeps the calendar over a default timeline), and the
  booking page's state, buttons, comment and release.

## 6. Files and a resource's page (part E)

### 6.1 Files and the `image` field

Files are a library feature, with storage chosen by the host, since both the engine and the app need images. This
amends CLAUDE.md §4.1, which listed file storage under the app (§14.7).

**Storage.** A `FileStore` protocol (`put`, `open`, `delete`) has two implementations:
- `LocalFiles(directory)`;
- `S3Files(bucket, endpoint_url, region, prefix, credentials)`, for any S3-compatible store.

**Amended in part E:** `open` returns the bytes (a file is at most 20 MiB). `S3Files` speaks S3's REST API itself (AWS
Signature V4 over the standard library), so there is no `s3` extra and no boto3: boto3's botocore refuses the
python-dateutil that `holidays` needs. Its keys come from `credentials`, or from `AWS_ACCESS_KEY_ID` and
`AWS_SECRET_ACCESS_KEY`; a host that wants instance roles plugs in its own `FileStore`.

It's set with `create_app(..., files=...)`. Without one, the file routes are unavailable (501 `files.unsupported`),
and so is adding an `image` field to a type (**amended in part E**: an existing one stays, and its values read as
they are, so a host can turn files off later).

**Uploading.** `POST /v1/files` takes the image as the raw request body, with its `Content-Type`, for `tenant.admin`,
who writes resources. A raw body needs no multipart parser.
- It accepts PNG, JPEG or WebP only. The type is **told by the bytes** (the format's signature, and a header that
  parses), not by the name or the header. SVG is refused, since it can carry script.
- The maximum is 5 MiB by default, a setting of up to 20 MiB. The file routes have their own body limit, which replaces
  the engine's general 1 MiB one (M6) for them.
- **Amended in part E:** a picture wider or taller than 8,192 px, or over 40 megapixels, is refused (422
  `files.dimensions`), and so is a tenant's 201st file of a day that no field names (429 `files.too_many`), so an
  admin can't fill the disk 5 MiB at a time.
- A `files` table records each file: tenant, id, content type, size, SHA-256, creator and time.

**Serving.** `GET /v1/files/{id}` is for any signed-in user of the tenant (resources are readable by every member, M1).
- Headers: `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox`, `Content-Disposition: inline`, the
  stored type, an ETag, and private caching for a day.
- Another tenant's id is a 404.
- A file isn't re-encoded, so a file that is valid as an image and as something else is still served as an image, in a
  sandbox (§1.2).

**Showing images.** An `<img>` can't send a bearer token or the app's organization header. So the elements fetch
images through their API client, with whatever authentication it has, and show them through `blob:` URLs. This works in
the app, in service mode and in UI-only pages alike. The app's content security policy adds `blob:` to `img-src`.

**The field type.**
- The core field type `image` holds a file id. It's valid on resources and resource types' field definitions only.
  **Amended in part E:** it can't be `required` (`field.image_required`): a picture is never a condition for a
  resource to exist, and a template's dropped picture mustn't break it.
- A value naming no file of the tenant is refused. In a template, such a value is dropped with a warning, so an export
  applies in another tenant without its pictures.
- The `files.cleanup` schedule deletes a file that no field names a day after its upload, and a file whose field
  value has changed.

**The app's settings.**
- `OPEN_SCHEDULER_FILES` is `local` (the default: `<data dir>/files`) or `s3`.
- `s3` takes `OPEN_SCHEDULER_S3_BUCKET`, `_ENDPOINT_URL`, `_REGION` and `_PREFIX`, with credentials from the usual AWS
  variables or a `_FILE` secret (M7 §4.2).
- The engine takes the same settings, with `off` as its default (**amended in part E**: the engine has no data
  directory); `OPEN_SCHEDULER_FILES=off` turns pictures off in the app too. The images need no extra for `s3`.
- Nothing cloud-specific is required (CLAUDE.md §4.6): local disk is the default.

**On screen.** The elements show an `image` field as a picture in the timeline's resource tooltip, the booking form's
resource list and the resource page. The admin resource form uploads it.

### 6.2 A resource's page and QR codes (app)

**The page.** `/o/:org/r/:resource` is a resource's permalink. It shows:
- its picture and fields;
- its handover state;
- the next two weeks of its bookings in each workspace that has it and that the reader may view (busy blocks for what
  the reader may not see), each booking once, under its own workspace;
- "Book", which opens the booking form for it in the workspace picked.

**QR codes.**
- The admin "Print QR codes" page, for a workspace or a subtree, lays out one code per resource with its name, for A4
  and Letter.
- Each code encodes the permalink's full URL from `OPEN_SCHEDULER_PUBLIC_URL`, so a sticker survives the resource
  moving between workspaces.
- `GET /api/app/v1/qr.svg?resource=<id>` draws one code with `segno`, already the app's dependency, for a member of the
  organization.
- `GET /api/app/v1/qr-sheet.svg?workspace=<id>&node=<id>` draws a sheet's codes in one response: an SVG `<symbol>`
  per resource, in tree order, at most 500 (**amended in part E**: more answers 422 `qr.too_many`; print a part of
  the tree at a time).
- Both encode only permalinks, so they aren't a general QR service.

**Scanning without a session** leads to sign-in and back to the page (M7's `next`).

## 7. Staffing (part F, library)

### 7.1 Tentative bookings

A booking gains `tentative`, false by default, allowed when its type says `tentative: true`. It's a plan, not a
request.
- Its status is like any other's: a tentative booking may be `confirmed` or `requested`.
- It **counts** for capacity, conflicts, quotas and utilization like any active booking, so planning can see what a
  pipeline would cost.

**On screen and in exports.**
- The timeline, calendar and list draw it hatched, with "Tentative" in the tooltip.
- The form has a "Tentative" switch, and the filter has "Hide tentative".
- Calendar feeds give it `STATUS:TENTATIVE`, as requested bookings already are. The CSV has a column for it.
- The utilization read gives each cell's `tentative` share apart, and the strip draws it lighter.

**Changes.** Changing `tentative` is a change like any other, with events and history. It never needs approval by
itself. (**Amended in part F**: its history is the `booking.updated` event with `changed: ["tentative"]`; the status
history records approval steps and handovers only, as for any other field. It keeps the approval stage, and is
allowed while a loan is out.)

### 7.2 Categories and archived types

- **Categories.** A booking type gains `category`, a short label of at most 100 characters. The filter panel and the
  legend group types by it, so a client's projects sit together. Types without a category come last, under "Other".
  (**Amended in part F**: the legend is the filter panel's type list, which shows each type's color; there's no
  separate legend element.)
- **Archiving.** A booking type gains `archived`, which `workspace.admin` sets.
  - An archived type can't be chosen for new bookings (`booking_type.archived`).
  - It's hidden from the form and, by default, from the filter.
  - Its existing bookings, reads, exports and quotas stay as they are.
  - Deleting a type in use stays refused, as today.

### 7.3 Projects

Projects are booking types (§14.4). Each has:
- a color;
- a category (the client);
- rules;
- an hour budget, through a quota with `per: "workspace"`, `unit: "working_hours"` and `weight: "share"`, with
  `on_exceed: "warn"` (M2 §6.1) for the over-budget warning;
- an archive switch for when it ends.

Making a project needs `workspace.admin`, as making any type does. The guide suggests a "project lead" role for those
who should.

The admin screen for a booking type gains "Budget": a shortcut that makes or edits that quota. The staffing template
sets this up for its sample projects.

## 8. The packs (part G)

### 8.1 Anchored dates in the template format

`$relative` (M4 §13) gains anchors. It can then place a sample or a blocked period at a fixed point of the year, which
"days from now" can't:

```json
{"$relative": {"anchor": "year", "years": 1, "days": -7, "time": "00:00"}}
```

- `anchor` is one of `day` (the default, as today), `week`, `month` or `year`: the start of the current week, month or
  year in the workspace's zone at apply time. Weeks start on the locale's first day.
- `years`, `months` and `days` are offsets from it, applied in that order.

This is additive, so `format: 1` stays: older documents mean what they meant. Parameters stay plain substitutions, with
no arithmetic; templates offer each value they need as its own parameter.

### 8.2 `open-scheduler-templates`

A new package in the uv workspace, `python/open-scheduler-templates`, as CLAUDE.md §4.10 planned.
- It's a plugin named `templates`, registered through the `open_scheduler.plugins` entry point.
- Its `templates()` returns `templates.vacation`, `templates.equipment` and `templates.staffing`, each a JSON document
  in the package, with every text in English and German.
- It depends only on `open-scheduler`, and its version moves with it.
- The app depends on it, and the app's image includes it.
- The engine's image doesn't include it. A host who wants it builds an image `FROM` the engine's with
  `pip install open-scheduler-templates`, and the guide shows how.

### 8.3 The three templates

Each template has parameters with defaults, so it applies with none given. Each has sample data, which `samples: false`
leaves out.

**Shared people.** Sample people are resources with no user, and the app links them to members later (M7 §10). They
have the same `external_id`s in the vacation and staffing templates, so applying both gives one set of people (M4 §13),
and leave lowers staffing capacity.

**Approvals at first.** Sample `manager` fields are empty, so the first stage falls back to `booking.approve`
(§3.2) until an admin fills them in.

**Vacation and absence** (`templates.vacation`) has these parameters:

| Parameter | Default |
|---|---|
| `time_zone` | `Europe/Berlin` (**amended in part G**: vacation and staffing take a zone, as equipment does) |
| `country` | `DE` (**amended in part G**: a holiday region needs a country; the app fills in the browser's) |
| `region` | — |
| `days`, the allowance | 30 |
| `carry_over_max` | 5 |
| `carry_over_expires_after` | `P3M`, until the end of March, § 7 BUrlG |
| `max_away` | 2 |

- **Calendar and people:** a calendar with the country's and region's holidays and a Monday–Friday week. People sit
  under two teams, with these fields:
  - `manager`: `principals`;
  - `joined` and `left`: `date`;
  - `department`: `select`.
- **Types:**
  - **Vacation:** half days; two approval stages, `manager` then `booking.approve`; `concurrent` with `max_away` per
    team, as a warning.
  - **Sick leave:** private, no approval, blocks everywhere.
  - (**Amended in part G**:) the four leave types and staffing's Leave block everywhere and warn on
    conflicts, so leave over an allocation shows as over capacity instead of being refused; Vacation, Unpaid leave and
    Training refuse to overlap one another, and Sick leave overlaps only itself.
  - **Unpaid leave:** approval, not counted against the quota.
  - **Training:** approval in one stage.
- **Quota:** a Vacation quota per person and year with the allowance, `balances: "own"`, carry-over, and pro-rating
  (full months, five-day reference, half or more up).
- **Blocked period:** over the year's end, as a warning, with anchored dates (§8.1).
- **Views:** timeline, month, and the Today view on.
- **Who approves:** the template gives everyone the member role. The second stage's approvers (HR) are given the
  approver role by an admin. The template can't know who they are.

**Equipment booking** (`templates.equipment`) has parameters `time_zone`, `opening` (08:00) and `closing` (18:00).

- **Calendar and tree:** an opening-hours calendar, and a tree Site → Lab → instruments.
- **Resource types:**
  - **Instrument:** `image`, `serial_number`, `location`, `qualified` (`principals`), `responsible` (`principals`).
  - **Consumable:** capacity in units, for example 5 laptops.
- **Types:**
  - **Booking:** one hour to two days; a day's notice; at most 60 days ahead; approval in one stage by `responsible`;
    `allowed_users` on `qualified`; handover `staff`.
  - **Maintenance:** blocks everywhere.
  - **Loan:** for consumables, by amount, handover `self`.
- **Quota:** 20 hours per user and week on instruments.
- **Views:** timeline, week, utilization `left`.

**Project staffing** (`templates.staffing`) has parameters `time_zone`, `hours_per_day` (8) and `default_allocation`
(4).

- **Calendar and people:** a working-hours calendar. The vacation template's people sit under teams, with `role`
  (`select`) and `skills` (`select`, multiple), and capacity `hours_per_day` in `h/day`. There are also two open role
  rows: resources with no user.
- **Types:**
  - **One per sample project:** a color, a `category` per client, tentative allowed, `default_amount` of
    `default_allocation`, conflicts that warn, and each project's budget quota (§7.3).
  - **Leave:** blocks everywhere, so it lowers capacity.
- **Views:** timeline, month, grouped by the tree, utilization `percent`.

**Sample bookings** use `$relative`, so a fresh install shows this month and next month busy. They include a few
requests waiting, a tentative project and a person over capacity.
- Samples go through the rules as M4 §13 says, best effort.
- So each template's samples are placed where its rules let them be: after the equipment type's day of notice, inside
  opening hours, and under the limits a warning allows.
- A template test checks that no sample is left out on a fixed clock.
- (**Amended in part G**:) samples are booked for the person who applies the template; one that the
  host's permission refuses (a confirmed sample needs `booking.self_approve`) is left out with its code, like one a
  rule refuses, instead of failing the apply.
- (**Amended after the whole-project review**, finding I2:) a sample on a resource that is another user than the
  applier is left out with `template.sample_for_other`: the packs share their people, and once one is linked to a
  member, the sample would be that member's booking and use their quota.

### 8.4 The app

- **Setup** (M7 §4.6) gains a last step, "Start with the sample workspaces".
  - It lists the installed templates, all ticked, with sample data on.
  - It applies them in the setup's language through the library's apply. Each is applied separately, so one failing
    leaves the others, and the step says so.
  - Skipping leaves an empty organization, as before.
  - (**Amended in part G**:) the step is in the browser, after the account is made, and
    fills in each template's `time_zone` from the browser and its `country` from the language's region when the
    holiday library knows it; "New workspace" prefills the same and the template's `defaults`. A reload during the
    step lands on the organization, and the rest is applied from "New workspace".
- **The Today view**, when the workspace's `views.host.today` is on:
  - It's an `<os-list>` of the workspace's bookings today, sorted by type and then resource. There's no grouping,
    since Bryntum's Grid Group is paid (CLAUDE.md §3).
  - Private types show as their private label.
  - On a phone, it's the first view.
  - A host using the elements gets the same view from `<os-list>` with today's range, and the guide shows how.
- **Remembered views.** The app remembers each person's last view per workspace, so managers who prefer the timeline
  and borrowers who prefer the list each keep theirs. `views.default` is only the first visit's.
- **Balances.** `<os-balances>` is on the workspace page for the signed-in member's own resource (§4.7).
- **Docs.** Compose's `README` and the self-hosting guide say how to get the samples (the setup step) and how to start
  empty.

### 8.5 End-to-end tests

Playwright, in `just e2e-app`. The tests use a fresh instance set up with the samples. Their setup, through the API,
then:
- makes the accounts;
- links the sample people to them;
- fills the `manager`, `qualified` and `responsible` fields;
- gives HR and staff their roles.

The tests:

- **Vacation.**
  1. Bob requests three days, half of the last one, and the form shows what it leaves.
  2. His manager approves, then HR, and Bob's balance drops.
  3. A third team member's request warns about `max_away`.
  4. Bob's sick leave shows to a colleague as "Away" only.
  5. A colleague can't read Bob's balance.
- **Equipment.**
  1. An unqualified user can't book the microscope; a qualified one books it.
  2. The responsible person approves.
  3. Staff check it out and return it early with `release`.
  4. The resource page shows its picture, and its QR code's URL opens it.
- **Staffing.**
  1. A planner allocates a person half-time to a tentative project and sees the strip's lighter share.
  2. They push the person over capacity and get the warning.
  3. They make the booking definite (no longer tentative).
  4. They see the project's budget used in the type's budget panel.

Each test runs in English, once in German, and one of them at a phone's width.

## 9. Library and app boundary

Everything in §2–§5, §6.1 and §7 is library (or the elements), since each is a scheduling rule that must behave the same
in every host (CLAUDE.md §4.1).

The app adds:
- the setup step;
- the Today view;
- the remembered views;
- the resource page and the QR codes;
- the substitutes' settings screen;
- the files settings.

The engine image gains the file settings, schedules and every library feature, so a service-mode host gets them too.

## 10. API changes in short

**New routes:**
- `GET /v1/principals`;
- `GET|POST|DELETE /v1/approval-substitutes`;
- `POST /v1/schedules/{name}/run`;
- `POST /v1/quotas/{id}/carry-over`;
- `GET /v1/workspaces/{id}/bridge-days`;
- `POST /v1/bookings/{id}/check-out` and `/return`;
- `POST /v1/files` and `GET /v1/files/{id}`;
- `GET /api/app/v1/qr.svg` and `/qr-sheet.svg` (the app's).

**Changed (additive):**
- field definitions: `principals`, `image`, `multiple`;
- reads: the `groups` map;
- booking types: `approval_stages`, `handover`, `tentative`, `category`, `archived`, and the two rule kinds;
- bookings: `approval_stage`, the handover fields, `tentative`;
- history: `stage`, `on_behalf_of`;
- quotas: `carry_over`, `pro_rate`, `weight`, `balances`;
- grants: `carried_from`;
- balances: `allowance_full`;
- workspaces: `views`;
- utilization cells: `tentative`, `peak`;
- timeline and resources reads: the `groups` map; the resources read's `include=users` (amended in part A);
- `GET /v1/workspaces/{id}/allowed-resources`, replacing `include=allowed` (amended in part A, §2.5);
- `GET /v1/principals?principal=…` names principals (amended in part A, §2.1);
- `GET /v1/workspaces?resource_id=` (the workspaces whose tree has the resource) and `GET /v1/bookings?resource_id=`
  (with a window or `overdue`), for the resource's page (amended in part E);
- events: `booking.stage_approved`, `series.stage_approved`, `booking.checked_out`, `booking.returned`,
  `booking.overdue`, `approval_substitute.created` and `.deleted`;
- facts: `BookingFacts.stage_approver`;
- permissions: `booking.handover`;
- jobs: `key`;
- schedules: `files.cleanup`;
- the template format's anchored `$relative`.

The template format stays `format: 1`. Its sections are the API's input shapes, so they take the new properties as they
come (M4 §18), and anchors are additive (§8.1).

Every new route has its tenant-isolation test (CLAUDE.md §4.12) and its OpenAPI description, and the TS client is
regenerated.

## 11. Testing

- **Part A:**
  - `principals` and multiple `select` values: checks, filters, CSV, purge, the `users` and `groups` maps;
  - `GET /v1/principals` with and without the hook, and its refusals;
  - `RuleCheck.read`: the tenant filter, the cap and its finding, no writes;
  - `concurrent`:
    - its three scopes, top-level resources, and requested bookings counted;
    - a finding that names no one;
    - only the added moments checked;
    - **two rejecting writes at once on PostgreSQL** (threads, as M1's conflict test);
    - a property-based test (Hypothesis): over any sequence of creates and updates of one rule-carrying type in a
      fixed tree, rejecting writes never let more than `max` resources overlap;
  - `allowed_users` with users, groups, `if_empty` and override, and when it re-checks;
  - `GET /v1/workspaces/{id}/allowed-resources` agreeing with the rule (amended in part A, §2.5).
- **Part B:**
  - stages through approve, decline, cancel, escalation and approval again;
  - field approvers: the fallback (an empty field, or only involved people), never through their own booking, and
    `decide()` and a host's own `authorize` with the fact;
  - substitutes' dates, scopes, refusals and non-transitivity, with and without `get_user`;
  - visibility as a property: a field approver or a substitute never reads a private field without
    `booking.view_private`;
  - the inbox, notices per stage, series and isolation.
- **Part C:**
  - schedules: queued once per slot with two workers, a missed slot, `off`, and the system tenant;
  - carry-over against a table of cases: the cap, the expiry, buckets that end with the period and others that don't,
    a decline in January, the rerun, zero, refused edits, and zones;
  - pro-rating against a table of cases: joiners on the 1st, 2nd, 15th and 16th; leavers; part-timers; each `by` and
    `round`. As a property, it never exceeds the full allowance.
  - `weight: share`;
  - balances' privacy;
  - bridge days against German holiday years;
  - `<os-balances>` in Vitest and in the demo's end-to-end test.
- **Part D:**
  - handover's states, permissions, `"self"`, `release` off the grid and its exemptions;
  - refusals while checked out, and series writes;
  - overdue once, with a clock, and its recipients;
  - `views` and `peak`.
- **Part E:**
  - files: type by bytes (a renamed HTML file, an SVG, a truncated PNG), size, headers, isolation and cleanup;
  - both stores, S3 against a test server in the suite (`moto`'s server mode, a test-only dependency);
  - images through `blob:` with a bearer token;
  - the permalink and the QR routes.
- **Part F:**
  - tentative through capacity, quotas, utilization, ICS and CSV;
  - categories in the filter;
  - archived types.
- **Part G:**
  - anchored `$relative`;
  - each template applies on SQLite and PostgreSQL, with and without samples, in both languages, with no sample left
    out on a fixed clock;
  - its export applies back (M4's round trip);
  - every text in `en` and `de`;
  - the setup step;
  - the end-to-end tests (§8.5).

## 12. Docs

- `docs/templates.md` (new): the three templates, what each sets up, their parameters, what to fill in after (managers,
  HR, qualified users), how to change them, and how to write a pack of one's own.
- `docs/getting-started.md`:
  - `principals` and multiple selects, `RuleCheck.read`, the two rule kinds;
  - stages and substitutes;
  - schedules;
  - carry-over, pro-rating with examples, weight, balances' privacy, bridge days, `<os-balances>`;
  - handover, views, files;
  - tentative bookings, categories, archived types;
  - anchored dates.
- `docs/self-hosting.md`: files (local or S3), schedules, the sample workspaces.
- `CLAUDE.md` §4.1: file storage is the library's, with the store chosen by the host.
- The roadmap's M8 row, and `README.md`'s status.

## 13. Risks

| Risk | Mitigation |
|---|---|
| Rules across resources are slow on big workspaces | `read.bookings` is bounded by a window and a cap; `concurrent` reads only the candidate's scope and window; a timing test with 2,000 resources |
| Two requests pass a "max N away" limit at once | a rejecting rule takes the workspace's lock first, in M2's lock order; a concurrency test on PostgreSQL |
| A field approver or a substitute sees too much | the host's `authorize` decides with the fact; private details need `booking.view_private`; tested as a property |
| A request waits forever | the field's fallback and `workspace.admin`'s escalation |
| Carry-over drifts or doubles | state-based and hourly; only buckets that end with the period are carried; one grant per quota, subject and period, by a unique constraint |
| Pro-rating disagrees with someone's contract | the per-person allowance can turn it off, grants adjust it, and BUrlG's rule is the documented default |
| Uploaded files carry script or malware | images only, by their bytes; no SVG; `nosniff` and `sandbox`; a size limit |
| S3 adds a cloud tie | local disk is the default; S3 is an extra, for any S3-compatible store |
| The packs drift from the engine | the packs apply in CI on both databases, round-trip through export, and lose no sample |
| Templates in two languages drift | a test that every text in the packs has `en` and `de` |

## 14. Decisions

Made while writing this spec (2026-12-08), under the owner's go-ahead for the whole roadmap. The owner can overturn any
of these:

1. **Generic features, configured by templates.** Nothing in the core knows a vacation, a device or a project; the
   packs are JSON that switch general features on. A team can build a fourth template, on-call say, from the same
   parts.
2. **Approvers named on the resource** cover both a line manager approving leave and an owner approving equipment, and
   CLAUDE.md's "approval per resource". The library works it out as a fact, and the host's `authorize` keeps the last
   word, as with every action (M3 §3.1).
3. **Named substitutes, with dates**, rather than "whoever is in": predictable, auditable, and what HR tools do.
4. **Projects are booking types.** They already have a color, a filter, rules and quotas; a separate project object
   would duplicate all four. `category` groups them by client, and `archived` retires them. If teams outgrow this, a
   project field can come later.
5. **Tentative is a flag, not a status.** The approval status is only about approval (M2 §15). A tentative booking may
   be confirmed or requested like any other, and it counts, so plans show their cost.
6. **Handover is a state beside the status**, as M2 §15 promised. An overdue item doesn't block the next booking in M8,
   since blocking would move other people's bookings under them.
7. **Files in the library, with storage chosen by the host.** Local disk is the default, and S3-compatible storage is
   an extra. The engine and the app both need images, and CLAUDE.md §4.6 rules out a required cloud. This amends
   CLAUDE.md §4.1, which put file storage in the app.
8. **Schedules as a general mechanism** in the worker, keyed per slot and state-based, rather than a cron in the app:
   carry-over and overdue are library features, and plugins get periodic jobs too.
9. **No quotas per group in M8** (§1.2). A member of two groups makes "whose quota" ambiguous, and no template needs it:
   the equipment template uses per-user quotas.

   *Added 2026-12-29:* **quotas per group** (`per: "group"`, with `group_ids`, 1 to 50 of the host's groups). **The
   rule:** a booking counts whole in the balance of every group its person is in that the quota covers, and is refused
   as soon as one of those balances is full; the refusal names the group. Whoever is in none of the groups isn't
   limited by the quota. That is how several quotas add up already: it doesn't depend on an order of the groups, and
   joining a group never gives anyone more. Its awkward sides, taken knowingly:

   - **The groups' balances add up to more than was booked**, since a booking of someone in two groups is in both.
   - **A small full group refuses its member** though their other group has room.
   - **Whoever leaves every covered group has no limit.** One for everyone else is a second quota, per user; both then
     hold, and a refusal lists both when both are full.
   - **Booking for someone else can show a group they are in:** the refusal names it. Where the caller may not see the
     group's numbers, as with a private type, it gives none, and names the group only to its own members; to anyone
     else it says once that the quota is exceeded, however many groups are full. A quota that covers a single group
     still gives that one away.
   - **Members don't see their group's balance on a private type**, only holders of `booking.view_private` do: in a
     small group the total, less one's own, tells a colleague's. So one can be refused without seeing why.
   - **Membership is the host's, and is read when a booking is written.** A change of members recounts nothing by
     itself; "Compute usage again" counts with today's members. Groups that come with a sign-in (OIDC) change with the
     next one.
   - **A limit counts by the last groups known, however old they are.** In service mode the engine takes a user's
     groups for a right only within 24 hours of their last token (`groups_max_age`), so that old groups give nobody
     one. A limit only takes something away, so yesterday's groups are nearer to the truth than none. The counting asks
     for them through an optional host hook of its own, `last_known_groups`; everything else (rights, approval stages,
     qualified people) asks `get_user` as before, and so does the counting for a host without that hook.
   - **Whom the host knows nothing of any more keeps the groups their booking counts in**, in any quota per group, when
     it's edited or counted again; so do the new dates of a series that's moved. A new booking of theirs, or one given
     to them, is in none.

   Only a booking that such a quota counts asks the host for its person's groups. When the host can't answer, that
   booking is refused, to be tried again (503 `quota.groups_unavailable`), rather than let past the limit.

   The host is asked before the write begins, and before a quota's change locks its workspace's counting: a slow host
   holds up nobody else's booking, and one whose tables are in the same SQLite file opens no second connection inside
   the write. A short read says first whom the write will count. Whoever joined them between that read and the locks is
   asked about alone, under the locks; so is everyone in a call that joins a plugin's write, before it locks anything.
10. **Pro-rating's default is BUrlG §5**: full months, and fractions of half a day or more rounded up. Months from the
    15th and days are the alternatives, for other rules.
11. **The setup offers the samples**, rather than an environment variable, so `docker compose up` stays the one
    command, and the choice is made where it's understood.
12. **People pickers are for admins**, and `principals` fields live on resources only, so the member directory isn't
    exposed to every member (M7 §6.4).
13. **Images load through the API client** as `blob:` URLs, rather than signed URLs, so no token goes into a URL
    (CLAUDE.md §4.9) and every mode works.
14. **Settled after the independent review (2026-12-08):**
    - approvers through a field are a fact for `authorize`, without private details;
    - a rejecting `concurrent` rule locks the workspace first;
    - carry-over is state-based and counts only buckets that end with the period, with a unique column;
    - anchored dates in the template format;
    - a raw-body upload with its own limit;
    - balances' privacy;
    - bridge days need a holiday;
    - `peak` for units left;
    - archived types;
    - seven parts instead of six.

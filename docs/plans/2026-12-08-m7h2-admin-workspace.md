# M7 Part H2: Admin Screens for a Workspace Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Execution method chosen by the owner:** native (implemented in one session). A sub-agent on the Fable model
> reviews this plan before it is committed. After the last task, another reviews and tests the whole batch
> thoroughly, **before anything is committed**. The findings are fixed, and only then is the batch committed to `main`
> and pushed.

**Goal:** The second half of M7's part H (spec §10, "A workspace"): a workspace's own admin sections beside its
settings, for whoever has `workspace.admin` in it: its resource tree (drag to arrange, add from the organization's
resources), its booking types (fields, color, approval, capacity use, what it blocks, rules: length, notice, advance
booking and more), quotas (allowance, period, booking types, grants and allowances per subject, balances), blocked
periods, role assignments in it, its workspace-scoped plugin panels, and its CSV exports; the "Administration" link
and area for admins of a workspace who don't administer the organization; and spec §1.4 done-when 15.

**Architecture:** As part H1: thin screens over the library's API (`library` client), each reading with
`useApi`/`usePaged`/`everyPage`, writing through the client and showing the server's refusals by their code (part G's
`Form`). A workspace's page becomes a layout (`WorkspaceAdminLayout`) with its own navigation; H1's settings form is
its first section. The organization's admin layout admits admins of any workspace and shows them only what they may
open. The library needs no new route; core exports two time-zone helpers it already has and gains the sentences for
the refusals these forms meet.

**Tech Stack:** as part H1: TypeScript 5.9 (strict), React 19.3, React Router 8.5, Vite 8.4, `openapi-fetch` 0.17,
Vitest 5.1 with happy-dom 21 and Testing Library, Playwright 1.65.2, Biome 2.6.9; Python 3.13, pytest (docs tests
only). No new dependency.

**Spec:** `docs/specs/2026-12-06-m7-app.md`: §1.4 done-when 15, §3.2 (workspace panels "in a workspace's settings"),
§10 (part H's table, row "A workspace", and the paragraph on part H's two batches), §12, §13, §15 decisions 3 and
17; `docs/specs/2026-12-02-m1-walking-skeleton.md` §3.2 (what `blocks` means: pools);
`docs/specs/2026-12-02-m2-rules-engine.md` §4 (booking types, rules, blocked periods) and §6 (quotas: §6.1 fields,
§6.3 allowances and grants, §6.5 balances, §6.6 API); `docs/specs/2026-12-03-m3-permissions-events.md` §4.5 (quota
subjects' visibility); `docs/specs/2026-12-05-m5-ui-depth.md` §23 (admin forms are the host's); the library's API
(`openapi.json`). Part H1's plan (`docs/plans/2026-12-08-m7h1-admin-scheduling.md`) for the admin area's pieces and
conventions, and its ledger's rulings (`private/ledgers/2026-12-08-m7h1-admin-scheduling.md`). Revised after its
independent review (2026-12-08); review notes: `private/ledgers/2026-12-08-m7h2-plan-review.md`.

## Global Constraints

- **Parts G's and H1's global constraints hold unchanged** (library first; one permission system; the screens offer
  what the API allows and show its refusals, enforcing nothing; every screen at 360 px, a tablet's width and with a
  keyboard; labelled fields with their errors tied to them; destructive actions ask first and keep focus in place;
  every string in both message files, German formal "Sie", ICU without `<…>`; a strict CSP; tests fake only what
  exists; Biome and strict TypeScript; a PATCH sends only what changed and the form re-bases on the answer; **no
  commit and no push** until the Fable review of the whole batch and its fix pass).
- **A workspace's sections need `workspace.admin` in it to change anything** (the library's rule for nodes, booking
  types, quotas with their grants and allowances, blocked periods, and reading or giving its role assignments);
  reading the tree, booking types, quotas and blocked periods needs `workspace.view`. `admin` comes from
  `include=actions` (H1's `readCatalog`). Without it a section's fields and buttons are disabled with H1's "Only this
  workspace's administrators can change it."; its assignments section says only they can see them.
- **Times are the workspace's** (CLAUDE.md "store UTC, convert on the client"): a blocked period's start and end are
  entered and shown in the workspace's time zone through core's `naiveMs`/`instantOf` (exported in Task 1), never
  the browser's zone or a `Date`'s local fields; a day's start is `instantOf` of its midnight (a skipped midnight
  moves forward, as the library's `zoneinfo` does); a balance's default date is today in the workspace's zone.
- **Lists of ids that name something gone** (a blocked period's `booking_type_ids` or `node_ids`, an overlap rule's
  `booking_type_ids`, a quota's `booking_type_ids`): the library checks every id on each write
  (`reference.not_found`), so such a list is **sent only when the admin changes it**, and then **without the gone
  ids**. The form says so beside the list before anyone saves ("It names {count, plural, one {# entry} other {#
  entries}} that no longer exist; saving a change to this list drops them."). Dropping never turns a list into `[]`
  (which means "every type", "the whole tree" or "this type"): a chosen list left empty is refused at its field. What
  else a form doesn't show is sent back exactly as read: a rule the editor can't show (a duration in no single unit,
  a plugin rule whose plugin is off), an untouched field definition (H1).
- **Numbers in the UI's locale** (`Intl.NumberFormat(tag, { maximumFractionDigits: 4 })`: the library keeps four
  decimals): balances, grants and allowances (German decimal comma). Amounts are `<input type="number" step="any">`;
  durations are whole numbers (`step="1" min="0"`), as the library's ISO 8601 durations are.

## Decisions made while planning (ledgered as rulings in Task 1)

1. **Paths** under `/o/:org/admin/workspaces/:workspace/`: the index (its settings: H1's form, export and deletion),
   `tree`, `booking-types`, `booking-types/new`, `booking-types/:type`, `quotas`, `quotas/new`, `quotas/:quota`,
   `blocked-periods`, `blocked-periods/new`, `blocked-periods/:period`, `assignments`, `data`, `panels/:panel`. Each
   item route is keyed by its id (H1 review M7's `PerItem`), and so is the whole layout (by the workspace's id). A 404
   on an item's page says it's gone and links back to its list.
2. **The workspace's layout** (`WorkspaceAdminLayout`): a back link "All workspaces", then a navigation
   (`aria-label` the workspace's name) headed by the workspace's name as an `h2` (as the organization's layout heads
   its own), with its sections as a wrapping row of links at every width (so at 360 px it sits as a few lines above
   the section, under the organization's navigation): Settings (`end`, so it isn't current on every section), Tree,
   Booking types, Quotas, Blocked periods, Assignments, Data, then each workspace panel by its title. It reads the
   workspace and whether the person administers it once (`useWorkspaceAdmin()` for its sections); a 404 shows H1's
   "gone" page; a workspace they may not view shows H1's sentence, whose link to Assignments is left out for those who
   can't open it. Each section is a `<Page>` whose `h1` is the section's name, except Settings, whose `h1` stays the
   workspace's name (H1's end-to-end test reads it); `Page` gains an optional `documentTitle` so the tab says
   "{section} – {workspace}".
3. **Admins of a workspace only** (`useAdminScope`): `GET /v1/me`'s `tenant_admin`, and, only when that is false,
   every page of `GET /v1/workspaces?include=actions` (so the organization's admins wait on nothing new). The
   organization's admin layout opens for anyone who administers the organization or at least one workspace;
   `useAdminAccess()` gains `scope`, and the scope is read again after a workspace is deleted. Those who administer
   only workspaces see one navigation link, "Workspaces" (under "Scheduling"); the list shows every workspace they
   may view (H1's rule), without "New workspace"; the admin area's index goes to `workspaces` for them. These routes
   are wrapped in `TenantOnly`, which shows "Only the organization's administrators can open this." instead of
   letting the API's 403 speak: `organization`, `members`, `groups`, `groups/:group`, `roles`, `roles/:role`,
   `assignments`, `workspaces/new`, `resource-types` and its two others, `resources` and its two others, `calendars`
   and its two others, `webhooks` and its two others, `plugins`, `plugins/panels/:panel`, `data`. Someone who
   administers nothing reads a new sentence, "Only the organization's administrators and a workspace's
   administrators can open this." The user menu's "Administration" appears for either kind of admin: the header
   already reads the first page (200) of workspaces with their actions (for "Approvals"), and `admin` among any of
   them counts; someone who administers only workspaces beyond the first 200 misses the link, not the area.
4. **Tree** (`tree`): the nodes (`GET /v1/workspaces/{id}/nodes`, flat) drawn as a nested list in position order;
   **any entry can hold others** (the library's rule: site → lab → instrument). Each entry shows its resource's name
   or its group's label. Names come from every page of `GET /v1/resources`; when that read is `cut`, the tree's
   resources it missed are read one by one (`GET /v1/resources/{resource_id}`), so no entry reads as unnamed.
   **Actions** in H1's `RowActions` ("Actions for {name}", since six don't fit a row at 360 px): "Rename" (groups
   only), "Move up", "Move down", "Move into the entry above" (becomes the last entry under its previous sibling),
   "Move out" (becomes the entry after its parent), "Remove" (asks first: "Removes it and everything under it from
   this workspace's tree; the resources themselves stay."). After a move the tree is read again, the moved entry's
   actions open with the focus on the same action (or the first one still enabled), and the status line says "Moved
   {name}." without taking the focus, so a keyboard user can press it again. **Drag to arrange** (spec §10): each
   entry is `draggable` (`dragstart` sets `text/plain` and keeps the id in state); dropping it on another entry puts
   it before that one under the same parent (a later sibling of the same parent: the target's index minus one);
   while dragging, each entry gets an "Into {name}" target after its children and the list an "At the end" target,
   each putting it last there; a drop on itself sends nothing; a drop into its own subtree sends nothing and the
   status line gives core's `node.cycle` sentence. Every move is one `PATCH /v1/nodes/{id}` with `parent_id` and
   `position` (the library's position: the index among the new siblings without the node itself). **Adding:** "Add
   resources" (`ResourceSearch`: the organization's resources by name, `GET /v1/resources?q=`, one page of 20; those
   in the tree marked "In the tree" and not offered; a pick adds the resource last under the chosen place) and "Add a
   group" (a label and a place); the place is "Top level" or any entry, indented by depth. Refusals: `node.cycle`,
   `node.in_use`, `node.duplicate_resource`, `forbidden`, and a 404 (moved or removed in another tab: the tree is read
   again) show in the status line with core's sentence.
5. **Booking types** (`booking-types`): the list (every page of `GET /v1/booking-types?workspace_id=`) shows a color
   swatch and the name (linking to its page), "Needs approval", what it blocks, and private; "Delete" in the row
   (`ConfirmButton`; `booking_type.in_use` in the row). The form: name; color (`<input type="color">`, compared
   case-insensitively with the stored one, since the input lowercases); description; "Needs approval" (`approval`);
   **capacity use** (`default_amount`: empty means a resource's full capacity, with the hint "Empty: each booking takes
   all of a resource's capacity. A number: how many units it takes, e.g. 0.5 of a person or 3 seats."); **what it
   blocks** (`blocks`, the pools of M1 spec §3.2) as three radios with their meaning: "Away everywhere: uses the
   resource's capacity in every workspace (vacation, sick leave, maintenance)", "Shared capacity: uses the capacity
   all workspaces share (project allocations, equipment and room bookings)", "Only here: uses capacity in this
   workspace alone (on-call, a draft plan)"; **conflicts** (`on_conflict`: "Refuse" or "Allow with a warning");
   **granularity** ("Any time", "Whole minutes" with "Steps of … minutes" (`minute_step`, a divisor of 1,440), "Half
   days", "Whole days"); **privacy** ("Everyone who can view the workspace sees its details" or "Private: others see
   only…" with `private_label`); **fields** (H1's `FieldDefsEditor`, name `field_defs`, which gains `disabled`);
   **rules** (decision 6). New types start with the schema's defaults (`#3b82f6`, `shared`, `reject`, `any`, no
   approval, public). The form's and the row's `forbidden` read "Making a type public, removing a private field, or
   deleting a private type that quotas count needs permission to see private details in this workspace." (the
   library's `workspace.view_private` checks; an admin without `workspace.admin` never gets that far: the page is
   disabled).
6. **Rules** (`RulesEditor`, name `rules`): rows, added from "Add a rule" (disabled at the library's 20) of five
   kinds and removed with a button, each with "Refuse" or "Allow with a warning" (`on_violation`):
   - **Length** (`duration`): "At least" and "At most", each a whole number and a unit;
   - **Notice** (`notice`): "Book at least … ahead" (`min`, minimum notice) and "Book at most … ahead" (`max`,
     advance booking), each a whole number and a unit;
   - **Working time** (`working_time`): "The whole booking" or "Its start and end" (`scope`);
   - **No overlap** (`overlap`): "With bookings of" checkboxes: "This type" and each of the workspace's other types.
     Only "This type" sends `[]` (the library's meaning); with others it sends the type's own id among them (a
     non-empty list replaces the own type); none checked is refused at the row. A new type has no id yet, so its row
     offers "This type" alone, with "Other types can be added once this type is saved."; a stored list holding the
     own id checks "This type". Gone ids follow the global constraint, with one more rule: the whole `rules` list is
     sent when any row changes, so every overlap row's gone ids are dropped then, noted at the row beforehand, and a
     row that dropping would leave empty is refused at the row.
   - **Plugin rule** (`plugin`): the rule (`name`: each active plugin's `rule_kinds`, under its plugin's name) and its
     settings as JSON (`params`, parsed in the browser and refused at its field when it isn't an object).
   Units are minutes, hours, days, weeks and months (`duration.ts`: `PT90M`, `PT2H`, `P3D`, `P2W`, `P1M`; a stored
   `P1Y` reads as 12 months, a zero as 0 minutes). A stored duration that isn't one unit (`P1DT2H`) is offered as an
   extra unit choice "As saved: P1DT2H", selected, sent back unchanged while it stays selected. An empty number leaves
   that bound out (`null`); a decimal is refused at its field ("Whole numbers only."); both bounds empty is refused at
   the row with the app's "Give at least a minimum or a maximum." (rows carry `data-field="rules.<n>"`, where the
   library's `min_or_max_required` also lands). **An untouched row is sent as the object that was read** (as H1's
   field definitions): a plugin rule whose plugin is off stays, read-only, with "Its plugin is off; it's kept as it
   is." Control names are the body's paths (`rules.2.max`), so `value.invalid` `shorter_than_min` and `duration` land
   at that row's bound, and `rule.unknown_kind` at `rules.<n>.name`.
7. **Quotas** (`quotas`): the list (`GET /v1/quotas?workspace_id=`, every page): name (linking to its page), booking
   types, unit, per, period, allowance ("Only grants" when empty); "Delete" in the row (asks: "Its grants, allowances
   and usage go with it."). The form: name; booking types (checkboxes, at least one: refused at the field before
   sending; gone ids as the global constraint says); unit ("Days", "Hours", "Working hours", "Bookings") and per
   ("Each resource", "Each person who books", "The whole workspace"), both disabled once it exists with the hint
   "Can't change once the quota exists." and never sent then; period ("Year", "Quarter", "Month", "Week (Monday to
   Sunday)", "Day", "No period: one balance for all time"); "Year starts in" (a month by name, `year_start_month`,
   shown for year and quarter, kept but hidden otherwise); allowance (empty: "Only what grants give"); "When
   exceeded" ("Refuse" or "Allow with a warning"); description. Its `forbidden` reads "Taking the last private booking
   type out of a quota needs permission to see private details in this workspace." When a counted type is private,
   the page says "This quota counts a private booking type: you see the numbers of the people whose private details
   you may see." (the library leaves the others out of balances, grants and allowances without refusing). The
   quota's page then has three more parts, each its own section with a heading:
   - **Balances** (`GET /v1/quotas/{id}/balances?date=`, `usePaged`, 200 a page, "Show more"): a date (today in the
     workspace's zone by default) and a table of subject, period, allowance, granted, deducted, used, requested,
     remaining and expiring ("{amount} on {date}" each), numbers in the UI's locale.
   - **Grants and allowances per subject** (decision 8).
   - **Recompute usage** (`POST /v1/quotas/{id}/recompute`): "Whose" (everyone, or one subject) and "From" (empty: all
     dates), with the hint "After someone's working hours change: their bookings' usage is computed again with
     today's calendars."; the answer reads "Usage of {count, plural, one {# booking} other {# bookings}} computed
     again."
8. **Subjects** (`readSubjects`): `per: resource` → the subject may be any of the organization's resources: named
   from every page of `GET /v1/resources` (with decision 4's one-by-one read for a `cut` read), marked "(not in this
   tree)" when it isn't, and offered for new grants from the workspace's tree; `per: user` → named from the
   organization's members (`GET /v1/organization/members`, every page, for its admins: disabled members too) or else
   its people (`GET /v1/organization/people`, every page: active members, display names), and chosen with part G's
   `PersonPicker`; `per: workspace` → one subject, `""`, "The whole workspace". A subject not found reads "Someone
   gone or disabled" (a user) or "A resource that's gone" (a resource), its id in the row's `title`. **Grants**
   (`GET /v1/quotas/{id}/grants`, every page, grouped by subject in name order): subject, amount (a negative one
   tagged "Deduction"), valid from, until ("No end" when empty), note; each row "Edit" (in place: amount, dates, note;
   `PATCH /v1/quota-grants/{id}` with what changed) and "Delete" (asks first). "Add a grant": subject (none for
   `per: workspace`), amount (any decimal, negative for a deduction, with that hint), valid from (required), until,
   note. **Allowances** (`GET /v1/quotas/{id}/allowances`, every page): subject, amount, from; "Edit" and "Delete" as
   grants; "Add an allowance": subject, amount (≥ 0), from, with the hint "From the period that contains this date on,
   until a later allowance." Refusals: `value.invalid` `before_start` at "Until"; `duplicate` at an allowance's "From"
   reads the app's "This subject already has an allowance from this date." (core's "in the list twice" fits lists,
   not this); `subject` at the subject; a write's `forbidden` reads "You can't see this person's numbers of this
   quota." when a counted type is private, else core's sentence.
9. **Blocked periods** (`blocked-periods`): every page of `GET /v1/blocked-periods?workspace_id=` (the library lists
   them by id), sorted here: current and coming ones (ending after now) by start, then "Past periods" folded in a
   `<details>`, newest first. Each row: name (linking to its page), start and end in the workspace's zone
   (`formatWhen`), types ("Every booking type" or the names), where ("The whole tree" or the entries' names), "Refuses"
   or "Warns"; "Delete" in the row (asks first). The form: name; "All day" (on by default for a new period) with first
   and last day (`date` inputs: `start` is the first day's start, `end` the start of the day after the last, in the
   workspace's zone), else start and end (`datetime-local`, the workspace's zone); booking types: "Every booking type"
   (`[]`) or chosen (checkboxes); where: "The whole tree" (`[]`) or chosen tree entries (checkboxes indented by depth,
   with the hint "An entry covers everything under it."); gone ids as the global constraint says; "When a booking falls
   in it" ("Refuse it" or "Allow it with a warning", `on_violation`); description. A stored period whose start and end
   are both day starts opens with "All day" on. A time is sent only when its input's text changed (a stored start with
   seconds isn't rewritten by a rename). `value.invalid` `not_after_start` lands at the end (or the last day).
10. **Assignments** (`assignments`): the workspace's assignments (`GET /v1/role-assignments?workspace_id=`, every
    page) in part G's `AdminList`: role, who; "Remove" in the row (asks first; a refusal in the row); "Add an
    assignment" with part G's `AssignmentForm`, its workspace fixed. Names come from the roles (`GET /v1/roles`, which
    any member may read), the people (decision 8's members or people) and, for the organization's admins only, the
    groups (`GET /v1/organization/groups`, which needs `tenant.admin`). **An admin of the workspace only can't read
    the organization's groups:** the form offers a member or everyone, not a group (`AssignmentForm`'s new
    `groups={false}`, which also starts it at "A member"), and a group's assignment reads "A group" in the list. Giving
    a role they don't hold there shows part G's "You can only give what you hold yourself." A wider read of groups for
    workspace admins is left for later (an app endpoint; ledgered).
11. **Data** (`data`): H1's three exports for this workspace only: bookings and balances with the workspace fixed
    (no picker), resources with this workspace's only; the balances' date defaults to today in the workspace's zone.
    The forms are H1's (`BookingsExport`, `ResourcesExport`, `BalancesExport` gain an optional `workspace`). The
    exports read through the person's session (M4 spec §11), so an admin of the workspace only gets what their reads
    give; when the server's `csv` plugin is off, H1's sentence.
12. **Workspace panels** (`panels/:panel`): each `panelsFor('workspace')` contribution, linked in the layout's
    navigation by its title (`keyOrText`), mounted with core's `mountSettingsPanel` and the context
    `{client, translator, locale, workspaceId}`, unmounted on leave; an unknown id is the not-found page; while the
    plugins are read, H1's loading line; when they fail, H1's retry.
13. **Core** (library, TS): `naiveMs` and `instantOf` exported from `@open-scheduler/core` (they exist in
    `time/zone.ts`); core's catalog gains `value.invalid` sentences for `min_or_max_required` ("Give at least a minimum
    or a maximum."), `not_a_divisor` ("The step must divide a day of 1,440 minutes evenly."), `shorter_than_min`
    ("The maximum must not be shorter than the minimum."), `duration` ("This isn't a duration the server accepts:
    whole numbers, at most 10 years."), `before_start` ("The end must not be before the start."), `fixed` ("This can't
    change once it exists."), `subject` ("This doesn't fit whose balance the quota keeps.") and `nul_character` ("The
    text contains a character that can't be stored."), in English and German; core's i18n test lists them.
14. **End-to-end** (Task 9, part G's harness, `chromium`): done-when 15 through the screens. Alice creates a
    workspace, a resource type with a custom field, a calendar with Germany's holidays, three resources on that
    calendar (one is Bob's), arranges them in the tree (a group with two, one at the top, one moved by dragging), a
    booking type that needs approval, a quota of 25 days a year per resource for it, a blocked period, and gives Bob
    the member role in the workspace on its Assignments section. Bob signs in and books on his row (`bookToday`); the
    booking is `requested`, and Alice's balances table for the quota shows, for Bob's resource, the `requested` the
    API gives (0 when today is a weekend or holiday: ledgered). Through the API, as Bob: a dry run over December 21–27
    of the first coming year whose December 25 falls on a Monday to Thursday reports, for the quota, the usage the
    test counts (that range's weekdays other than the 25th and 26th, which differs from the plain weekday count, so
    the holidays matter); a dry run inside the blocked period is refused with its code. A second test: another person
    gets the `admin` preset role (`workspace.admin` without `tenant.admin`) in one workspace only and opens
    "Administration": one link, "Workspaces", that workspace's sections work, and `members` says only the
    organization's administrators can open it. Accounts are instance-wide, so Bob's and that person's parts are
    played by names no other spec uses (`PEOPLE.mia`, `PEOPLE.noah`, through `personFor(…, retry)`), and the
    resources' names carry the run's suffix (a resource's person is unique in the organization). Every new section
    and form at 360 px and 768 px in German without overflow, misplaced choices, unstyled buttons or CSP violations
    (`admin-phone.spec.ts`).

## Review Focus

1. **The tree stays the server's:** a move into the node's own subtree (`node.cycle`), a removal under which bookings
   exist (`node.in_use`), a move of a node another tab removed (404): each shows its sentence, the tree is read again,
   and nothing is drawn where the server didn't put it; a drag and the matching action send the same `PATCH`; a drop
   on a later sibling, on itself and into its own subtree; after a keyboard move the same action has the focus; a
   `cut` resources read still names every entry. Vitest.
2. **Rules and lists the server would refuse:** a booking type whose rules hold `P1DT2H`, `P1M`, `P1Y`, a plugin rule
   whose plugin is off and an overlap rule naming a deleted type: a rename sends no `rules`; an edit of another row
   sends the stored rows as read except the overlap row without the gone id (noted beforehand), and an overlap row
   that would be left empty is refused; the overlap row's own id checks "This type"; each unit converts both ways; a
   decimal duration refused; `shorter_than_min` at that row's "At most" takes focus. A blocked period and a quota
   naming a deleted type: a rename sends neither list; an edit of the list drops the gone id. Vitest.
3. **A quota's numbers by subject:** subjects by name for each `per` (resources in and out of the tree, members for
   the organization's admins and people for others, "The whole workspace"); one that's gone or disabled; the note
   for a quota counting a private type; a write's `forbidden` with its sentence; unit and per disabled and never
   sent; a negative grant tagged "Deduction"; German decimal commas with four places in balances; `expiring` listed.
   Vitest.
4. **Admins of a workspace only:** the layout opens, the navigation has "Workspaces" alone, no "New workspace", the
   index lands on `workspaces`, each `TenantOnly` route says it's the organization's admins' (no API call that would
   403), the user menu has "Administration"; their assignments section offers no group and names a group's
   assignment "A group"; the "can't view" sentence has no Assignments link for them. Vitest and the end-to-end test.
5. **The workspace's time zone:** a blocked period in `America/New_York` with `TZ=Europe/Berlin` across both DST
   changes (2026-03-08, 2026-03-29) and the 25-hour day (2026-11-01): "All day" sends that zone's day starts, a
   stored period of day starts opens as all-day, a stored 13:30–15:00 shows those wall times, a wall time the
   browser's zone skips (02:30 on 2026-03-29) is still New York's 02:30, a stored start with seconds isn't rewritten
   by a rename; a zone whose midnight is skipped (`America/Santiago`, 2026-09-06) starts that day at 01:00; the
   balances' default date at 23:30 in Berlin is New York's date. Vitest with a fixed clock.

---

### Task 1: Ledger, core, admin scope, the workspace's layout and routes

**Files:**
- Library (TS): `js/core/src/index.ts` (`naiveMs`, `instantOf`), `js/core/src/i18n/{en,de}.json` (decision 13),
  `js/core/test/i18n.test.ts` (the reasons), `js/core/test/zone.test.ts` (the exports)
- App: create `js/app-web/src/admin/workspace-layout.tsx` (`WorkspaceAdminLayout`, `useWorkspaceAdmin`,
  `WORKSPACE_SECTIONS`), `src/admin/workspace-settings.tsx` (`WorkspaceSettingsPage`: H1's `AdminWorkspacePage`
  body, moved); modify `src/admin/use-me.ts` (`useAdminScope`), `src/admin/layout.tsx` (admits workspace admins,
  filters the navigation, `TenantOnly`, the index, `useAdminAccess().scope`), `src/admin/workspaces.tsx` (no "New
  workspace" without `tenant.admin`; the "can't view" link only for those who can open Assignments;
  `AdminWorkspacePage` removed), `src/ui/page.tsx` (`documentTitle`), `src/shell/header.tsx` and
  `src/shell/user-menu.tsx` ("Administration" for workspace admins), `src/routing/routes.tsx` (decision 1's paths,
  each a placeholder `Page` until its task; decision 3's `TenantOnly` routes), `src/i18n/{en,de}.json`
- Test: `js/app-web/test/admin-workspace-shell.test.tsx` (new), `test/admin-workspaces.test.tsx` (its paths),
  `test/admin-shell.test.tsx` (the user menu's link), `test/admin-scheduling-shell.test.tsx` (its `apiFor` fake gains
  `GET /api/v1/workspaces`, which a non-admin's scope now reads)

**Interfaces:**
```ts
// @open-scheduler/core gains (time/zone.ts, unchanged)
export function naiveMs(utc: number, zone: string): number;     // the wall clock of `utc` in `zone`, as naive ms
export function instantOf(naive: number, zone: string): number; // the instant of a wall clock; a gap moves forward
// src/admin/use-me.ts
export interface AdminScope { tenant: boolean; workspaces: readonly string[] } // ids with 'admin' in their actions
export function useAdminScope(organization: string | null): { scope: AdminScope | null; problem: Problem | null;
  reread(): void };
// src/admin/layout.tsx
export interface AdminSection { path: string; label: string; needs: 'tenant.admin' | 'workspace.admin';
  group: SectionGroup } // 'workspaces' needs 'workspace.admin' (any workspace's); every other section 'tenant.admin'
export function TenantOnly(props: { children: ReactNode }): JSX.Element;
export function useAdminAccess(): { reread(): void; scope: AdminScope };
// src/admin/workspace-layout.tsx
export interface WorkspaceAdmin { workspace: WorkspaceOut; admin: boolean; base: string; reload(): void }
export function useWorkspaceAdmin(): WorkspaceAdmin; // base: `/o/<org>/admin/workspaces/<id>`
export const WORKSPACE_SECTIONS: readonly { path: string; label: string }[]; // '' first (settings)
export function WorkspaceAdminLayout(): JSX.Element;
// src/admin/workspace-settings.tsx
export function WorkspaceSettingsPage(): JSX.Element; // H1's form, export and deletion, from useWorkspaceAdmin()
// src/ui/page.tsx
export function Page(props: { title: string; documentTitle?: string; children?: ReactNode; className?: string }):
  JSX.Element;
```

- [ ] **Step 1: ledger.** `.superpowers/sdd/2026-12-08-m7h2-admin-workspace/progress.md`, first line
  `# SDD ledger — plan: docs/plans/2026-12-08-m7h2-admin-workspace.md`; decisions 1–14 as `Task 1: Ruling: …`
  lines; set `BASE` in `private/scripts/build-m7h2-commits.py` to the plan's commit.
- [ ] **Step 2: failing tests.** Core: `naiveMs`/`instantOf` importable from the package; each reason of decision 13
  has its own sentence in both catalogs. App: a tenant admin's navigation unchanged and no `GET /v1/workspaces` read
  for the scope; a person who administers only workspace W (`tenant_admin: false`, `admin` in W's actions) gets the
  layout with one link, "Workspaces", `/o/a/admin` landing on `/o/a/admin/workspaces` with no "New workspace", and
  each `TenantOnly` route (two sampled: `members`, `workspaces/new`) showing "Only the organization's administrators
  can open this." with no request to its API; a person who administers nothing gets the new sentence; the user menu
  shows "Administration" for the workspace-only admin. The workspace's layout at `/o/a/admin/workspaces/w-1`: back
  link, the navigation of decision 2 headed by the name (`h2`), "Settings" current only on the index, a workspace
  panel registered through a test `PluginHost` listed last; the settings section as its index with `h1` the name (H1's
  workspace tests pass at the same path); the tab title of a section names the workspace; a 404 shows the "gone"
  page; moving from W1 to W2 by `app.go` starts afresh; deleting the workspace reads the scope again.
- [ ] **Step 3:** run `cd js/core && pnpm exec vitest run test/i18n.test.ts test/zone.test.ts` and
  `cd js/app-web && pnpm exec vitest run test/admin-workspace-shell.test.tsx test/admin-workspaces.test.tsx
  test/admin-shell.test.tsx test/admin-scheduling-shell.test.tsx`. Expected: FAIL (no exports, sentences, scope or
  layout).
- [ ] **Step 4:** implement.
- [ ] **Step 5:** the same runs PASS; the whole app-web suite PASSES (the layout change touches every admin test);
  `pnpm exec tsc --noEmit` and `pnpm exec biome check app-web core` clean. Snapshot `t1`; ledger
  `Task 1: complete (…)`.

### Task 2: The tree

**Files:**
- Create: `js/app-web/src/admin/tree.tsx` (`TreePage`, `treeRows`, `moveTarget`, `dropTarget`),
  `src/admin/resource-search.tsx` (`ResourceSearch`), `src/admin/resource-names.ts` (`readResourceNames`)
- Modify: `src/admin/list.tsx` (`RowActions` can be opened with the focus on an action), `src/routing/routes.tsx`,
  `src/styles/app.css` (entries indented by depth, drop targets), `src/i18n/{en,de}.json`
- Test: `js/app-web/test/admin-tree.test.tsx`

**Interfaces:**
```ts
export interface TreeRow { node: NodeOut; depth: number; name: string; group: boolean }
// depth first, siblings by position; `name` the label or the resource's name
export function treeRows(nodes: readonly NodeOut[], names: ReadonlyMap<string, string>): TreeRow[];
export type Move = 'up' | 'down' | 'in' | 'out';
// the PATCH body for a move, or null when there's nowhere to go (first up, last down, no previous sibling to go into,
// top level out)
export function moveTarget(nodes: readonly NodeOut[], id: string, move: Move):
  { parent_id: string | null; position: number } | null;
// where a drop puts `id`: before `target` (an entry), into `target` last ('into'), or last at the top (target null);
// null when nothing should be sent (itself, or into its own subtree: `cycle` true)
export function dropTarget(nodes: readonly NodeOut[], id: string, target: string | null, into: boolean):
  { parent_id: string | null; position: number } | { cycle: true } | null;
// every page of GET /v1/resources by id → name; when `cut`, `wanted` ids it missed read one by one
export function readResourceNames(library: ApiClient, signal: AbortSignal, wanted: readonly string[]):
  Promise<Map<string, string>>;
export function ResourceSearch(props: { label: string; exclude: ReadonlySet<string>;
  onPick(resource: ResourceOut): void }): JSX.Element; // GET /v1/resources?q=, limit 20; Enter picks, no submit
```

- [ ] **Step 1: failing tests.** `treeRows` orders by position at every depth and indents; `moveTarget` at the edges
  (null) and in the middle ("down" from 0 among three is 1; "out" of a parent at position 2 is position 3 under the
  grandparent; "in" makes it last under the previous sibling, a resource as well as a group); `dropTarget` for a later
  sibling of the same parent (target's index minus one), an earlier one, another parent's entry, "into", the end,
  itself (null) and its own subtree (`cycle`); the page draws a three-level tree, renames a group (`PATCH` with
  `label` only), each action sends its `PATCH`, re-reads, reopens the moved entry's actions with the focus on the same
  action and says "Moved {name}."; a drag (`dragStart` with a `DataTransfer`, `dragOver`, `drop`) sends the same body
  as the matching action; a drop into its own subtree sends nothing and shows `node.cycle`'s sentence; adding a
  resource (search, pick, place) sends `NodeIn` with `resource_id` and `parent_id` (a resource entry as the place
  too), one in the tree marked and not offered; adding a group sends `label`; removing asks with decision 4's
  sentence; Review Focus 1's refusals with their sentences and a re-read; a `cut` resources read names every entry;
  without `admin` every control is disabled with H1's sentence.
- [ ] **Step 2:** `cd js/app-web && pnpm exec vitest run test/admin-tree.test.tsx`. Expected: FAIL (no page).
- [ ] **Step 3:** implement. **Step 4:** PASS; tsc and biome clean. Snapshot `t2`; ledger.

### Task 3: Booking types: list and form

**Files:**
- Create: `js/app-web/src/admin/booking-types.tsx` (`BookingTypesPage`, `BookingTypePage`, `NewBookingTypePage`,
  `bookingTypeBody`)
- Modify: `src/admin/field-defs.tsx` (`disabled`), `src/routing/routes.tsx`, `src/i18n/{en,de}.json`
- Test: `js/app-web/test/admin-booking-types.test.tsx`, `test/field-defs.test.tsx` (`disabled`)

**Interfaces:**
```ts
// the BookingTypeIn of a new type, or the BookingTypePatch of what changed against `stored` (field_defs through H1's
// fieldDefsOf/sameFieldDefs, rules through Task 4's rulesOf/sameRules, color case-insensitively; unchanged keys left
// out)
export function bookingTypeBody(data: FormData, stored: BookingTypeOut | null, workspaceId: string):
  BookingTypeIn | BookingTypePatch;
// FieldDefsEditor gains `disabled?: boolean` (every control, and Add a field)
```

- [ ] **Step 1: failing tests.** The list's columns and swatch, Delete with `booking_type.in_use` and `forbidden`
  (decision 5's sentence) in the row; a new type sends `BookingTypeIn` with the schema's defaults and what was filled
  (`default_amount` empty → `null`, 0.5 → 0.5; `minute_step` only with "Whole minutes"; `private_label` only when
  private) and goes to its page; edit sends only what changed and re-bases (A→B, save, B→A sends `name: 'A'`); a
  rename of a type stored with `#3B82F6` sends no `color`, no `field_defs` and no `rules`; `value.invalid`
  `not_a_divisor` at "Steps of … minutes"; each "what it blocks" radio with its meaning; the form's `forbidden` with
  decision 5's sentence; without `admin` disabled (fields too); a 404 page.
- [ ] **Step 2:** `pnpm exec vitest run test/admin-booking-types.test.tsx test/field-defs.test.tsx`. Expected: FAIL.
- [ ] **Step 3:** implement (rules as a read-only summary until Task 4). **Step 4:** PASS. Snapshot `t3`; ledger.

### Task 4: Booking types: rules

**Files:**
- Create: `js/app-web/src/admin/rules-editor.tsx` (`RulesEditor`, `rulesOf`, `sameRules`), `src/admin/duration.ts`
  (`splitDuration`, `joinDuration`)
- Modify: `src/admin/booking-types.tsx` (the editor in the form), `src/i18n/{en,de}.json`
- Test: `js/app-web/test/rules-editor.test.tsx`, `js/app-web/test/duration.test.ts`

**Interfaces:**
```ts
export type DurationUnit = 'minutes' | 'hours' | 'days' | 'weeks' | 'months';
// one unit or null (P1DT2H): PT90M → 90 minutes, PT2H → 2 hours, P3D → 3 days, P2W → 2 weeks, P1M → 1 month,
// P1Y → 12 months, PT0S and P0D → 0 minutes
export function splitDuration(iso: string): { amount: number; unit: DurationUnit } | null;
export function joinDuration(amount: number, unit: DurationUnit): string; // a whole amount ≥ 0
export type RuleIn = Schemas['DurationRuleIn'] | Schemas['NoticeRuleIn'] | Schemas['WorkingTimeRuleIn'] |
  Schemas['OverlapRuleIn'] | Schemas['PluginRuleIn'];
export function RulesEditor(props: { name: string; defaultValue: readonly RuleIn[];
  self: string | null;                                   // the type's own id; null for a new type
  types: readonly { id: string; name: string }[];       // the workspace's other booking types
  ruleKinds: readonly { name: string; plugin: string }[]; // active plugins' rule_kinds
  disabled?: boolean }): JSX.Element;
// untouched rows exactly as read except overlap rows' gone ids (dropped whenever rules are sent); throws formProblem
// at its path for: a bound that isn't a whole number, a length or notice row with neither bound (`rules.<n>`), an
// overlap row with none checked or left empty by dropping, a plugin row whose settings aren't a JSON object
export function rulesOf(data: FormData, name: string, stored: readonly RuleIn[], self: string | null,
  known: ReadonlySet<string>): RuleIn[];
export function sameRules(a: readonly RuleIn[], b: readonly RuleIn[]): boolean;
```

- [ ] **Step 1: failing tests.** `splitDuration`/`joinDuration` round trips for each unit and `null` for mixed ones;
  each kind adds a row with its controls and `rulesOf` gives its body (a plugin rule's `name` and `params`); "Add a
  rule" disabled at 20; Review Focus 2 (stored rules kept, "As saved" units, a plugin rule whose plugin is off
  read-only with its note, an overlap row's gone id noted and dropped when rules are sent, one left empty refused,
  the own id checking "This type", a new type's row offering "This type" alone); a decimal refused at its field;
  neither bound refused at the row; `shorter_than_min` at `rules.<n>.max` takes focus; `rule.unknown_kind` at
  `rules.<n>.name`; rows removed; the booking type's form sends `rules` only when changed.
- [ ] **Step 2:** `pnpm exec vitest run test/rules-editor.test.tsx test/duration.test.ts
  test/admin-booking-types.test.tsx`. Expected: FAIL.
- [ ] **Step 3:** implement. **Step 4:** PASS. Snapshot `t4`; ledger.

### Task 5: Quotas: list, form and balances

**Files:**
- Create: `js/app-web/src/admin/quotas.tsx` (`QuotasPage`, `QuotaPage`, `NewQuotaPage`, `quotaBody`),
  `src/admin/quota-subjects.ts` (`readSubjects`, `Subjects`), `src/admin/quota-balances.tsx` (`Balances`),
  `src/admin/numbers.ts` (`formatAmount`)
- Modify: `src/routing/routes.tsx`, `src/i18n/{en,de}.json`
- Test: `js/app-web/test/admin-quotas.test.tsx`

**Interfaces:**
```ts
export interface Subjects { per: 'resource' | 'user' | 'workspace';
  options: readonly { value: string; label: string }[]; // resources of the tree by name; [] for users (PersonPicker)
  name(subject: string): string }                       // decision 8's names, marks and "gone" texts
export function readSubjects(clients: Clients, signal: AbortSignal, quota: QuotaOut, workspaceId: string,
  tenantAdmin: boolean): Promise<Subjects>;
export function quotaBody(data: FormData, stored: QuotaOut | null, workspaceId: string,
  known: ReadonlySet<string>): QuotaIn | QuotaPatch; // gone type ids dropped only when the list changed
export function formatAmount(value: number, tag: string): string; // maximumFractionDigits 4
export function Balances(props: { quota: QuotaOut; zone: string; subjects: Subjects | null }): JSX.Element;
```

- [ ] **Step 1: failing tests.** The list's columns and Delete (asks with decision 7's sentence); a new quota sends
  `QuotaIn` (types checked, none refused at the field; allowance empty → `null`; `year_start_month` only for year and
  quarter); edit: unit and per disabled and never in the body, only changes sent, re-based; a quota naming a deleted
  type: a rename sends no `booking_type_ids`, a change to the list drops the gone id (noted beforehand); `fixed` with
  its sentence; `forbidden` with decision 7's sentence; the private-type note; balances: the default date is today in
  the workspace's zone (Review Focus 5's clock case), a changed date reads again, numbers in German with up to four
  decimals (0.0625 → "0,0625"), `expiring` entries, "Show more"; subjects named per `per` (Review Focus 3).
- [ ] **Step 2:** `pnpm exec vitest run test/admin-quotas.test.tsx`. Expected: FAIL.
- [ ] **Step 3:** implement. **Step 4:** PASS. Snapshot `t5`; ledger.

### Task 6: Quotas: grants, allowances, recompute

**Files:**
- Create: `js/app-web/src/admin/quota-grants.tsx` (`Grants`, `Allowances`, `Recompute`, `SubjectField`)
- Modify: `src/admin/quotas.tsx` (the three sections on the quota's page), `src/i18n/{en,de}.json`
- Test: `js/app-web/test/admin-quota-grants.test.tsx`

**Interfaces:**
```ts
// per resource: a select of the tree's resources; per user: PersonPicker; per workspace: nothing (subject '')
export function SubjectField(props: { name: string; subjects: Subjects; error?: string }): JSX.Element;
export function Grants(props: { quota: QuotaOut; subjects: Subjects; privateType: boolean; disabled: boolean;
  onChanged(): void }): JSX.Element;
export function Allowances(props: { quota: QuotaOut; subjects: Subjects; privateType: boolean; disabled: boolean;
  onChanged(): void }): JSX.Element;
export function Recompute(props: { quota: QuotaOut; subjects: Subjects; disabled: boolean }): JSX.Element;
```

- [ ] **Step 1: failing tests.** Grants grouped by subject in name order, a negative one tagged "Deduction", "No end";
  add sends `QuotaGrantIn` (a person picked for `per: user`, a tree resource for `per: resource`, no subject for
  `per: workspace`), edit in place sends what changed, delete asks; `before_start` at "Until"; allowances: add, edit,
  delete, `duplicate` at "From" with decision 8's sentence; a write's `forbidden` with "You can't see this person's
  numbers of this quota." when a counted type is private and core's sentence otherwise; recompute sends `{}` for
  everyone and `{subject, from}` when chosen and shows the count sentence; balances read again after a grant or
  allowance changes (`onChanged`).
- [ ] **Step 2:** `pnpm exec vitest run test/admin-quota-grants.test.tsx`. Expected: FAIL.
- [ ] **Step 3:** implement. **Step 4:** PASS. Snapshot `t6`; ledger.

### Task 7: Blocked periods

**Files:**
- Create: `js/app-web/src/admin/blocked-periods.tsx` (`BlockedPeriodsPage`, `BlockedPeriodPage`,
  `NewBlockedPeriodPage`, `blockedPeriodBody`), `src/admin/zoned.ts` (`toLocalInput`, `fromLocalInput`, `dayStart`,
  `allDayOf`), `src/admin/gone-ids.tsx` (`GoneNote`, `keptIds`)
- Modify: `src/routing/routes.tsx`, `src/i18n/{en,de}.json`
- Test: `js/app-web/test/admin-blocked-periods.test.tsx`, `js/app-web/test/zoned.test.ts`

**Interfaces:**
```ts
// through core's naiveMs/instantOf, never a Date's local fields
export function toLocalInput(instant: string, zone: string): string;   // 'YYYY-MM-DDTHH:mm' in `zone`
export function fromLocalInput(value: string, zone: string): string;  // the UTC instant (ISO)
export function dayStart(day: string, zone: string): string;          // the day's first instant (a gap moves forward)
// first and last day when start and end are both day starts in `zone`, else null
export function allDayOf(start: string, end: string, zone: string): { first: string; last: string } | null;
export function blockedPeriodBody(data: FormData, stored: BlockedPeriodOut | null, workspaceId: string, zone: string,
  known: { types: ReadonlySet<string>; nodes: ReadonlySet<string> }): BlockedPeriodIn | BlockedPeriodPatch;
// the global constraint's note beside a list, and the list to send: `chosen` minus gone ids, or a formProblem at
// `name` when that leaves nothing
export function GoneNote(props: { count: number }): JSX.Element | null;
export function keptIds(chosen: readonly string[], known: ReadonlySet<string>, name: string): string[];
```

- [ ] **Step 1: failing tests.** `zoned` round trips for Review Focus 5's cases (both DST changes, the 25-hour day,
  02:30 on 2026-03-29 with `TZ=Europe/Berlin`, `America/Santiago`'s skipped midnight); the list sorted (current and
  coming by start; past under "Past periods", newest first), times in the workspace's zone, types and entries by
  name, "The whole tree", Delete asks; a new all-day period sends that zone's day starts; a timed one its wall times;
  chosen types and entries sent as ids, "Chosen" with none refused; a period naming a deleted type and a removed
  entry: the note shows, a rename sends neither list, a change to one drops its gone id, a change that would leave a
  chosen list empty is refused; a stored day-start period opens all-day; a stored start with seconds isn't sent by a
  rename; `not_after_start` at the end; edit sends only what changed.
- [ ] **Step 2:** `pnpm exec vitest run test/admin-blocked-periods.test.tsx test/zoned.test.ts`. Expected: FAIL.
- [ ] **Step 3:** implement (the quota form and the rules editor use `keptIds` and `GoneNote` too, replacing their own
  if Tasks 4 and 5 wrote them inline). **Step 4:** PASS, with Tasks 4–5's tests. Snapshot `t7`; ledger.

### Task 8: Assignments, data and panels of a workspace

**Files:**
- Create: `js/app-web/src/admin/workspace-assignments.tsx` (`WorkspaceAssignmentsPage`),
  `src/admin/workspace-data.tsx` (`WorkspaceDataPage`), `src/admin/workspace-panel.tsx` (`WorkspacePanelPage`)
- Modify: `src/admin/assignment-form.tsx` (`groups?: boolean`, default true; without groups it starts at "A
  member"), `src/admin/names.ts` (`readAdminNames` gains `people: true`: members' names from
  `GET /v1/organization/people`, every page, display names only, for those who can't read members),
  `src/admin/data.tsx` (the three exports exported, each with an optional fixed `workspace`; the balances' date in
  the workspace's zone), `src/routing/routes.tsx`, `src/i18n/{en,de}.json`
- Test: `js/app-web/test/admin-workspace-assignments.test.tsx`, `test/admin-data.test.tsx` (the fixed workspace),
  `test/admin-workspace-panel.test.tsx`

- [ ] **Step 1: failing tests.** Assignments: the list for the workspace (`workspace_id` in the query), add with the
  workspace fixed (no "Where" field), remove asks and a refusal shows in its row; as a tenant admin, groups are
  offered and named and members named; as a workspace-only admin, no group choice, "A member" chosen, no request to
  `/v1/organization/groups` or `/members`, people's names from `/organization/people`, and a group's assignment
  reads "A group" (Review Focus 4); `forbidden` shows "You can only give what you hold yourself."; without `admin`
  the section says only the workspace's administrators can see its assignments and makes no request. Data: each
  export with the workspace fixed sends its `workspace_id`, no picker shown; the balances' default date is the
  workspace's today; `csv` off says so. Panels: a workspace panel mounts with `workspaceId` equal to the workspace's
  id and unmounts on leave; an unknown id is the not-found page; a failed plugins read shows the retry.
- [ ] **Step 2:** `pnpm exec vitest run test/admin-workspace-assignments.test.tsx test/admin-data.test.tsx
  test/admin-workspace-panel.test.tsx`. Expected: FAIL.
- [ ] **Step 3:** implement. **Step 4:** PASS. Snapshot `t8`; ledger.

### Task 9: End-to-end tests and docs

**Files:**
- Create: `js/e2e/tests-app/admin-workspace.spec.ts` (decision 14's two tests)
- Modify: `js/e2e/tests-app/admin-phone.spec.ts` (a workspace's sections and forms at 360 and 768 px in German),
  `js/e2e/tests-app/api.ts` (`PEOPLE.mia`, `PEOPLE.noah`, after grepping the specs for those names),
  `js/e2e/tests-app/admin-scheduling.spec.ts` (only if the layout changed what it reads), `docs/self-hosting.md`
  ("The screens": a workspace's sections, and admins of a workspace only), `docs/getting-started.md` (core's
  `naiveMs`/`instantOf`), `docs/specs/2026-12-06-m7-app.md` (§10: H2's paths, decision 3's access),
  `docs/roadmap.md` (M7 row: "Part H done (…)"), `python/open-scheduler-app/tests/test_self_hosting_docs.py` and
  `python/open-scheduler/tests/test_docs.py` (the new phrases)

- [ ] **Step 1: failing tests.** The e2e spec and the phone spec's new test, written before the docs; the docs
  tests' new phrases.
- [ ] **Step 2:** `just e2e-app admin-workspace.spec.ts --project=chromium --reporter=line`, `just e2e-app
  admin-phone.spec.ts --project=chromium --reporter=line`, `cd python && uv run pytest
  open-scheduler-app/tests/test_self_hosting_docs.py` and `uv run pytest open-scheduler/tests/test_docs.py`.
  Expected: the e2e tests PASS if Tasks 1–8 are right (a FAIL is a finding to debug, not to paper over); the docs
  tests FAIL until the docs are written.
- [ ] **Step 3:** write the docs. **Step 4:** the docs tests PASS. Then the whole verification: `just lint`,
  `just test`, `just test-pg`, `just e2e-app`, `just e2e`, `just e2e-ui-only`, `just e2e-examples`. Snapshot `t9`;
  ledger `Task 9: complete (…)`.

### After Task 9

Fable reviews the whole batch (this plan's Review Focus verbatim, the ledger's rulings), before any commit. One fix
pass: each Critical or Important finding RED then GREEN, the suites green; minors deferred to the ledger. Then the
commits (`build-m7h2-commits.py --dry`, then for real: nine task commits and one of fixes, as tony158 with a
`Signed-off-by` line and no other trailer), `scan_push.py origin/main..main` read, a fast-forward push, the ledger
copied to `private/ledgers/`, and memory updated.

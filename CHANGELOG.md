# Changelog

All notable changes to Open Scheduler are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html); before 1.0, a minor version may change APIs. The Python
packages, the npm packages, the container images and the Helm chart share one version.

## [Unreleased]

Everything below will be the first release, 0.1.0: the v1 roadmap ([docs/roadmap.md](docs/roadmap.md), M1–M10).

0.1.0 offers three products, which an organization adds from the app at setup or later. Each has its own pages,
roles, setup questions and emails; Leave and Resource planning share one list of people and locations:

- **Leave** ([guide](docs/products/leave.md)): requests approved by the manager, then HR; allowances per location
  with carry-over and pro-rating; the team calendar; reports.
- **Equipment & rooms** ([guide](docs/products/equipment.md)): finding and booking items and meeting rooms;
  qualifications; check-out, return and overdue loans at the desk; the catalogue with CSV files and QR codes.
- **Resource planning** ([guide](docs/products/planning.md)): people and open roles by team, allocations to projects
  with budgets, utilization, reports.

### Changed

- **A booking moved to a resource that is nobody's user is for nobody** (M3 spec §2.2): it stayed the first person's,
  who could then read a private booking of a colleague without an account. Moved on to a user's row, it's that user's.
- **Verifying a member's email needs the account's session** (M10 spec §4.2): an emailed verification link of an
  account that is a member of an organization, and a confirmation of a member's new email, answer 403
  `verification.sign_in_required` without it, as a claimed domain's sign-up already did, and keep working after
  signing in. A verified member's email links them to their person in People, with its private fields.
- **Writes ask targeted actions** (M10 spec §3.1): `resource.write`, `resource_type.write`, `calendar.write` and
  `file.write` where they asked `tenant.admin`, `node.write`, `booking_type.write` and `quota.write` where they asked
  `workspace.admin`, and `principals.search` for directory searches, each with a `Write` (or `Upload`) target that says
  what changes. `decide()` answers them as before. **A host whose hook refuses actions it doesn't know must allow
  these**, or admins lose resources, types, calendars, pictures, trees, booking types and quotas.
- **The app and the engine compress the API's answers to reads** (GZip, 1 KB and more; not the event stream), and an
  app with a server of its own can with `open_scheduler.server.CompressedReads`.
- **`<os-balances>` shows four cards, then "Show all"** (`limit`), the person's own before the workspace's, and reads
  only those: the budgets of many projects no longer push a workspace's timeline off the screen.
- **The library works with SQLAlchemy 2.0** as well as 2.1, so it installs beside apps still on 2.0. The Python tests
  also run on the lowest versions the packages allow (`just test-lowest`, and in CI).
- **SQLite files use a write-ahead log** (WAL) once a `Database` made from a URL has opened them: readers and the
  writer no longer wait for each other. While the app runs there are `-wal` and `-shm` files beside the database, so a running database
  must not be copied file by file, and it must be on a local disk ([docs/self-hosting.md](docs/self-hosting.md),
  "SQLite's files"). An engine a host passes in is left as it is.
- **AI setup leaves room for email and webhooks:** at most two of its turns run at once in the whole instance, besides
  one per organization. Plugins can limit their own job kinds the same way (`JobKind(max_running=...)`).
- **A deletion's notice says what was deleted**, in the inbox and by email: the type and the dates, to the people who
  could see the booking or series when it was deleted. Of a private type it names the private label only.
- **The saved SMTP password is bound to the port too**, besides the host and the username: changing any of them, or the
  security when that moves the port, asks for the password again.
- **`migrate()` says when the engine gives only one PostgreSQL connection:** it needs two, one for the lock, and raises
  a `RuntimeError` within 10 seconds instead of waiting for the pool.
- **The instance's AI key stays unshared** once organization creation was closed again, also when the AI plugin was
  switched off then; and a save over the API that leaves `share` out keeps the saved choice (`null` gives it up).
- **`IcsPlugin.revoke_addresses` takes an optional `tenant_id`**, for hosts whose user ids are unique only within a
  tenant.

### Fixed

- **The workspace's own bookings read on any type color:** a timeline's bar, a calendar's all-day bar and block, and a
  request drew their text in so much of the type's color, or faded, that a very light or very dark color read at
  under 3:1. Now their text is the type's color mixed into black or white, at 4.5:1 or more in light and dark, and
  neither all-day bars nor requests fade as a whole. Selected bars keep that contrast too.
- **Requests in the calendar's day and week views look like requests:** their hatch lay under the entry's block and
  never showed. It's on the block now, as light as in the other views, so the text keeps its contrast.
- **Another workspace's bars on a timeline and entries in a calendar read in dark mode:** the whole bar was faded, its
  text too (about 3:1, dark green "Vacation" on a dark green fill). Now only the fill fades (`--os-other-opacity`), and the text, the type's
  color mixed into the element's in normal weight, reads at 4.5:1 or more in light and dark (`--os-other-text-color`).
- **Going back to an older version with PostgreSQL:** the documented restore, `pg_restore --clean`, failed when the
  newer version had added tables, and the next upgrade then stopped. [docs/self-hosting.md](docs/self-hosting.md) now
  restores into a new database, and says how to go back.
- **A year of utilization for hundreds of people** took SQLite seconds per request; it takes about a tenth of that.
  Saving a booking that counts against a big project budget is faster too.
- **CSV exports of a large organization** read people, resources and booking types together instead of one at a time: a
  year of 18,000 rows took 3,172 queries, now 240. `Resources.get_many` and `of_users` do the same for plugins.
- **Reading one booking no longer reads the whole organization's** on SQLite: it found a booking's resources by going
  through every booking's, so each read, save and page got slower with every booking made.
- **Stopping a container in its first second or so** waited out the whole grace period, 75 seconds in compose: process 1
  ignores a stop signal it has no handler for, and the server sets one only after loading its code and settings. Both
  images now run tini as process 1, which hands the signal on.
- **The timeline asks once when it opens:** on a connection slower than a fifth of a second it loaded everything twice.
- **The sample company's project budgets counted open roles round the clock:** its allocations were counted before
  the Role type had a working week, so "Data migration" read 826 h used where 298 h were planned. Planning's setup
  counts the budgets again once the week is there, and the daily check gives a Role type left without one its week back.
- **Leave's emails:** an approval or a decline left out the approver's comment, and a request didn't say whose it was.
- **Today at the desk** listed maintenance that hadn't begun under "Out of service", with "Back in service": it's in
  "Out of service later" now, where it can be called off. The folded list of loans due later says so.
- **Adding Equipment & rooms again** takes up the categories left behind, those renamed too; a per-person limit shared
  by categories forgets a deleted one and keeps up with a rename. Categories sort by name, accents and case aside.
- **"Also away then"** in Approvals counts the whole team, its sub-teams too; a booking's own page shows its times in
  its product's time zone and says which when it isn't the reader's.
- **A budget's page in the app counted hours still waiting for approval twice:** the balance's used figure already holds
  them.
- **A week's first day asked for in a locale tag** (`en-US-u-fw-mon`) is honoured by browsers without week data, such
  as Firefox, as by the others.
- An AI setup whose parameter's default names people on a resource is refused, as one that names them directly is.
- An AI answer nested too deeply to read is a bad answer (`ai.bad_answer`), not an internal error.
- Exporting a workspace as a template from Python refuses a locale the template format doesn't take, as the API does.

### Added

- **Products** (M10 spec §2): a plugin's `products()` hook declares complete systems an organization adds in one step
  (a template, a wizard, roles, pages, notice texts), checked when plugins load. `session.products.activate()` makes a
  product's workspace, roles and records in one write, and a second call changes nothing; a workspace's `product` says
  which product it belongs to, and the `product:` external ids are reserved for them. A product's roles are given
  only in their scope (422 `role.scope`), and its bookings' notices use its own texts. The app lists, adds and
  switches products (`/api/app/v1/products`). Writing one: [docs/developers/products.md](docs/developers/products.md).
- **People** (M10 spec §4), in the plugin `products`: the organization's people, shared by the products that hold
  people. The Person type has Email, Team, Job role, Skills, Manager, Location, Joined and Left. Locations are calendars
  with their holidays, week and time zone, and each person gets a calendar of their own under their location's. People
  are placed in every People workspace under their team, linked to the account whose verified email is theirs, imported
  from CSV by Email, and removed (deleted, or anonymized when bookings use them). A nightly check repairs what drifted.
  Under `/v1/plugins/products/people` and `/locations`, with five permissions (`products.people_manage`, …).
  Hosts answer the new optional hook `verified_member_by_email`; `SchedulerSession.verified_member_by_email()`,
  `known_user()` and `now()` are new. `GET /v1/plugins/products/directory` says whether People is set up and which of
  its writes the caller may make. The Person type and its built-in fields can't be deleted or retyped (409
  `products.person_type_kept`, `products.person_field_kept`). An account that leaves is unlinked through the
  library's `purge_user`.
- **People in the app** (M10 spec §4.2, §8.1): the organization's basics set People up (at setup, with the sample
  organization, and when an admin stores a time zone), and an account is linked to its person after each event that
  makes it a verified member: its email verified, an emailed invitation accepted, a sign-in through a provider, a
  confirmed email change, an instance admin's change. The app answers `verified_member_by_email`.
- **Invitations from People** (M10 spec §4.2): `POST /api/app/v1/organization/people-invitations` invites selected
  persons by their Email, for a member with `products.people_invite`; who can't be invited is skipped with a reason.
  Accepting one gives the products' default roles for an invited employee (`Product.default_roles.invited`), which
  `Scheduler.give_default_roles()` gives. The organization's invitations list them with `from_people`. Each remembers
  its person: `GET /api/app/v1/organization/people-invitations` lists the pending ones (no address) and `DELETE …/{id}`
  withdraws one, for the same members.
- **Leave** (M10 spec §5), in the plugin `products`: the product's declaration (a wizard with defaults by country and
  language; Employee and HR roles; the sample organization's Leave with its sample people), allowances per location
  and leave quota written into each person's own allowance (from the next leave year when a default or location
  changes; a personal allowance always wins), leave types added and counted through
  `/v1/plugins/products/leave/…`, and a reminder to the approvers of a request waiting more than three working days at
  one stage.
- **`booking.reminded`**: `bookings.remind(id)`, for plugins only (403 `plugin.only` for anyone else), changes nothing
  and emits `booking.reminded`, which a plugin's notice kind turns into a reminder.
- **People and Locations in the web app** (M10 spec §4.1, §4.2, §8.1): the staff directory (search, filters, former
  staff, the last nightly check), a person's page (details, working week, account, removing), adding people by hand,
  importing a CSV file in four steps (columns guessed, a dry run, missing list values added on request), the teams'
  lists, and Locations. People and Locations are in the sidebar; the start page's People step offers importing and
  adding people once People is set up.
- **Leave in the web app** (M10 spec §5.3): My leave (allowances, bridge days, upcoming leave, and a request form that
  counts the working days and what is left while it's filled in), the Team calendar with who is off today, Approvals with
  who else is away then, Reports per leave year with a CSV file, and Settings (leave types, allowances per location, the
  leave year and carry-over, HR's approval, the most of a team away, blocked periods). A person's page shows their
  allowances, where HR sets one of their own or adjusts it. In English and German, without the library's words.
- **Equipment & rooms, the server side** (M10 spec §6), in the plugin `products`: the product's declaration (a wizard
  for sites, opening hours and categories; Borrower, Desk staff and Equipment admin roles; samples with items, bookings
  and meeting rooms), categories that are a resource type and a booking type of their own, own opening hours per
  category and item, qualifications with a last day (the rule kind `products.qualified`), items out of service over the
  bookings they have, and daily reminders of loans due the next working day and qualifications ending within 30 days.
  Under `/v1/plugins/products/equipment`, with the permissions `products.catalogue_manage` and
  `products.equipment_out_of_service`.
- **Equipment & rooms in the web app** (M10 spec §6.3): Find & book (a time, a category, a site and "only what is
  free"; each item with what is left, or why it can't be booked then, and a booking form of its own, with "For" for desk
  staff), My bookings with loans out and their due dates, Today at the desk (overdue, to hand over, due back today, out
  of service; a return with a problem note that takes the loan's units out of service), and an item's page, which its
  QR code opens, with what is out of service and the desk's loans and hand-overs. Approvals say when a request's item is
  out of service. Today at the desk also lists, folded, the loans out and due later, and names only the items it shows.
  "Describe what you need" on Find & book, when AI is on: a sentence puts its time in Find & book's fields and opens
  the booking dialog filled in, for an item the person may book; nothing is booked before they confirm. In English and
  German, without the library's words.
- **Resource planning** (M10 spec §7), the third product: projects with a client, dates, a status and an hour budget,
  made by planners who aren't admins; open roles; the Schedule (people by team and open roles, the utilization row,
  filters by team, job role, skill, project, client and location; planners draw to allocate in hours a day or percent,
  with the hours it adds to the budget shown first); Swap in a person, for all of a role's allocations or a period;
  Projects and a project's page (who's on it, hours by week against the budget); My schedule; Reports (utilization per
  person, team and job role as a table and a heatmap, planned hours per project and client, CSV); Settings (clients,
  the default allocation). A person's hours a day follow their working week (the length most of their working days
  have), and open roles the first location's, unless an admin set them; budgets are then counted again from today. In
  English and German, on desktop and phone.
- **Equipment & rooms' admin pages** (M10 spec §6.3): the Catalogue (the tree of sites, groups and items, categories
  and their fields, an item's form with its picture, place, retiring and deleting; each category's items downloaded and
  imported as CSV in Equipment's words; QR sheets of a group or of everything), Qualifications (ending in the next 30
  days first, given, changed or taken away with how many bookings ahead aren't covered), Reports (use per item and
  category over a period, out of service apart, with a CSV file), Settings (opening hours, public holidays, closed days,
  sites, and each category's and item's rules, hours and limit per person), and Rooms, the meeting rooms' day and week
  calendar, where drawing books a room. The plugin gains the routes these write through, each in one transaction.
- **`GET /v1/resources?id=…`**: up to 100 resources by id, with the list's other filters.
- **`barName` extension point and `personName(id)`** (`@open-scheduler/core`): a plugin can name a booking's bar on
  the timeline and its entry on the calendar, in place of its booking type's name; the booking context gives the names
  of the people the read named. Rooms names a booking by its note, else whom it is for.
- **`availability.free_each`**: for one time and up to 100 resources, each one's units left and what a booking of a
  type would draw there, in shared reads. **`bookings.get_many`**: many bookings in one read, as `get` gives them.
- **A plugin's reminder about a workspace** (M10 spec §3.12): `workspaces.remind(id, about)`, for plugins only, emits
  `workspace.reminded`, which a notice kind can turn into a notice about the workspace, for user ids or for its admins
  (`"admins"`). Notice kinds name the values that are dates or users (`date_values`, `user_values`), written out for
  each reader. A webhook on `workspace.*` gets the event too, without its `about`.
- **The notification settings name a plugin's notices** by the plugin's own text `<kind>.name`; they showed the kind's id.
- **Every built-in booking and series notice offers `{resource}`**, the names of the booking's resources, so a text can
  say whose leave or which item it is. Leave's request email names the person: "Anna asked for Vacation".
- **For plugins:** inside `as_plugin()`, a booking with `override_rules` is saved over a capacity conflict too, which
  comes back as an overridden warning; `RefusalCheck` has the time (`now`) and the workspace's `time_zone`.
- **`<os-balances>` and `<Balances>` take a `registry`**, as the other elements do: a page can replace their texts.
- **`os-new-booking`**, sent by `<os-timeline>` and `<os-calendar>` when a new booking is drawn: a page with a form of its
  own calls `preventDefault()` and opens that instead.
- **`<os-timeline utilization="none">`** keeps the strip off and leaves "Utilization" out of the toolbar, for a page
  where capacity means nothing (Leave's team calendar).
- **A person's page says when their Email isn't their account's verified email** (`PersonOut.email_differs`, for
  people managers), and the host says whether it can tell (`SchedulerSession.finds_members()`).
- **The products plugin's own OpenAPI document** (`python/open-scheduler-products/openapi.json`), from which the web
  app types People's and Locations' routes.
- **A plugin can keep a record from changing** (`protect(action, write, read)`): asked after an allowed targeted
  write, also as a plugin or without hooks; it raises a `SchedulerError` to refuse.
- **A select field may have no options yet** (`options: []`), for lists an organization fills in itself. Applying a
  template to a resource type it matches adds the select options the type lacks.
- **The app is its products** (M10 spec §2.4, §2.5, §8): an organization's pages are its products' pages, in a sidebar
  (on a phone, a bar at the bottom) with a switcher in the header; a page shows to the people whose roles hold any of
  its permissions (`GET /v1/me?workspace_id=` answers them, as a hint for UIs). Admin → Products adds a product through
  its wizard, switches it off and on and deletes its data (`DELETE /api/app/v1/products/{id}`). The scheduling screens
  moved under Advanced (`/o/<org>/admin/advanced/…`). After setup, the start page asks for the company (country, region,
  time zone and language, the products' defaults, now organization settings), the products and people, and resumes after
  a reload; "Try it with sample data" makes a separate "Sample company" with every product
  (`/api/app/v1/sample-organization`), in place of the setup's sample workspaces.
- **Plugins can widen a decision** (M10 spec §3.2): `widen(check, held, read)` may allow the actions in `WIDENABLE`
  that `decide()` refused, for the plugin's own users; the host's hook keeps the last word. A widened writer never
  reaches private fields: sending a private field of a resource they may not see is 422 `field.private`, and making a
  private field public asks `tenant.admin`.
- **A plugin's route can write as the plugin** (M10 spec §3.3): `session.as_plugin()`, after the plugin's own action
  was allowed in the write. Its events keep the user as actor and name the plugin in `via` (new on every event), and
  that plugin's handlers skip them.
- **Kinds, prototypes and copies** (M10 spec §3.6): booking types have a `kind` and may be their kind's `prototype`,
  which takes no bookings; prototype quotas count nothing. `POST /v1/booking-types/{id}/copy` and
  `POST /v1/quotas/{id}/copy` copy them, and a role holding `booking_type.manage:<kind>` lets its holders copy and tune
  one kind's types and quota allowances. Migration 0022 adds the columns.
- **Unique fields** (M10 spec §3.4): a resource type's `text`, `date`, single `select` or `resource` field may be
  `unique`, so no two resources of the type share a value (text ignoring case); a repeat is 422 `field.not_unique`,
  safe under simultaneous writes.
- **Resource fields** (M10 spec §3.4, §3.5): a field of type `resource` holds another resource's id, limited to the
  types in its `resource_type_ids`; a field stage of an approval may name one, and the user of that resource approves.
  `buildField` from `@open-scheduler/elements/fields` edits it as a choice of those resources, given the
  resources. A plugin's field type may read the write's session (`CustomFieldType.reads`).
- **What a booking type books** (M10 spec §3.6): `resource_type_ids` limits its bookings to resources of those types
  (422 `booking.resource_type`); free time refuses the others, and the booking form offers only the type's resources.
- **Rules for some resources** (M10 spec §3.7): any rule may take `resource_ids`, and then applies to those
  resources only, in place of the type's rules of its kind there. The app's rule editor keeps them when a rule is
  edited.
- **Plugin rules read their own tables and answer refusals** (M10 spec §3.8): `RuleCheck.tables`, the write's session
  filtered to the tenant, and `RuleKind.refused_resources`, which the allowed-resources read, the booking form and
  free time ask.
- **Retired resources** (M10 spec §3.15): a resource's `active_until` leaves it out of the timeline read after that
  day, unless a booking of the window uses it or the read sets `include_inactive`. Migration 0023 adds
  `active_until` and the booking types' `resource_type_ids`.
- **A dry run says the working time** (M10 spec §3.9): `working_time`, per resource the working days and hours a
  booking covers by that resource's calendar, quota or not.
- **A balance has its parts** (M10 spec §3.10): `carried_over`, and `used_past` and `used_future` (used by bookings
  that have ended, or not yet), in the balances read and their CSV export.
- **Anonymizing a resource** (M10 spec §3.11): `POST /v1/resources/{id}/anonymize` keeps it and its bookings and
  clears what identifies it.
- **Importing resources from CSV** (M10 spec §3.13): `POST /v1/plugins/csv/resources/import`, the resource export's
  columns back in, matched by external id or a unique field, placed in a workspace's tree by `path`, all rows or none,
  with a dry run. Plugins can allow their routes bigger bodies (`PluginRoutes.body_limits`, up to 20 MiB).
- **Deleting a tenant** (M10 spec §3.14): `Scheduler.delete_tenant` removes every row of a tenant, the plugins' too
  through the hook `purge_tenant`, and its files. The app deletes an organization with it:
  `DELETE /api/app/v1/organizations/{id}`, by an instance admin or the organization's owner, who types its name.
- **A host's own rule can read the token's claims** (experimental): `AuthCheck.claims`, the verified claims of the
  caller's token, read-only, from `JwtHooks` or any host's `request_claims(request)`.
- **The scheduling engine** (`open-scheduler`, Python 3.11+): resource types and booking types with custom fields,
  a resource tree per workspace over resources shared within a tenant, and one capacity model for exclusive booking,
  shared capacity and partial allocation, with a conflict check that holds under simultaneous requests. SQLite or
  PostgreSQL, with its own tables and migrations, and every query filtered by tenant.
- **Rules:** working hours, public holidays by country and region, blocked periods, time zones, half days, minimum and
  maximum length, notice and how far ahead; bookings inside working hours, starting and ending in them, or with at
  least some in them; series expanded on the server; approvals in one or more stages with substitutes; quotas and
  allowances with pro-rating, carry-over and expiry, and balances; tentative bookings; rules that look across
  resources ("max N away", qualified users).
- **Permissions and privacy:** roles per workspace (view, book for self, book for others, approve, administer);
  other workspaces see busy or free only; private booking types and fields.
- **The REST API** (OpenAPI), mounted in FastAPI, Starlette, Django or Flask with your own login through hooks, or
  called without HTTP. Domain events, live updates over server-sent events (across instances through PostgreSQL's
  LISTEN/NOTIFY), signed webhooks, a job queue in the database with an optional worker.
- **Plugins** through entry points: routes, job kinds, event handlers, permissions, tables, field types, rule kinds,
  notification channels, settings and UI modules. Built in: ICS calendar feeds, CSV export and notifications.
- **Files and pictures** on local disk or any S3-compatible store; a resource's page with a QR code.
- **UI packages:** `@open-scheduler/core` (typed API client, live updates, translations),
  `@open-scheduler/elements` (`<os-timeline>`, `<os-calendar>`, `<os-list>`, `<os-booking-form>`, `<os-balances>`:
  filtering, tree grouping, utilization, light and dark, phones and touch) and `@open-scheduler/react`, built on
  Bryntum Scheduler, Grid and Calendar Community.
- **Service mode:** `open-scheduler serve` and the engine's container image, for a backend in any language, with
  JWT/JWKS sign-in and role mapping. Examples: FastAPI, Django, Flask, Spring Boot, plain HTML and React.
- **The app** (`open-scheduler-app`): first-run setup, organizations, local accounts, any OIDC provider, a second
  factor (TOTP; an organization may require it, and who can sign in only through providers that check one themselves
  is exempt, API tokens included), invitations, API tokens, email over SMTP, notifications, admin screens for people, roles, workspaces,
  resource and booking types, calendars and quotas, and the web app. One container image, Docker Compose files and a
  Helm chart; an admin recovery command.
- **Templates** (`open-scheduler-products`, the plugin `products`; its templates are `products.leave`,
  `products.equipment` and `products.planning`): vacation and absence planning, equipment booking and project
  staffing, offered at setup with sample data. A vacation needs a working day in it: a weekend or a holiday alone is refused.
- **AI with your own key** (`open-scheduler-ai`), off until an admin adds one: Anthropic, OpenAI or any
  OpenAI-compatible endpoint; setting a workspace up from a description; booking from a sentence; an MCP server
  through which a person's assistant reads their schedule and proposes bookings, never given the values of private
  fields. The AI only suggests; a person confirms.
- **A required yes/no field must be answered:** forms ask with two radio buttons, Yes and No, neither picked at first,
  and No is an answer. A yes/no field that isn't required stays a checkbox.
- **`os-view-change`** names the whole period the view shows as `start` and `end`, and what's on screen as
  `visibleStart` and `visibleEnd`, on the timeline and the calendar.
- **Drawing in the calendar** shows the entry in the name and color of the booking type its form starts with.
- **The utilization strip reads without color:** lines mark full and over-booked cells, and each cell has a text
  alternative with its row, period and percentage.
- English and German throughout. A resource type's capacity unit can have a text per language with a singular
  ("1 seat", "10 Plätze"): `capacity_unit` takes a string or texts by language, and reads give the string and
  `capacity_unit_texts`.

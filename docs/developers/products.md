# Writing a product plugin

A **product** is a complete system an organization adds in one step: a workspace made from a template, the roles its
users get, the records its wizard's answers turn into, its pages, and its own words in notices. A plugin declares
products through the `products()` hook; the library checks each declaration when plugins load and activates one for a
tenant in one write. The app lists the products the installation offers, runs a product's wizard and adds it for an
organization.

This page is for plugin authors. Plugins in general (entry points, `OPEN_SCHEDULER_NAME`, messages, templates) are in
[the guide's §13](../getting-started.md#13-plugins), templates in [§15](../getting-started.md#15-templates) and
[templates](templates.md).

## The declaration

```python
from open_scheduler.plugins import Product, ProductPage, ProductRole, Template, WizardQuestion, hookimpl
from open_scheduler.schemas import ResourceIn


def setup(session, workspace, answers):
    """Turn the wizard's answers into records, through the session's services."""
    [lane] = [t for t in session.resource_types.list().items if t.external_id == "board.lane_type"]
    for name in answers["lanes"]:
        session.resources.create(ResourceIn(resource_type_id=lane.id, name=name))


class Board:
    OPEN_SCHEDULER_NAME = "board"
    OPEN_SCHEDULER_REQUIRES = ">=0.2,<0.3"

    @hookimpl
    def templates(self):
        return [Template("board.lanes", LANES)]  # a template document, as §15 describes

    @hookimpl
    def messages(self):
        return {"en": {"board.name": "Lanes", "board.description": "Plan work in lanes", ...}, "de": {...}}

    @hookimpl
    def products(self):
        return [
            Product(
                id="board.lanes",
                name="board.name",
                description="board.description",
                template="board.lanes",
                setup=setup,
                wizard=(WizardQuestion("lanes", "list", "board.q.lanes", default=["First"]),),
                roles=(
                    ProductRole("lead", "board.role.lead", preset="admin"),
                    ProductRole("member", "board.role.member", permissions=("workspace.view", "booking.book_own")),
                ),
                pages=(ProductPage("home", "board.page.home", "grid", {"kind": "generic", "view": "timeline"}),),
                home="home",
                notice_texts={"booking.requested": "board.notice.requested"},
            )
        ]
```

Every text is a **message key** of the plugin's own messages, with an English text at least.

| Field | What it is |
|---|---|
| `id` | the product's id, `<plugin>.<name>`, unique in the installation |
| `name`, `description` | message keys |
| `template` | the id of a template a loaded plugin offers: activation applies it |
| `samples` | another template with sample data, applied instead when a host asks for samples |
| `setup` | `setup(session, workspace, answers)`: turns the checked answers into records |
| `wizard` | the questions the wizard asks: `WizardQuestion(key, kind, label, help=None, default=None, required=True, options=())` |
| `defaults` | `defaults(basics)`: wizard defaults for the organization's basics (`country`, `time_zone`), replacing the questions' own |
| `roles` | `ProductRole(id, name, permissions=(), organization_permissions=(), preset=None)` |
| `default_roles` | `DefaultRoles(invited=…, external=…)`: the role an invited member gets, and the role an external account gets |
| `uses_people` | whether the product's workspace holds the organization's people |
| `pages` | `ProductPage(id, label, icon, delivery, permissions=())`: its navigation entries |
| `home` | the id of the page users land on |
| `notice_texts` | per notice kind, the message key of the product's texts |
| `teardown` | `teardown(session, workspace)`: called before the product's workspace is deleted, for the plugin's own tables |

A wizard question's `kind` is `text` (1 to 200 characters), `number`, `choice` (one of its `options`' values),
`time` (`HH:MM`), `date` (`YYYY-MM-DD`), `month` (1 to 12) or `list` (up to 100 texts).

A page's `delivery` says how it's shown:
- `{"kind": "generic", "view": "timeline"}` (or `"list"`, `"calendar"`): one of the app's generic pages
- `{"kind": "element", "tag": "x-lane-board"}`: a web component from the plugin's UI module
- `{"kind": "builtin", "page": "…"}`: a page the app ships

A page's `icon` is a name the app draws in its navigation: `badge`, `box`, `calendar`, `chart`, `check`, `door`,
`folder`, `gear`, `grid`, `home`, `search`, `timeline` or `user`. Don't count on any other name: one the app doesn't
know shows a plain circle.

A generic page shows its times in the product's workspace's zone, whatever the person's own. On a phone a timeline
page shows as the calendar, as the workspace page does, and the calendar opens in its agenda, as it does anywhere under
600 px ([M5 spec §11.1](../specs/2026-12-05-m5-ui-depth.md)); a page can't ask otherwise. The calendar's toolbar
switches to a day, a week or a month, and a link with `?scale=week` (or `day`, `month`, `year`) opens that.

## The checks at load

A wrong declaration stops the plugin's load with an error naming the plugin, the product and the field: an unknown
template, a role naming an unknown permission or preset, a role without any permission, a message key without an
English text, a calendar, resource type or resource in the product's template (or its samples) without an
`external_id`, a wizard default its own question refuses, an unknown delivery kind, an `element` page without a UI
module, a `home` that isn't one of the pages. A `notice_texts` entry for a notice kind nobody declares is a warning,
not an error.

The library can't know the app's own pages, so the app checks `builtin` pages at its start: a product naming a page
the app doesn't ship is left out, with an error in the log.

## Activation

`session.products.activate(product_id, answers, parameters={}, samples=False)` needs `tenant.admin` and is **one
write**:

1. The answers are checked against the wizard. A missing answer takes its default; every problem comes back at once,
   in a 422 at `answers.<key>` (`value.required`, `value.invalid`, `value.unknown`).
2. The product's template is applied. Its workspace gets the external id `product:<id>`, and `workspace.product` holds
   the product's id. `parameters` are the template's parameters the host gives (the organization's basics); an
   answer whose key is a template parameter replaces it.
3. The product's roles are made (see below).
4. `setup(session, workspace, answers)` runs with the checked answers. Make records through the session's services, so
   they're checked and their events sent.

If anything fails, nothing is kept. The answer, `ProductActivationOut`, has the `workspace`, the `roles`' ids and
`created`. **A second activation changes nothing:** it finds the product's workspace and answers with
`created: false`. That's how a host retries after its own write failed. When two activations run at the same moment,
the second one finds the first's workspace or gets 409 `product.active`.

A tenant has one workspace per product: `workspace.product` is unique per tenant. Only activation sets it, and it
can't be changed. The `product:` external id prefix is reserved for products' workspaces and roles. A product's
workspace keeps its external id and can't be deleted on its own (409 `workspace.product`).
`session.products.remove(product_id)` deletes it with everything it holds, after `teardown`, for `tenant.admin`. The
tenant-wide records (calendars, resource types, resources) stay, so a later activation applies the template again and
finds them by their external ids; that's why the template must give them one. Write `setup` the same way: find
tenant-wide records by their external ids before making them.

`session.products.declared()` lists the installation's products (plugins by name, each one's in the order `products()`
returns them, which is the order people see), `session.products.wizard(product_id, basics)` gives a product's questions
with the defaults for the basics, `session.products.workspace_of(product_id)` the tenant's workspace of it, and
`session.products.workspaces(uses_people=True)` the workspaces of the products whose `uses_people` is set.

## People

The built-in plugin `products` keeps the organization's **People**: one directory of people that every product with
`uses_people` shares (M10 spec §4). A person is a resource of the Person type (external id `products.person`), with
these built-in fields:

| Key | Type | Notes |
|---|---|---|
| `email` | text, unique, private | how a person is matched to an account and in an import |
| `team` | select | its options start empty; each team is a group in the People workspaces' trees |
| `job_role` | select | |
| `skills` | select, several | |
| `manager` | resource (a Person), private | |
| `location` | `products.location` | a location's id; the first location when left out |
| `joined`, `left` | date, private | `left` becomes the person's `active_until` |

A template of yours that shares the type gives it the same external id and these keys; applying it adds the select
options the type lacks and leaves its fields as they are. Each location is a calendar (holidays, week, extra days
off, time zone), and each person gets a calendar of their own under their location's, which inherits its week until
someone gives the person one. Until the plugin has given a new person that calendar, they work the type's calendar:
the first location's, when People made the type or adopted one without a calendar.

From a product:

- **Set People up in `setup`:** `ensure_directory(session, Basics(country, region, time_zone, language))` from
  `open_scheduler_products.directory` makes the Person type and the first location once, as the session's user (a
  tenant admin), and changes nothing the second time. Until it runs, People's routes answer 409
  `products.people_not_ready`.
- **Don't place people yourself.** The plugin puts every person in each workspace whose product has `uses_people`,
  under their team's group, adopting a root group of the team's label your template made, and keeps them there as
  they change, through its routes or the core API (its event handler) and each night (`products.people_check`).
  People without a team who are placed elsewhere (open roles) stay where they are.
- **Ask with its permissions:** `products.people_manage` (people, without their accounts), `products.people_manage_planning`
  (Team, Job role and Skills), `products.location_manage`, `products.people_invite` and `products.directory_search`
  (the principals search), held organization-wide; `products.directory_search` also counts in a workspace role, as
  the core's `principals.search` does. Every member reads People; private fields only people managers,
  tenant admins and the person.

People's API is under `/v1/plugins/products/`: `people` (list, add, `{id}`, `{id}/weeks`, `{id}/remove`,
`{id}/link`, `{id}/unlink`, `import`, `check`), `locations`, and `directory`: whether People is set up (`ready`) and
which of its writes the caller may make (`can`: `products.people_write`, `products.people_plan`,
`products.location_write`, `products.people_invite`), for a page to show only the buttons that work.

**The Person type keeps its fields.** The plugin guards it through the library's `protect` hook: deleting the type
answers 409 `products.person_type_kept`, and removing a built-in field or changing its type answers 409
`products.person_field_kept` (`key`). Labels, options and fields of your own may change.

### Accounts

A person becomes an account when their Email is a member's verified email. The plugin asks the host's optional
`VerifiedMemberLookup` hook, `verified_member_by_email(tenant_id, email) -> user_id | None`: answer only for a member
of that tenant whose email is verified, else None. `get_user` must know the answer, or it's ignored. Hooks are asked
outside any read or write; `session.verified_member_by_email()`, `session.known_user()` and `session.gone_user()` (the
host says it doesn't know the account any more) raise inside one. A host tells the plugin about accounts with
`request_link(session, user_id, email)` (an account joined or verified its email)
in its own write.

There is one exception to "verified": `request_link(session, user_id, email, person_id)` links the account to that
person and no other, without asking for a verified email. Call it only when the member accepted an invitation made for
this person, by a code nobody else was given; the plugin trusts you with that. It still links only a member `get_user`
knows, and a person who has this Email, no account and hasn't left. The app does so for an invitation from People whose
link an admin passed on.

The optional `MemberEmailCheck` hook, `member_has_email(tenant_id, user_id, email) -> bool`, says whether that is the
member's email, verified or not. It links nothing: a person's page tells people managers with it that the emails differ
(`email_differs`) or are the same and not verified (`email_unverified`). Without it, `email_differs` is also true for an
email that is only not verified.

Unlinking needs nothing from the host: when an account leaves, the library's `purge_user` runs the
plugin's, which queues the unlink, and the unlink leaves an account that is a member again by then. A match that
would make an account two resources isn't applied: people managers see it on the person (`link_conflict_user_id`).
A linked person whose Email isn't their account's verified email any more (it changed on either side) stays linked;
one person's answer tells people managers so (`email_differs`), from the host's `verified_member_by_email`, and is
null where the host doesn't answer it (`session.finds_members()` is False) or doesn't know the account any more
(`get_user`: a disabled one).

The app links after each event that makes an account a verified member: an email verified by its holder (in every
organization the account belongs to), an emailed invitation accepted, a sign-in through a provider whose email is
verified, a confirmed email change, an instance admin making an owner or setting an email verified or an account
enabled. A handed invitation verifies nothing, so it links nobody until its holder verifies the email. Verifying the
email of a member, or confirming a member's new email, needs the account's session (403
`verification.sign_in_required`), as a click on an emailed link proves the mailbox, not the account. The app sets
People up from the organization's basics: at setup, with the sample organization, and when an admin stores a time zone.

### Inviting people

A member who holds `products.people_invite` (an organization admin does) invites people from People with
`POST /api/app/v1/organization/people-invitations` `{"person_ids": [...]}` (1 to 100, each once). Each person with an
Email gets an emailed invitation; the answer lists `invited` (`person_id`, `invitation_id`) and `skipped` (`person_id`,
`reason`: `no_email`, `email_invalid`, `linked`, `invited` for a member's address or a pending invitation, `not_found`,
or `limit` past the organization's invitations an hour). The invitation gives no groups or roles of its own: accepting
it gives every active product's `default_roles.invited` (both parts of the role), while its inviter may still invite
people and the person is still in People, hasn't left and has the Email it went to; otherwise it answers 403
`invitation.not_allowed`, as for any inviter who lost what they gave. After correcting an Email, invite again. The
library's `Scheduler.give_default_roles(tenant_id, user_id, "invited" | "external", actor=...)` gives them, for a host
of its own. Without the products plugin the route answers 404 `people.unavailable`.

Each invitation from People remembers its person. For the same members, `GET
/api/app/v1/organization/people-invitations` lists the pending ones (`id`, `person_id`, `created_at`, `expires_at`;
no address, a private field), also for people removed since, and `DELETE
/api/app/v1/organization/people-invitations/{id}` withdraws one (404 `invitation.not_found` for any other
invitation). The routes' types are in `python/open-scheduler-products/openapi.json` and the app's document.

## Roles and their scopes

Each `ProductRole` becomes up to two roles of the tenant:
- **in the product's workspace**, named `name`, with its `preset`'s permissions (the role model's, with the plugins'
  additions) and its `permissions`; external id `product:<id>:<role>`
- **across the organization**, named "*name* (organization-wide)", with its `organization_permissions`; external id
  `product:<id>:<role>:organization`

A part without permissions isn't made. A name another role holds gets the product's name in brackets. A product's role
is given only in its scope: the workspace part in the product's workspace, the organization part tenant-wide.
Anywhere else, `role_assignments.create` answers 422 `role.scope` at `workspace_id`.

## Notice texts

A booking's notice in a product's workspace uses the product's texts for its kind, when `notice_texts` names a key for
it: `<key>.title`, and `<key>.line.1`, `<key>.line.2`, … with the same `{placeholders}` as the built-in texts. Besides
`{actor}`, `{workspace}`, `{type}`, `{start}`, `{end}` and `{comment}`, every built-in booking and series kind offers
`{resource}`, the names of the booking's resources: whose leave it is, which item. The actor isn't always that person;
at a second approval stage it's the first stage's approver. Approvals, declines and stage approvals also offer
`{on_behalf_of}`, whom a substitute acted for, and stage approvals `{stage}`, the name of the stage it waits at now.
Like every value, they show only to a reader who may view the booking.
A title never shows a gap for a value it lacks (the person deleted, a reader who no longer sees the booking): it says
the word `<key>.missing.<name>` gives, or the same under a key its key starts with (`products.leave.notice.missing.type`
for all of Leave's kinds), the nearest first; else the core's: "someone" for a person, "booking" for a type.
A product that gives only a title keeps the generic lines. A language the product leaves out gets the product's English.
A recipient who can't see the product's workspace gets the generic texts, and so does every recipient once the
product's plugin is gone.

## A worked example: Leave

The plugin `products` declares Leave (`products.leave`) in `open_scheduler_products/leave/`. It uses most of the
above:

- **Wizard defaults from the basics.** `defaults(basics)` gives `days` by country (DE 30, AT 25, CH 20, GB 25, US 15,
  else 20) and the leave types' names in the organization's language. An answer of the same key as a template
  parameter (`year_start_month`, `days`, `max_away`) overrides it.
- **Roles in both scopes.** *Employee* (preset `member`) is given to everyone in the workspace by `setup`. *HR*
  (preset `admin`, plus `booking.view_private`) holds People's permissions across the organization: managing people
  and locations, inviting, searching the directory. `DefaultRoles(invited="employee")` gives an invited account the
  Employee role.
- **Samples.** `samples` names a second template, the product's own plus the sample people, tree, bookings and
  blocked period, so the sample organization's Leave has its records under the product's external ids.
- **Notice texts.** `notice_texts` maps `booking.requested`, `.stage_approved`, `.approved`, `.declined` and
  `.cancelled` to `products.leave.notice.*`.
- **A plugin notice kind.** Once a day the job `products.leave_reminders` calls `bookings.remind(id)` for each request
  that has waited more than three working days (Monday to Friday) at its current approval stage, once per stage. Only a
  plugin may call it; it changes nothing and emits `booking.reminded`. The kind `products.leave_waiting` turns that
  event into a notice to the stage's approvers, emailed unless they turn it off, and only when the plugin sent it and
  the booking is in Leave's workspace. The text `products.leave_waiting.name` names the kind on the app's notification
  settings, as `<kind>.name` does for any plugin's kind.

### Allowances

Leave keeps a default allowance per location and leave quota (`/v1/plugins/products/leave/defaults`). The plugin
writes each person's own allowance from it (`QuotaAllowance` rows whose subject is the person's id):

- **First year:** a person without a row gets their location's default from the leave year they start in (today's, or
  their Joined date's, when it's later), pro-rated as the quota says.
- **Next year:** a changed default, or a move to another location, applies from the next leave year. A balance never
  changes under someone mid-year. HR can grant the difference by hand; a person's allowances
  (`/leave/people/{id}/allowances`) show it as `difference`.
- **Personal:** `PUT /leave/people/{id}/allowances/{quota_id}` sets a person's own amount from a leave year on, and the
  location's default no longer applies to them. `DELETE` returns to it from the next leave year. A row written through
  the core API counts as personal too: the plugin never overwrites it.

A location without a default leaves its people to the quota's own `allowance`. A new location copies the first
location's defaults, and a quota added to Leave's workspace gets its `allowance` as every location's default.

## A second example: Equipment & rooms

The plugin declares Equipment & rooms (`products.equipment`) in `open_scheduler_products/equipment/`. What it adds to
Leave's patterns:

- **Records from a wizard's list.** `setup` makes a category for each name in `categories`: a resource type and a
  booking type of its own, from a preset in Python. The catalogue's route calls the same function. The sample
  organization's template has the same external ids, so `setup` takes its categories instead of making them.
- **A permission over some of the organization's records.** `products.catalogue_manage` is widened (the `widen` hook) to
  the resource types the plugin has a row for, and their resources. The row decides, not what a booking type names: the
  people who hold the permission may edit the booking types. The `protect` hook keeps a category's two types together.
- **A rule kind with tables of its own.** `products.qualified` reads the qualifications through `RuleCheck.tables`; its
  `refused_resources` marks the items somebody can't book today (`RefusalCheck.now`, `.time_zone`).
- **A booking over the others.** Taking an item out of service writes a Maintenance booking inside `as_plugin()` with
  `override_rules`, which there also saves over a capacity conflict. The rule kind `products.desk_only` refuses that
  type in the ordinary form.
- **Notices about something that isn't a booking.** The daily job calls `workspaces.remind(id, about)`, whose
  `workspace.reminded` event the plugin's kinds turn into a notice about the workspace, for a user id or for
  `"admins"`. `about` reaches only those kinds (`NoticeContext.about`), so it can be a row's id. Such a kind's
  `date_values` (an ISO date) and `user_values` (a user's id) are written out for each reader.

Its routes, under `/v1/plugins/products/equipment`:

| Route | Who | What |
|---|---|---|
| `GET /` | members | the workspace, the categories, the items that need a qualification, and `can` |
| `POST /categories`, `DELETE /categories/{id}` | equipment admins | add one from a preset (`instrument`, `loan`, `room`); delete an empty one, with the quotas that count only it (Settings' limits per person and per group are such quotas) |
| `PATCH /categories/{id}` | equipment admins | `name` (its resource type, booking type and own hours, in one write; 409 `products.category_name_taken` when another resource type, or a booking type of Equipment's workspace, has it), `qualification_required` |
| `PATCH /items/{id}` | equipment admins | `qualification_required` |
| `POST /items` | equipment admins | an item and its place in the tree (a group, 422 `not_a_group` otherwise) in one write; it gets an `external_id` (`eq-…`) when none is sent |
| `POST /categories/{id}/ids` | equipment admins | gives each of a category's items without an `external_id` one, in one write (`given`): call it before a download, so that the file imports back |
| `POST /items/import` | equipment admins | a category's items from CSV, matched by `external_id` (§3.13's `import_resources`), `dry_run` first |
| `POST /import` | equipment admins | items of several categories in one write: 1 to 100 `parts`, each `category_id` or `new_category` (`name`, `preset`, `language`) with its `csv`; the limits of rows, size and new groups count over all parts, every part is imported or none, and a dry run answers `category_id: null` for a category it would make |
| `PUT /categories/{id}/rules`, `PUT /items/{id}/rules` | equipment admins | notice and length: the category's (the first rule of a kind for every item that refuses; any other, such as one that only warns, stays as Advanced set it), or an item's own (rules limited to it that refuse, shared by items with equal bounds; 409 `products.rules_full`, 409 `products.rule_in_advanced` when a warning of that kind was limited to the item in Advanced); a maximum of zero is refused |
| `DELETE /groups/{id}` | equipment admins | a group of the tree, only when nothing is under it (409 `products.group_not_empty`) |
| `GET`, `PUT /hours` | members read, equipment admins write | the opening hours, public holidays and closed days |
| `GET`, `PUT`, `DELETE /categories/{id}/hours` and `/items/{id}/hours` | equipment admins | own hours (`GET`: `own`, and the weeks it follows) |
| `GET`, `POST /qualifications` (`current`, `expiring_days`), `PATCH`, `DELETE /qualifications/{id}`; `GET /qualifications/mine` | equipment admins; everyone's own | who may book what, until when |
| `POST /items/{id}/out-of-service`, `GET /outages` (paged), `POST /outages/{id}/reopen` | desk staff, equipment admins | out of service, with the bookings in the way |
| `GET /find?start&end&category&site&free&amount` | members | Find & book: each item's units left then and what a booking of it would draw, 50 a page |
| `GET /items/{id}` | members | an item for its page: its category, whether the caller is qualified, what of it is out of service |
| `GET /out-of-service?booking_id=…` | members | of up to 50 bookings the caller may see, those whose item is out of service in their time |
| `GET`, `POST /links`, `PATCH`, `DELETE /links/{id}`, `POST /links/{id}/new-address` | equipment admins | the booking links of items and categories: one each, 500 in all (409 `products.link_exists`, `products.links_full`), none where a qualification is needed (409 `products.link_qualified`); `offered: false` and 501 `products.visitors_unsupported` on a host that takes no visitors |
| `GET /visitors?booking_id=…` | who may approve the booking, desk staff, equipment admins | of up to 50 bookings, those made through a link: the visitor's name, email and note |
| `DELETE /visitors/{booking_id}` | equipment admins | deletes all that is kept of the booking's visitor, by their confirmed address, and cancels what they have ahead. Answers `later`, how many loans are out and go once they're back, and `stays`, whether this booking is one of them |

The pages of a link are for people without an account, so their routes, `POST /v1/plugins/products/visitors/…`, are
public. Each takes its code in the body: `link`, `items`, `times`, `picture` and `ask` a link's, `visit`,
`visit/confirm`, `visit/cancel` and `visit/forget` a visitor's own. A code that opens nothing, for whatever reason,
answers 404 `products.link_gone` or `products.visit_gone`.

A category's `{id}` is its resource type's. A category's `image` and `responsible` fields can't be removed or retyped
(409 `products.field_kept`). Items' other changes, the tree's moves and a booking type's other fields use the core
API.

### Visitors without an account

Equipment lets people without an account book through a **booking link** (spec
[§6.5](../specs/2026-12-18-m10-products.md#65-booking-links)). Two parts of the library make it possible, for a plugin
of yours too; both are experimental:

- **A guest** is somebody a plugin books for and the host doesn't know. `guest_user_id(uuid)` makes the id for
  `booked_for`; `is_guest(user_id)` tells one. Who they are is the plugin's to keep: `get_user` is never asked about a
  guest, and no notice goes to one. Rules and quotas count a guest as they count anyone. Only a plugin's own session
  books for a guest: anyone else gets 403 `plugin.only`. A page shows such an id as "Visitor".
- **`VisitorHost`** is an optional group of host hooks. A public route asks it through `scheduler.visitor_host`, a job
  or a signed-in route through `session.visitor_host`; None: this host takes no visitors, so offer nothing.

| Hook | Answers |
|---|---|
| `visitor_organization(tenant_id)` | the tenant's name; None when it's gone |
| `visitors_welcome(tenant_id, product)` | whether visitors may ask for something of the product there now: not while it's switched off. What they booked stays theirs to see, cancel and delete |
| `visitor_address(request)` | who the client is, for limits: a keyed hash of its address, by the host's own way of knowing it behind a proxy, never by a header alone |
| `visitor_url(path)` | the full address of a page below the host's |
| `visitor_email_ready()` | whether the host can send email now |
| `email_visitor(tenant_id, email)` | sends a `VisitorEmail` (`to`, `locale`, `title`, `lines`, `about`, and a button's `action` and `url`, or none) later, with retries. It raises only when its own database is too busy to take it (`open_scheduler.storage.database_busy`): the plugin's job then asks again a minute later |
| `withdraw_visitor_emails(tenant_id, about)` | doesn't send those that still wait and are about one of these (`VisitorEmail.about`, the plugin's own name for what an email is about): their reader wants to be forgotten. It raises when it can't, so ask it before you delete anything: whoever asked can then try again |

A public route has no user and no tenant. Find the tenant by the hash of a secret in a table of your own
(`SystemTable`), then work in `scheduler.plugin_session(tenant_id, plugin)`: a session as the plugin itself, which no
permission stops. So check there what the visitor may ask for, and answer with models of your own.

The app answers these hooks. An embedded host has to answer them itself and give `create_app` a `secret_key`, since a
link's code is kept sealed; without either, Equipment offers no links and its public routes answer 404. The headless
engine takes no visitors.

## A third example: Resource planning

The plugin declares Resource planning (`products.planning`) in `open_scheduler_products/planning/`. What it adds:

- **A budget the project records.** The project's row keeps its budget's quota id, so a quota an admin adds to a project
  under Advanced is never taken for its budget, and the plugin never writes it.
- **Records of a kind a role manages.** Projects are booking types of the kind `project`, copied from the template's
  prototype; budgets are hour quotas copied from a prototype quota. A planner holds `booking_type.manage:project`
  (§3.6 of the M10 spec), so the copies are theirs; the plugin's own rows (client, dates, status) are written after the
  plugin's action `products.planning_plan` was allowed, which also lets the route write as the plugin
  (`as_plugin()`) where a kind-scoped manager can't, such as removing a budget. Projects made elsewhere (Advanced,
  samples, the core API) are given a row by `adopt_projects`, from an event handler and the daily check.
- **A group the plugin keeps.** Open roles are resources of the Role type under one group of the plan's tree, whose
  node id the plugin records (nodes have no external id); People's tree sync never adopts it. Roles work the first
  location's week.
- **A move of many bookings in one transaction.** Swap in reads the role's allocations with their versions, locks them
  in the library's order, and moves, splits or leaves each one; a stale version refuses the whole swap.
- **Hours as a quota counts them.** Planned hours read a budget's stored usage, so a project's weeks add up to its
  balance; a project without a budget is counted with the same share weight.

Its routes, under `/v1/plugins/products/planning`:

| Route | Who | What |
|---|---|---|
| `GET /planning` | members | the plan: clients, projects (with client, dates, status, budget), open roles, the caller's own person, `can` |
| `POST /planning/clients`, `PATCH`, `DELETE /planning/clients/{id}` | planners | a client's name and color; a rename rewrites its projects' `category`, a delete clears it from them (409 `products.client_name_taken`) |
| `POST /planning/projects`, `PATCH /planning/projects/{id}` | planners | a project and its budget in one write: name, color, client, dates, status, archived, budget hours (`null` removes it); 409 `products.project_name_taken` |
| `POST /planning/roles`, `PATCH`, `DELETE /planning/roles/{id}` | planners, or `products.people_manage_planning` | an open role (its name: a role works the plan's day); a delete with allocations ahead is refused (409 `products.role_in_use`), with only past ones it closes the role |
| `POST /planning/roles/{id}/swap` | planners | moves the role's allocations from today, or those in a period, to a person (`moved`, `split`, `left` with a reason, `warnings`); `dry_run`; 409 `products.swap_stale` |
| `GET /planning/hours?from&to&step&project` | members | planned hours per project (and per person of one project) by week or month, at most 400 days |
| `PUT /planning/settings` | planners | the default allocation of new projects |

A project's `{id}` is its booking type's.

## A fourth example: Gantt plans

The plugin declares Gantt plans (`products.gantt`) in `open_scheduler_products/gantt/`. Its guide for admins and
planners is [Gantt plans](../products/gantt.md), its design [M12's spec](../specs/2027-01-01-m12-gantt.md). What it
adds:

- **Records that aren't bookings.** Plans, tasks, links and their history are the plugin's own tables
  (`osp_products_gantt_…`, migrations 0007 and 0008), under the tenant filter like any plugin's tables
  ([the guide's §13](../getting-started.md#13-plugins)). The product's workspace holds only its people and roles. So
  `teardown` deletes the rows, and the plugin's purge hooks cover them.
- **Rights of its own per record.** A plan is open to everyone in the product or restricted to those it lists, as
  managers, editors or viewers. Every route asks `gantt/access.py`; a plan somebody may not see answers 404, as one that
  isn't there.
- **Events of its own.** `event_kinds()` returns `EventKind("products.gantt_plan_changed", hears)`. Every write that
  changes a plan calls `session.announce()` inside its `session.write()`, with the plan's id as the subject and its
  `revision` as the data, `private` unless the plan is open. The page then asks for what changed since its own revision.
  When only the shared views changed, the data has `views: true` too, with the revision it already had, and the page
  reads the views again.
- **`sees` uses only what it is given.** The check (`gantt/live.py`) gets a read session, the viewer, their permissions,
  the subject id and the data. Read with that session, and call none of the plugin's `SchedulerSession` services there.
  Somebody who loses a plan gets one last event, so an open page can say so.
- **Custom fields on its own records.** A plan's fields are the library's `FieldDef`s, and `gantt/settings.py` checks
  them and their values with `open_scheduler.engine.fields`. `session.field_types` gives it the field types of the active
  plugins by name, read-only. A plan takes the core's types except people, pictures and resources, and a plugin's own
  except `products.location`; the web app offers a plugin's type only if there is an editor for it.
- **Dates on the server only.** The library's `engine/network.py` calculates them, from plain tasks and links.
- **Templates as data.** The plan templates that come with the product are JSON files (`gantt/built_in`), in the format
  in which an organization's own are stored, and are read by the same strict reader.

Its routes, under `/v1/plugins/products/gantt`:

| Route | Who | What |
|---|---|---|
| `GET /` | members | the product's workspace, the organization's day and time zone, whether the caller may make plans |
| `GET /plans` | members | the plans the caller has a role in: `archived`, `q`, paged |
| `POST /plans` | planners, admins | a new plan, empty or from a `template`; `language` is that of the template's texts |
| `GET /plans/{id}` | viewers, editors, managers | the plan with all its tasks, links and marked periods |
| `PATCH`, `DELETE /plans/{id}` | managers | name, description, color, access, owner, archived (`If-Match`); delete |
| `GET /plans/{id}/members`, `PUT`, `DELETE /plans/{id}/members/{user_id}`, `GET /plans/{id}/people` | managers | who is listed and as what, and who can be added |
| `PATCH /plans/{id}/settings` | managers | the plan's fields, totals, statuses and words, each whole; `dry_run` says how many tasks would lose what. An entry of the history, and undone, like any change |
| `POST /plans/{id}/changes` | editors, managers | 1 to 2,000 operations on tasks, links, marked periods and the plan's dates, all or nothing, with `dry_run` |
| `GET /plans/{id}/changes?since=` | viewers, editors, managers | what changed since a revision; 410 `products.gantt_changes_gone` when the plan must be read again |
| `POST /plans/{id}/undo`, `/redo` | editors, managers | the caller's own last change |
| `GET /plans/{id}/history` | viewers, editors, managers | the changes, newest first, by task if asked |
| `GET`, `POST /plans/{id}/views`, `PATCH`, `DELETE /views/{id}` | viewers their own; editors and managers also the shared ones | saved views: columns, filter, order, grouping, colors, zoom |
| `GET /plan-templates`, `PATCH`, `DELETE /plan-templates/{id}` | planners, admins | the templates that come with the product and the organization's own; only these can be changed |
| `POST /plans/{id}/template` | the plan's managers who may make plans | saves the plan as a template |
| `POST /plans/{id}/copy` | whoever sees the plan and may make plans | a second plan like it, with nothing done |

## In the app

The app keeps one row per organization and product (`osa_product`): whether it's switched on. Its API, under
`/api/app/v1`:

| Route | Who | What |
|---|---|---|
| `GET /products` | members | every product the installation offers, and the organization's: `added`, `enabled`, `workspace_id` |
| `GET /products/{id}/wizard?country=…&time_zone=…` | members | the wizard's questions, with the defaults for those basics |
| `POST /products/{id}` | admins | add it: `{"answers": {…}, "parameters": {…}}`; 409 `product.active` when the organization has it |
| `PATCH /products/{id}` | admins | `{"enabled": false}` hides its pages from everyone and keeps its data |

`POST` activates the product as the caller, then writes the app's row. If that write fails, the next `POST` finds the
workspace and writes only the row.

The web app's People pages (`/o/<organization>/…`) are built on these routes and on the plugin's (above):

| Page | Who | What |
|---|---|---|
| `people` | members | the staff directory: search, Team, Job role and Location filters, former staff on request; people managers see the last nightly check; those with `products.people_invite` select people and invite them, and withdraw the invitations of people removed since |
| `people/<id>` | members | a person; people managers change everything, planners Team, Job role and Skills, in a dialog; the working week; the account (linked, linking, unlinking, inviting, withdrawing); removing |
| `people/new` | people managers | add a person by hand, in a dialog over the list; `?me=1` is for the reader themself, whose account is linked at once |
| `people/import` | people managers | a CSV file, read in the browser as `parse_csv` reads it, its columns matched, a dry run, then the import; the values Team, Job role and Skills lack can be added to the lists first |
| `people/lists` | people managers | the options of Team, Job role and Skills |
| `locations` | members; changes with `products.location_write` | the locations, added, edited, reordered and deleted |

The import sends a file it rebuilds from the one chosen: only the columns matched, headed by what they're imported as
(`name`, `field.email`, …), so a column left out never leaves the browser. Both readers are held to the same cases
(`python/open-scheduler/tests/data_out/csv_cases.json`).

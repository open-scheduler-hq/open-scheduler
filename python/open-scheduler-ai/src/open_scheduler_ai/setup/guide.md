# The template format

A template is one JSON object of at most 1,048,576 bytes as compact JSON, with these keys:

- `format`: always `1`.
- `name`: the template's name, localized text, required. `description`: localized text.
- `parameters`: at most 50 values the person fills in when applying it. Each is a `FieldDef` (below) with an optional `default`. Anywhere a value goes, `{"$param": "<key>"}` stands for it.
- `workspace`: required; the workspace it makes.
- the sections, each a list of at most 1,000 items (500 for `bookings`): `calendars`, `resource_types`, `resources`, `tree`, `booking_types`, `quotas`, `blocked_periods`, `assignments`, `bookings`.

## Conventions

- `ref`: any item of a section may have one, a name of `[A-Za-z0-9_.-]`, 1 to 100 characters, unique in the template. Other items name it with `$ref`, `{"$ref": "<ref>"}`, wherever the format takes an item.
- Localized text: at the keys `capacity_unit`, `category`, `description`, `label`, `name`, `private_label`, a string, or an object of strings by locale, such as `{"en": "Room", "de": "Raum"}`. A `capacity_unit` is counted ("3 of 10 seats free", "1 seat"), so one of its languages may also be `{"one": "seat", "other": "seats"}`.
- `$param`, `{"$param": "<key>"}`: the parameter's value, or its default. With neither, the key it stands at is left out, so give a required value a default or make its key optional.
- `$relative`, `{"$relative": {…}}`: a time relative to the day the template is applied, in `blocked_periods` and `bookings` only. Its keys: `anchor` (`day`, `month`, `week`, `year`; default `day`, the day itself; `week` is the locale's first day of the week), `years` (±10), `months` (±120), `days` (±3,660), and `time` (`HH:MM`, `24:00` for the next midnight, default `00:00`), in the workspace's time zone.
- Never write `id` or `external_id`: they would match records the organization already has.
- Times of day are `HH:MM`; durations are ISO 8601 (`PT30M`, `PT1H`, `P2D`).

## Roles and permissions

An assignment's `preset` is one of these roles, with these permissions:

- `viewer`: `workspace.view`.
- `member`: `workspace.view`, `booking.book_own`.
- `planner`: `workspace.view`, `booking.book_own`, `booking.book_any`.
- `approver`: `workspace.view`, `booking.book_own`, `booking.approve`, `booking.handover`.
- `admin`: `workspace.view`, `workspace.admin`, `booking.book_own`, `booking.book_any`, `booking.approve`, `booking.self_approve`, `booking.override_rules`, `booking.handover`.
- `owner`: `tenant.admin`, `workspace.view`, `workspace.admin`, `booking.book_own`, `booking.book_any`, `booking.approve`, `booking.self_approve`, `booking.view_private`, `booking.override_rules`, `booking.handover`.

An approval stage's `{"permission": name}` takes one of: `tenant.admin`, `workspace.view`, `workspace.admin`, `booking.book_own`, `booking.book_any`, `booking.approve`, `booking.self_approve`, `booking.view_private`, `booking.override_rules`, `booking.handover`. `{"field": key}` takes a `principals` field of the booked resources' type.

## Field types

- `text`: a string.
- `number`: a number.
- `boolean`: true or false.
- `date`: a date, `YYYY-MM-DD`.
- `select`: one of its `options`' values (with `multiple`: a list of them).
- `principals`: users and groups by the host's ids; resource types only; leave the values out.
- `image`: a picture the person uploads later; resource types only; leave the values out.
- `resource`: another resource, as `{"$ref": …}`; resource types only; `resource_types` (refs) limits which types.

## Sections

### `workspace`

One object: the workspace the template makes.

- `name`: string; required; at least 1 character; at most 200 characters.
- `time_zone`: string; at least 1 character; at most 64 characters; default `"UTC"`.
- `description`: string or null; at most 10000 characters.
- `views`: `WorkspaceViews`. The defaults the workspace's elements start with; a PATCH replaces the whole object.
- `metadata`: JSON object.

### `calendars` (a list of items)

Working time: each calendar's `weeks` repeat; a resource or resource type names one by `calendar`.

A shared record: applying makes a new one for each item.

- `name`: string; required; at least 1 character; at most 200 characters.
- `parent`: `{"$ref": …}` or null.
- `time_zone`: string or null; at least 1 character; at most 64 characters.
- `weeks`: list of `WeekPatternIn`; at most 50 items.
- `holidays`: list of `HolidayRegionIn`; at most 10 items.
- `exceptions`: list of `CalendarExceptionIn`; at most 2000 items.
- `description`: string or null; at most 10000 characters.
- `metadata`: JSON object.

### `resource_types` (a list of items)

What kinds of resources there are, with their own fields (`field_defs`).

A shared record: applying makes a new one for each item.

- `name`: string; required; at least 1 character; at most 200 characters.
- `capacity_unit`: string or object of string or `UnitText`; at least 1 character; at most 20 characters; default `{"en": {"one": "unit", "other": "units"}, "de": {"one": null, "other": "Stück"}}`. What the capacity counts, as people read it: one text for everyone (`seats`), or a text by language, with a label for exactly one where the language has one: `{"en": {"one": "seat", "other": "seats"}, "de": "Plätze"}`.
- `default_capacity`: number; > 0; ≤ 99999999.9999; default `1`.
- `field_defs`: list of `FieldDef`.
- `calendar`: `{"$ref": …}` or null.
- `people`: boolean; default `false`. Its resources are people: one that isn't linked to a user (`user_id` null) is someone else, so a booking on it is never a user's own, whoever it's for; and their `active_until`, a person's last day, shows only to users who may see their private fields. False: things, such as rooms and devices, which a booking for oneself may name. Turning it off takes `tenant.admin`, since it shows those dates.
- `description`: string or null; at most 10000 characters.
- `metadata`: JSON object.

### `resources` (a list of items)

The rows of the timeline. `type` names a resource type; `fields` holds values by the type's field keys.

A shared record: applying makes a new one for each item.

- `type`: `{"$ref": …}`; required.
- `name`: string; required; at least 1 character; at most 200 characters.
- `capacity`: number or null; > 0; ≤ 99999999.9999.
- `fields`: JSON object.
- `calendar`: `{"$ref": …}` or null.
- `user_id`: string or null; at least 1 character; at most 255 characters.
- `active_until`: a date, `YYYY-MM-DD` or null. The last day it's in use, in the workspace's zone: a timeline of a window that starts after it leaves the resource out unless it has a booking there; listing and booking it are unchanged. None: always. A person's (a resource of a type that holds `people`) shows only to users who may see their private fields: null to others, whose timelines leave the person out only once it has passed, whatever the window; sent back as null by them it changes nothing, and a date or a move to a type that doesn't hold people is 422 `field.private`.
- `description`: string or null; at most 10000 characters.
- `metadata`: JSON object.

### `tree` (a list of items)

How the workspace arranges its resources. Each node is a group, `{"label": text, "children": [nodes]}`, or a resource, `{"resource": {"$ref": …}}`; a node may have a `ref` (a blocked period names nodes). Each resource appears at most once.

- `resource`: `{"$ref": …}` or null.
- `label`: string or null; at least 1 character; at most 200 characters.
- `position`: integer or null; ≥ 0.
- `children`: list of nodes, for a group.

### `booking_types` (a list of items)

What can be booked, its color, its rules and its approval.

- `name`: string; required; at least 1 character; at most 200 characters.
- `color`: string; matching `^#[0-9a-fA-F]{6}$`; default `"#3b82f6"`.
- `field_defs`: list of `FieldDef`.
- `blocks`: `Blocks`; default `"shared"`.
- `default_amount`: number or null; > 0; ≤ 99999999.9999.
- `on_conflict`: `OnConflict`; default `"reject"`.
- `granularity`: one of `any`, `minute`, `half_day`, `day`; default `"any"`.
- `minute_step`: integer; ≥ 1; ≤ 1440; default `1`.
- `rules`: list of `DurationRuleIn` or `NoticeRuleIn` or `WorkingTimeRuleIn` or `OverlapRuleIn` or `ConcurrentRuleIn` or `AllowedUsersRuleIn` or `PluginRuleIn`; at most 20 items.
- `approval`: one of `none`, `required`; default `"none"`.
- `approval_stages`: list of `ApprovalStageIn`; at most 5 items. The approval stages, in order, at most five; used while `approval` is `required`. None: one implicit stage, `approval`, approved by the holders of `booking.approve`.
- `privacy`: one of `public`, `private`; default `"public"`.
- `private_label`: string; at most 200 characters; default `""`.
- `handover`: one of `none`, `staff`, `self`; default `"none"`. Who checks its bookings out and returns them: `none`, `staff` (holders of `booking.handover`) or `self` (also the person a booking is for, when none of its resources is someone else).
- `tentative`: boolean; default `false`. Whether its bookings may be saved as tentative.
- `category`: string or null; at most 100 characters. A group the filter panel puts the type under, such as a client: trimmed, at most 100 characters; blank or null: none.
- `archived`: boolean; default `false`. Closed to new bookings, series and moves to it; what's stored stays. Hidden from the booking form and, by default, the filter.
- `kind`: string; at most 40 characters; matching `^(?:[a-z][a-z0-9_-]*)?$`; default `""`. What a host or plugin tells its booking types apart by, such as `course`: lowercase letters, digits, `_` and `-`; empty for none. Roles may hold `booking_type.manage:<kind>`.
- `prototype`: boolean; default `false`. The kind's prototype: takes no bookings and isn't offered in booking forms; managers of the kind create types by copying it. At most one per kind and workspace.
- `resource_types`: list of `{"$ref": …}`; at most 100 items. The resource types its bookings may book; empty: any. A booking that adds a resource of another type is refused (`booking.resource_type`); resources a booking already has keep passing.
- `description`: string or null; at most 10000 characters.
- `metadata`: JSON object.

### `quotas` (a list of items)

Allowances, such as 25 vacation days a year; `allowances` set a resource's own amount. Never `per: group`: its `group_ids` are the organization's own, which an admin picks later.

- `name`: string; required; at least 1 character; at most 200 characters.
- `booking_types`: list of `{"$ref": …}`; required; at least 1 item; at most 50 items.
- `unit`: one of `days`, `hours`, `working_hours`, `bookings`; required.
- `per`: one of `resource`, `user`, `group`, `workspace`; required.
- `group_ids`: list of string; at most 50 items. The groups a quota `per: group` covers, by the host's ids: 1 to 50, and none for any other quota. A booking counts whole in the balance of every one of them that the person it's for is in, and is refused as soon as one is full; a person in none of them isn't limited. Empty for a quota whose groups were all deleted: it limits nobody.
- `period`: one of `year`, `quarter`, `month`, `week`, `day`, `none`; required.
- `year_start_month`: integer; ≥ 1; ≤ 12; default `1`.
- `allowance`: number or null; ≥ 0; ≤ 99999999.9999.
- `on_exceed`: one of `reject`, `warn`; default `"reject"`.
- `carry_over`: `CarryOverIn` or null.
- `pro_rate`: `ProRateIn` or null.
- `weight`: one of `time`, `share`; default `"time"`.
- `balances`: one of `everyone`, `own`; default `"everyone"`.
- `prototype`: boolean; default `false`. The prototype of its booking type's kind: counts exactly one prototype booking type, counts no bookings and shows no balances; managers of the kind copy it.
- `description`: string or null; at most 10000 characters.
- `metadata`: JSON object.
- `allowances`: list of `QuotaAllowance` (below): a resource's own allowance; its `subject` is a `{"$ref": …}` to the resource.

### `blocked_periods` (a list of items)

Times nothing (or none of `booking_types`) may be booked, on the whole tree or on `nodes`.

- `name`: string; required; at least 1 character; at most 200 characters.
- `start`: an ISO 8601 time; required.
- `end`: an ISO 8601 time; required.
- `booking_types`: list of `{"$ref": …}`; at most 100 items.
- `nodes`: list of `{"$ref": …}`; at most 1000 items.
- `on_violation`: one of `reject`, `warn`; default `"reject"`.
- `description`: string or null; at most 10000 characters.
- `metadata`: JSON object.

### `assignments` (a list of items)

Who may do what in the new workspace: a preset role for a principal.

- `preset`: one of `viewer`, `member`, `planner`, `approver`, `admin`, `owner`; required.
- `principal`: `Principal`; required.

### `bookings` (a list of items)

Sample bookings, only when asked for. `resources`: each a `{"$ref": …}`, or `{"resource": {"$ref": …}, "amount": n}` to use part of its capacity. Times as `$relative`.

- `type`: `{"$ref": …}`; required.
- `start`: an ISO 8601 time; required.
- `end`: an ISO 8601 time; required.
- `resources`: list of `AllocationIn`; required; at most 100 items.
- `fields`: JSON object.
- `description`: string or null; at most 10000 characters.
- `metadata`: JSON object.
- `status`: one of `requested`, `confirmed` or null.
- `booked_for`: string or null; at least 1 character; at most 255 characters.
- `override_rules`: boolean; default `false`.
- `tentative`: boolean; default `false`. Not yet firm: counts like any active booking, drawn hatched; only on a type with `tentative`. Changing it alone needs no approval.

## Shared definitions

### `AllocationIn`

`amount` left out: the booking type's default. `null`: the resource's full capacity.

- `resource`: `{"$ref": …}`; required.
- `amount`: number or null; > 0; ≤ 99999999.9999.

### `AllowedUsersRuleIn`

The booking's user (whom it's for, else its creator) must be named, as a user or through one of their groups, in the `principals` field `field` of each of the booking's resources that has the field. `if_empty`: what an empty field means. Checked on a create and when the resources, the type or the user change.

- `kind`: `allowed_users`; required.
- `field`: string; required; at least 1 character; at most 100 characters.
- `if_empty`: one of `anyone`, `no_one`; default `"anyone"`.
- `on_violation`: one of `reject`, `warn`; default `"reject"`.
- `resources`: list of `{"$ref": …}`; at most 100 items. Only for these resources, replacing the type's rule of this kind for them; empty: every resource the type's limited rules of this kind don't cover. Two limited rules of a kind (a plugin's: of a name) may not share a resource.

### `ApprovalStageIn`

One approval stage: `key` names it in bookings' `approval_stage` and the history; `label` is what UIs show ("Waiting for: <label>"); `approvers`, who approves it.

- `key`: string; required; matching `^[a-z][a-z0-9_]{0,63}$`.
- `label`: string; required; at least 1 character; at most 100 characters.
- `approvers`: `PermissionApprovers` or `FieldApprovers`; required.

### `Blocks`

Where a booking type's bookings count.

one of `everywhere`, `shared`, `workspace`.

### `CalendarExceptionIn`

Dated working hours, `start_date` to `end_date` (both included); `hours: []` means closed.

- `start_date`: a date, `YYYY-MM-DD`; required.
- `end_date`: a date, `YYYY-MM-DD`; required.
- `hours`: list of `HoursIn`; at most 10 items.
- `name`: string; at most 200 characters; default `""`.
- `day_value`: number; ≥ 0; ≤ 1; default `1`.

### `CarryOverIn`

What's left at a period's end, carried into the next as a grant: at most `max` (null: all of it), valid for `expires_after` (an ISO 8601 period of years, months, weeks or days, at least a day; null: without end). Needs a `period` other than `none`.

- `max`: number or null; ≥ 0; ≤ 99999999.9999.
- `expires_after`: string or null; at least 2 characters; at most 32 characters.

### `ConcurrentRuleIn`

At most `max` resources of a scope busy at once with bookings of the counted types: `workspace`, `group` (the resource's group in the tree: its parent's subtree; at the top level, the top-level resources), or a field (`{"field": key}`). `booking_types`: the types counted (empty: this type); checked on this type's bookings, for the time a change adds. A rejecting one serializes the workspace's booking writes.

- `kind`: `concurrent`; required.
- `max`: integer; required; ≥ 0; ≤ 1000.
- `scope`: one of `workspace`, `group` or `FieldScope`; default `"group"`.
- `booking_types`: list of `{"$ref": …}`; at most 100 items.
- `on_violation`: one of `reject`, `warn`; default `"reject"`.
- `resources`: list of `{"$ref": …}`; at most 100 items. Only for these resources, replacing the type's rule of this kind for them; empty: every resource the type's limited rules of this kind don't cover. Two limited rules of a kind (a plugin's: of a name) may not share a resource.

### `DurationRuleIn`

A booking lasts at least `min` and at most `max` (at least one of them), added in the workspace's zone.

- `kind`: `duration`; required.
- `min`: string or null; at most 64 characters.
- `max`: string or null; at most 64 characters.
- `on_violation`: one of `reject`, `warn`; default `"reject"`.
- `resources`: list of `{"$ref": …}`; at most 100 items. Only for these resources, replacing the type's rule of this kind for them; empty: every resource the type's limited rules of this kind don't cover. Two limited rules of a kind (a plugin's: of a name) may not share a resource.

### `FieldApprovers`

A stage approved by the users and groups the `principals` field `field` names on any of the booking's resources. When none of them is left but people involved in the booking, it falls back to the holders of `booking.approve`.

- `field`: string; required; at least 1 character; at most 100 characters.

### `FieldDef`

- `key`: string; required; matching `^[a-z][a-z0-9_]{0,63}$`.
- `label`: string; required; at least 1 character; at most 200 characters.
- `description`: string or null; at most 2000 characters.
- `type`: string; required; at most 100 characters; matching `^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)?$`. A core type (`text`, `number`, `boolean`, `date`, `select`; `principals`, `image` and `resource` on resource types only, §6.1) or an active plugin's (`<plugin>.<type>`, listed by `GET /v1/plugins`).
- `required`: boolean; default `false`.
- `options`: list of `FieldOption` or null.
- `multiple`: boolean; default `false`. A `select` whose value is a list of its options' values, without duplicates.
- `private`: boolean; default `false`.
- `unique`: boolean; default `false`. No two resources of the type hold the same value; text compares ignoring case, and empty values don't count. On resource types, for `text`, `date`, a single `select` and `resource`.
- `resource_types`: list of `{"$ref": …}` or null; at most 100 items. A `resource` field's allowed resource types; null or empty: any.
- `settings`: JSON object or null. The type's own settings, for a plugin's type that takes some: a JSON object of at most 4 KiB.

### `FieldOption`

- `value`: string; required; at least 1 character; at most 200 characters.
- `label`: string; required; at least 1 character; at most 200 characters.

### `FieldScope`

A `concurrent` rule's scope by a field: the resources sharing the candidate resource's value of this `select` (single or multiple) or `text` field.

- `field`: string; required; at least 1 character; at most 100 characters.

### `HolidayRegionIn`

Public holidays of a country (ISO 3166-1 alpha-2) or one of its subdivisions, from the `holidays` library.

- `country`: string; required; at least 1 character; at most 8 characters.
- `subdivision`: string or null; at least 1 character; at most 16 characters.
- `categories`: list of string; at least 1 item; at most 10 items.
- `observed`: boolean; default `true`.

### `HoursIn`

An interval of local time in a day, `HH:MM`: `start` before `end`, `end` at most `24:00`.

- `start`: string; required; matching `^([01][0-9]|2[0-3]):[0-5][0-9]$`.
- `end`: string; required; matching `^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$`.

### `NoticeRuleIn`

A booking starts at least `min` and at most `max` (at least one of them) after the time it's made.

- `kind`: `notice`; required.
- `min`: string or null; at most 64 characters.
- `max`: string or null; at most 64 characters.
- `on_violation`: one of `reject`, `warn`; default `"reject"`.
- `resources`: list of `{"$ref": …}`; at most 100 items. Only for these resources, replacing the type's rule of this kind for them; empty: every resource the type's limited rules of this kind don't cover. Two limited rules of a kind (a plugin's: of a name) may not share a resource.

### `OnConflict`

What happens when a booking would push a resource over its capacity.

one of `reject`, `warn`.

### `OverlapRuleIn`

None of the booking's resources has another booking of these types (empty: this type) at the same time.

- `kind`: `overlap`; required.
- `booking_types`: list of `{"$ref": …}`; at most 100 items.
- `on_violation`: one of `reject`, `warn`; default `"reject"`.
- `resources`: list of `{"$ref": …}`; at most 100 items. Only for these resources, replacing the type's rule of this kind for them; empty: every resource the type's limited rules of this kind don't cover. Two limited rules of a kind (a plugin's: of a name) may not share a resource.

### `PermissionApprovers`

A stage approved by the holders of `permission` in the workspace: core's `booking.approve`, or any permission of the role model, an active plugin's included.

- `permission`: string; required; at least 1 character; at most 100 characters.

### `PluginRuleIn`

A rule of an active plugin's kind. `name`: the kind's, `<plugin>.<kind>`, as `GET /v1/plugins` lists them; `params`: its settings, checked against the kind's model (`rules.<i>.params.<param>`) and stored as the model gives them. Without the plugin, a type keeps its plugin rules: they read as stored, sending one back unchanged keeps it, and its bookings get `rule.unavailable`, which `override_rules` can override.

- `kind`: `plugin`; required.
- `name`: string; required; at most 64 characters; matching `^[a-z][a-z0-9]{1,31}\.[a-z][a-z0-9_]*$`.
- `on_violation`: one of `reject`, `warn`; default `"reject"`.
- `params`: JSON object. A JSON object of at most 4 KiB.
- `resources`: list of `{"$ref": …}`; at most 100 items. Only for these resources, replacing the type's rule of this kind for them; empty: every resource the type's limited rules of this kind don't cover. Two limited rules of a kind (a plugin's: of a name) may not share a resource.

### `Principal`

Whom a role is given to: a user or a group, by the id the host gives them, or everyone signed in to the tenant (no id).

- `kind`: one of `user`, `group`, `everyone`; required.
- `id`: string or null; at least 1 character; at most 255 characters.

### `ProRateIn`

How a `per: resource` quota pro-rates its allowance: by the resource's date fields `start_field` and `end_field` (the first and last day employed; at least one), the employed share counted `by` whole months, months of 15 days or more, or days, times the part-time share (the days a week the resource's calendar works over `part_time_days`; null: none), rounded by `round`.

- `start_field`: string or null; matching `^[a-z][a-z0-9_]{0,63}$`.
- `end_field`: string or null; matching `^[a-z][a-z0-9_]{0,63}$`.
- `by`: one of `full_months`, `months_15`, `days`; default `"full_months"`.
- `part_time_days`: integer or null; ≥ 1; ≤ 7.
- `round`: one of `none`, `up_half_day`, `half_up_half_day`, `half_or_more_up`, `up_day`; default `"half_or_more_up"`.

### `QuotaAllowance`

A subject's own allowance per period, from the period that contains `valid_from` on, until a later row. `pro_rate` false: taken as it is, even when the quota pro-rates.

- `subject`: string; at most 255 characters; default `""`.
- `amount`: number; required; ≥ 0; ≤ 99999999.9999.
- `valid_from`: a date, `YYYY-MM-DD`; required.
- `pro_rate`: boolean; default `true`.

### `UnitText`

A capacity unit in one language: `other`, its label ("units"), and optionally `one`, the label for exactly one ("unit").

- `other`: string; required; at least 1 character; at most 20 characters.
- `one`: string or null; at least 1 character; at most 20 characters.

### `WeekPatternIn`

Weekly working hours in force from `from` (null: before every other pattern). A day left out doesn't work.

- `from`: a date, `YYYY-MM-DD` or null.
- `days`: object keyed by `mon`, `tue`, `wed`, `thu`, `fri`, `sat`, `sun` of list of `HoursIn`.

### `WorkingTimeRuleIn`

`entire`: the whole booking lies in each resource's working time; `endpoints`: its start and its end do; `some`: each resource has some working time in it (leave may span a weekend, but not be one).

- `kind`: `working_time`; required.
- `scope`: one of `entire`, `endpoints`, `some`; default `"entire"`.
- `on_violation`: one of `reject`, `warn`; default `"reject"`.
- `resources`: list of `{"$ref": …}`; at most 100 items. Only for these resources, replacing the type's rule of this kind for them; empty: every resource the type's limited rules of this kind don't cover. Two limited rules of a kind (a plugin's: of a name) may not share a resource.

### `WorkspaceViews`

The defaults a workspace's elements start with; an element's own attributes override them. Every key is optional (null: the element's own default); at most 4 KiB as JSON. Reads give every key.

- `default`: one of `timeline`, `calendar`, `list` or null. The view a host starts with. The library's elements don't switch to another.
- `range`: one of `day`, `week`, `month`, `year` or null. The timeline's and the calendar's starting range.
- `group_by`: string or null; at most 200 characters. The timeline's grouping: `tree`, `none` or a field's key.
- `utilization`: one of `off`, `percent`, `left` or null. The timeline's utilization strip: off, the share of capacity booked, or for quantities the fewest units left in each cell ("3 of 5").
- `host`: JSON object or null. The host's own view settings, a JSON object the library keeps as it is.

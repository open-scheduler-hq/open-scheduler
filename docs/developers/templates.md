# Templates

This page is for developers. The app's three products, [Leave](../products/leave.md),
[Equipment & rooms](../products/equipment.md) and [Resource planning](../products/planning.md), are made from these
templates; their guides are for the admins who use them, and [Writing a product plugin](products.md) shows how a
plugin turns a template into a product.

Open Scheduler ships three ready-made workspaces in the `open-scheduler-products` package: vacation and absence,
equipment booking, and project staffing. Each is a template (a workspace's setup as a JSON document, see
[the guide's §15](../getting-started.md#15-templates)) with sample people, things and bookings, so a new installation has
something to look at and to change. In the app, an admin applies one under Advanced → Workspaces → "New workspace".
Nothing in the engine knows a vacation, a microscope or a project: the templates only switch on general features, and
a template of your own can do the same.

## Where a template's workspace is

A template applied with no parameters, such as `POST /v1/templates/apply {"template": "products.leave"}`, makes a
workspace in **Berlin** (`Europe/Berlin`) with **Germany's** public holidays: those are the parameters' defaults. The
setup screen and the "New workspace" screen fill in your browser's time zone instead, and, for the templates that take
a country, the country of your language's region when the holiday library knows it (`en-GB` gives `GB`; a bare `en`
gives `US`, `de` gives `DE`). On "New workspace" you see those values and can change them before you apply. When the
server doesn't know your browser's zone (an older time zone database), the setup screen applies the template with its
own zone instead.

`GET /v1/templates` gives each template's `defaults` beside its `parameters`, so a screen of your own can prefill them
the same way. A parameter sent as `null` is left out, and its default doesn't come back.

## The three templates

All three give everyone in the organization the Member role in the new workspace, and come with sample bookings dated
from the day you apply them: in the current month, week or year, as each sample needs. Equipment's and staffing's land
inside opening and working hours, whatever your week's first day is; vacation's are placed by the month, so one may
span a weekend. In a country with long runs of holidays, a sample vacation that would fall only on free days is left
out, and the answer's `warnings` say so.

### Vacation and absence (`products.leave`)

Leave requests approved by the person's manager, then HR; an allowance a year with carry-over and pro-rating; sick
leave that colleagues see only as "Away"; a warning when too many of a team are away.

- **People:** eight sample people (`products.person.anna` … `products.person.hannah`) of the type Person, with the
  fields Manager, Joined, Left, Department, Role and Skills, in two teams, Engineering and Sales. Their calendar is a
  Monday-to-Friday week of eight hours with the country's public holidays.
- **Booking types:** Vacation (half days, two approval stages: the person's manager, then anyone with Approve; a
  warning when more of a team than `max_away` are away; refused when the person has no working time in it, such as a
  Saturday, a weekend or a holiday alone, while Friday to Monday is fine), Sick leave (private: colleagues see "Away";
  no approval), Unpaid leave (approval, not counted), Training (approval). Vacation, Unpaid leave and Training refuse
  to overlap one another; sick leave may fall into approved leave. All four take the person away everywhere, so a
  staffed person's leave shows in the staffing workspace too, as a warning, never a refusal.
- **Quota:** Vacation days, per person and calendar year, refusing what goes over; each person sees only their own
  balance. Days not taken carry over, at most `carry_over_max`, and expire `carry_over_expires_after` into the new
  year. The allowance is pro-rated by the Joined and Left fields.
- **Blocked period:** the turn of the year, which warns. It's made once, only for the coming turn of the year: add the
  next one when it has passed, or remove it.
- **Views:** the timeline by month, and "Today", the list of who is away today, where a phone opens.

| Parameter | Default | What it sets |
|---|---|---|
| `time_zone` | `Europe/Berlin` | the workspace's and the calendar's zone |
| `country` | `DE` | the public holidays' country, a two-letter code |
| `region` | none | the holidays' region, such as `BY`; none: the nationwide holidays |
| `days` | `30` | vacation days a year |
| `carry_over_max` | `5` | days carried over at most; empty: no cap |
| `carry_over_expires_after` | `P3M` | when carried-over days expire; `P3M` is the end of March (§ 7 BUrlG); empty: never |
| `max_away` | `2` | the most of a team away at once before it warns |

### Equipment booking (`products.equipment`)

Instruments booked by qualified people, approved by the person responsible, checked out and returned; laptops and
projectors lent by the piece; at most 20 hours a week per person.

- **Things:** four instruments (a confocal microscope, a mass spectrometer, a flow cytometer and a 3D printer) of the
  type Instrument, with the fields Picture, Serial number, Location, Qualified users and Responsible; five laptops and
  three projectors, each one resource with a quantity. The tree is Main site → Lab and Front desk. Their calendar is
  the opening hours.
- **Booking types:** Booking (whole half hours, one hour to two days, booked one day to 60 days ahead, starting and
  ending within opening hours, only by the instrument's qualified users when it has any, approved by its responsible,
  checked out and returned by staff), Maintenance (takes the instrument away everywhere), Loan (one piece by default,
  checked out and returned by the borrower).
- **Quota:** Instrument hours a week, per person, refusing more than 20.
- **Views:** the timeline by week, with the pieces left of each quantity.

The instruments' Picture field needs a file store. The app has one (local disk, or an S3-compatible store, see
[self-hosting](../self-hosting.md#pictures-and-qr-codes)); a host that mounts the library without `files=` gets 501
`files.unsupported` for this template.

| Parameter | Default | What it sets |
|---|---|---|
| `time_zone` | `Europe/Berlin` | the workspace's and the opening hours' zone |
| `opening` | `08:00` | opening time, Monday to Friday |
| `closing` | `18:00` | closing time, Monday to Friday |

### Project staffing (`products.planning`)

People allocated to projects in hours a day, tentative or definite; clients as categories; each project's budget in
hours; utilization by person, with leave from the vacation workspace.

- **People:** the same eight sample people as the vacation template (applied after it, it uses them as they are), and
  two open roles, a developer and a designer, under "Open roles".
- **Booking types:** three projects, Website relaunch and Mobile app (client Acme Corp) and Data migration (client
  Globex): whole days, `default_allocation` hours a day each, tentative allowed, over-allocation warns. Leave (half
  days) takes the person away everywhere.
- **Budgets:** 400 hours each for the website relaunch and the data migration, 300 for the mobile app, counted by each booking's share of the person's working hours; going over
  warns.
- **Views:** the timeline by month, grouped by the tree, with each person's utilization in percent.

| Parameter | Default | What it sets |
|---|---|---|
| `time_zone` | `Europe/Berlin` | the workspace's and the calendar's zone |
| `country` | `DE` | the public holidays' country |
| `region` | none | the holidays' region |
| `hours_per_day` | `8` | a sample person's capacity; people the vacation template made first keep theirs |
| `default_allocation` | `4` | the hours a day a new allocation takes |

## What to fill in after

The templates can't know your people, so some things are empty at first:

- **Vacation:** each person's **Manager** (the first approval stage; while it's empty, anyone with Approve decides),
  their **Joined** and **Left** dates for pro-rating, and the **Approver** role for HR. Link each sample person to an
  account (their row's User), or make your own people and remove the samples.
- **Equipment:** each instrument's **Qualified users** (empty: anyone may book it) and **Responsible** (who approves
  its bookings), its Picture, and the **Approver** role for the staff who check things out and take them back.
- **Staffing:** the **Planner** role for whoever allocates people, your projects as booking types (copy one, change
  its name, client and color), and each one's budget with "Budget" in its row.

The roles are on the workspace's **Roles** page; the fields in each resource's form in the organization's admin.

## Removing the samples

The sample bookings are booked for the person who applied the template, so they are that person's. A sample on a
person already linked to someone else's account is left out, with the warning `template.sample_for_other`: it would be
that member's booking, use their allowance and tell them so. To delete the samples, open the workspace's
list, or `GET /v1/bookings?workspace_id=<id>&mine=true&from=…&to=…` (a window of at most 400 days), and delete
them; cancelled bookings still hold the sample people, so only deleting them lets you delete the people. Or delete the
workspace and apply the template again without "Add the template’s sample bookings" (`"samples": false`): the people,
things and calendars are the organization's, so the new workspace uses them again.

The sample people and things are ordinary resources (`products.person.*`, `products.equipment.*`): remove the ones you
don't need in the organization's admin, or keep them and link them to accounts.

## Changing a template's workspace

A workspace made from a template is an ordinary workspace: change its types, rules, quotas and tree on its admin
pages. Applying a template again makes a new workspace; it never changes one that exists. The one thing it adds to
shared records is select options: a resource type it finds by external id gains the options of its select fields
that the type lacks, so a second template's people can hold their values; its other fields stay as they are. To keep your changes as a
template, export the workspace (`GET /v1/workspaces/{id}/template`) and apply the export, or ship it in a pack.

## Write your own pack

A pack is a plugin whose `templates()` hook returns `Template("<plugin>.<template>", path)`; the `open-scheduler-products`
package is one, and its JSON files are a good start. The guide's [§15](../getting-started.md#15-templates) has the format,
and [Anchored dates and parameter defaults](../getting-started.md#anchored-dates-and-parameter-defaults) the parts these
templates use: `{"$relative": {"anchor": "week", "days": 3}}` for a sample on the current week's fourth day, and
`"default"` on a parameter. Give the people, calendars and types you want shared an `external_id`, so a second template
finds them instead of making copies; a type found that way gains the select options it lacks. Install only packs you trust: a plugin runs inside the server.

A document names resource types and resources by ref in three more places: a booking type's `resource_types` (the
types it books), a rule's `resources` (the resources it's limited to), and a `resource` field definition's
`resource_types`. A resource's value for a `resource` field is `{"$ref": "<another resource>"}`. It may name a
resource later in `resources`, or the resource itself, but a required field must name one that comes earlier: an
item is made before what it names otherwise, and it can't be made without its required value. Exporting writes them
as refs when the export holds what they name, and lists a resource before those that name it. A booking type's
`resource_types` keeps the listed types the export holds; an export without resources drops the rules limited to
some of them. A quota per group is left out: the groups it names are your organization's own.

The two screens fill in only the parameters named exactly `time_zone` and `country` from the browser; name yours so if
they should follow it. Any other parameter keeps its default.

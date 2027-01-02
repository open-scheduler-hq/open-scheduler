# open-scheduler-products

The products of [Open Scheduler](https://github.com/open-scheduler-hq/open-scheduler), in English and German, as the
built-in plugin `products`. A product is a complete system an organization adds in one step: a workspace made from a
template, its roles, its setup questions, its pages and its emails.

- **Leave**: requests approved by the manager, then HR, with stand-ins; allowances per location with carry-over and
  pro-rating; half days; public holidays by country and region; a warning when too many of a team are away.
- **Equipment & rooms**: finding and booking items and meeting rooms; approval by the person responsible; items only
  qualified people may book; loans by the piece, checked out and returned at the desk, with overdue notices.
- **Resource planning**: people and open roles by team, allocations in hours a day to projects with clients and hour
  budgets, and utilization by person, team and job role.
- **Gantt plans**: plans of tasks and groups with links, milestones, deadlines and the critical path; the server
  calculates the dates. Own fields and statuses, saved views, templates, copy and paste, undo, live for everyone.
- **People**: the organization's people and locations, which Leave and Resource planning share: a staff directory,
  CSV import, and invitations.

Each of the first three has a template, `products.leave`, `products.equipment` or `products.planning`, with sample
people, things and bookings; `GET /v1/templates` lists them. The Open Scheduler app includes this package; a
host of the library or the engine installs it with `pip install open-scheduler-products`.

The guides: [Leave](https://github.com/open-scheduler-hq/open-scheduler/blob/main/docs/products/leave.md),
[Equipment & rooms](https://github.com/open-scheduler-hq/open-scheduler/blob/main/docs/products/equipment.md),
[Resource planning](https://github.com/open-scheduler-hq/open-scheduler/blob/main/docs/products/planning.md) and
[Gantt plans](https://github.com/open-scheduler-hq/open-scheduler/blob/main/docs/products/gantt.md), for the admins who
set them up; for developers,
[the templates](https://github.com/open-scheduler-hq/open-scheduler/blob/main/docs/developers/templates.md) and
[writing a product plugin](https://github.com/open-scheduler-hq/open-scheduler/blob/main/docs/developers/products.md).

MIT licensed.

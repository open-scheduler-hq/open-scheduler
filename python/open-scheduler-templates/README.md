# open-scheduler-templates

The template packs of [Open Scheduler](https://github.com/open-scheduler-hq/open-scheduler): ready-made workspaces
in English and German, as a built-in plugin named `templates`.

- `templates.vacation`: vacation and absence planning, with two-stage approval, allowances with carry-over and
  pro-rating, and a "max N away" warning.
- `templates.equipment`: equipment booking, with qualified users, approval by the responsible person, check-out and
  return, and loans of consumables by quantity.
- `templates.staffing`: project staffing, with allocations in hours a day, tentative bookings, clients as categories
  and project budgets.

Install it beside `open-scheduler`, and `GET /v1/templates` lists them. The Open Scheduler app includes it. The
package isn't published yet: until then, install it from a checkout of the repository. See
[the templates guide](https://github.com/open-scheduler-hq/open-scheduler/blob/main/docs/templates.md).

MIT licensed.

# @open-scheduler/elements

Framework-free web components for [Open Scheduler](https://github.com/open-scheduler-hq/open-scheduler), built on
Bryntum Community (MIT):

| Element             | Shows                                                                                            |
| ------------------- | ------------------------------------------------------------------------------------------------ |
| `<os-timeline>`     | a workspace's resources as rows and its bookings as bars                                         |
| `<os-booking-form>` | one booking, new or existing, or a series                                                        |
| `<os-calendar>`     | bookings by day, week, month or year, or as an agenda (from `@open-scheduler/elements/calendar`) |
| `<os-list>`         | bookings as a list, or the requests to approve                                                   |
| `<os-balances>`     | quota balances, and bridge days                                                                  |

```sh
npm install @open-scheduler/elements \
  @bryntum/core-community @bryntum/grid-community @bryntum/scheduler-community
# for <os-calendar>:
npm install @bryntum/calendar-community
```

```ts
import '@open-scheduler/elements';
```

```html
<os-timeline api-base="/scheduler" workspace="WORKSPACE-ID" locale="de" view="week"></os-timeline>
```

Bryntum's Community packages (`@bryntum/core-community`, `@bryntum/grid-community` and `@bryntum/scheduler-community`,
8.0.2 or a later 8.0 patch, all at one version; `@bryntum/calendar-community` for `<os-calendar>`) are peer
dependencies, so a page has one copy of Bryntum.
`dist/standalone/os-elements.js` is a single file with Bryntum inside, for a page without a bundler.

The package bundles Bryntum's styles and Font Awesome Free's icon font (the standalone file all of Bryntum): their
licenses are in `THIRD_PARTY_NOTICES.md`.

See [Getting
started](https://github.com/open-scheduler-hq/open-scheduler/blob/main/docs/getting-started.md), sections 8 and 16.

MIT licensed.

# Bryntum Scheduler Community: what we know

Open Scheduler's UI is built on **Bryntum Scheduler Community**, the free MIT tier of Bryntum's components. This page
collects what we've checked about it, so nobody has to rediscover it. Add to the verification log at the bottom
whenever you confirm or disprove something.

Rules from [`CLAUDE.md`](../CLAUDE.md) §3: Community tier only; never the `-core` or `-enterprise` packages; never copy
paid-tier code; Bryntum is a peer dependency of our TypeScript packages.

## Packages and installing

| Package | Version checked | License | Notes |
|---|---|---|---|
| `@bryntum/scheduler-community` | 8.0.2 | MIT | What we use. Depends on the three below, each pinned to the same exact version. |
| `@bryntum/core-community` | 8.0.2 | MIT | Widgets, stores, `LocaleManager`, `Toast`, Font Awesome icons |
| `@bryntum/grid-community` | 8.0.2 | MIT | Grid features, including `Tree` and `TreeColumn` |
| `@bryntum/engine-community` | 8.0.2 | MIT | Scheduling engine used by the scheduler |
| `@bryntum/calendar-community` | 8.0.2 | MIT | For the calendar view in M5 |
| `@bryntum/*-core`, `@bryntum/*-enterprise` | | Commercial | **Never use.** |

- **Registry:** Bryntum 8 and newer is on the **public npm registry**. Older setups send the `@bryntum` scope to
  `npm.bryntum.com`, which answers 404 for 8.x packages. Our repository's `.npmrc` contains
  `@bryntum:registry=https://registry.npmjs.org/`. On the command line, the plain `--registry` flag doesn't override a
  scoped setting; use `--@bryntum:registry=https://registry.npmjs.org/`.
- **Each package exports only its own classes.** `Scheduler` comes from `@bryntum/scheduler-community`; `Store`,
  `LocaleManager`, `Toast` and the other widgets from `@bryntum/core-community`; `TreeColumn` from
  `@bryntum/grid-community`. Strict package managers (pnpm) only resolve declared dependencies, so declare every
  `@bryntum` package you import from, at the same version as the others.
- **One tier and one version per application.** Mixing tiers or versions installs two copies of the Bryntum core,
  which breaks themes, locales and shared state.
- Bryntum also publishes framework wrappers (`@bryntum/scheduler-react-community`, `-angular-community`,
  `-vue-community`). Consider them when building `@open-scheduler/react` in M5.

## CSS and themes

- The component renders nothing useful without its stylesheet: `scheduler.css` (the structural rules of Scheduler,
  Grid and Core) plus **exactly one** theme from the same package: `svalbard`, `stockholm`, `material3`, `fluent2`,
  `high-contrast` or `visby`, each also in `-light` and `-dark` variants. Two themes on one page fight over the same
  CSS variables.
- Font Awesome icons are optional, from `@bryntum/core-community/fontawesome/css/{fontawesome,solid}.css`.
- When combining several Bryntum products, use the `*.thin.css` files of each product instead, plus one theme.

## Community features

Included, and what we use them for:

| Feature / class | Used for |
|---|---|
| `EventDrag`, `EventResize`, `EventDragCreate` | moving, resizing and creating bookings |
| `EventEdit` | the built-in booking editor (M1) |
| `EventMenu`, `ScheduleMenu`, `ResourceMenu` | right-click menus (delete booking, …) |
| `EventTooltip`, `ScheduleTooltip`, `TimeAxisHeaderMenu` | tooltips and header menu |
| `Dependencies`, `ColumnLines` | not used yet |
| `EventStore`, `ResourceStore`, **`AssignmentStore`** | bookings, the resource tree, and bookings with several resources |
| Grid `Tree` feature, `TreeColumn`, `tree: true` on stores | the workspace tree |
| 45 locales, including `De` and `En` | our English and German UI |

Paid only, so **not available to us**: `NonWorkingTime`, `TimeRanges`, `ResourceTimeRanges`, `EventFilter`, Grid
`Group`, recurrence, time zones, undo, `Labels`, `Pan`, `StickyEvents`, `HeaderZoom`, `PdfExport`, `Print`,
`Summary`, and Bryntum's AI feature. We build our own versions where we need them (`CLAUDE.md` §3). A higher-tier
feature name is still known to Community, which reports it rather than failing on an unknown type, so check the
feature-availability guide before configuring one.

## APIs we rely on

**Edits the server must confirm (the snap-back).** The events `beforeEventDropFinalize`,
`beforeEventResizeFinalize` and `beforeDragCreateFinalize` receive a `context` with `async` and `finalize(valid)`.
Setting `context.async = true` makes Bryntum wait; `finalize(true)` keeps the change and `finalize(false)` reverts it:

```ts
scheduler.on('beforeEventDropFinalize', ({ context }) => {
  context.async = true;
  controller.update(/* … */).then((result) => context.finalize(result.ok));
});
```

**Busy blocks and other read-only bars:** per-event `draggable: false` and `resizable: false` fields, plus `cls` for
styling.

**Shadow DOM:** widgets accept `rootElement?: ShadowRoot | HTMLElement`; inside a web component, set it to the shadow
root so floating widgets (tooltips, menus, the editor) render inside it. Load the CSS inside the shadow root too.

**Locales:** the files are `locales/scheduler.locale.<Code>.js` in the package (`De`, `En`, …), applied through
`LocaleManager` from `@bryntum/core-community`. The locale is global to the page.

**Not used:** `CrudManager` and `ProjectModel`'s load/sync protocol. Our REST API is the only contract
(`CLAUDE.md` §4.7).

## Where to look things up

- API docs: <https://bryntum.com/docs/> (for example
  [`Scheduler`](https://bryntum.com/docs/api/Scheduler/view/Scheduler) and
  [`AssignmentStore`](https://bryntum.com/docs/api/Scheduler/data/AssignmentStore)).
- Which tier has which feature: [feature availability](https://bryntum.com/docs/guide/Scheduler/basics/feature-availability).
  A plain-text copy for tools: <https://bryntum.com/products/scheduler/docs-llm/guide/Scheduler/basics/feature-availability.md>.
- Examples: <https://bryntum.com/products/scheduler/examples/>; plain JavaScript npm quick start:
  <https://bryntum.com/docs/guide/Scheduler/quick-start/javascript-npm>.
- Bryntum offers an MCP server (<https://mcp.bryntum.com/>) and agent skills (<https://github.com/bryntum/skills>) for
  version-specific API answers. They're not set up in this project.
- Inside the installed package: `scheduler.d.ts` (about 4 MB of typings; grep it to confirm a config or event exists in
  Community), `AGENTS.md` (usage notes), `licenses.md` (third-party licenses), `locales/`.
- Support forum: <https://forum.bryntum.com>.

## Verification log

| Date | Version | What | How | Result |
|---|---|---|---|---|
| 2026-12-02 | 8.0.2 | Package names, licenses, dependencies | npm registry metadata | Community packages are MIT; `-core` and `-enterprise` are Commercial; scheduler pins core, grid and engine at the same version |
| 2026-12-02 | 8.0.2 | `AssignmentStore`, Grid `Tree` and `TreeColumn`, async finalize on drop, resize and drag-create, `rootElement` for shadow roots, `De` locale, per-event `draggable` and `resizable` | grep of the typings and package files | All present in Community |
| 2026-12-02 | 8.0.2 | Feature tiers | Bryntum's feature-availability guide | Matches the lists above |
| Pending (M1, Task 10) | 8.0.2 | Runtime: bookings with several resources on several rows, async finalize, shadow DOM including popups and theme CSS, customizing `EventEdit` | Real browser | |

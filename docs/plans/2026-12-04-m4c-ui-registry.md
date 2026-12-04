# M4 Part C: The UI Registry Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Execution method chosen by the owner:** native (implemented in one session). Then a sub-agent on the Fable model
> reviews and tests the whole batch thoroughly, **before anything is committed**. The findings are fixed, and only then
> is the batch committed to `main` and pushed.

**Goal:** Part C of M4: UI plugins. `@open-scheduler/core` gets a registry with five points (`messages`, `barText`,
`tooltipLines`, `bookingActions`, `toolbarActions`), and its translator takes plugins' texts (the server plugins', then
the registry's). `<os-timeline>` shows what the registry holds: a second line on bars, tooltip lines, items in the
booking menu, a toolbar of its own, and a dialog plugins can open. The demo gets a UI plugin: the ticket on Allocation
bars and "Comments…" in the booking menu (spec §1.4 done-when 7 and 8, §9.3, §10).

**Architecture:**

- **The registry** (`core/src/registry/`): `createRegistry()`, `defaultRegistry`, the `Registry` type, `UiPlugin`
  (`{name, register(registry)}`), `registry.use(plugin)`. `add(point, contribution)` returns a remover; the same `id` at
  a point replaces the contribution in its place; `subscribe(callback)` returns an unsubscribe. `list(point, active)`
  gives a point's contributions in order, without those whose `requires` names a server plugin `active` lacks.
  `attempt(contribution, run)` runs a contribution's code, and on a throw logs once per contribution and answers
  `undefined`. Points are typed through the `Points` interface, which a later part (or a host) extends by declaration
  merging, so new points need no change here.
- **Contexts:** `ViewContext` (the workspace id, the visible range, the API client, the translator and `t`, `toast`,
  `dialog`, `reload`) and `BookingContext` (that, plus the booking as the controller last saw it, and its type).
- **Texts:** `createTranslator(locale, {timeZone, messages})` lays `messages` (a list of catalogs, later ones winning)
  over the built-in catalog. `<os-timeline>` passes the registry's English entries, then the server plugins' texts
  (`GET /v1/plugins?locale=`, already picked key by key), then the registry's entries in its locale: a key in the
  registry wins. A list param reads as words: each item is looked up as `<code>.<param>.<item>`, falling back to the
  item, and the items are joined with `Intl.ListFormat` ("Saturday and Sunday"; "or" for `field.invalid_option`).
- **Server plugins:** `loadServerPlugins(client, locale)` in core: the plugins' names and texts; a 404 means none, and
  any other failure is logged and also means none, so the timeline works without them.
- **`<os-timeline>`:** a `registry` property (default `defaultRegistry`), subscribed while connected. Plugins load
  when the element starts and when its locale changes. Bars, tooltips, the booking menu and the toolbar ask the
  registry through pure helpers in `elements/src/contributions.ts`; text from plugins is always encoded or set with
  `textContent`. The toolbar is a row of our own above Bryntum's root, hidden when empty. `dialog()` is
  `elements/src/dialog.ts`, a generalized `askComment`.
- **One registry per page:** `@open-scheduler/elements` re-exports `createRegistry`, `defaultRegistry` and the registry
  types, so a page on the standalone bundle registers into the registry its element reads.
- **The demo:** the server plugin's texts gain the weekday names (`demo.weekdays.outside.days.sat` …), so the snap-back
  reads "On-call shifts only on Saturday and Sunday" with no UI plugin loaded. `examples/fastapi/static/plugin-ui.js`
  is the demo's UI plugin.

**Tech Stack:** as part B. Nothing new: no new dependencies.

**Spec:** [`docs/specs/2026-12-03-m4-plugins-data-out.md`](../specs/2026-12-03-m4-plugins-data-out.md): §1.4
(done-when 7 and 8), §9.3, §10, §15 (row C), §16 (part C's tests), §17 (`docs/bryntum.md`; guide section 13's UI
part; the roadmap).

## Global Constraints

- Bryntum Community 8.x only (`@bryntum/*-community`); never the paid tiers or their code.
- **Text, not HTML:** bar text and tooltip lines are plain text, escaped by `<os-timeline>`; a plugin can't put markup
  into the timeline through these points (spec §10.2). Labels and dialog texts go in with `textContent`.
- `label` of a booking or toolbar action is a message key (spec §10.2).
- A contribution that throws is skipped, logged once to the console, and doesn't break the timeline (spec §10.2).
- English and German, complete. Every UI text is a message in `core/src/i18n/en.json` and `de.json`.
- TypeScript strict; Biome; `just lint` clean; `just gen-client` leaves no diff.
- No new dependencies.

## Review Focus

1. **A contribution misbehaving:** `render` throwing, returning a non-string, a tooltip line that isn't a pair, `visible`
   throwing, `run` throwing or rejecting. Expected: that contribution is skipped (an action that fails shows the
   generic error toast), one console error per contribution, everything else renders.
2. **Markup from plugins:** bar text, tooltip labels and values, action labels and dialog texts containing
   `<img src=x onerror=…>`. Expected: shown as text, never parsed.
3. **Server plugins missing or failing:** `GET /v1/plugins` answers 404, 500 or the network fails; a contribution
   `requires` a plugin the server lacks. Expected: the timeline works; contributions that require a missing plugin
   stay hidden; nothing else changes.
4. **Locales:** switching `locale` refetches the server's texts and uses the registry's entries for the new locale; a
   registry key wins over the server's; a list param's items are translated per locale; an item without a text shows
   as it is.
5. **The registry changing while the timeline shows:** add, replace (same id) and remove contributions, and an element
   that's removed and added again. Expected: bars, tooltips, the menu and the toolbar follow; one subscription per
   connected element (none after it's removed).

---

### Task 1: The registry (core)

**Files:**
- Create: `js/core/src/registry/index.ts`, `js/core/test/registry.test.ts`
- Modify: `js/core/src/index.ts` (exports)

**Interfaces:**
- Produces:
  - `interface Contribution { id: string; plugin: string; requires?: string }`
  - `interface MessagesContribution extends Contribution { locale: string; entries: Readonly<Record<string, string>> }`
  - `interface BarTextContribution extends Contribution { render(ctx: BookingContext): string | null | undefined }`
  - `interface TooltipLinesContribution extends Contribution { render(ctx: BookingContext): readonly (readonly [string, string])[] }`
  - `interface ActionContribution<C> extends Contribution { label: string; visible?(ctx: C): boolean; run(ctx: C): void | Promise<void> }`
  - `interface Points { messages; barText; tooltipLines; bookingActions: ActionContribution<BookingContext>; toolbarActions: ActionContribution<ViewContext> }`
  - `interface ViewContext { workspaceId: string; range: {start: Date; end: Date}; client: ApiClient; translator: Translator; t: Translator['t']; toast(message: string, kind?: 'info' | 'warning' | 'error'): void; dialog(options: DialogOptions): Promise<string | null>; reload(): Promise<void> }`
  - `interface BookingContext extends ViewContext { booking: Booking; type: BookingType | undefined }`
  - `interface DialogOptions { title: string; body?: string | Node | readonly (string | Node)[]; actions: readonly { id: string; text: string; primary?: boolean }[] }`
  - `interface UiPlugin { name: string; register(registry: Registry): void }`
  - `interface Registry { use(plugin: UiPlugin): void; add<P extends keyof Points>(point: P, contribution: Points[P]): () => void; list<P extends keyof Points>(point: P, active?: ReadonlySet<string>): Points[P][]; subscribe(callback: () => void): () => void; attempt<T>(contribution: Contribution, run: () => T): T | undefined }`
  - `createRegistry(): Registry`, `defaultRegistry: Registry`

- [ ] **Step 1: Write the failing tests** (`js/core/test/registry.test.ts`):
  - `add` then `list` gives contributions in the order added; `add` returns a remover that takes it out once (calling
    it twice is harmless); adding the same `id` again replaces the contribution in its place; ids are per point.
  - `requires`: listed only when `active` has the name; without `active` (plugins not loaded yet), hidden.
  - `subscribe`: called after each `add`, replace and remove; the unsubscribe stops it; a subscriber that throws
    doesn't stop the others.
  - `use(plugin)` calls `register(registry)` once.
  - `attempt`: answers `run()`'s value; on a throw, answers `undefined` and logs `console.error` once for that
    contribution however often it throws, and once for another.
  - `defaultRegistry` is one registry, shared.

Run: `cd js/core && pnpm exec vitest run test/registry.test.ts` — Expected: FAIL (module missing).

- [ ] **Step 2: Implement** `js/core/src/registry/index.ts`:

```ts
/** UI plugins (M4 spec §10): contributions to named points, which components such as `<os-timeline>` read. */
import type { ApiClient } from '../api/client';
import type { Booking, BookingType } from '../api/types';
import type { Translator } from '../i18n';

export interface Contribution {
  /** Unique per point: adding the same id again replaces the contribution in its place. */
  readonly id: string;
  /** The UI plugin that added it. */
  readonly plugin: string;
  /** A server plugin's name: shown only when `GET /v1/plugins` lists it. */
  readonly requires?: string;
}
// … the interfaces above …

export function createRegistry(): Registry {
  const points = new Map<string, Map<string, Contribution>>();
  const subscribers = new Set<() => void>();
  const failed = new WeakSet<Contribution>();
  const changed = (): void => {
    for (const callback of [...subscribers]) {
      try {
        callback();
      } catch (error) {
        console.error(error);
      }
    }
  };
  const registry: Registry = {
    use(plugin) {
      plugin.register(registry);
    },
    add(point, contribution) {
      let entries = points.get(point);
      if (!entries) points.set(point, (entries = new Map()));
      entries.set(contribution.id, contribution); // a Map keeps a replaced key in its place
      changed();
      return () => {
        if (entries.get(contribution.id) !== contribution) return;
        entries.delete(contribution.id);
        changed();
      };
    },
    list(point, active) {
      const entries = [...(points.get(point)?.values() ?? [])];
      return entries.filter((c) => c.requires === undefined || active?.has(c.requires) === true) as never;
    },
    subscribe(callback) {
      subscribers.add(callback);
      return () => subscribers.delete(callback);
    },
    attempt(contribution, run) {
      try {
        return run();
      } catch (error) {
        if (!failed.has(contribution)) {
          failed.add(contribution);
          console.error(`UI plugin ${contribution.plugin}: ${contribution.id} failed`, error);
        }
        return undefined;
      }
    },
  };
  return registry;
}

/** The registry `<os-timeline>` reads unless it's given another. */
export const defaultRegistry: Registry = createRegistry();
```

  Export from `core/src/index.ts`: `createRegistry`, `defaultRegistry` and every type above.

- [ ] **Step 3: Run** `cd js/core && pnpm exec vitest run` and `just lint` — Expected: PASS.

### Task 2: Plugins' texts in the translator, and the server's plugins (core)

**Files:**
- Modify: `js/core/src/i18n/index.ts`, `js/core/src/index.ts`
- Create: `js/core/src/api/plugins.ts`, `js/core/test/plugins.test.ts`
- Test: `js/core/test/i18n.test.ts`

**Interfaces:**
- Consumes: `ApiClient` (`GET /v1/plugins`, `?locale=`; generated `PluginOut`).
- Produces:
  - `TranslatorOptions.messages?: readonly Messages[]` — catalogs over the built-in one, later ones winning.
  - `interface ServerPlugins { names: ReadonlySet<string>; messages: Messages }`, `NO_SERVER_PLUGINS`
  - `loadServerPlugins(client: ApiClient, locale: Locale): Promise<ServerPlugins>`
  - `pluginMessages(registry: Registry, server: ServerPlugins, locale: Locale): Messages[]` — the layers in order:
    the registry's English entries, the server's texts, the registry's entries in `locale` (each filtered by
    `requires` against `server.names`).

- [ ] **Step 1: Write the failing tests**
  - `i18n.test.ts`: a plugin code without a message is `unknown`; with `messages: [{code: 'Text {n}'}]` it formats;
    a later catalog wins over an earlier one and over the built-in catalog; `demo.weekdays.outside` with
    `{days: ['sat', 'sun']}` and the items' texts reads "On-call shifts only on Saturday and Sunday" in English and
    "Bereitschaft nur am Samstag und Sonntag" in German; an item without a text shows as it is (`['sat', 'xyz']` →
    "Saturday and xyz"); `field.invalid_option` reads "a, b, or c" ("a, b oder c"); `messages` doesn't leak between
    translators.
  - `plugins.test.ts` (a stub `fetch` behind `createApiClient`): `?locale=de` is sent; the names and the merged texts
    of every plugin come back; 404 → `NO_SERVER_PLUGINS`; 500 and a network error → `NO_SERVER_PLUGINS` and one
    `console.warn`; `pluginMessages` orders the layers and drops entries whose `requires` the server lacks.

Run: `cd js/core && pnpm exec vitest run` — Expected: FAIL.

- [ ] **Step 2: Implement**
  - In `createTranslator`, the catalog is `Object.assign({}, messages[locale], ...options.messages ?? [])`.
  - In `prepare`, an array param: each item `String(item)`, replaced by the text of `${code}.${key}.${item}` when the
    catalog has one; joined with `new Intl.ListFormat(locale, { style: 'long', type })`, `type` from a map
    `LIST_TYPES` (`field.invalid_option` → `options` → `disjunction`), else `conjunction`.
  - `api/plugins.ts`: `client.GET('/v1/plugins', { params: { query: { locale } } })`; a response of 404 → none; a
    thrown error or another status → `console.warn` and none; else `names` from each plugin's `name`, `messages` the
    plugins' `messages` merged in name order.

- [ ] **Step 3: Run** `cd js/core && pnpm exec vitest run`; `just lint` — Expected: PASS.

### Task 3: The pieces `<os-timeline>` builds from contributions (elements)

**Files:**
- Create: `js/elements/src/contributions.ts`, `js/elements/src/dialog.ts`, `js/elements/src/toolbar.ts`,
  `js/elements/test/contributions.test.ts`, `js/elements/test/dialog.test.ts`, `js/elements/test/toolbar.test.ts`
- Modify: `js/elements/src/index.ts` (re-export the registry), `js/elements/src/styles.css`,
  `js/core/src/i18n/en.json`, `de.json` (`ui.toolbar` for the toolbar's accessible name)

**Interfaces:**
- Consumes: Task 1's `Registry`, contexts and contributions.
- Produces:
  - `barLine(registry, active, ctx, encode): string` — `''`, or `<div class="os-bar-extra">…</div>` with the first
    non-empty string a `barText` contribution returns, encoded.
  - `tooltipLines(registry, active, ctx, encode): string[]` — `"<span class=\"os-tip-label\">label</span> value"`
    lines, encoded; entries that aren't `[string, string]` are skipped.
  - `visibleActions<C>(registry, point, active, ctx): ActionContribution<C>[]` — `visible` defaults to true; a throw
    hides the action.
  - `runAction<C>(registry, action, ctx, onError: () => void): Promise<void>` — a throw or a rejection logs once
    (through `attempt`) and calls `onError`.
  - `openDialog(host: ShadowRoot | HTMLElement, options: DialogOptions): Promise<string | null>` — the chosen action's
    id; `null` on Escape or any other close. Strings go in with `textContent`; nodes are appended as they are.
  - `class Toolbar { constructor(root: ShadowRoot | HTMLElement, before: Element); render(actions: {text: string; run(): void}[], label: string): void }`
    — a `role="toolbar"` row inserted before `before`, `hidden` when `actions` is empty.

- [ ] **Step 1: Write the failing tests** (happy-dom for the dialog and the toolbar):
  - `barLine`: the first contribution that returns text wins; `null`, `''`, a number and a throw are skipped; the text
    is encoded (`<img src=x onerror=alert(1)>` comes out as text); `requires` respected.
  - `tooltipLines`: pairs become encoded lines; a contribution returning `[['a']]`, a string or throwing adds none.
  - `visibleActions` and `runAction`: as above; a rejected promise calls `onError` once and logs once.
  - `openDialog`: title and body strings are text, not markup; a node body is appended; clicking an action resolves
    its id and removes the dialog; Escape (a `cancel` event, then `close`) resolves `null`; the primary action is the
    form's submit button.
  - `Toolbar`: hidden with no actions; one button per action with `textContent`; clicking runs it; re-rendering
    replaces the buttons; `aria-label` is the label.
  - `@open-scheduler/elements` exports `defaultRegistry`, the same object as core's.

Run: `cd js/elements && pnpm exec vitest run` — Expected: FAIL.

- [ ] **Step 2: Implement** the three modules; styles: `.os-bar-extra` (a second line, smaller), `.os-tip-label`,
  `.os-toolbar` (a row above the timeline) and `.os-dialog` (as `.os-comment`); `:host` becomes a flex column so the
  toolbar row takes its height and `.os-root` the rest.

- [ ] **Step 3: Run** `cd js/elements && pnpm exec vitest run`; `just lint` — Expected: PASS.

### Task 4: `<os-timeline>` reads the registry (elements)

**Files:**
- Modify: `js/elements/src/os-timeline.ts`, `docs/bryntum.md`

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces: `OsTimeline.registry` (get/set; default `defaultRegistry`); `OsTimeline.dialog(options)`.

- [ ] **Step 1: Implement** (the element is tested end to end in Task 5):
  - `registry` property: setting it moves the subscription; subscribe in `connectedCallback`, unsubscribe in
    `disconnectedCallback`; a change re-syncs the translator, repaints the bars (`scheduler.refreshRows()`), and
    re-renders the toolbar.
  - Server plugins: `#serverPlugins = NO_SERVER_PLUGINS`; `#loadPlugins(locale)` after the controller is made and when
    the locale changes, ignoring an answer that a newer request overtook; then re-sync and repaint.
  - `#syncTranslator(locale)` passes `pluginMessages(registry, server, locale)`; the menu, toolbar and messages read
    the translator as they do now.
  - Contexts: `#viewContext()` (workspace id, visible range, client, translator, `t`, `toast`, `dialog`, `reload`) and
    `#bookingContext(record)` (`controller.known(record.id)` and its type; none for inert bars).
  - `eventRenderer`: `barHtml(…) + barLine(…)`; `#tooltip`: the plugins' lines after the description;
    `#processMenu`: after the core's items, one item per visible booking action (`text: t(label)`, `weight` after
    Bryntum's and ours, `onItem` → `runAction`, an error → the `unknown` toast). Bryntum adds items `processItems`
    puts into `items` (check, and note it in `docs/bryntum.md`).
  - The toolbar: created in the constructor before `#container`; rendered on registry changes, plugin loads, locale
    changes and visible-range changes.
  - `dialog(options)`: `openDialog(this.#root, options)`.

- [ ] **Step 2: Run** `just lint`; `cd js/elements && pnpm exec vitest run`; `just e2e --reporter=line` (nothing
  registered: the timeline is as before) — Expected: PASS.

### Task 5: The demo's UI plugin, and the end-to-end tests

**Files:**
- Modify: `examples/fastapi/src/demo_host/plugin.py` (weekday texts), `examples/fastapi/tests/test_plugin.py`,
  `examples/fastapi/static/index.html` (loads `plugin-ui.js` unless `?ui-plugins=off`), `examples/fastapi/README.md`
- Create: `examples/fastapi/static/plugin-ui.js`, `js/e2e/tests/plugins.spec.ts`

- [ ] **Step 1: Write the failing tests**
  - `test_plugin.py`: the plugin's messages name every weekday in English and German
    (`demo.weekdays.outside.days.<day>`).
  - `plugins.spec.ts`:
    - **Done-when 7:** moving an On-call shift to a Tuesday snaps it back with "On-call shifts only on Saturday and
      Sunday"; with `locale=de`, "Bereitschaft nur am Samstag und Sonntag"; also with `?ui-plugins=off`.
    - **Done-when 8:** Allocation bars show their tickets under the name (`APO-7`, `ZEP-3`, `WEB-42`); the booking
      menu has "Comments…", whose dialog lists the booking's comments and adds one, which then lists.
    - **Without the UI plugin** (`?ui-plugins=off`): no ticket line, no "Comments…", no toolbar.
    - **The toolbar:** a toolbar action registered from the page shows a button that runs it; removing it hides the
      toolbar.
    - **Text, not HTML; a failing contribution:** a bar text with markup shows as text; a `barText` that throws leaves
      the bars as they were and logs one console error.

Run: `cd examples/fastapi && uv run pytest -p no:cacheprovider tests/test_plugin.py`; `just e2e tests/plugins.spec.ts
--reporter=line` — Expected: FAIL.

- [ ] **Step 2: Implement**
  - `plugin.py`: `demo.weekdays.outside.days.mon` … `sun` in `MESSAGES` (English, German).
  - `plugin-ui.js`: `defaultRegistry.use({name: 'demo-ui', register(registry) {…}})` with: messages (English,
    German) for its labels; `barText` and `tooltipLines` for an Allocation's `ticket` (`requires: 'demo'`);
    `bookingActions` "Comments…" (`requires: 'demo'`): `GET /v1/plugins/demo/bookings/{id}/comments`, a dialog with
    the comments as text and a box for a new one, `POST` on "Add", a toast.
  - `index.html`: `<script type="module" src="…/plugin-ui.js">` unless `?ui-plugins=off`.
  - README: what the UI plugin adds.

- [ ] **Step 3: Run** the demo's tests and `just e2e --reporter=line` — Expected: PASS.

### Task 6: The docs and the roadmap

**Files:**
- Modify: `docs/getting-started.md` (§13: UI plugins), `python/open-scheduler/tests/test_docs.py`, `docs/bryntum.md`,
  `docs/roadmap.md`

- [ ] **Step 1: Write the failing test** — `test_docs.py` asserts the guide's UI plugin paragraph: the five points,
  `requires`, "Text, not HTML", the contexts, `<code>.<param>.<item>` texts for list params.

Run: `cd python && uv run pytest -p no:cacheprovider open-scheduler/tests/test_docs.py` — Expected: FAIL.

- [ ] **Step 2: Write** the guide's UI plugin paragraphs with a short example (`registry.use`, a `barText`, a booking
  action opening a dialog); `docs/bryntum.md`: what the bar text, tooltip lines and menu items use, and why the toolbar
  is our own markup; the roadmap: part C done.

- [ ] **Step 3: Run everything:** `just lint`; `just gen-client` (no diff); `just test`;
  `OS_TEST_POSTGRES_VERSION=15 just test-pg open-scheduler/tests -m postgres -p no:cacheprovider`, then 19;
  `just e2e --reporter=line` — Expected: all pass.

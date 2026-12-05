# M5 Part F: Language, Phones, Themes and React Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Execution method chosen by the owner:** native (implemented in one session). Then a sub-agent on the Fable model
> reviews and tests the whole batch thoroughly, **before anything is committed**. The findings are fixed, and only then
> is the batch committed to `main` and pushed.

**Goal:** Part F of M5, the last. The elements take any BCP 47 tag as `locale`: German or English messages, formats
and the first day of the week for the whole tag, and a pseudo-locale that catches text written into the code. They
fit a phone: below 600 px of their own width they change their layout, and a tap opens a booking. They take
`theme="light|dark|auto"`. `@open-scheduler/react` wraps them, and `examples/react` shows it against the demo host.
Spec §1.4 done-when 15–17, §15, §16, §17.

**Architecture:**

- **Locale tags (core).** A new `i18n/locale.ts` holds the pure functions:
  - `canonicalLocale(value)`: the canonical tag, or `en`;
  - `messageLanguage(tag)`: `de` or `en`;
  - `formatLocale(tag)`: the tag `Intl` formats with (`en` for the pseudo-locale);
  - `weekStartDay(tag)`: 0–6, from `Intl` where it knows, else a table from CLDR.

  `createTranslator(tag)` keeps `locale` as the tag and adds `language`. In the pseudo-locale `en-XA` every message
  comes back wrapped in `⟦…⟧`.
- **The elements** read `locale` with `canonicalLocale`. They pick Bryntum's locale with `bryntumLocale(tag)` (`De`,
  `EnGb` or `En`) and set `weekStartDay` themselves in every view and picker, since Bryntum's locale is global and
  knows only three first days.
- **Themes.** The stylesheets split into Bryntum's structure, one Svalbard theme and our own rules, each parsed once
  per page. Our own colors become `light-dark()` pairs, and the host's `color-scheme` follows the theme.
- **Narrow.** A `Narrow` helper watches the element's frame with a `ResizeObserver` (600 px). CSS container queries
  on the frame change what CSS can reach, and the helper changes Bryntum's settings and our toolbar.
- **Touch.** A tap on a booking opens the form, as a double click does. Tap and hold stays Bryntum's: the menu after
  700 ms, a drag after 200 ms and a move.
- **React.** `@open-scheduler/react` is plain TypeScript compiled by `tsc`, with no JSX and no bundler. A component
  renders the bare tag. It then sets attributes, properties and listeners on it in a layout effect, and imports the
  element in an effect. So the server writes `<os-timeline></os-timeline>`, and hydration matches.

**Tech Stack:** TypeScript strict, Vitest (happy-dom), Playwright; Bryntum Scheduler, Grid and Calendar Community
8.0.2; React 19 for the tests (peers: React 18 or newer); Vite and `@vitejs/plugin-react` for the example.

**Spec:** `docs/specs/2026-12-05-m5-ui-depth.md`: §1.4 done-when 15–17, §2.1, §15, §16, §17, §18 (F), §20 (F), §21,
§22, §23.

## Global Constraints

- Bryntum Community only (`CLAUDE.md` §3): no paid feature and no paid-tier code. Bryntum stays a peer dependency of
  `@open-scheduler/elements` and `@open-scheduler/react`, so a page never gets two copies.
- No new runtime dependency in `@open-scheduler/core` or `@open-scheduler/elements`.
- `@open-scheduler/react`:
  - depends on `@open-scheduler/elements`;
  - takes `react` and `react-dom` 18 or newer as peers, and the Bryntum packages as peers, as elements does;
  - never uses Bryntum's React wrappers (§17).
- Every message of ours in `js/core/src/i18n/{en,de}.json`, with each new code in `js/core/test/i18n.test.ts`. The
  pseudo-locale test (Task 7) is the proof.
- Tests: core and elements under Vitest; every element change under `just e2e`; `just test` and `just lint` clean at
  each task's end.
- Commits as tony158 (signed off), built after the review from per-task snapshots, as in parts A to E.
- `docs/bryntum.md` gets the spike's findings: touch gestures and `svalbard.css` with `color-scheme`.

## Decisions made while planning (ledgered as rulings in Task 1)

1. **Tag and language.** `Translator.locale` becomes the canonical tag, a `string`, which `Intl` formats with.
   `Translator.language` is the messages' `Locale` (`en` or `de`). Server plugins' texts and UI plugins' catalogs are
   picked by `language`. Every consumer is found by the type checker.
2. **Bad tags.** An empty, invalid or unknown tag (`xx_YY!`) reads as `en`. `_` is accepted as `-`. A tag whose
   language isn't German gets English messages: `fr` gives English text with French formats (§15.1).
3. **The pseudo-locale `en-XA`:**
   - `t()` wraps its result in `⟦` and `⟧`, and `formatProblem` wraps each line. A server's English `detail` for an
     unknown code isn't ours, so it stays bare.
   - It formats as `en`. Chromium's ICU has its own `en-XA`, which would accent the dates.
   - Its week starts on Sunday and Bryntum's locale is `En`, as for `en`.
4. **The first day of the week:**
   - The order is `Intl.Locale.prototype.getWeekInfo()`, then the `weekInfo` property (Safari), then a table, then
     Monday. Only the table needs `maximize()` for a tag without a region.
   - The table is generated once, by a script in the plan (Task 2), from Node 24's ICU. It lists every region whose
     first day isn't Monday.
   - A unit test compares it with `Intl` where `Intl` knows, so an ICU update shows up as a failing test.
   - A `-u-fw-` keyword (`en-US-u-fw-mon`) wins where `Intl` honours it. The table ignores it.
5. **Bryntum's locale.** `de` tags give `De`. English tags give `EnGb` when `Intl.DateTimeFormat(tag)` writes the day
   before the month (`en-GB`, `en-IN`, `en-AU`), else `En`. Every other language gives `En`. The modules for `EnGb`
   (core, grid, scheduler, calendar) are imported next to `De`'s. Since our own `weekStartDay` is set everywhere,
   `en-IN`, which writes the day first but starts on Sunday, still starts on Sunday.
6. **Where `weekStartDay` goes:**
   - the timeline's scheduler (`weekStartDay`, for its week ticks), the ranges and titles (`visibleRange`, `step`,
     `periodTitle`), the year view's week numbers and the utilization's week buckets;
   - the calendar (already set, now from the tag);
   - the form's `DateField`s (`picker: { weekStartDay }`) and the repeat section's;
   - the list's filter-bar date fields, where a date column has one.
7. **Themes:**
   - `theme` is `light`, `dark` or `auto`; anything else is `light`.
   - An element adopts three sheets in order (the calendar five): Bryntum's structure, the theme, ours. Each is
     parsed once per page, lazily.
   - All three theme files are bundled as strings, 23 KB raw. Splitting them into chunks would break the standalone
     single file for a few KB.
   - Our colors become `--os-*` properties with `light-dark()` values, and
     `:host { color-scheme: var(--b-widget-color-scheme, light dark) }`. Svalbard's light and dark files set that
     variable; `svalbard.css` doesn't, so `auto` follows the system through `light dark` (the spike checks it).
   - A theme change at runtime swaps the theme sheet.
8. **Narrow:**
   - An element is narrow while its frame is under 600 px wide. CSS: `container-type: inline-size` on the frame and
     `@container (width < 600px)`. JS: a `ResizeObserver` on the frame.
   - **Timeline:**
     - The name column is 120 px.
     - The toolbar shows one "⋯" button (`ui.toolbar.more`, `aria-expanded`). Its panel holds every control and
       plugin button, stacked. Escape, a click outside, or any action closes it. The period's title shows in the
       time axis's header.
     - The view picker drops the year view, unless it's the view shown.
     - The row height makes bars at least 32 px high with the row's margins (the strip's included).
   - **Form:**
     - One column below 600 px of the form's own width. This replaces the 480 px media query.
     - Over a narrow view, the sheet covers the element's box, clipped to the window. Elsewhere it stays the
       centred sheet. On a phone the element is about the screen, so the sheet fills the screen.
   - **List:** Status, Type, Start and Resources show. The rest are hidden and stay in the column picker. Widening
     brings the full set back.
   - **Calendar:** unchanged: it already starts in the agenda by its width (§11.1).
9. **Touch.**
   - A `click` whose `pointerType` is `touch` on a booking opens the form, or its read-only view, as a double click
     does, in the timeline and the calendar.
   - A tap on an empty spot does nothing.
   - Tap and hold is Bryntum's: `contextmenu` after 700 ms (`EventHelper.longPressTime`) opens the booking menu, and
     a hold of 200 ms (`touchStartDelay`) followed by a move drags.
   - The spike records what each gesture does in 8.0.2.
10. **The text checks:**
    - `text-checks.spec.ts` tours each element's surfaces in `en-XA`: the timeline, the calendar, the list, the
      inbox and the form on its page. It opens the toolbar, menus, the filter panel, the form, a dialog and a toast.
    - It collects the visible text of every element in the shadow roots and requires each to be wrapped.
    - **Excluded:**
      - text of only digits, punctuation and spaces;
      - data names, listed by selector (tree cells' names, bar texts, list cells of data columns, picker rows);
      - dates and numbers;
      - Bryntum's own texts, by a selector list with a reason each: date pickers, its time axis headers and its
        built-in menu items.
    - The German tour is the same tour in `de`. It fails on any visible text equal to an English message that
      differs from its German one.
11. **React:**
    - **Props:**
      - attributes are the camelCase of the element's attributes, set with `setAttribute(kebab, String(value))`
        and removed when `undefined` or `null` (`live={false}` writes `live="false"`, which the elements read as
        off);
      - objects are properties;
      - `on<Name>` listens to `os-<name>` in kebab case;
      - `className`, `style` and `id` pass through.
    - **The layout effect** runs on the client only (the isomorphic pattern). The element is imported in an effect,
      after the attributes are set.
    - `forwardRef` gives the element, on React 18 and 19.
    - The tests run on React 19. The component uses none of React 19's custom-element handling, so React 18 behaves
      the same.
12. **`examples/react`:**
    - It's a pnpm workspace member (`../examples/react`; the spike checked pnpm accepts it), a Vite app with
      `@vitejs/plugin-react`.
    - Dev and preview proxy `/scheduler` and `/demo` to `OS_DEMO_URL` (default `http://127.0.0.1:8000`), so the
      demo's session cookie works.
    - A user picker from `GET /demo/session` signs in with `POST /demo/login`. A workspace picker reads
      `GET /scheduler/v1/workspaces?include=actions`.
    - It shows the timeline, and a "New booking" button that opens `<BookingForm>` in a `<dialog>`.
    - `onBookingSaved` closes the dialog and shows "Saved".

## Review Focus

1. **Tags beyond `en` and `de`:**
   - `fr`: English messages, French dates, Monday.
   - `de-AT`: German, Monday.
   - `en-IN`: `EnGb`, but Sunday.
   - `pt-BR`: Sunday. `ar-EG`: Saturday.
   - `en-XA`: wrapped messages, `en` formats.
   - `""` and `xx_YY!`: `en`.

   Expected: core unit tests per tag, and an elements test that `en-IN`'s timeline week starts on Sunday although
   Bryntum's locale is `EnGb`.
2. **A runtime change of `locale`** (de → en-GB → en-US) on a live element moves the week start, the titles, the
   picker and the year view's weeks. Two elements with different tags on one page: Bryntum's own texts follow the
   last one (documented), but each element's week start and formats stay its own. Expected: an e2e test.
3. **Crossing 600 px both ways** while the "⋯" panel, the filter panel or the sheet is open. Also an element in a
   narrow column of a wide page, and the year view when the timeline narrows. Expected: the panel closes or re-lays
   itself, nothing is lost or left open off-screen, and the view stays. Covered by e2e tests in Task 5.
4. **Theme at runtime:** `light` → `dark` → `auto` on one element; `auto` under `emulateMedia({ colorScheme })` in
   both directions; two elements with different themes on one page. Expected: e2e checks of computed colors in
   Task 4.
5. **React lifecycles:**
   - a prop going from a value to `undefined` removes the attribute;
   - a new callback identity adds no second listener;
   - unmounting removes the listeners;
   - StrictMode's double effects;
   - `renderToString` then `hydrateRoot` with no mismatch warning.

   Expected: unit tests in Task 8.

Each line gets its test in the task that owns the code (Tasks 2, 3, 4, 5 and 8).

---

### Task 1: Spike, rulings and Bryntum findings

**Files:**
- Create: `.superpowers/sdd/2026-12-05-m5f-language-phones-themes-react/progress.md` (the ledger; git-ignored),
  `private/scripts/snapshot-m5f.sh` (a copy of part E's, for this workspace)
- Modify: `docs/bryntum.md`

- [ ] **Step 1: The ledger.** Write the plan's identity line, the 12 decisions as `Task 1: Ruling:` lines, and the
  pre-flight rows:
  - Task 2 produces `canonicalLocale`, `weekStartDay` and the translator, which Task 3 consumes;
  - Tasks 4 and 5 change the stylesheets and the toolbar, which Task 7's tour reads;
  - Task 8 produces the components, which Task 9 uses.
- [ ] **Step 2: The spike**, a throwaway Playwright script against `just demo`, in the scratchpad:
  1. **Touch:** a 390×844 context with `hasTouch` and `isMobile`, on the Projects timeline and the calendar page.
     Record what each gesture does:
     - a tap on a bar (which events fire, with `pointerType`), and on an empty cell;
     - a CDP hold of 800 ms on a bar (the booking menu?);
     - a hold of 300 ms, then moves (a drag?);
     - a quick swipe (scroll).
  2. **Themes:** adopt `svalbard.css` in place of the light file in one element's shadow root.
     - Check whether `getComputedStyle` of a grid cell changes under `emulateMedia({ colorScheme: 'dark' })`, without
       and then with `:host { color-scheme: var(--b-widget-color-scheme, light dark) }`.
     - Swap in `svalbard-dark.css` at runtime: does the grid repaint dark without a refresh?
  3. **Week start:** set `scheduler.weekStartDay = 1` at runtime on the week view in `en`. Does the header's week
     tick move, or must the preset be applied again?
  4. **Intl:** in Chromium, print `getWeekInfo` for `en-GB` and `en-IN`, and the `en-XA` date format.
- [ ] **Step 3: `docs/bryntum.md`:**
  - a section "Phones and touch": the gestures table;
  - a section "Themes": the three files, `--b-widget-color-scheme`, the `light dark` fallback, and swapping at
    runtime;
  - a note under the locale section on `EnGb` and `weekStartDay` at runtime;
  - a log row "M5 part F".

  Then snapshot 1 and a ledger line.

---

### Task 2: Locale tags in the core

**Files:**
- Create: `js/core/src/i18n/locale.ts`, `js/core/src/i18n/week-start.ts` (the table), `js/core/test/locale.test.ts`
- Modify: `js/core/src/i18n/index.ts`, `js/core/src/api/plugins.ts`, `js/core/src/index.ts`, every core consumer the
  type checker names, `js/core/test/i18n.test.ts`

**Interfaces:**
- Produces:
  - `export const PSEUDO_LOCALE = 'en-XA'`
  - `export function canonicalLocale(value: string | null | undefined): string`
  - `export function messageLanguage(tag: string): Locale`
  - `export function formatLocale(tag: string): string`
  - `export function weekStartDay(tag: string): number` (0 Sunday … 6 Saturday)
  - `Translator` gains `readonly language: Locale`; `locale` becomes `string`
  - `createTranslator(locale: string, options?)`
  - `pluginMessages(registry, server, language: Locale)`

- [ ] **Step 1: Generate the table.** Run this once with Node 24 and paste its output into `week-start.ts` as
  `export const FIRST_DAYS: Readonly<Record<string, number>>` (region to 0, 5 or 6):

  ```js
  const regions = [];
  for (let a = 65; a <= 90; a++) for (let b = 65; b <= 90; b++) regions.push(String.fromCharCode(a, b));
  const out = {};
  for (const region of regions) {
    try {
      const day = new Intl.Locale(`und-${region}`).getWeekInfo().firstDay % 7;
      if (day !== 1) out[region] = day;
    } catch {}
  }
  console.log(JSON.stringify(out));
  ```
- [ ] **Step 2: Write the failing tests** (`locale.test.ts`):
  - `canonicalLocale`: `en`, `de-at` → `de-AT`, `en_GB` → `en-GB`, `''`/`null`/`'xx_YY!'` → `en`;
  - `messageLanguage`: `de`, `de-CH` → `de`; `fr`, `en-XA` → `en`;
  - `formatLocale('en-XA')` → `en`, `formatLocale('fr')` → `fr`;
  - `weekStartDay`: `en`/`en-US` 0, `en-GB` 1, `de` 1, `en-IN` 0, `pt-BR` 0, `ar-EG` 6, `fr` 1, `en-XA` 0;
  - the table path: with `getWeekInfo` and `weekInfo` stubbed away, the same answers (`en` maximizes to US);
  - the table agrees with `Intl` for every region it lists, and `Intl` says Monday for a sample of regions it doesn't
    list (`DE`, `FR`, `GB`, `PL`).

  Translator tests (`i18n.test.ts`):
  - `createTranslator('de-AT').language` is `de` and its messages are German; `locale` is `de-AT`;
  - `createTranslator('fr')` formats a date param the French way;
  - `createTranslator('en-XA').t('ui.nav.today')` is `⟦Today⟧`;
  - `formatProblem` of a two-item problem wraps each line;
  - an unknown code with a server `detail` stays bare.
- [ ] **Step 3: Run** (`cd js && pnpm -C core test`). Expected: FAIL (no module, no `language`).
- [ ] **Step 4: Implement:**
  - `weekStartDay` tries `getWeekInfo?.()`, then `weekInfo`, inside `try`; then `FIRST_DAYS[maximize().region]`;
    then 1;
  - `createTranslator` picks `messages[language]`, compiles with `formatLocale(tag)`, and wraps in the
    pseudo-locale;
  - `pluginMessages` takes the language;
  - core consumers that read `translator.locale` for messages switch to `language`;
  - export the new names.
- [ ] **Step 5: Run** `pnpm -C core test`, `pnpm -C core test:zones`, `pnpm typecheck`. Expected: core PASS; elements'
  type errors list Task 3's work (note them). Snapshot 2, ledger.

---

### Task 3: The elements speak the tag

**Files:**
- Create: `js/elements/src/locale.ts` (`bryntumLocale`, the `EnGb` imports), `js/elements/test/locale.test.ts`
- Modify: `options.ts` (`parseLocale` → `canonicalLocale`), `list-options.ts`, `calendar-options.ts`,
  `form/options.ts`, `os-timeline.ts`, `os-list.ts`, `calendar/os-calendar.ts`, `form/os-booking-form.ts`,
  `form/repeat-section.ts`, `presets.ts`, `views/*`, `builtin/*`, `js/e2e/tests/locale.spec.ts` (new)

**Interfaces:**
- Consumes: Task 2's functions.
- Produces:
  - `export function bryntumLocale(tag: string): 'De' | 'EnGb' | 'En'`
  - `export function applyBryntumLocale(tag: string): void` (applies it when it differs from the current)
  - each element's `#weekStart()` returns `weekStartDay(options.locale)`

- [ ] **Step 1: Write the failing tests.**
  - `locale.test.ts`: `bryntumLocale` of `de-AT` `De`; `en-GB`, `en-IN`, `en-AU` `EnGb`; `en`, `en-US`, `en-XA`,
    `fr` `En`.
  - `options` tests: `parseLocale('de-at')` → `de-AT`; `'EN_gb'` → `en-GB`.
  - `locale.spec.ts` (e2e):
    1. `en-GB`, then `en-US`, each in the timeline's week, month and year views and the calendar's week and month:
       - the week view starts on Monday, then Sunday;
       - the year view's first week column starts on the first Monday, then Sunday;
       - the calendar's week view's first day header is Mon, then Sun;
       - the form's date picker's first column is Mon, then Sun.
    2. `en-IN`: the week starts on Sunday, and Bryntum's own date in a tooltip is day-first.
    3. A live switch `de` → `en-GB` → `en-US` on one timeline: the week and the title follow.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement:**
  - Replace both `WEEK_STARTS` tables and `BRYNTUM_LOCALES` with `weekStartDay` and `applyBryntumLocale`.
  - Set `scheduler.weekStartDay` on a locale change, and apply the view's preset again if the spike says so.
  - Give each `DateField` `picker: { weekStartDay }`, set again on a locale change.
  - Pass `options.locale` (the tag) wherever `Intl` formats. Form `Translator`s with `createTranslator(tag)`.
  - Fix the remaining type errors from Task 2.
- [ ] **Step 4: Run** `pnpm test`, `pnpm typecheck`, `just e2e locale`, then `just e2e`. Expected: PASS. Snapshot 3,
  ledger.

---

### Task 4: Themes

**Files:**
- Create: `js/elements/src/theme.ts`, `js/elements/test/theme.test.ts`, `js/e2e/tests/themes.spec.ts`
- Modify: `assets.ts`, `calendar/assets.ts`, `styles.css`, `form/styles.css`, `calendar/calendar.css`, each element
  (`theme` in its attributes, adopting sheets), the form's own sheet, `options.ts`, `list-options.ts`,
  `calendar-options.ts`, `form/options.ts`

**Interfaces:**
- Produces:
  - `export type Theme = 'light' | 'dark' | 'auto'`; `export function parseTheme(value: string | null): Theme`
  - `export function themeSheet(theme: Theme): CSSStyleSheet` (cached per theme)
  - `structureSheet()`, `ownSheet()` in `assets.ts`; `calendarSheets(theme): CSSStyleSheet[]`
  - each element's options gain `theme: Theme`

- [ ] **Step 1: Write the failing tests.**
  - `theme.test.ts`: `parseTheme('dark')`, `'AUTO'` → `auto`, `'neon'` → `light`; `themeSheet('dark')` twice is
    the same object.
  - `themes.spec.ts`:
    1. Each element with `theme="dark"`: the frame's background and a body text color are dark and light, judged by
       luminance from `getComputedStyle`. That covers the timeline grid, the toolbar, the list, the calendar, the
       form, the sheet and the filter panel.
    2. `auto` under `emulateMedia({ colorScheme: 'dark' })`, then `'light'`: the colors follow.
    3. A runtime change `light` → `dark` on one element repaints it, and a second element with `light` stays light.
    4. Privacy blocks, pending hatching and the utilization strip have dark values (not the light hex).
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement:**
  - Split the sheets. Adopt `[structure, theme, own]`, or for the calendar `[structure, thin, theme, own,
    calendar]`.
  - Our colors become `--os-*` with `light-dark()`. Add `:host { color-scheme: var(--b-widget-color-scheme, light
    dark) }`.
  - `attributeChangedCallback('theme')` swaps the theme sheet.
- [ ] **Step 4: Run** `pnpm test`, `just e2e themes`, then `just e2e`. Expected: PASS. Snapshot 4, ledger.

---

### Task 5: Narrow elements

**Files:**
- Create: `js/elements/src/narrow.ts`, `js/elements/test/narrow.test.ts`, `js/e2e/tests/phone.spec.ts`
- Modify: `toolbar.ts` (the "⋯" button and panel), `controls.ts` (the picker without the year), `os-timeline.ts`,
  `os-list.ts`, `views/form-sheet.ts`, `styles.css`, `form/styles.css`, `js/core/src/i18n/{en,de}.json`
  (`ui.toolbar.more`), `js/core/test/i18n.test.ts`

**Interfaces:**
- Produces:
  - `export const NARROW_PX = 600`
  - `export class Narrow { constructor(target: Element, changed: (narrow: boolean) => void); readonly narrow: boolean;
    disconnect(): void }`. It calls `changed` only on a crossing.
  - `Toolbar.narrow = boolean`; the panel closes itself
  - `ControlsParts` gains `dropYear?: boolean`

- [ ] **Step 1: Write the failing tests.**
  - `narrow.test.ts`, with a stubbed `ResizeObserver`: it calls `changed` once per crossing (599 → 600 → 599), not
    on every resize.
  - `toolbar` tests: with `narrow`, only "⋯" shows; a click opens the panel with every control and button; Escape,
    an outside click and running an action close it; `aria-expanded` follows.
  - `phone.spec.ts` (a 390×844 page):
    1. The timeline's toolbar is one "⋯" menu. Its panel has Today, the view picker without a year, Group by,
       Filter, Utilization and the plugins' buttons. The name column is 120 px, and a bar is at least 32 px high.
    2. A double click on a bar opens the sheet, which covers the element's box, about the screen.
    3. The calendar page opens in the agenda.
    4. The list shows Status, Type, Start and Resources, and the column picker offers the rest.
    5. The form page lays out in one column.
    6. In a wide page, a timeline in a 500 px column is narrow, and resizing the column to 900 px and back crosses
       both ways with the "⋯" panel open: it closes.
    7. The year view stays when the timeline narrows.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** as Decision 8. Replace the form's 480 px media query and the sheet's 600 px media query
  with container queries, and place the sheet from the element's box.
- [ ] **Step 4: Run** `pnpm test`, `just e2e phone`, then `just e2e`. Expected: PASS. Snapshot 5, ledger.

---

### Task 6: Touch

**Files:**
- Create: `js/e2e/tests/touch.spec.ts`
- Modify: `os-timeline.ts`, `calendar/os-calendar.ts` (the tap), `docs/bryntum.md` (if the spike's table changes)

**Interfaces:**
- Consumes: the views' existing "open the form for a booking" path (the double click's handler).

- [ ] **Step 1: Write the failing test** (`touch.spec.ts`, 390×844, `hasTouch`, `isMobile`, a CDP touch helper):
  1. A tap on Alice's bar opens the sheet with her booking; as Dana, a tap opens the read-only view.
  2. A tap on an empty cell opens nothing and draws nothing.
  3. A hold of 800 ms on a bar opens the booking menu.
  4. A hold of 300 ms and a move of one day drags the bar, and the move is saved, then put back.
  5. In the calendar, a tap on an entry opens the sheet.
- [ ] **Step 2: Run.** Expected: FAIL on 1 and 5 (no tap handling).
- [ ] **Step 3: Implement:** on `eventClick` (and the calendar's), when `domEvent.pointerType === 'touch'`, run the
  double click's handler. Nothing else changes.
- [ ] **Step 4: Run** `just e2e touch`, then `just e2e`. Expected: PASS. Snapshot 6, ledger.

---

### Task 7: The text checks

**Files:**
- Create: `js/e2e/tests/text-checks.spec.ts`, `js/e2e/tests/texts.ts` (the collector)
- Modify: whatever the tour finds: strings written into the code move to the message files, with tests

**Interfaces:**
- Produces: `export async function visibleTexts(page: Page, host: string, skip: readonly string[]):
  Promise<{ text: string; where: string }[]>`. It walks the open shadow roots and Bryntum's float roots.

- [ ] **Step 1: Write the tour**, one test per element in `en-XA`, then the same in `de`:
  - **Timeline:**
    - the toolbar;
    - the "⋯" panel at 390 px;
    - the filter panel with a row;
    - the booking menu and the empty-spot menu;
    - the tooltip;
    - the sheet's form, new and existing;
    - a dialog (Export CSV);
    - a toast (a refused drag);
    - the utilization strip's hover;
    - a group row.
  - **Calendar:** the toolbar, the resource picker, a week with busy blocks, the agenda, an entry's menu.
  - **List:** the toolbar, the column picker, the filter bar, the row menu. The inbox's empty state.
  - **Form on its page:** each booking type's fields, the repeat section, the dry run's list.
- [ ] **Step 2: Run** (`just e2e text-checks`). Expected: FAIL, listing bare texts. Each finding is ledgered as a
  `Task 7:` line.
- [ ] **Step 3: Fix** each finding: a message code with its English and German text, the i18n test entry, and the
  element using `t()`. Bryntum's own texts that our tour reaches but we don't label go to the skip list, with a reason.
- [ ] **Step 4: Run** `just e2e text-checks`, `pnpm test`, then `just e2e`. Expected: PASS. Snapshot 7, ledger.

---

### Task 8: `@open-scheduler/react`

**Files:**
- Create: `js/react/package.json`, `tsconfig.json`, `tsconfig.build.json`, `vitest.config.ts`, `src/index.ts`,
  `src/calendar.ts`, `src/component.ts`, `src/types.ts`, `test/component.test.ts`, `test/ssr.test.ts`, `README.md`
- Modify: `js/pnpm-workspace.yaml`, `js/biome.json` (if needed), `justfile` (nothing: `pnpm -r` covers it), the CI
  workflow only if it names packages

**Interfaces:**
- Produces:
  - `export function component<P>(tag: string, load: () => Promise<unknown>, properties: readonly string[]):
    ForwardRefExoticComponent<P & RefAttributes<HTMLElement>>`
  - `Timeline`, `BookingList`, `BookingForm` (`index.ts`); `Calendar` (`calendar.ts`)
  - prop types per component: attributes (camelCase, as strings, numbers or booleans), properties (`registry`,
    `getHeaders`, `filter`, `groupBy`, `draft`, `context` where the element has them), events (`onBookingSaved:
    (event: CustomEvent<…>) => void`, … typed from elements' event maps)

- [ ] **Step 1: The package.** `"type": "module"`, `"sideEffects": false`, and exports `.` and `./calendar`
  (types and import from `dist`).
  - Dependencies: `@open-scheduler/elements` (`workspace:*`).
  - Peers: `react`, `react-dom` `>=18`, and the Bryntum packages as elements has them (calendar optional).
  - Dev dependencies: `react`, `react-dom`, `@types/react`, `@types/react-dom`, `happy-dom`, `vitest`,
    `typescript`.
  - Build: `tsc -p tsconfig.build.json`, whose output keeps `'use client'` at the top of each module.
  - Add `react` to `pnpm-workspace.yaml`.
- [ ] **Step 2: Write the failing tests** (`component.test.ts`, happy-dom, React 19, with
  `vi.mock('@open-scheduler/elements')` counting loads):
  - `<Timeline apiBase="/s" workspace="w" locale="de" live={false} utilization />` renders `<os-timeline>` with
    `api-base="/s"`, `workspace="w"`, `locale="de"`, `live="false"`, `utilization="true"`;
  - re-rendering without `locale` removes the attribute;
  - `registry` and `getHeaders` are set as properties, not attributes;
  - `onBookingSaved` hears `os-booking-saved` dispatched on the element, with its detail;
  - a new callback identity on re-render hears it once, not twice;
  - unmount, then a dispatch: no call;
  - `ref` is the element;
  - StrictMode: one listener after the double effects;
  - the element module is imported once, after the attributes are set (the mock's import sees them);
  - `className`, `style` and `id` pass through.

  `ssr.test.ts` (node environment):
  - `renderToString(<Timeline …/>)` is `<os-timeline></os-timeline>` and imports nothing from elements;
  - `hydrateRoot` on that markup (happy-dom) logs no warning.
- [ ] **Step 3: Run** (`pnpm -C react test`). Expected: FAIL (no module).
- [ ] **Step 4: Implement** `component()` with `forwardRef`:
  - `useIsomorphicLayoutEffect` syncs attributes (diffed against the last render), properties and the set of event
    names;
  - one listener per event name calls the latest callback from a ref;
  - `useEffect(() => { void load(); }, [])`;
  - `createElement(tag, { ref, id, className, style })`.
- [ ] **Step 5: Run** `pnpm -C react test`, `pnpm -C react build`, `pnpm typecheck`, `just lint`. Expected: PASS;
  `dist/index.js` starts with `'use client';`. Snapshot 8, ledger.

---

### Task 9: `examples/react`

**Files:**
- Create: `examples/react/package.json`, `vite.config.ts`, `tsconfig.json`, `index.html`, `src/main.tsx`,
  `src/App.tsx`, `src/demo.ts` (session, login, workspaces), `README.md`, `js/e2e/tests/react.spec.ts`
- Modify: `js/pnpm-workspace.yaml` (`../examples/react`), `js/e2e/playwright.config.ts` (a third web server:
  `vite preview` with `OS_DEMO_URL` set to the e2e host), `justfile` (`just react-demo`), `README.md` (walk-through)

**Interfaces:**
- Consumes: Task 8's components.

- [ ] **Step 1: Write the failing test** (`react.spec.ts`, done-when 17):
  - the example page signs in as Alice, picks Projects, and shows the timeline with Alice's bars;
  - "New booking" opens the form; filling it and saving shows "Saved" (from `onBookingSaved`), and the new booking
    shows on the timeline;
  - clean-up deletes it.
- [ ] **Step 2: Run.** Expected: FAIL (no server).
- [ ] **Step 3: Implement** the app as Decision 12: a user picker, a workspace picker, `<Timeline>`, and the
  "New booking" button that opens a `<dialog>` with `<BookingForm workspace={id} onBookingSaved onClose>`. Also the
  Vite config with the proxies and the Playwright web server (`pnpm -C ../../examples/react exec vite preview --port
  $OS_E2E_REACT_PORT`, built by `just e2e`'s build step).
- [ ] **Step 4: Run** `just e2e react`, then `just e2e`, `just lint`, `just test`. Expected: PASS. Snapshot 9, ledger.

---

### Task 10: Docs

**Files:**
- Modify: `docs/getting-started.md` (sections "Language and region", "Themes", "Phones and touch", "React"),
  `docs/roadmap.md` (M5 done), `README.md`, `docs/bryntum.md` (final), `python/open-scheduler/tests/test_docs.py` if
  it pins guide phrases

- [ ] **Step 1: The guide:**
  - **Language and region:** tags, messages versus formats, the first day of the week, Bryntum's one locale per
    page, and `en-XA` for checking a page's texts.
  - **Themes:** the three values, the `--os-*` properties, `auto`.
  - **Phones and touch:** the 600 px element width, what changes per element, the gestures.
  - **React:** install, the components, props, events, `ref`, server rendering, and the example.
- [ ] **Step 2: Run** `just test` (the docs tests) and `just lint`. Expected: PASS. Snapshot 10, ledger.

# M7 Part H1: Admin Screens for the Organization's Scheduling Data Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Execution method chosen by the owner:** native (implemented in one session). A sub-agent on the Fable model
> reviews this plan before it is committed. After the last task, another reviews and tests the whole batch
> thoroughly, **before anything is committed**. The findings are fixed, and only then is the batch committed to `main`
> and pushed.

**Goal:** The first half of M7's part H (spec §10, "Part H, workspaces"): the organization's admin sections for what
its workspaces are built from and connected to. An organization's admins create workspaces (empty, from an installed
template or from a template file, with a dry run first), rename, export and delete them; edit resource types with
their custom fields, resources with their capacity, calendar, person and field values, and calendars with working
weeks, holidays, exceptions and a preview of working time; manage webhooks (events, workspaces, private details, ping,
a secret shown once, recent attempts); see the installed plugins and open their tenant panels; and download CSV
exports.

Part H2 (its own plan, review and push) does a workspace's own sections: its resource tree, booking types, quotas,
blocked periods, role assignments and workspace panels, the "Administration" link for workspace-only admins, and spec
§1.4 done-when 15, which needs both halves.

**Architecture:** As part G: thin screens over the library's API (`library` client) in the organization's admin area
(`/o/:org/admin/…`), each reading with `useApi`/`usePaged`/`everyPage`, writing through the client, and showing the
server's refusals by their code, field errors at their fields (part G's `Form`). Library additions keep the app on
public exports only and serve every host: `GET /v1/event-types` (the event log's kinds and actions) and
`POST /v1/templates/describe` (a template document's name, description and parameters in a language); a Bryntum-free
entry `@open-scheduler/elements/fields` with the booking form's field renderer (`buildField`); the CSV download helpers
on `@open-scheduler/elements/plugins`; and texts in core's catalog for each `value.invalid` reason these forms meet.

**Tech Stack:** as parts F and G: TypeScript 5.9 (strict), React 19.3, React Router 8.5, Vite 8.4, `openapi-fetch`
0.17, Vitest 5.1 with happy-dom 21 and Testing Library, Playwright 1.65.2, Biome 2.6.9; Python 3.13, FastAPI, pytest.
No new dependency.

**Spec:** `docs/specs/2026-12-06-m7-app.md`: §3.2 (settings panels' scopes), §10 (part H's table), §12 (the web app's
tests), §13, §15 decision 17 (templates: whatever is installed); `docs/specs/2026-12-05-m5-ui-depth.md` §1.2 and §23
(calendar forms move here); the library's API (`openapi.json`). Part G's plan
(`docs/plans/2026-12-08-m7g-admin-people.md`) for the admin area's structure, pieces and conventions. Revised after
its independent review (2026-12-08); review notes: `private/ledgers/2026-12-08-m7h1-plan-review.md`.

## Global Constraints

- **Part G's global constraints hold unchanged** (library first; one permission system; the screens offer what the API
  allows and show its refusals, enforcing nothing; secrets write-only and shown once, never in storage,
  `history.state` or the address; every screen at 360 px, a tablet's width and with a keyboard; labelled fields with
  their errors tied to them; destructive actions ask first and keep focus in place; every string in both message
  files, German formal "Sie", ICU without `<…>`; a strict CSP; tests fake only what exists; Biome and strict
  TypeScript; **no commit and no push** until the Fable review of the whole batch and its fix pass).
- **Every section needs `tenant.admin`** (the library's rule for resource types, resources, calendars, webhooks and
  creating workspaces); a workspace's rename, export and delete also need `workspace.admin` in it, read from
  `include=actions` (each page's `actions` collected with its items).
- **The library's API is the contract:** bodies send only the schemas' fields; a PATCH sends only what changed, and
  after a save the form takes the server's answer as its new starting point (so changing A→B, saving, then B→A sends
  the second change); writes are last-write-wins (the API has no versions), as part G's.
- **What a form doesn't show survives its save:** ids the admin can't see (a webhook's workspaces), definitions of a
  plugin that's off, an untouched row: sent back exactly as they were read.
- **`forbidden` reads as what it is:** part G's "You can only give what you hold yourself." is for giving roles and
  groups, so H1's forms don't add it; a form whose `forbidden` has a known cause says that cause (decisions 7 and 10),
  others show core's text.
- **Dates and times of a calendar are in its time zone** (CLAUDE.md "store UTC, convert on the client"): the preview
  places `working-time`'s UTC instants in the zone that answer names, with `Intl.DateTimeFormat({ timeZone })`, never
  the browser's zone.
- **The UI's language reaches the server** wherever the server writes words: templates' `locale`, CSV's `locale` and
  its German format (semicolons, as the timeline's export).

## Decisions made while planning (ledgered as rulings in Task 1)

1. **Part H in two batches** (H1 here, H2 next), each with its own plan, Fable reviews and push: part H is about
   twice part G (thirteen sections), and a review of half of it can be thorough. The split follows the dependencies:
   H1's sections are the organization's (`tenant.admin`); H2's live inside one workspace (`workspace.admin`) and use
   H1's resources, calendars and field editors. Done-when 15 is H2's last task; H2 also gives workspace-only admins
   their workspace's exports. The roadmap row says "Part H1 done" after this batch; spec §10 gains a sentence saying
   part H shipped in two batches (Task 11).
2. **Paths.** Under `/o/:org/admin/`: `workspaces`, `workspaces/new`, `workspaces/:workspace` (its settings; H2 adds
   its sections beside them), `resource-types`, `resource-types/new`, `resource-types/:type`, `resources`,
   `resources/new`, `resources/:resource`, `calendars`, `calendars/new`, `calendars/:calendar`, `webhooks`,
   `webhooks/new`, `webhooks/:webhook`, `plugins`, `plugins/panels/:panel`, `data`. A 404 on an item's page says it's
   gone and links back to its list (as part G's group page).
3. **Navigation in three groups**, since twelve links in one list are hard to scan: "People" (part G's five),
   "Scheduling" (Workspaces, Resource types, Resources, Calendars), "Integrations" (Webhooks, Plugins, Data), each a
   heading over its links. `AdminSection` gains `group`.
4. **Lists.** Resource types, calendars, webhooks and workspaces are read in full (`everyPage`, part G's: 200 a page,
   at most 50 pages, a note past that) and shown in `AdminList`; each row's name links to its page; "Delete" is in the
   row (`ConfirmButton`) except a workspace's (decision 9), and focus after a deletion follows part G
   (`focusAfterRow`, `useFocusLater`). Resources can be many: `usePaged` with a search box (`q`) and a resource type
   filter (`resource_type_id`), both server-side, and "Show more", as part G's members.
5. **Item pages** hold the form; a save shows "Saved." on the page's status line (focused, as part G's role page) and
   stays; "New …" pages go to the new item's page after creating it, except the webhook's, which first shows the
   secret (decision 10).
6. **Custom field definitions** (`FieldDefsEditor`, Task 2, used by resource types here and booking types in H2):
   rows of label, key, type, required, private, description; a `select` row's options as lines (`value = label`, or a
   label alone, which is also its value); a plugin type's settings as JSON (parsed in the browser and refused at its
   field when it isn't an object; its size is the server's to check). Types: the core five with translated names,
   then each active plugin's `field_types` (`GET /v1/plugins`), under the plugin's name; a saved type the server no
   longer lists stays offered as itself. A key is made from the label while the key field is untouched: letters
   folded to ASCII (`ä`→`a`, `ß`→`ss` through `normalize('NFKD')` and a small table), lowercased, other characters as
   `_`, runs collapsed, trimmed of `_`, prefixed `f_` when it doesn't start with a letter, cut to 64; an empty result
   leaves the key empty for the admin. A saved field's key stays editable, with the hint "Values saved under the old
   key stay behind when it changes." Rows move up and down and are removed with buttons. Control names are the body's
   paths (`field_defs.2.options`), so the server's errors land at their fields (part G's `Form`). **An untouched row
   is sent as the object that was read**, byte for byte (the library accepts a definition of a plugin that's off only
   when it equals the stored one).
7. **Custom field values** (`CustomFields`, Task 1) render each definition with `buildField` from
   `@open-scheduler/elements/fields` (with the core types' editors, plugins' editors from the registry, and the JSON
   fallback), once `usePlugins()` is ready, notes as `<os-booking-form>` shows them (`ui.form.editor_missing`,
   `ui.form.field_unavailable`). Each editor's first focusable control gets an `id` its `<label>` names, and, when
   the field has an error, `aria-invalid="true"` and `aria-describedby` to the error (so part G's `Form` focuses it).
   A field whose plugin is off is read-only and its value is sent back unchanged. Errors at `fields.<key>` land at
   the field. Changing a resource's type rebuilds the fields, keeping values whose keys the new type has. On edit,
   `fields` is sent only when a value differs from the stored one, an unset boolean counting as `false`. The person
   field's `forbidden` reads "Linking a person needs permission to see private details across the organization."
8. **Calendars.** One page: name; description; parent (none, or another calendar, never itself); time zone (required
   without a parent, else "Inherit from the parent"); **working weeks** in one of three ways: "Its own working weeks"
   (patterns), "Inherit the parent's" (with a parent; sends `weeks: []`) or "Open around the clock" (without a parent;
   sends `weeks: []`). A new calendar without a parent starts with its own weeks, one pattern, Monday–Friday
   09:00–17:00, in the browser's time zone; picking a parent on a new calendar switches to "Inherit the parent's".
   Patterns: the first is "Always" (no date: the library needs exactly one base pattern); each later one has a
   required "From" date; seven days of intervals (start and end times, added and removed; an end of 00:00 means
   midnight and is sent as `24:00`, and a stored `24:00` shows as 00:00; "Copy Monday to Tuesday–Friday"); a day
   with no intervals is off. **Holidays:** rows of country (`GET /v1/holidays/countries`, named with
   `Intl.DisplayNames` in the UI's language, sorted by name), region ("Whole country", or one of
   `GET /v1/holidays/countries/{code}`'s regions), categories (that country's, as checkboxes, "public" checked on a
   new row; none checked leaves the key out, the library's default) and "Move to a weekday when it falls on a
   weekend" (`observed`, on by default). **Exceptions:** rows of first day, last day, name, closed or hours
   (intervals), and "Counts as" (`day_value`, 0–1, any decimal: a stored 0.25 stays 0.25). The **preview** (a saved
   calendar's page) reads `GET /v1/calendars/{id}/working-time` for the month padded by a day on each side (`locale`
   the UI's language), splits every working and non-working interval at the local midnights of the answer's
   `time_zone`, and shows a table of the month's days: each day's working hours, and its reasons (a weekly day off,
   a holiday's or an exception's name) also on a day that still has some hours. "Previous month" and "Next month";
   it rereads after a save.
9. **Workspaces.** The list (`GET /v1/workspaces?include=actions`, every page) shows name, time zone and description;
   the name links to the workspace's page. It lists only the workspaces the admin may view (the library's rule): when
   it's empty it says "You see the workspaces your roles let you view." beside "New workspace". **New workspace**
   starts from: "Empty" (name, time zone, description: `POST /v1/workspaces`); "An installed template"
   (`GET /v1/templates?locale=`, its description and its parameters as `CustomFields` under `parameters`); or "A
   template file" (a `.json` file read in the browser: one that isn't a JSON object is refused at the field;
   otherwise `POST /v1/templates/describe` gives its name, description and parameters in the UI's language, shown the
   same way, and its 422 lands at the file field with its path). Both template choices have "Add the template's
   sample bookings" (on by default) and go through `POST /v1/templates/apply` with `locale` the UI's language:
   **"Check"** sends `dry_run: true` and shows what would be made ("This creates the workspace {name}.") and each
   warning (its text from core's catalog by `code`, its path, "Left out" when `left_out`); **"Create"** applies and
   goes to the new workspace's page. A created workspace the admin may not view (a role with `tenant.admin` alone)
   reads there "Your roles don't let you view this workspace: give yourself a role in it under Assignments." With no
   templates installed, that choice reads "No templates are installed." (spec decision 17). The **workspace's page**
   edits name, time zone and description; exports ("Include the tree's resources" sends `resources=true`; "Download
   template" saves `GET /v1/workspaces/{id}/template` as `<workspace name>.json`, characters a file name can't hold
   replaced by `-`); and, at its foot, **"Delete this workspace"**: a dialog saying what goes with it (its bookings
   and series, booking types, quotas with their grants and allowances, tree, blocked periods and role assignments;
   an export keeps no bookings) and asking for the workspace's name before "Delete" is enabled; afterwards the list,
   with "Workspace {name} deleted." Without `admin` in its actions the page's fields and buttons are disabled, with
   "Only this workspace's administrators can change it."
10. **Webhooks.** The list shows URL, events (a short summary: "Every event", or the kinds' names), workspaces
    ("All" or a count), private details, active. The form: URL; events as "Every event" (`*`) or per kind a fieldset
    (folded in a `<details>`) with "All {kind} events" (`<kind>.*`) and its actions (`<kind>.<action>`, disabled while
    "All" is checked), from `GET /v1/event-types` (none checked is refused at the picker before sending); workspaces:
    "Every workspace" (`[]`) or "Chosen workspaces" (checkboxes of the workspaces the admin sees, **plus each saved id
    they don't, as "A workspace you can't see or that's gone", checked and kept in the body unless unchecked**;
    "Chosen" with none checked is refused in the form, never sent as `[]`), with the hint "A webhook limited to
    workspaces gets no organization-wide events, such as changes to resources."; "Include private details" (hint:
    "Needs permission to see private details in every workspace it reaches."); active; description. The form's
    `forbidden` reads "Private details, or turning on a webhook that has them, need permission to see private
    details in every workspace it reaches." Patterns read back to the same checkboxes. On create, the page shows
    "Webhook created." and the secret in `ShownOnce` ("Copy it now: it isn't shown again.") with a link to the
    webhook's page; the secret is held only in the component. The webhook's page: the form, "Send a ping" (202 → "A
    ping is on its way; it shows below in a moment."), "Rotate the secret" (asks first: "The old secret stops working
    at once."; then shows the new one in `ShownOnce`), and recent attempts (`GET …/attempts`, `usePaged`, newest
    first: time, event, attempt, status code or error, duration, a "Succeeded"/"Failed" tag, the response's first
    line, or "Hidden: private details" when `private` and no response) with "Reload". Kind and action names come from
    the app's texts (`app.events.kind.<kind>`, `app.events.action.<action>`); an unknown one shows as it is.
11. **Library additions** (Task 1):
    - `GET /v1/event-types` → `[{kind, actions}]` from `EVENT_ACTIONS`, in its order, for any signed-in user (the
      library's vocabulary, no tenant data: no isolation test applies, as with `/v1/holidays/countries`); in
      `api/routes/events.py`, beside the event log.
    - `POST /v1/templates/describe` (`{template: <document>, locale}`) → `TemplateDescriptionOut {name, description,
      parameters}`: the document checked as `apply` checks it (422 with paths into `template`), its texts in `locale`,
      for any signed-in user, nothing written or read from the tenant.
    - `@open-scheduler/elements/fields` (new entry, no Bryntum: `form/fields.ts` imports only core): `buildField`,
      `CORE_FIELD_TYPES`, types `CoreFieldType`, `FieldSlot`, `FieldOptions`; with `package.json`'s `exports`, the
      Vite library entries, the app's tsconfig paths and Vitest aliases (kept in parity by `source-paths.test.ts`),
      and `package-exports.test.ts`.
    - `@open-scheduler/elements/plugins` gains `attachmentName`, `saveDownload` and `csvQuery(locale)` (`{ locale,
      delimiter: 'semicolon' }` under German, `{ locale }` otherwise), moved out of `builtin/csv-ui.ts`, which uses
      them.
    - Core's catalog (`js/core/src/i18n/{en,de}.json`): `value.invalid` selects on `reason` with a sentence for each
      reason these forms can meet (found by searching the services H1 calls for `"value.invalid"`: at least
      `duplicate_key`, `options_only_for_select`, `options_required`, `duplicate_option`, `settings_not_allowed`,
      `required_without_parent`, `missing_base_week`, `not_after_start`, `before_start_date`, `not_after_from`,
      `unknown_pattern`, `duplicate`), today's sentence as `other`.
12. **Plugins.** `GET /v1/plugins?locale=` as one card per server plugin: name, version, "Built in", and what it adds
    (permissions, field types, rule kinds, templates, notification channels, a UI module), each a count with its
    names. **Tenant panels** (`usePlugins` gains `panelsFor(scope)`; its `panels` stays the user ones) are grouped
    under the server plugin each `requires`, and ones that require none under "Other panels"; each links to
    `plugins/panels/:panel`, which mounts it with core's `mountSettingsPanel` (`{client, translator, locale}`), as
    part F's user panels.
13. **Data.** Three forms, each downloading through the `library` client (`parseAs: 'blob'`) and `saveDownload` with
    the server's file name (`attachmentName`), each query with `csvQuery(<UI language>)`: bookings (workspace; first
    and last day, this month by default, sent as `from` = the first day's start and `to` = the start of the day after
    the last, both in the workspace's time zone through core's `fromWallClock`; statuses as checkboxes, none checked
    sending none, which means every status), resources ("Every workspace's resources" or one workspace's), balances
    (a workspace, then one of its quotas from `GET /v1/quotas?workspace_id=`; a date, today by default). A refusal
    shows at its form (`time.window_too_large` at the last day). When the server's plugins lack `csv` (an instance can
    turn it off), the section says "CSV exports are turned off on this server." and shows no form.
14. **End-to-end** (Task 11, part G's harness, `chromium` project): Alice creates an empty workspace, exports it,
    and creates another from that file after a dry run; makes a resource type with a select field, a calendar with
    Bavaria's holidays whose preview of December names the 25th a holiday, and three resources (one is Bob, one has
    the select's value); creates a webhook and sees its secret once (not in the URL or storage), sends a ping; opens
    Plugins; downloads the bookings CSV (Playwright's download event: a `.csv` name and a header row); deletes the
    second workspace by typing its name. Every new section and form at 360 px in German without overflow or CSP
    violations (`admin-phone.spec.ts`).

## Review Focus

1. **Custom field values round trip:** a resource whose type has `select`, `number`, `date`, `boolean` and `text`
   fields, a plugin field with an editor, one without (JSON fallback) and one whose plugin is off (read-only, its value
   sent back unchanged); the body holds exactly the values; `field.*` errors at `fields.<key>` land at the field and
   take focus; switching the type keeps shared keys and drops the rest; an untouched edit sends no `fields`. Vitest.
2. **What a form doesn't show survives a save:** a webhook limited to a workspace the admin can't see (and one that's
   gone) keeps those ids after an edit of its URL; unchecking every visible workspace is refused, never `[]`; a
   resource type with a stored `gone.kind` definition (`settings: {}`) saves another row's change with that
   definition deep-equal to what was read. Vitest.
3. **Refusals that name a reason:** each `value.invalid` reason of decision 11 shows its own sentence; deleting a
   resource type, resource or calendar that's in use (`*.in_use`, the calendar's `used_by`); `resource.user_id_taken`;
   the calendar's codes at their fields (time zone without a parent, a second base week, overlapping hours, a
   duplicate week, an unknown region, overlapping exceptions, a cycle, too deep); `webhook.url_invalid`;
   `forbidden` for linking a person and for private details with their own sentences. The form keeps what was typed.
   Vitest per section.
4. **A calendar's time zone in the preview:** a calendar in `America/New_York` previewed with `TZ=Europe/Berlin`
   across both zones' daylight-saving changes (2026-03-08 and 2026-03-29); a calendar open around the clock (one
   interval for the month, split into days); an inheriting child (`time_zone: null`, the answer's zone used); a day
   shortened by an exception shows its hours and the exception's name. Vitest with faked answers.
5. **German output and destructive steps:** templates applied and CSVs downloaded with `locale: 'de'` (and the CSV's
   semicolons); the workspace's deletion needs its name typed, says what goes, and lands on the list with its status;
   the webhook secret after creating and rotating is in `ShownOnce` only, gone after leaving and coming back, and in
   neither storage, `history.state` nor the address. Vitest and the end-to-end test.

---

### Task 1: Ledger, library additions, navigation, routes, shared pieces

**Files:**
- Library (Python): `GET /v1/event-types` in `python/open-scheduler/src/open_scheduler/api/routes/events.py`,
  `POST /v1/templates/describe` in `api/routes/templates.py` (with a `describe` beside `apply` in
  `service/templates.py` or `service/template_apply.py`, reusing their document checks), `EventTypeOut` and
  `TemplateDescriptionIn`/`TemplateDescriptionOut` in `schemas.py`; `openapi.json` and `js/core/src/api/schema.ts`
  (`just gen-client`)
- Library (TS): create `js/elements/src/fields.ts` (the `./fields` entry) and `js/elements/src/download.ts`
  (`attachmentName`, `saveDownload`, `csvQuery`); modify `js/elements/src/plugins.ts` (exports them),
  `src/builtin/csv-ui.ts` (uses them), `js/elements/package.json` (`./fields`), the Vite config's entries, the
  app's `tsconfig.json` paths and `vitest.config.ts` aliases; `js/core/src/i18n/{en,de}.json` (`value.invalid` by
  reason)
- App: create `js/app-web/src/admin/custom-fields.tsx` (`CustomFields`), `src/admin/time-zone.tsx`
  (`TimeZoneField`), `src/admin/catalog.ts` (`readCatalog`); modify `src/admin/layout.tsx` (groups and the new
  sections), `src/routing/routes.tsx` (decision 2's paths, each a placeholder `Page` until its task),
  `src/plugins/load.tsx` (`panelsFor`), `src/api/types.ts` (core's `Schemas[...]` names used below),
  `src/styles/app.css` (the navigation's group headings), `src/i18n/{en,de}.json`
- Test: `python/open-scheduler/tests/api/test_event_types.py`, `python/open-scheduler/tests/api/test_template_describe.py`;
  `js/elements/test/download.test.ts`, the package's export and source-path tests; core's i18n parity test;
  `js/app-web/test/admin-scheduling-shell.test.tsx`, `test/custom-fields.test.tsx`, `test/time-zone.test.tsx`

**Interfaces:**
```ts
// @open-scheduler/elements/fields (new, Bryntum-free)
export { buildField, CORE_TYPES as CORE_FIELD_TYPES, type CoreType as CoreFieldType, type FieldSlot,
  type FieldOptions } from './form/fields';
// @open-scheduler/elements/plugins gains
export function attachmentName(header: string | null): string | undefined; // RFC 6266 filename*, then filename
export function saveDownload(blob: Blob, name: string): void;              // an <a download> in the document
export function csvQuery(locale: string): { locale: string; delimiter?: 'semicolon' };
// src/admin/layout.tsx
export type SectionGroup = 'people' | 'scheduling' | 'integrations';
export interface AdminSection { path: string; label: string; needs: 'tenant.admin'; group: SectionGroup }
// src/admin/custom-fields.tsx (decision 7): each editor in a [data-field="<name>.<key>"] with its label and error
export interface CustomFieldsHandle { read(): Record<string, unknown>; changed(): boolean }
export function CustomFields(props: { defs: readonly FieldDef[]; values: Readonly<Record<string, unknown>>;
  name: string; handle: Ref<CustomFieldsHandle>; readOnly?: boolean; errors?: Readonly<Record<string, string>> }):
  JSX.Element;
// src/admin/time-zone.tsx: a select of Intl.supportedValuesOf('timeZone') plus 'UTC'; `inherit` adds an empty first
// option with that label; with no defaultValue and no `inherit`, the browser's zone is chosen; a saved zone Intl
// doesn't list is still offered
export function TimeZoneField(props: { name: string; label: string; defaultValue?: string | null; inherit?: string;
  disabled?: boolean }): JSX.Element;
// src/admin/catalog.ts
export interface Catalog { resourceTypes: readonly ResourceTypeOut[]; calendars: readonly CalendarOut[];
  workspaces: readonly WorkspaceOut[]; actions: Readonly<Record<string, readonly string[]>>; cut: boolean }
export function readCatalog(library: ApiClient, signal: AbortSignal, want: { resourceTypes?: boolean;
  calendars?: boolean; workspaces?: boolean }): Promise<Catalog>; // workspaces with include=actions, every page's
// src/plugins/load.tsx: Plugins gains
panelsFor(scope: 'tenant' | 'workspace' | 'user'): readonly SettingsPanelContribution[];
```
```python
class EventTypeOut(_Out):
    kind: str
    actions: list[str]
class TemplateDescriptionIn(_In):
    template: dict[str, Any]
    locale: LocaleTag = "en"
class TemplateDescriptionOut(_Out):
    name: str
    description: str | None
    parameters: list[FieldDef]
# GET /v1/event-types -> list[EventTypeOut]; POST /v1/templates/describe -> TemplateDescriptionOut (200)
```

- [ ] **Step 1:** ledger `.superpowers/sdd/2026-12-08-m7h1-admin-scheduling/progress.md` (first line names this
  plan), decisions 1–14 and the plan review's dispositions as `Task 1: Ruling:` lines; set BASE in
  `private/scripts/build-m7h1-commits.py` to this plan's commit.
- [ ] **Step 2: failing tests:**
  - pytest: `GET /v1/event-types` lists every kind of `EVENT_ACTIONS` with its actions, in order; 401 without a user.
    `POST /v1/templates/describe`: a document with localized parameters gives German texts under `de` and English
    under `en`; a broken document gives 422 with paths under `template`; nothing is written (the tenant's tables
    unchanged); 401 without a user.
  - elements: `attachmentName` reads `filename*=UTF-8''…` before `filename="…"` and gives `undefined` for none;
    `saveDownload` clicks a link in the document with `download` set and revokes the URL later; `csvQuery('de')`
    and `csvQuery('en')`; `./fields` exports `buildField` and the names above, and importing it loads no Bryntum
    module (the export test); csv-ui's tests unchanged and green.
  - core: `value.invalid` with each reason gives its sentence in English and German, without a reason today's
    sentence; the catalog parity test.
  - `admin-scheduling-shell.test.tsx`: the navigation shows three groups with their headings and links in decision
    3's order, `aria-current` on the open one; each new path renders inside the layout; a non-admin sees part G's
    "only administrators" text on `/o/a/admin/resources`.
  - `custom-fields.test.tsx`: one editor per definition, found by its label (`getByLabelText`); `read()` returns each
    key's value (text, number, boolean, date, select); `changed()` is false untouched (an unset boolean read as
    `false` counts as unchanged) and true after an edit; a plugin type with a registered editor uses it; one without
    shows the JSON fallback and `ui.form.editor_missing`; a type whose plugin is off is read-only, notes
    `ui.form.field_unavailable` and `read()` gives its initial value; nothing is built before the plugins are ready;
    a `Form` around it shows a 422 at `["fields","size"]` at that field, `aria-invalid` on the editor's control,
    and focus there; editors are destroyed on unmount and rebuilt when `defs` change, keeping the values of keys
    both have.
  - `time-zone.test.tsx`: the browser's zone is chosen by default, `UTC` is offered, `inherit` adds an empty first
    option, a saved zone that `Intl` doesn't list is still offered.
- [ ] **Step 3:** run: FAIL.
- [ ] **Step 4:** implement; `just gen-client`.
- [ ] **Step 5:** run the new pytest files, `pnpm exec vitest run` in core, elements and app-web, `pnpm exec tsc
  --noEmit` in each, Biome: PASS. Snapshot `t1`; ledger `Task 1: complete`.

### Task 2: `FieldDefsEditor`

**Files:**
- Create: `js/app-web/src/admin/field-defs.tsx` (`FieldDefsEditor`, `fieldDefsOf`, `useFieldTypes`, `keyFrom`)
- Modify: `src/i18n/{en,de}.json` (type names `app.fieldType.<type>`, the editor's texts), `src/styles/app.css`
- Test: `js/app-web/test/field-defs.test.tsx`

**Interfaces:**
```ts
export interface FieldTypeOption { value: string; label: string; group?: string } // group: a plugin's name
export function useFieldTypes(): { types: readonly FieldTypeOption[]; problem: Problem | null; reload(): void };
export function keyFrom(label: string): string; // decision 6
// rows named `${name}.${i}.label|key|type|required|private|description|options|settings` (decision 6)
export function FieldDefsEditor(props: { name: string; legend: string; defaultValue: readonly FieldDef[];
  types: readonly FieldTypeOption[] }): JSX.Element;
// the body's list: a row untouched since it was read is its stored object; throws formProblem for settings that
// aren't a JSON object ('value.invalid' at `${name}.${i}.settings`); `v = l` → {value: v, label: l}, `l` → {l, l}
export function fieldDefsOf(data: FormData, name: string, stored: readonly FieldDef[]): FieldDef[];
```

- [ ] **Step 1: failing tests** (`field-defs.test.tsx`): `keyFrom` for "Serial number", "Größe (cm)", "2nd shift",
  "★" and a 100-character label; typing the label fills the key until the key is edited; a `select` shows the options
  area, others don't; a plugin type (`demo.ticket` from a faked `GET /v1/plugins`) is offered under its plugin and
  shows the settings area; `fieldDefsOf` round-trips a list with each kind of row (required, private, description,
  options in both line forms, settings); settings `[1]` or `not json` refused at its field; up, down and remove keep
  each row's typed values and rename the controls by index; a saved field shows the key hint; a 422 at
  `["field_defs",1,"options"]` and at `["field_defs",0,"key"]` lands at those controls inside a `Form`; Review
  Focus 2's `gone.kind` row (offered as itself, sent deep-equal while another row changes).
- [ ] **Step 2:** run: FAIL. **Step 3:** implement. **Step 4:** run the file, tsc, Biome: PASS. Snapshot `t2`; ledger.

### Task 3: Resource types

**Files:**
- Create: `js/app-web/src/admin/resource-types.tsx` (`ResourceTypesPage`, `ResourceTypePage`, `NewResourceTypePage`)
- Modify: `src/routing/routes.tsx`, `src/i18n/{en,de}.json`
- Test: `js/app-web/test/admin-resource-types.test.tsx`

The list: name (link), capacity unit, default capacity, calendar (its name, "None", or "A calendar that's gone"),
fields (count), Delete. The form: name, capacity unit (text; hint "Such as seats, hours or units."), default capacity
(a number above 0, decimals allowed), calendar (none or one, from `readCatalog`), description, and `FieldDefsEditor`.

- [ ] **Step 1: failing tests:** list rows and links; create sends `ResourceTypeIn` (an empty description is `null`,
  no calendar `null`) and goes to the new type's page; edit sends only what changed (`field_defs` only when the list
  differs) and, after a save, a change back is sent too; "Saved." focused; `resource_type.in_use` on Delete shows in
  the row and keeps it; a deletion moves focus to the next row's link, else the status line;
  `field.unknown_type` at `field_defs.0.type`; `value.invalid` `duplicate_key` with its sentence; a 404 page says the
  type is gone with a link back; `forbidden` shows core's text without part G's line.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS (file, tsc, Biome). Snapshot `t3`; ledger.

### Task 4: Resources

**Files:**
- Create: `js/app-web/src/admin/resources.tsx` (`ResourcesPage`, `ResourcePage`, `NewResourcePage`)
- Modify: `src/routing/routes.tsx`, `src/i18n/{en,de}.json`
- Test: `js/app-web/test/admin-resources.test.tsx`

The list (decision 4): search, a type filter ("Every type" or one), rows of name (link), type, capacity with the
type's unit, calendar ("The type's" when null), person (the member's name from `readAdminNames({members})`, "Former
member" when not found, nothing when null), Delete. The form: type (changing it rebuilds the fields), name, capacity
(on a new resource, empty means the type's default, shown as the placeholder; on an existing one it's required, since
the API keeps a capacity once set), calendar ("The type's calendar" or one), "This resource is a person" with part
G's `PersonPicker` (the picked member's name and "Remove"), description, and `CustomFields` for the type's
definitions under `fields`.

- [ ] **Step 1: failing tests:** search sends `q` after typing stops and the filter sends `resource_type_id`; "Show
  more" appends; create sends `ResourceIn` with `fields` from `CustomFields`, `capacity` left out when empty,
  `user_id` from the picker; edit sends only what changed (`fields` whole when `changed()`); clearing the person sends
  `user_id: null`; an emptied capacity on edit is refused at the field before sending; `resource.user_id_taken` at the
  person field; `forbidden` on linking a person with decision 7's sentence; `field.required` at `fields.<key>`;
  `resource.in_use` on Delete in the row; changing the type on a new resource keeps the shared key's value; Review
  Focus 1's cases; a 404 page.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS. Snapshot `t4`; ledger.

### Task 5: Calendars: list, name, parent, time zone, working weeks

**Files:**
- Create: `js/app-web/src/admin/calendars.tsx` (`CalendarsPage`, `CalendarPage`, `NewCalendarPage`),
  `src/admin/calendar-form.tsx` (`CalendarForm`, `calendarOf`), `src/admin/week-editor.tsx` (`WeekEditor`,
  `hoursIn`, `hoursOut`)
- Modify: `src/routing/routes.tsx`, `src/i18n/{en,de}.json`, `src/styles/app.css`
- Test: `js/app-web/test/admin-calendars.test.tsx`

**Interfaces:**
```ts
// controls named `weeks.${i}.from` (none for i = 0) and `weeks.${i}.days.${day}.${j}.start|end` (day: mon … sun)
export function WeekEditor(props: { name: string; defaultValue: readonly WeekPatternIn[] }): JSX.Element;
export function hoursIn(end: string): string;  // '00:00' as an end → '24:00'
export function hoursOut(end: string): string; // '24:00' → '00:00'
export function CalendarForm(props: { calendar?: CalendarOut; calendars: readonly CalendarOut[];
  onSave(body: CalendarIn | CalendarPatch): Promise<CalendarOut> }): JSX.Element; // re-bases on the answer
export function calendarOf(data: FormData): CalendarIn; // weeks (or [] in the two other ways), holidays, exceptions
```

- [ ] **Step 1: failing tests:** the list (name, parent, time zone or "Inherited"); a new calendar's defaults
  (decision 8) and its body; picking a parent switches a new calendar to "Inherit the parent's" and offers "Inherit
  from the parent" for the time zone, sending `weeks: []` and `time_zone: null`; "Open around the clock" sends
  `weeks: []`; the parent select leaves out the calendar itself; the first pattern has no date field, a second one
  requires one; adding and removing intervals; "Copy Monday to Tuesday–Friday"; an end of 00:00 sent as `24:00` and a
  stored `24:00` shown as 00:00; a day with no intervals is left out of `days`; refusals with their sentences:
  `required_without_parent` at `time_zone`, `missing_base_week` at the weeks, `calendar.hours_overlap` at its day,
  `calendar.duplicate_week` at `weeks.1.from`, `calendar.cycle` and `calendar.too_deep` at the parent;
  `calendar.in_use` on Delete with its `used_by` sentence; edit sends only the changed parts and re-bases after a
  save; a 404 page.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS. Snapshot `t5`; ledger.

### Task 6: Calendars: holidays, exceptions, preview

**Files:**
- Create: `js/app-web/src/admin/holidays-editor.tsx`, `src/admin/exceptions-editor.tsx`,
  `src/admin/calendar-preview.tsx` (`CalendarPreview`, `daysOf`)
- Modify: `src/admin/calendar-form.tsx`, `src/admin/calendars.tsx`, `src/i18n/{en,de}.json`
- Test: `js/app-web/test/admin-calendar-holidays.test.tsx`, `js/app-web/test/calendar-preview.test.tsx`

**Interfaces:**
```ts
export interface PreviewDay { date: string; hours: { start: string; end: string }[];
  reasons: { kind: 'off' | 'holiday' | 'exception'; name: string }[] }
// splits each interval at `zone`'s local midnights; dates `YYYY-MM-DD` in `zone`; only `from`'s month's days
export function daysOf(answer: WorkingTimeOut, month: string /* YYYY-MM */): PreviewDay[];
```

- [ ] **Step 1: failing tests:** countries named in the UI's language and sorted (German names under `de`); choosing
  a country reads its detail once and offers its regions and categories, with "public" checked on a new row;
  "Whole country" sends `subdivision: null`; no category checked leaves `categories` out; `observed` on by default;
  `calendar.unknown_region` at the row; an exception closed (no hours) or with hours, "Counts as" 0.5 and a stored
  0.25 kept; `calendar.exceptions_overlap` at `exceptions.1`; `before_start_date` with its sentence; the preview:
  `daysOf` for Review Focus 4's four cases; the table shows hours and reasons; "Next month" reads the next month's
  padded window; a save rereads it.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS. Snapshot `t6`; ledger.

### Task 7: Workspaces: list, an empty one, its page, export, delete

**Files:**
- Create: `js/app-web/src/admin/workspaces.tsx` (`AdminWorkspacesPage`, `AdminWorkspacePage`),
  `src/admin/new-workspace.tsx` (`NewWorkspacePage`, the "Empty" choice here), `src/admin/delete-workspace.tsx`
- Modify: `src/routing/routes.tsx`, `src/i18n/{en,de}.json`
- Test: `js/app-web/test/admin-workspaces.test.tsx`

- [ ] **Step 1: failing tests:** the list from `include=actions` over two pages (each page's actions kept); the empty
  list's hint; "Empty" sends `WorkspaceIn` (time zone the browser's by default) and goes to its page; the page sends
  only what changed and re-bases; without `admin` the fields and buttons are disabled with the sentence; "Download
  template" reads `…/template` with `resources` as checked and saves `<name>.json` through `saveDownload` (a name
  with `/` and `:` made safe); "Delete this workspace": the dialog lists what goes, "Delete" stays disabled until the
  name is typed exactly, Cancel keeps everything, a confirmed delete lands on the list with "Workspace {name}
  deleted." focused; a 404 page; a created workspace the admin can't view shows decision 9's sentence.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS. Snapshot `t7`; ledger.

### Task 8: Workspaces from a template

**Files:**
- Modify: `js/app-web/src/admin/new-workspace.tsx` (the two template choices, "Check" and "Create"),
  `src/i18n/{en,de}.json`
- Test: `js/app-web/test/admin-new-workspace.test.tsx`

- [ ] **Step 1: failing tests:** installed templates listed with their descriptions (`locale` the UI's language);
  none installed reads "No templates are installed." and that choice is disabled; a template's parameters rendered by
  `CustomFields` and sent under `parameters`; samples on by default and sent as `samples`; Check and Create send
  `locale: 'de'` under German; "Check" sends `dry_run: true` and shows the workspace's name and each warning
  (`template.time_skipped`'s text, its path, "Left out"); "Create" sends `dry_run: false` and goes to the new
  workspace's page; a 422 at `["parameters","team"]` lands at that field, at
  `["template","booking_types",0,"name"]` in the summary with its path; `reference.not_found` for a gone template; a
  file: `describe` is called with the document and the UI's language, its parameters shown, the document sent as
  `template`; describe's 422 at the file field; a file that isn't JSON, or is JSON but not an object, is refused at
  the file field before any request; changing the choice clears the last check's result.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS. Snapshot `t8`; ledger.

### Task 9: Webhooks

**Files:**
- Create: `js/app-web/src/admin/webhooks.tsx` (`WebhooksPage`, `WebhookPage`, `NewWebhookPage`),
  `src/admin/event-picker.tsx` (`EventPicker`, `patternsOf`), `src/admin/workspace-picker.tsx`
  (`WorkspacePicker`, `workspaceIdsOf`)
- Modify: `src/routing/routes.tsx`, `src/i18n/{en,de}.json` (`app.events.kind.*`, `app.events.action.*`)
- Test: `js/app-web/test/admin-webhooks.test.tsx`, `js/app-web/test/event-picker.test.tsx`

**Interfaces:**
```ts
// checkboxes named `events`; "Every event" is `*`; a kind's "All" is `<kind>.*` and disables its actions
export function EventPicker(props: { types: readonly EventTypeOut[]; defaultValue: readonly string[];
  error?: string }): JSX.Element;
export function patternsOf(data: FormData): string[]; // `*` alone when checked; a kind's `.*` replaces its actions
// "Every workspace" or "Chosen workspaces"; saved ids the admin can't see are listed, checked, as decision 10 says
export function WorkspacePicker(props: { name: string; workspaces: readonly { id: string; name: string }[];
  defaultValue: readonly string[]; error?: string }): JSX.Element;
export function workspaceIdsOf(data: FormData, name: string): string[]; // throws formProblem for "Chosen" with none
```

- [ ] **Step 1: failing tests:** `EventPicker` reads `['*']`, `['booking.*','resource.created']` back to the same
  checkboxes and `patternsOf` gives them back; checking "All" disables that kind's actions; an unknown kind or action
  shows as itself; none checked is refused at the picker; Review Focus 2's workspace cases; the list's summaries;
  create sends `WebhookIn` and shows the secret once in `ShownOnce` with the link, nothing in `sessionStorage`,
  `localStorage`, `history.state` or the address; leaving and coming back shows no secret; edit sends only what
  changed and never `secret`, and re-bases; "Every workspace" sends `workspace_ids: []`; `forbidden` with decision
  10's sentence; Ping shows its status; Rotate asks ("The old secret stops working at once."), then shows the new
  secret; attempts rows (succeeded, failed, private and hidden, the response's first line) with "Show more" and
  "Reload"; `webhook.url_invalid` at `url`, `value.invalid` `unknown_pattern` at the picker with its sentence; Delete
  in the list row; a 404 page.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS. Snapshot `t9`; ledger.

### Task 10: Plugins and Data

**Files:**
- Create: `js/app-web/src/admin/plugins.tsx` (`AdminPluginsPage`, `TenantPanelPage`), `src/admin/data.tsx`
  (`DataPage`)
- Modify: `src/routing/routes.tsx`, `src/i18n/{en,de}.json`
- Test: `js/app-web/test/admin-plugins.test.tsx`, `js/app-web/test/admin-data.test.tsx`

- [ ] **Step 1: failing tests:** a card per server plugin with version, "Built in" and its additions; a tenant panel
  registered through a test `PluginHost` is linked under the server plugin it `requires` (one without under "Other
  panels") and mounts on its page with no `workspaceId`, unmounting on leave; user and workspace panels aren't listed
  there; an unknown panel id is the not-found page; a failed `GET /v1/plugins` shows the retry. Data: each form's
  request (its query parameters through `csvQuery`: `locale: 'de'` with `delimiter: 'semicolon'` under German;
  bookings' `from` and `to` for a workspace in `America/New_York` are that zone's midnights with
  `TZ=Europe/Berlin`; two checked statuses sent as a list; resources without `workspace_id` for "Every workspace's";
  balances' quotas read for the chosen workspace), the download saved with the server's file name through
  `saveDownload` (spied); `time.window_too_large` at the last day and `forbidden` at its form; without `csv` among
  the server's plugins the section says exports are off and shows no form.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS. Snapshot `t10`; ledger.

### Task 11: End-to-end tests and docs

**Files:**
- Create: `js/e2e/tests-app/admin-scheduling.spec.ts`
- Modify: `js/e2e/tests-app/admin-phone.spec.ts` (the new sections and forms at 360 px in German),
  `js/e2e/tests-app/admin.ts` (helpers as needed), `docs/self-hosting.md` ("The screens": the Scheduling and
  Integrations groups), `docs/getting-started.md` (`GET /v1/event-types`, `POST /v1/templates/describe`,
  `@open-scheduler/elements/fields`, the download helpers, `value.invalid`'s reasons), `docs/specs/2026-12-06-m7-app.md`
  (§10: part H in two batches, decision 2's paths), `docs/roadmap.md` (M7 row: "Part H1 done (…)"),
  `python/open-scheduler-app/tests/test_self_hosting_docs.py` (the new screens named)
- Test: the specs above; the docs test

- [ ] **Step 1:** write the end-to-end tests of decision 14 (split into tests of their own, `test.slow()` where long;
  names suffixed by the retry, as part G) and the docs test's new phrases; run: FAIL where the docs lack them.
- [ ] **Step 2:** write the docs; run everything: `just lint`, `just test`, `just test-pg`, `just e2e-app`, `just
  e2e`, `just e2e-ui-only`, `just e2e-examples`: PASS. Snapshot `t11`; ledger `Task 11: complete`.

### After the tasks

The Fable review of the whole batch (Review Focus above, verbatim), re-grading, ONE fix pass (each fix RED→GREEN, the
suite green), then the commits (one per task plus the fixes, built from the snapshots, signed off by tony158, no other
trailer), `private/scripts/scan_push.py`, a fast-forward push, the ledger's backup and memory.

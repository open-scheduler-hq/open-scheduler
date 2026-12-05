# M4 Part E: Templates Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Execution method chosen by the owner:** native (implemented in one session). Then a sub-agent on the Fable model
> reviews and tests the whole batch thoroughly, **before anything is committed**. The findings are fixed, and only then
> is the batch committed to `main` and pushed.

**Goal:** Part E of M4: templates. A template is one JSON document that, applied, makes a ready workspace in one
write, with a dry run; plugins ship template packs; a workspace exports back into a template that applies again
(spec §1.4 done-when 11 and 12, §13).

**Architecture:**

- **Joining a write (the prerequisite).** Today every service call is a transaction of its own, and a service call
  inside `session.write()` raises `RuntimeError` (M4 part A, review I3). Part E lets a service call join a write of
  the same `Context` that is running in its thread: no BEGIN, commit, event numbering or listeners of its own. A
  read joins any operation of the same context, so it sees the write's changes. `Context.savepoint()` (and the public
  `SchedulerSession.savepoint()`) runs a part of a write that can fail alone: on an exception it rolls back to a
  SAVEPOINT and drops the events recorded since. A joined `write(dry_run=True)` is such a savepoint, always rolled
  back. A write of another context (another user) is still refused at once.
- **The format** is pure code in a new package, `open_scheduler/templates/`: `document.py` checks a document's
  structure, refs and parameters without a database (`check_document`); `substitute.py` makes the substitutions
  (`$param`, localized text, `$relative`, `$ref`) item by item while applying. Pack templates are checked with
  `check_document` at startup.
- **Packs:** the hook `templates()` returns `Template(name, document)`; `Plugins.templates` holds each checked
  document by name; `GET /v1/plugins` lists them; `GET /v1/templates` and `GET /v1/templates/{template_id}` read them.
- **Applying:** `service/template_apply.py` (`Loader`) runs inside one `ctx.write(dry_run=...)` and calls the services
  as the user (`session.workspaces.create`, `session.nodes.create`, …), so every check they make applies and every
  record they make records its event. Each item's errors come back with paths into the document; sample bookings run
  one by one in savepoints, and a sample that a rule or the capacity check rejects is left out with a warning.
  Calendars, resource types and resources may match the tenant's records by `id` or `external_id`.
- **Exporting:** `service/template_export.py` (`Exporter`) reads a workspace's setup through the services as the
  user, in one read, and writes it in the format: tenant-wide records with their `id`, workspace-scoped ones with refs
  made from their names. Applying an export in its own tenant gives a workspace whose export equals the first.
- `Templates` (`service/templates.py`) is the session's face for all four: `list`, `get`, `apply`, `export`. Routes are
  in `api/routes/templates.py`.

**Tech Stack:** Python 3.11+, FastAPI, SQLAlchemy 2 (SAVEPOINT through `Session.begin_nested()`, on SQLite inside our
`BEGIN IMMEDIATE` and on PostgreSQL), Pydantic 2, Hypothesis (already a test dependency); `just gen-client` for the
TypeScript client. No new dependency.

**Spec:** `docs/specs/2026-12-03-m4-plugins-data-out.md`: §1.4 done-when 11 and 12, §2.4–§2.5 (`templates` in the
listing and the hook), §13, §14, §15 part E, §16 (templates), §17 (guide §15), §18, §19. Parts A to D are on `main`.

## Global Constraints

- The format is `format: 1` and its sections take the API's input shapes (spec §18): an item is the input model's
  JSON with the substitutions, refs where the API takes ids under the names the spec gives (`type`, `calendar`,
  `parent`, `booking_types`, `nodes`, `resource`), and no `workspace_id` on workspace-scoped items.
- Matching shared records reads with the tenant filter; a record is never created with an id a template gives (spec
  §13.2, §19).
- Applying is one write: everything or nothing, the dry run included (no rows, no events, no jobs, no live update).
  Only sample bookings are best effort (spec §13.3, §19).
- Applying asks what doing it by hand asks: `tenant.admin` first, then every check each service makes (spec §19).
- Exports never hold bookings, per-subject allowances, grants, role assignments or the users resources are; private
  field values only as the user may read them (spec §13.4).
- Limits (spec §13.1): 1 MiB, 1,000 items per section, 500 bookings. Ours, to keep a hostile document from costing a
  500: 50 parameters, values nested at most 64 deep, at most 1,000 tree nodes in all.
- Tenancy: every new route gets a tenant-isolation check and a privacy probe, on SQLite and PostgreSQL
  (`CLAUDE.md` §4.12; `test_tenant_isolation.py`, `test_privacy_sweep.py`).
- English and German: template errors use existing codes (`value.invalid` with a `reason`, `reference.not_found`,
  the services' codes), so no new message is expected; `test_message_codes.py` says if one is. The demo's pack has
  both languages.
- Python: ruff, pyright strict; `just lint` clean; `just gen-client` leaves no diff. No real template packs (M8).

## Review Focus

1. **Hand-written documents with mistakes:** a ref of the wrong kind or to a later calendar, a `$param` for an
   optional parameter left out inside a list, localized text with a key that isn't a locale, a `$`-object inside
   `metadata` (kept as it is), an unknown `$`-key, values nested a thousand deep. Expected: a 422 whose path names the
   exact spot, never a 500.
2. **Applying twice, and applying an export elsewhere:** an external id on a workspace-scoped item is taken the second
   time; another tenant's ids and external ids; a resource that matches but is of another type. Expected: a 422 at
   the item's path (not a 409 without one), and nothing of another tenant read, used or shown.
3. **Time:** `$relative` on the days the clocks change (02:30 on the spring day in Berlin, 02:30 on the autumn day),
   a workspace zone far from the server's, `24:00`; samples that land on a weekend or a holiday. Expected: the first
   moment the clocks show that time; such samples left out with a warning, never failing the apply.
4. **Everything or nothing:** a failure at the last item (an assignment the user may not make) after hundreds of
   records; a rejected sample on PostgreSQL followed by more samples; a dry run with samples. Expected: nothing left
   behind, no event numbered, no job queued; after a rejected sample the transaction carries on.
5. **Export privacy and fidelity:** a workspace admin without `resource.view_private`; allowances and grants; a
   blocked period naming a resource's node, without resources; a group under a resource's node; plugin field types
   and plugin rules; two records with the same name. Expected: no private value the user can't read; unique refs; a
   document that applies again and exports the same.

---

### Task 1: Service calls join an open write

**Files:**
- Modify: `python/open-scheduler/src/open_scheduler/service/context.py` (`read`, `write`, `savepoint`, the nesting
  messages), `service/events.py` (`mark`, `rewind`), `service/__init__.py` (`SchedulerSession.savepoint`, the
  `write` and `read` docstrings), `docs/getting-started.md` (§13's "Routes" paragraph)
- Test: `python/open-scheduler/tests/service/test_joined_writes.py` (new),
  `python/open-scheduler/tests/service/test_session_api.py` (the two nesting tests change)

**Interfaces:**
- Produces:
  - `Context.write(*, dry_run=False)`: inside a write of the same context in this thread, yields that write's session
    and does nothing else (no begin, commit, `append_pending`, listeners); with `dry_run=True` there, the block runs
    in a savepoint that is always rolled back. Inside a read, or inside another context's operation: `RuntimeError`,
    as before.
  - `Context.read()`: inside any operation of the same context, yields its session (a read inside a write sees the
    write's changes); inside another context's write: `RuntimeError`, as before.
  - `Context.savepoint() -> ContextManager[OSSession]`: only inside a write of this context (else `RuntimeError`);
    SAVEPOINT; flushes at the end; on an exception rolls back to it, drops the events recorded since, and re-raises.
  - `SchedulerSession.savepoint()`: the same, for plugins.
  - `events.mark(s) -> int`, `events.rewind(s, mark) -> None`: the pending events' count, and dropping those after it.

- [ ] **Step 1: Write the failing tests** (`db` fixture: SQLite and PostgreSQL):
  - two service calls inside `session.write()` commit together: a workspace and a booking type in it; a raise after
    them rolls both back; the event log gets both events, numbered at the one commit, in order, and nothing before it
    (`events.list` from another session sees no event until the block ends)
  - a service read inside the write sees what the write made (`session.workspaces.get(id)` of a workspace made in it)
  - a service call inside a read joins it; a write inside `session.read()` still raises `RuntimeError`
  - another context's write in the same thread still raises at once (Bob's session inside Alice's write), within 2 s
  - `session.savepoint()`: a booking that the capacity check rejects inside it (`Conflict`) leaves the write usable
    on PostgreSQL; the writes before and after it commit; the rejected one's events aren't in the log; a raise inside a
    savepoint that isn't caught still rolls the whole write back; outside a write it raises `RuntimeError`
  - a joined `bookings.create(..., dry_run=True)` inside a write keeps nothing of the dry run and everything else
  - in `test_session_api.py`: "a service call inside a write is refused at once" becomes "a service call inside a
    write joins it": the plugin's note and the booking's deletion commit together, and with a raise neither does;
    "a service read inside a write is refused" becomes "it sees the write's changes"

Run: `cd python && uv run pytest -p no:cacheprovider open-scheduler/tests/service/test_joined_writes.py
open-scheduler/tests/service/test_session_api.py` — Expected: FAIL (`RuntimeError: a write can't start inside…`).

- [ ] **Step 2: Implement.** In `context.py`:

```python
def _own(self, write: bool) -> OSSession | None:
    """This context's operation running in this thread, if it's one a call may join: any of its operations for a
    read, only its write for a write."""
    outer = _operation.get()
    if outer is None or outer.info.get(CONTEXT_KEY) is not self:
        return None
    return outer if (not write or outer.info.get(WRITE_KEY)) else None

@contextmanager
def write(self, *, dry_run: bool = False) -> Generator[OSSession]:
    joined = self._own(write=True)
    if joined is not None:  # a service called inside this session's write: one transaction (M4 spec §13.3)
        if dry_run:
            with self._rolled_back(joined):
                yield joined
        else:
            yield joined
        return
    _refuse_nesting(write=True)
    ...  # unchanged

@contextmanager
def savepoint(self) -> Generator[OSSession]:
    s = self._own(write=True)
    if s is None:
        raise RuntimeError("savepoint() runs inside this session's write()")
    mark = events.mark(s)
    nested = s.begin_nested()
    try:
        yield s
        s.flush()
    except BaseException:
        nested.rollback()
        events.rewind(s, mark)
        raise
    nested.commit()
```

`_rolled_back(s)` is `savepoint()`'s body with `nested.rollback(); events.rewind(s, mark)` after the flush instead of
the commit. `read()` yields `self._own(write=False)` when there is one and otherwise keeps today's path. Update
`_NESTED_WRITE` and `_NESTED_READ`: they now name the case that is left ("inside another user's session" and "a write
inside a read"). In `events.py`: `mark(s) = len(pending(s))`; `rewind(s, mark)` deletes `pending(s)[mark:]`. A job
queued inside a rolled-back savepoint leaves `jobs.queued(s)` true: the worker wakes for nothing, which is harmless
(note it in the docstring). The per-operation caches in `s.info` (role assignments, the users of resources, private
types, event facts, authorization answers) are shared by joined calls: they cache facts about records by id, and a
join never deletes; a role assignment made in the write isn't seen by later checks in it, which can only refuse more.
Say so in `write`'s docstring. In §13 of the guide, the "Routes" paragraph: service calls inside `session.write()`
join it, and `session.savepoint()` runs a part that may fail alone.

- [ ] **Step 3: Run** the two files, then `just test` — Expected: PASS.

### Task 2: The template format

**Files:**
- Create: `python/open-scheduler/src/open_scheduler/templates/__init__.py`, `templates/document.py`
- Test: `python/open-scheduler/tests/templates/__init__.py`, `tests/templates/test_document.py`

**Interfaces:**
- Produces (in `open_scheduler.templates`):
  - constants `FORMAT = 1`, `MAX_BYTES = 1_048_576`, `MAX_ITEMS = 1_000`, `MAX_BOOKINGS = 500`,
    `MAX_PARAMETERS = 50`, `MAX_DEPTH = 64`, `MAX_RELATIVE_DAYS = 3_660`
  - `SECTIONS = ("calendars", "resource_types", "resources", "tree", "booking_types", "quotas", "blocked_periods",
    "assignments", "bookings")`; `KINDS: dict[str, str]` (section → the kind its refs name: `calendar`,
    `resource_type`, `resource`, `node`, `booking_type`, `quota`, `blocked_period`, `assignment`, `booking`);
    `SHARED = frozenset({"calendars", "resource_types", "resources"})`
  - `check_document(document: object, *, field_types: Mapping[str, CustomFieldType] | None = None) -> list[Issue]`:
    every issue's path starts with `"template"`; all issues, not the first
  - `Refs = dict[str, tuple[str, tuple[str | int, ...]]]` and `refs_of(document) -> Refs` (ref → its kind and path)
  - `localized(value: object, locale: str) -> object`: a localized text's pick (the locale by `i18n.pick`, then
    English, then the first given); any other value as it is
  - `parameter_defs(document: Mapping[str, Any], locale: str) -> list[FieldDef]`
  - `is_substitution(value: object) -> bool`: an object with a key that starts with `$`

The rules `check_document` holds (every issue is `value.invalid` with the `reason` named, unless said otherwise):

| What | Reason |
|---|---|
| not an object; a section not a list; an item, a tree node or `workspace` not an object | `dict_type`, `list_type` |
| over 1 MiB as compact UTF-8 JSON (`{"max_bytes": MAX_BYTES}`), at `template` | `too_large` |
| `format` other than 1, at `template.format` | `unknown_format` |
| a key other than `format`, `name`, `description`, `parameters`, `workspace` and the sections | `extra_forbidden` |
| `name` or `workspace` missing | `missing` |
| a section over 1,000 items, `bookings` over 500, `parameters` over 50, over 1,000 tree nodes (`{"max_length"}`) | `too_long` |
| a value nested deeper than 64 | `too_deep` |
| `ref` not `^[A-Za-z0-9_.-]{1,100}$`; given twice (at the second) | `ref_pattern`, `duplicate_ref` |
| `{"$ref": x}` naming no ref; naming one of another kind where the kind is known (`{"expected": kind}`) | `unknown_ref`, `ref_kind` |
| a calendar's `parent` naming a later calendar | `ref_order` |
| `{"$param": x}` naming no parameter | `unknown_param` |
| `$relative` anywhere but `start` and `end` of `blocked_periods` and `bookings` | `relative_not_allowed` |
| `$relative` not `{"days": int, "time"?: "HH:MM"}` with `|days| ≤ 3660`, time `00:00`–`24:00` | `relative` |
| an object with a `$`-key that isn't exactly one of `$ref`, `$param`, `$relative` | `unknown_substitution` |
| at `name`, `label`, `description` or `private_label`: an object that isn't 1–50 locale tags to strings | `localized_text` |
| `id` on an item of a workspace-scoped section; `workspace_id` on any item | `id_not_allowed`, `extra_forbidden` |
| a tree node with keys beyond `ref`, `label`, `resource`, `children` | `extra_forbidden` |
| parameters: each localized in English, then `FieldDef` and `validate_field_defs` (paths under `template.parameters`) | their codes |

Where refs name a kind (paths relative to the item, `*` any index): `calendars` `parent` → calendar;
`resource_types` `calendar`; `resources` `type` → resource type, `calendar`; tree nodes `resource`; `booking_types`
`rules.*.booking_types.*`; `quotas` `booking_types.*` and `allowances.*.subject` → resource; `blocked_periods`
`booking_types.*`, `nodes.*` → node; `bookings` `type`, `resources.*` and `resources.*.resource`. Elsewhere (custom
field values, a plugin rule's `params`), a `$ref` gives the id of whatever it names. Nothing inside `metadata` is
looked at: it's kept as it is. Localized text isn't looked for inside `fields`, `params` and `settings` (values, not
text).

- [ ] **Step 1: Write the failing tests:** the spec's example document passes; one test per row of the table, each
  asserting the exact path and reason (`template.booking_types.1.rules.0.booking_types.0`, …); several mistakes give
  several issues; a `$ref` inside `metadata` and a `{"en": …}` inside `fields` are left alone; a document nested 10,000
  deep (`metadata` included) gives `too_deep`, not `RecursionError`; `localized({"de": "Raum", "en": "Room"}, "de-AT")`
  is `"Raum"`, `localized({"fr": "Salle"}, "de")` is `"Salle"`; `parameter_defs` in German. A Hypothesis property:
  `check_document` never raises on any JSON value (`st.recursive` of JSON scalars, lists and dicts).

Run: `cd python && uv run pytest -p no:cacheprovider open-scheduler/tests/templates/test_document.py` — Expected:
FAIL (module missing).

- [ ] **Step 2: Implement** `document.py`: one walker with an explicit stack (no recursion, so depth is counted, not
  hit), carrying each value's path, the section, the path inside the item, and whether it's inside `metadata` (skip)
  or inside `fields`/`params`/`settings` (no localized text). Refs are collected first (`refs_of`), then every `$ref`
  is checked against them. Locale tags: `^[A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{1,8})*$`.

- [ ] **Step 3: Run** — Expected: PASS.

### Task 3: Substitutions

**Files:**
- Create: `python/open-scheduler/src/open_scheduler/templates/substitute.py`
- Test: `python/open-scheduler/tests/templates/test_substitute.py`

**Interfaces:**
- Consumes: Task 2's `localized`, `is_substitution`, the place tables.
- Produces:
  - `@dataclass(frozen=True) class Substitution: locale: str; parameters: Mapping[str, object]; today: date;
    zone: ZoneInfo; refs: Mapping[str, uuid.UUID]; known: frozenset[str]` (`known`: every ref of the document)
  - `Substitution.item(value: Mapping[str, object], path: tuple[str | int, ...]) -> dict[str, object]`: a copy with
    every substitution made: `$param` → the value, and when it's not given (or None) the property or list element is
    left out; localized text at the text keys → the pick; `$relative` → the UTC ISO time; `$ref` → the id as a string.
    `metadata` is copied as it is. A `$ref` to a ref of the document not made yet raises `ValidationFailed` with
    `value.invalid`, reason `ref_order`, at its path.
  - `relative_time(spec: Mapping[str, object], today: date, zone: ZoneInfo) -> datetime`:
    `localtime.at(today + timedelta(days=days), hours * 60 + minutes, zone)` (a time in a gap: when the clocks jump;
    twice: the first)

- [ ] **Step 1: Write the failing tests:** each substitution; a missing optional parameter drops the property and the
  list element; a parameter's value that looks like a substitution (`{"$ref": "x"}` given as a JSON parameter value)
  is kept as given, never substituted; `$relative` on 2027-03-28 at 02:30 Europe/Berlin is 01:00 UTC (the jump), on
  2027-10-31 at 02:30 is 00:30 UTC (the first), `24:00` is the next day's midnight, in America/St_Johns too;
  `metadata` with `$param` inside is copied unchanged; `ref_order`. Hypothesis: for any localized text and locale,
  the pick is one of the given strings.

Run: `cd python && uv run pytest -p no:cacheprovider open-scheduler/tests/templates/test_substitute.py` — Expected:
FAIL.

- [ ] **Step 2: Implement** `substitute.py` with the same stack walker as Task 2 (iterative, building the copy).

- [ ] **Step 3: Run** — Expected: PASS.

### Task 4: Template packs and their listing

**Files:**
- Modify: `plugins/declarations.py` (`Template`), `plugins/spec.py` (`templates` hookspec), `plugins/manager.py`
  (collecting and checking, `D` TypeVar), `plugins/__init__.py` (export), `schemas.py` (`PluginOut.templates`,
  `TemplateName`, `TemplateSummaryOut`), `service/__init__.py` (`SchedulerSession.templates`, `plugins()` fills
  `templates`), `api/app.py` (include the router)
- Create: `service/templates.py`, `api/routes/templates.py`
- Test: `tests/plugins/test_templates_hook.py`, `tests/api/test_templates_api.py`; entries in
  `tests/api/test_tenant_isolation.py` and `tests/api/test_privacy_sweep.py`

**Interfaces:**
- Consumes: Task 2's `check_document`, `localized`, `parameter_defs`.
- Produces:
  - `@dataclass(frozen=True) class Template: name: str; document: Mapping[str, Any] | Path` (from
    `open_scheduler.plugins`); hook `templates() -> list[Template]`
  - `Plugins.templates: dict[str, dict[str, Any]]`: each pack template's document, a JSON copy, by name
  - `TemplateName = Annotated[str, StringConstraints(pattern=r"^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$", max_length=64)]`
  - `TemplateSummaryOut(_Out): id: str; name: str; description: str | None; parameters: list[FieldDef]` (localized)
  - `PluginOut.templates: list[str]`
  - `Templates(ctx, session)` with `list(locale: str) -> list[TemplateSummaryOut]` (by id) and
    `get(template_id: str) -> dict[str, Any]` (`NotFound`); `SchedulerSession.templates`
  - `GET /v1/templates?locale=` → `list[TemplateSummaryOut]`; `GET /v1/templates/{template_id}` → the document
    (`dict[str, Any]`), 404 `not_found`; both for any signed-in user

- [ ] **Step 1: Write the failing tests:** startup refuses (`PluginError` naming the plugin and the template) a name
  outside the plugin's namespace, two templates with one name, a `Path` that isn't a file, a file that isn't UTF-8
  JSON or is over 1 MiB, a `Mapping` with a value JSON can't hold, and a document with structure issues (the message
  names the first issues' paths); parameters may use the plugin's own field types; a `Mapping` changed after startup
  doesn't change the stored copy. `GET /v1/plugins` lists `templates`; `GET /v1/templates` gives English and German
  summaries; `GET /v1/templates/{id}` gives the document as given; 404 for an unknown id and 422 for a malformed one;
  401 without a user. Both routes in `CHECKS` (the same answer for both tenants: packs belong to the server) and in
  `PROBES` (no marker: packs hold no tenant data).

Run: `cd python && uv run pytest -p no:cacheprovider open-scheduler/tests/plugins/test_templates_hook.py
open-scheduler/tests/api/test_templates_api.py` — Expected: FAIL.

- [ ] **Step 2: Implement.** In `_collect`, after field types (parameters may use them):

```python
self.template_declarations: tuple[tuple[str, Template], ...] = tuple(self._declared("templates", Template, "template"))
_check_unique(self.template_declarations, "template")
self.templates: dict[str, dict[str, Any]] = {
    template.name: _checked_template(plugin, template, self.field_types)
    for plugin, template in self.template_declarations
}
```

`_checked_template` reads a `Path` (`read_bytes()`, at most `MAX_BYTES`, `json.loads`), copies a `Mapping` through
`json.loads(json.dumps(...))`, runs `check_document` and raises `PluginError` with up to five issues as
`<path>: <code> (<reason>)`. Then `just gen-client`.

- [ ] **Step 3: Run** both files, `open-scheduler/tests/api/test_tenant_isolation.py`,
  `open-scheduler/tests/api/test_privacy_sweep.py` and `open-scheduler/tests/test_openapi_drift.py` — Expected: PASS.

### Task 5: Applying a template in one write

**Files:**
- Create: `service/template_apply.py`, `open_scheduler/validation.py`
- Modify: `service/templates.py` (`apply`), `schemas.py` (`TemplateApplyIn`, `TemplateWarningOut`,
  `TemplateAppliedOut`), `api/routes/templates.py` (`POST /v1/templates/apply`), `api/problems.py` (uses
  `validation.body_issues`)
- Test: `tests/service/test_template_apply.py`, `tests/api/test_templates_api.py`; isolation and privacy entries

**Interfaces:**
- Consumes: Task 1's joined writes; Tasks 2–4.
- Produces:
  - `body_issues(error: ValidationError, body: object) -> list[Issue]` in `open_scheduler.validation`: what
    `api/problems._pydantic_item` does today (the codes kept, `reason`, the path through `_body_path`), moved so the
    loader and the API share it; `_pydantic_item` calls it
  - `TemplateApplyIn(_In): template: TemplateName | dict[str, Any]; parameters: dict[str, Any] = {};
    locale: LocaleTag = "en"; dry_run: bool = False; samples: bool = True` (`LocaleTag`: a string type in
    `schemas.py` with the pattern of `api/routing.Locale`, which is then built on it)
  - `TemplateWarningOut(_Out): path: list[str | int]; code: str; params: dict[str, Any]; left_out: bool`
  - `TemplateAppliedOut(_Out): workspace: WorkspaceOut; refs: dict[str, uuid.UUID]; warnings:
    list[TemplateWarningOut]; dry_run: bool`
  - `Templates.apply(data: TemplateApplyIn) -> TemplateAppliedOut`; `POST /v1/templates/apply`: 201, or 200 with
    `dry_run` (documented like `POST /bookings`)
  - `Loader(session: SchedulerSession, ctx: Context, document: dict[str, Any], data: TemplateApplyIn).run()`
  - `Loader._made(model: type[M], section: str, raw: Mapping[str, Any], path: Path_) -> tuple[M, Back]`: the item
    substituted, renamed and validated (errors at its path), with `Back = Callable[[Path_], Path_]`, which maps the
    input model's paths back to the item's
  - `Loader._at(path: Path_, back: Back)`: a context manager that raises an item's errors at its place
  - `Loader._remember(ref: str, id: uuid.UUID)`: the ref's id into `refs`, and into the substitution's refs

- [ ] **Step 1: Write the failing tests** (service and API; SQLite and PostgreSQL), with a template that has every
  section but `bookings`:
  - it applies: the workspace in its zone; a calendar and its child (`parent`); a type using it; resources with
    fields; a tree three deep in the document's order; booking types with rules, among them an overlap rule naming
    itself and one naming the next type (made, then given its rules); a quota with an allowance whose subject is a
    resource's ref; a blocked period with `$relative` times naming a group's node; an assignment of `member` to
    `everyone`, which makes the missing presets; `refs` holds every ref with its id; the events are in the log in
    document order
  - `$param` and the locale: `{"seats": 8}` lands in the capacity, `locale="de"` picks the German names, a missing
    optional parameter leaves its property out; `parameters` checked as fields: 422 at `parameters.seats`
    (`field.required`, `field.invalid_type`) and `field.unknown` at `parameters.extra`
  - one write: an assignment of `owner` by a user who holds `tenant.admin` and `workspace.admin` but not every
    permission of `owner` fails 403 at the end, and nothing is left: every table's row count, the event log's last
    number and the jobs table (a webhook registered, so events would queue deliveries) unchanged, and a commit
    listener (`db.add_commit_listener`) never called
  - the dry run: 200, the same `refs` and `workspace` answer, nothing left (as above)
  - errors point into the document: a bad duration rule at `template.booking_types.0.rules.0.min`, a field definition
    at `template.resource_types.0.field_defs.0.key`, a quota with no booking types at `template.quotas.0.booking_types`
    (the API key `booking_type_ids` mapped back), a node with neither label nor resource at `template.tree.1.children.0`
    (`node.invalid_kind`), a workspace-scoped external id taken (applying twice) as 422 `external_id.taken` at
    `template.booking_types.0.external_id`, Task 2's issues at their paths, an unknown pack id as
    `reference.not_found` at `template`
  - permissions: 403 without `tenant.admin`; 403 for a role with `tenant.admin` but no workspace rights (spec §19)
  - API: `POST /v1/templates/apply` with a pack id and with a document; a body over 1 MiB of document is 422
    `too_large`; `CHECKS` (another tenant's ids in the document are unknown there: `reference.not_found` at the
    item's path for ids, nothing of acme's changed) and `PROBES` (Frank: 403)

Run: `cd python && uv run pytest -p no:cacheprovider open-scheduler/tests/service/test_template_apply.py
open-scheduler/tests/api/test_templates_api.py` — Expected: FAIL.

- [ ] **Step 2: Implement** `template_apply.py`. The shape:

```python
Path_ = tuple[str | int, ...]
# Template keys where the API takes ids: the item's key → the input model's (spec §13.1).
RENAMES: dict[str, dict[str, str]] = {
    "calendars": {"parent": "parent_id"},
    "resource_types": {"calendar": "calendar_id"},
    "resources": {"type": "resource_type_id", "calendar": "calendar_id"},
    "quotas": {"booking_types": "booking_type_ids"},
    "blocked_periods": {"booking_types": "booking_type_ids", "nodes": "node_ids"},
    "bookings": {"type": "booking_type_id"},
}


class Loader:
    def run(self) -> TemplateAppliedOut:
        self._ctx.authorize("tenant.admin", None)
        self._check_parameters()  # validate_values, paths ("fields", k) → ("parameters", k)
        with self._ctx.write(dry_run=self._data.dry_run):
            workspace = self._workspace()  # sets self._sub: zone and today from the workspace's time_zone
            for section in ("calendars", "resource_types", "resources"):
                self._shared(section)
            self._tree()
            self._booking_types()  # pass 1: rules without $ref; pass 2: update(rules=...) where they had refs
            self._quotas()  # then each quota's allowances
            self._blocked_periods()
            self._assignments()  # roles.presets() once, then role_assignments.create per item
            if self._data.samples:
                self._bookings()  # Task 7
            return TemplateAppliedOut(workspace=workspace, refs=self._refs, warnings=self._warnings,
                                      dry_run=self._data.dry_run)

    @contextmanager
    def _at(self, path: Path_, back: Callable[[Path_], Path_] = lambda p: p) -> Iterator[None]:
        """Errors of one item, at its place in the document."""
        try:
            yield
        except ValidationFailed as error:
            raise ValidationFailed([_moved(i, ("template", *path), back) for i in error.issues]) from error
        except (ExternalIdTaken, UserIdTaken, AssignmentExists) as error:
            where = {ExternalIdTaken: ("external_id",), UserIdTaken: ("user_id",)}.get(type(error), ())
            raise ValidationFailed([Issue(error.code, ("template", *path, *where), dict(error.params))]) from error
```

An item is made in three steps: `self._sub.item(raw, path)`; the template keys renamed to the API's (`ref` and `id`
dropped, `workspace_id` added for workspace-scoped sections; an overlap rule's `booking_types` →
`booking_type_ids`; a booking's `resources` entries: a bare id → `{"resource_id": id}`, `{"resource", "amount"}` →
`{"resource_id", "amount"}`); `Model.model_validate(api)` inside `_at`, a `ValidationError` turned into issues with
`body_issues(error, api)` and mapped back by the same table. The tree is made depth-first with
`nodes.create(ws, NodeIn(parent_id=..., label=... | resource_id=...))`, positions from the order. Every item's `ref`
goes in through `_remember`, which also replaces `self._sub` (`dataclasses.replace`) with the new refs. Shared
sections in this task always create (an `id` is dropped); Task 6 adds matching.

- [ ] **Step 3: Run** both files, the isolation and privacy files, `test_openapi_drift.py` after `just gen-client`,
  and the API's error tests (`open-scheduler/tests/api/test_conventions.py`, `test_unstorable_input.py`, which cover
  the moved `body_issues`) — Expected: PASS.

### Task 6: Records shared by the tenant

**Files:**
- Modify: `service/template_apply.py` (`_shared`, `_match`)
- Test: `tests/service/test_template_matching.py`; the isolation entry of `POST /v1/templates/apply`

**Interfaces:**
- Consumes: Task 5's `Loader`.
- Produces: `Loader._match(section, item, path) -> uuid.UUID | None`: the tenant's record the item names by `id` or
  `external_id`, read through the services (`calendars.get`, `resource_types.get`, `resources.get`; their `list` with
  `external_id=`), so the tenant filter applies.

The rules (spec §13.2): a match is used as it is: nothing about it changes, and the item's other properties aren't
checked against it; no match creates the record with a new id (the given `id` dropped, the `external_id` kept); an
`id` and an `external_id` that match different records are 422 `value.invalid`, reason `match_conflict`, at the item;
an `id` that isn't a UUID is 422 at `…id` (reason `uuid_parsing`); a resource that matches but whose type isn't the
item's `type` is 422, reason `matched_type_differs`, at `…type`.

- [ ] **Step 1: Write the failing tests:** a match by id and by external id (the record unchanged, no event for it,
  its id in `refs`); both naming one record; `match_conflict`; another tenant's id and external id: a new record with
  a new id in this tenant, the other tenant's record unchanged and unread (its name appears in no answer); a pack with
  external ids applied twice makes one Person type and one set of people; `matched_type_differs`; a calendar matched
  by id used as a new type's calendar; a matched resource's node in the new tree.

Run: `cd python && uv run pytest -p no:cacheprovider open-scheduler/tests/service/test_template_matching.py` —
Expected: FAIL.

- [ ] **Step 2: Implement** `_match` and use it in `_shared` before creating.

- [ ] **Step 3: Run** it, Task 5's tests and `test_tenant_isolation.py` — Expected: PASS.

### Task 7: Sample bookings, best effort

**Files:**
- Modify: `service/template_apply.py` (`_bookings`)
- Test: `tests/service/test_template_samples.py`

**Interfaces:**
- Consumes: Task 1's `Context.savepoint()`; Task 5's `Loader`, `TemplateWarningOut`.
- Produces: `Loader._bookings()`; `warnings` in the answer.

```python
def _bookings(self) -> None:
    for index, raw in enumerate(self._document.get("bookings", [])):
        path: Path_ = ("bookings", index)
        data, back = self._made(BookingIn, "bookings", raw, path)
        try:
            with self._ctx.savepoint(), self._at(path, back):  # an error of the template fails the apply
                written = self._session.bookings.create(data)
        except Conflict as error:  # a rule or the capacity check rejected it: left out (spec §13.3)
            self._warnings.append(TemplateWarningOut(path=["template", *path], code=error.code,
                                                     params=dict(error.params), left_out=True))
            continue
        self._warnings += [TemplateWarningOut(path=["template", *path], code=w.code, params=w.params,
                                              left_out=False) for w in written.warnings]
        if isinstance(raw.get("ref"), str):
            self._remember(raw["ref"], written.id)
```

- [ ] **Step 1: Write the failing tests** (SQLite and PostgreSQL; the clock fixed):
  - samples are made, at their `$relative` times in the workspace's zone, `ref`s in `refs`
  - a sample over a duration rule's maximum is left out: a warning `left_out: true` with its path, code and params;
    the samples after it are made; its events aren't in the log
  - two samples on one room at once: the second is left out with `booking.conflict`'s code
  - a sample that a `warn` rule flags is made, with a warning `left_out: false`
  - applied on a Friday, a sample at `{"days": 1, "time": "10:00"}` under a working-time rule with the weekend off is
    left out; applied on a Wednesday it's made
  - a sample with a field value its type refuses fails the apply (422 at `template.bookings.0.fields.x`): only
    rejections by rules and capacity are best effort
  - `samples: false` makes none; a dry run with samples leaves nothing
  - Review Focus 3: applied on 2027-03-27 in Berlin, a sample at `{"days": 1, "time": "02:30"}` starts at 01:00 UTC

Run: `cd python && uv run pytest -p no:cacheprovider open-scheduler/tests/service/test_template_samples.py` —
Expected: FAIL.

- [ ] **Step 2: Implement** `_bookings` as above.

- [ ] **Step 3: Run** it and Tasks 5–6's tests — Expected: PASS.

### Task 8: Exporting a workspace, and the round trip

**Files:**
- Create: `service/template_export.py`
- Modify: `service/templates.py` (`export`), `api/routes/templates.py` (`GET /v1/workspaces/{workspace_id}/template`)
- Test: `tests/service/test_template_export.py`, `tests/templates/test_round_trip.py`, `tests/api/test_templates_api.py`;
  isolation and privacy entries

**Interfaces:**
- Consumes: Task 1's joined reads; Tasks 5–7 (applying, for the round trip).
- Produces:
  - `Templates.export(workspace_id: uuid.UUID, *, resources: bool = False, locale: str | None = None)
    -> dict[str, Any]`: needs `workspace.admin`
  - `GET /v1/workspaces/{workspace_id}/template?resources=false&locale=` → the document
  - `ref_for(name: str, kind: str, taken: set[str]) -> str`: the name folded to ASCII (NFKD, marks dropped),
    lowercased, runs of other characters as `_`, at most 60 characters, the kind when nothing is left; `_2`, `_3`, … when
    taken

What the export holds (spec §13.4), in the template's keys, each item the input model's JSON (`model_dump(mode="json",
by_alias=True, exclude_defaults=True)` of the input model made from the read), ids as refs:

| Section | Items |
|---|---|
| `workspace` | name, time zone, description, metadata |
| `calendars` | the calendars of the exported types (and resources), with their parents, parents first; `id`, `external_id` |
| `resource_types` | the types of the tree's resources; `id`, `external_id`, `calendar` |
| `resources` | with `resources=true`: the tree's resources, `id`, `external_id`, `type`, `calendar`, fields as the user reads them, no `user_id` |
| `tree` | groups; with `resources=true`, resource nodes too; without, a group under a resource's node moves up to its place; nodes get a `ref` only when a blocked period names them |
| `booking_types` | all, by `ref`; an overlap rule's ids as refs; no `external_id` |
| `quotas` | all, without allowances or grants; their types as refs; no `external_id` |
| `blocked_periods` | all, times in UTC; without resources, one naming a resource's node is left out |

`name` and `description` are the workspace's; `parameters` is `[]`; no `assignments` or `bookings`. With `locale`,
every name, label, description and private label is written as `{"<locale>": text}`.

- [ ] **Step 1: Write the failing tests:**
  - the export of a known workspace equals an expected document (types, a self-naming overlap rule, a plugin rule
    and a plugin field type, a quota with an allowance and a grant that don't appear, two types named "Room" as
    `room` and `room_2`, "Räume" as `raume`)
  - Review Focus 5: an admin without `resource.view_private` gets the resources without the private field; a blocked
    period on a resource's node is left out without resources and kept with them; a group under a resource's node
    moves up without resources
  - 403 for a viewer, 404 for an unknown workspace; `CHECKS` (another tenant's workspace: 404) and `PROBES` (Frank,
    admin of the clinic without `resource.view_private`: no marker in the export with resources)
  - the round trip: apply an export in the same tenant; the new workspace's export equals the first; no type,
    calendar or resource is added
  - Hypothesis (`max_examples=25` on SQLite, 5 on PostgreSQL; a fresh tenant per example): templates built from
    strategies (calendars with parents, types with field definitions, resources with values, a nested tree, booking
    types with duration, notice and overlap rules, quotas, blocked periods on groups) apply; their export `E1`, applied
    again in the same tenant, exports `E2 == E1`; a dry run of any of them leaves the row counts as they were

Run: `cd python && uv run pytest -p no:cacheprovider open-scheduler/tests/service/test_template_export.py
open-scheduler/tests/templates/test_round_trip.py` — Expected: FAIL.

- [ ] **Step 2: Implement** `Exporter` in one `ctx.read()` (the services' reads join it): every page of each list,
  refs given in section order (calendars, types, resources, nodes, booking types, quotas, blocked periods), then the
  sections built; `just gen-client`.

- [ ] **Step 3: Run** both files, `test_templates_api.py`, the isolation and privacy files and
  `test_openapi_drift.py` — Expected: PASS.

### Task 9: The demo's pack

**Files:**
- Create: `examples/fastapi/src/demo_host/templates/meeting_rooms.json`
- Modify: `examples/fastapi/src/demo_host/plugin.py` (`templates()`), `examples/fastapi/src/demo_host/seed.py` (the
  "Meeting rooms" workspace from the template), `examples/fastapi/README.md`
- Test: `examples/fastapi/tests/test_plugin.py` (part E), `examples/fastapi/tests/test_seed.py`

**Interfaces:**
- Consumes: Tasks 4–8.
- Produces: the pack template `demo.meeting_rooms`; `SeedReport.workspaces["Meeting rooms"]`.

The document: name "Meeting rooms" / "Besprechungsräume", a description in both; the parameter `seats` (number,
required); the workspace "Meeting rooms" in Europe/Berlin; the calendar "Office hours" (Monday to Friday, 08:00–18:00,
`external_id` `demo.office_hours`); the type "Room" (`demo.room`, capacity in seats); Room A and Room B
(`demo.room_a`, `demo.room_b`, capacity `$param seats`) under the group "Building A"; the booking type "Meeting" in
30-minute steps, at most 4 hours (`duration`), within office hours (`working_time`); `member` for `everyone`; two
samples: tomorrow 10:00–11:00 in Room A and the day after 14:00–15:30 in Room B.

- [ ] **Step 1: Write the failing tests:**
  - done-when 11, in the demo: `GET /v1/plugins` lists `demo.meeting_rooms`; `GET /v1/templates?locale=de` gives
    "Besprechungsräume" with "Plätze pro Raum"; a dry run with `{"seats": 8}` is 200 and leaves nothing; the apply is
    201, and the timeline of the new workspace for the next days shows the samples that landed on working days, the
    others are warnings
  - done-when 12, on the seed: Alice exports Vacation with `resources=true` and applies it; the new workspace has the
    same booking types (names, rules, privacy), quotas, tree and people (the same resource ids), and the tenant still
    has one Person type
  - the seed makes "Meeting rooms" from the template, its samples relative to `--today` (the seed applies with a
    `Scheduler` on the same database whose clock is `--today` at noon in Berlin), and Room A and Room B have 8 seats

Run: `cd examples/fastapi && uv run pytest -p no:cacheprovider tests/test_plugin.py tests/test_seed.py` — Expected:
FAIL.

- [ ] **Step 2: Implement** the JSON file, `DemoPlugin.templates()` returning
  `[Template("demo.meeting_rooms", Path(__file__).parent / "templates" / "meeting_rooms.json")]`, the seed step and
  its summary line, and the README's walk-through (the template routes, and where the demo's workspace comes from).

- [ ] **Step 3: Run** both files, then `just e2e --reporter=line` (the seed has one workspace more) — Expected: PASS.

### Task 10: The docs, the roadmap, and everything run

**Files:**
- Modify: `docs/getting-started.md` (§15: Templates), `python/open-scheduler/tests/test_docs.py`, `docs/roadmap.md`

- [ ] **Step 1: Write the failing test:** `test_docs.py` counts the new example and asserts §15 says: the format's
  sections and its four substitutions (`$ref`, `$param`, localized text, `$relative`), `format: 1`, the limits,
  `templates()` and `Template`, `GET /v1/templates`, `POST /v1/templates/apply` with `dry_run` and `samples`, "one
  write", that samples a rule rejects are left out with a warning, matching by `id` or `external_id` within the tenant
  and never creating with a given id, `GET /v1/workspaces/{id}/template` with `resources`, what an export leaves out,
  and the round trip.

Run: `cd python && uv run pytest -p no:cacheprovider open-scheduler/tests/test_docs.py` — Expected: FAIL.

- [ ] **Step 2: Write** §15 with a runnable example: a `RoomsPlugin` whose `templates()` gives the meeting rooms
  template (the demo's, inline), listed, applied with `seats` as a dry run and then for real, the timeline showing the
  samples, the workspace exported and applied again. The roadmap: M4 done (part E, with the plan's and guide's links).

- [ ] **Step 3: Run everything:** `just lint`; `just gen-client` (no diff); `just test`;
  `OS_TEST_POSTGRES_VERSION=15 just test-pg open-scheduler/tests -m postgres -p no:cacheprovider`, then 19;
  `just e2e --reporter=line` — Expected: all pass.

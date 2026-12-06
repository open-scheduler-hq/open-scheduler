# M7 Part A: Notifications Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Execution method chosen by the owner:** native (implemented in one session). Then a sub-agent on the Fable model
> reviews and tests the whole batch thoroughly, **before anything is committed**. The findings are fixed, and only then
> is the batch committed to `main` and pushed.

**Goal:** Part A of M7. The library learns who should hear about what: events carry their write; notices are made
from booking and series events for the people concerned and the approvers; channels (a plugin hook) deliver them,
each recipient seeing only what the API would show them; the inbox is core's own channel, with its endpoints; hosts
give group members and preferences through new optional hooks (spec §1.4 done-when 1–2, §2, §12's first item, §13's
notification lines). Revised after its independent review.

**Architecture:**

- **Events gain `write`** (`os_event.write_id`, indexed, migration `0011`): `append_pending` gives every event of one
  write the same new UUID; `event_out` sets `EventOut.write`, which the log, handlers and webhook payloads share.
- **Declarations** (`plugins/declarations.py`): `NoticeKind`, `NoticeDraft`, `NoticeContext`, `NotificationChannel`,
  `Delivery`, `RenderedTexts`. Hookspecs: `notice_kinds()`, `notification_channels()`. The registry checks names
  (`<plugin>.<x>`; channels at most 56 characters, so `notices.<channel>` fits `os_job.kind`'s 64; `inbox` reserved)
  and lists them in `PluginOut`.
- **Host hooks** (`hooks.py`): optional protocols `UserDirectory` (`group_members`, `all_users`), `PermissionHolders`
  (`permission_holders`), `NotificationPreferences` (`notice_channels`).
- **Holders** (`service/holders.py`) and **the shared check** (`Visibility.may`): who holds a permission in a
  workspace; whether a user may act on a booking or series as the endpoints check it, with an event's facts when the
  subject is gone.
- **Notices** (`service/notices.py`; tables `os_notice`, `os_notice_recipient`, migration `0012`):
  - `queue_notices`, called by `append_pending` after the handlers when notices are on, queues one `notices.make` job
    per write whose events some notice kind hears (payload: the write id).
  - `notices.make` runs in two phases: **reads and every hook call with no write open** (the write's events, each
    kind's drafts, audiences resolved to candidates, actor and library ids dropped, each candidate checked through the
    hooks, the cap), then **one write** that stores the notices, their recipients and every delivery job, so a crash
    loses nothing and a rerun adds nothing.
  - `notices.<channel>` (one core kind per channel, with its retries and a lane per channel): `get_user`, the subject
    as the recipient may see it now (three levels), the texts rendered from that cut subject, then `deliver`.
  - **Fail closed:** the `notices.*` kinds live in a core map the scheduler adds only when
    `isinstance(hooks, UserLookup)` (so not with `hooks=None`), never in `Plugins.job_kinds` (plugins can't queue
    them); `queue_notices` queues only then. Each run checks it again and raises `Retry` if not.
- **The built-in plugin `notices`** (`notices/builtin.py`, in `BUILTIN_PLUGINS`): the spec's kinds, the series rules.
- **Texts** (`notices/texts.py`): titles and lines per kind in `i18n/{en,de}.json`, `{name}` placeholders, dates in
  the recipient's zone with names from the same files.
- **Inbox API** (`api/routes/notices.py`): `GET /v1/notices`, `GET /v1/notices/count`, `POST /v1/notices/read`.
- **Retention:** `notice_retention` (default 90 days) on `create_app` and `Scheduler`, pruned by the worker's
  maintenance and `open-scheduler events prune`; the engine's `OPEN_SCHEDULER_NOTICE_RETENTION`.
- **Start-up logs:** `create_app` warns once when notices are on and the hooks lack `get_user` (nothing will be
  delivered) or `UserDirectory` (groups and everyone reach no one).
- **Client:** `openapi.json` and core's `schema.ts` regenerated; no TS code.

**Tech Stack:** Python 3.11+, SQLAlchemy 2.1, Alembic, FastAPI, pluggy, pytest, Hypothesis. No new dependency.

**Spec:** `docs/specs/2026-12-06-m7-app.md`: §1.3 (A), §1.4 done-when 1–2, §2 (all), §12 (notifications), §13
(getting-started's notifications, CLAUDE.md §4.1's row), §15 decisions 9–10 and 18. Also M3 §4 (visibility), §5
(events), §7 (jobs, webhooks); M4 §2 (plugins), §4 (jobs and handlers), §9 (messages); M6 §2.5 (users seen).

## Global Constraints

- Library only: nothing of the app. Every new hook is optional; hosts without them behave as before, except that
  notices need `get_user` to be made and delivered (spec §2.6).
- Tenant isolation: the notice tables are tenant-scoped (`TenantScoped`); every new endpoint joins
  `tests/api/test_tenant_isolation.py`'s `CHECKS` and `tests/api/test_privacy_sweep.py`'s probes (CLAUDE.md §4.12).
- Both databases: every test runs on SQLite and on PostgreSQL (`just test-pg`); the migrations go up and down on both.
- Nothing private leaves through a notice that the recipient couldn't read through the API (spec §2.5): not the
  subject, not the comment, not the type's name, not the rendered texts. A notice never stores a copy of a booking.
- Names: plugins' notice kinds and channels are `<plugin>.<x>`; the built-in plugin `notices` uses `booking.*` and
  `series.*` for its kinds; `inbox` is core's channel. Channel names at most 56 characters.
- Texts: English and German for every built-in kind, key parity checked (`test_i18n.py`).
- Existing suites: hosts with `get_user` (the test `HeaderHooks`, the examples) now make notices; fixtures keep the
  `notices` plugin on, and tests that count jobs account for `notices.make`.
- Style: ruff, pyright strict, 120 columns; docstrings as the code around them.

## Decisions made while planning (ledgered as rulings in Task 1)

1. **Notices are made by a core job, not an event handler:** a handler's session acts as `plugin:<name>` without the
   hooks (M4 §4.2), but recipients must be checked through them. `append_pending` queues `notices.make` per write, as
   it queues webhook deliveries; the built-in plugin only declares the kinds.
2. **One `notices.make` job per write:** the series rules need the write's other events, and one job reads them
   together. The payload is the write id; the events are read by `write_id` (indexed).
3. **Drafts carry audiences:** a kind's `make` returns `NoticeDraft(subject_kind, subject_id, audiences, comment)`,
   `audiences` a tuple of `"people"`, `"approvers"` and explicit user ids; the core resolves each its own way and
   unites the recipients (so `booking.cancelled` reaches the people and, while requested, the approvers, in one
   notice). The draft's kind is the declaring `NoticeKind`'s name. A plugin can't skip the checks.
4. **Texts use `{name}` placeholders only** in Python (a subset of ICU): the server has no ICU formatter, and PyICU is
   a heavy native dependency. The registry checks, at start, that a notice kind's texts (`notice.<kind>.title`,
   `notice.<kind>.line.<n>`) exist in English and use only the placeholders the kind's values offer.
5. **Dates in texts** are formatted by our code in the recipient's zone (`Delivery.texts(locale, time_zone)`), with
   `date.days` and `date.months` as `|`-separated strings and patterns per language in the i18n files. No Babel.
6. **The inbox is a column, not a channel job:** `os_notice_recipient.inbox` (true unless preferences say otherwise).
   It counts as the channel `inbox` for preferences; `PluginOut` doesn't list it (it's no plugin's).
7. **`write_id` is nullable** for events written before migration `0011`; `EventOut.write` is null for them.
8. **Holders read assignments directly:** roles holding the permission, assignments tenant-wide or in the workspace,
   users named, groups through `group_members`, everyone through `all_users`, plus `permission_holders`. Approvers'
   candidates are holders of `booking.approve`, plus, among the booking's people, holders of `booking.self_approve`
   (`decide` lets an involved user approve with it). Every candidate is still checked through `authorize`.
9. **The check is the endpoints' own, in `Visibility`:** `Visibility.may(action, target, *, facts=None)` asks view
   then the action, as `_act` does for bookings, and for a series as its endpoint does (the series itself, then each
   occurrence it targets); `_act` uses it. With `facts` (from `event_facts.asked`, as the log reads them) it checks a
   subject that is gone. It lives in `Visibility` because `access` is imported by `context` (no cycle).
10. **Preferences are asked once per recipient and notice** (`notice_channels(tenant, user, kind)`), in phase 1; an
    unknown channel name in the answer is ignored with a debug log.
11. **No floods, precisely:** a booking event is dropped only when its series' event in the same write itself makes a
    notice (so cancelling or deleting one occurrence alone, which also writes `series.updated` of `excluded`, still
    notifies). A write that ends one series and creates its successor (a schedule edit, `_reschedule`) makes one
    `series.changed` about the new series, not `series.deleted` plus `series.booked_for_you`.
12. **Levels at delivery:** `full` (the subject as `GET` gives it, redacted), `private` (the private block; for a
    series, its time span and resources with the label, as a private block), `ids`. Texts are rendered from the cut
    subject; the comment only where `Visibility.comments` allows; the type's name only at `full`; at `ids`, the
    workspace's name and the actor's name are kept only if the recipient may view the workspace.
13. **Hookless writers make no notices:** writes through the CLI or a plugin job on a scheduler without `get_user`
    queue no `notices.make` (they couldn't check recipients). Documented; the app's processes all have hooks.
14. **Inbox order** is by the source event's `seq`, then kind; `actor_name` is the display name from `get_user`, else
    "Open Scheduler" for library ids and the id itself for unknown users; inbox texts use the `locale` and `time_zone`
    query parameters (default `en`, `UTC`).
15. **Lanes:** a delivery job's lane is `notices.<channel>`, so a hanging channel holds one worker thread.
16. **`notices.make` gives up** when the write's events were pruned; a delivery gives up when its recipient row is
    gone.

## Review Focus

1. **Private details through every path:** a sick-leave booking (private type) whose recipient loses
   `booking.view_private` or whose type becomes private between making and delivery; a comment on a decline the
   recipient may not see; a booking deleted before delivery. The channel's `Delivery` (subject, texts, comment,
   type name) and the inbox (`title`, `lines`, `subject`) hold nothing the recipient couldn't read through the API,
   checked with marker strings as `test_privacy_sweep.py` does. Expected: Tasks 7–8.
2. **Series and writes:** a weekly series approved at once → one `series.approved`; one occurrence approved, cancelled
   or deleted alone → its booking notice; a series created as requested → `series.requested`; a pattern edit → one
   `series.changed`; a schedule edit (`_reschedule`) → one `series.changed`. Expected: Task 5.
3. **The wrong process:** `hooks=None`, hooks without `get_user`, and a bare worker: no `notices.make` queued or
   claimed; plugins can't queue `notices.*`. Expected: Task 4.
4. **Recipients at the edges:** the actor never; one person in three roles gets one; groups and everyone with and
   without a directory; `self_approve` for one's own booking; `booking.cancelled` while requested reaching people and
   approvers in one notice; a candidate `get_user` doesn't know; 1,001 candidates. Expected: Tasks 3–5.
5. **Crashes and repeats:** `notices.make` run twice stores and queues nothing new; a crash after phase 1 (no write)
   repeats it whole; one channel retrying while another succeeds. Expected: Tasks 4 and 7.

Each line gets its test in the task that owns the code.

---

### Task 1: Ledger, and `write` on events

**Files:**
- Create: `.superpowers/sdd/2026-12-06-m7a-notifications/progress.md` (git-ignored), `private/scripts/snapshot-m7a.sh`,
  `storage/migrations/versions/0011_event_write.py`, `tests/service/test_event_write.py`
- Modify: `storage/models.py` (`Event.write_id`, index), `service/events.py` (`append_pending`), `schemas.py`
  (`EventOut.write`), `service/event_reads.py` (`event_out`), `openapi.json`, `js/core/src/api/schema.ts`

**Interfaces:**
- Produces: `Event.write_id: uuid.UUID | None`; `EventOut.write: uuid.UUID | None`.

- [ ] **Step 1:** The ledger (first line names this plan), decisions 1–16 as rulings, and the spec's amendment of
  §2.4–§2.7 (this plan's review) noted; the snapshot script (as `snapshot-m6d.sh`, for this workspace).
- [ ] **Step 2:** Tests first: one write's events share a `write`; two writes differ; the log's reader, a handler's
  event and a webhook's payload carry it; an event from before the migration reads with `write` null; the migration up
  and down on both databases. Run: FAIL.
- [ ] **Step 3:** The code; `just gen-client`. Run: PASS; the whole suite green. Snapshot 1.

### Task 2: Declarations, hooks and the registry

**Files:**
- Create: `tests/plugins/test_notice_declarations.py`
- Modify: `plugins/declarations.py`, `plugins/spec.py`, `plugins/manager.py`, `plugins/__init__.py` (exports),
  `hooks.py`, `schemas.py` (`PluginOut.notice_kinds`, `channels`; `NoticeKindOut`), `service/__init__.py`
  (`SchedulerSession.plugins`), `openapi.json`, `schema.ts`

**Interfaces:**
- Produces:
  - `NoticeKind(name: str, events: tuple[str, ...], make: Callable[[NoticeContext], Sequence[NoticeDraft]],
    email_default: bool = False, values: tuple[str, ...] = ())` (`values`: the placeholders its texts may use, beyond
    the common ones: `actor`, `workspace`, `type`, `start`, `end`, `comment`);
  - `NoticeDraft(subject_kind: Literal["booking", "series"], subject_id: uuid.UUID, audiences: tuple[str, ...],
    comment: str | None = None, values: Mapping[str, str] = {})` (`audiences`: `"people"`, `"approvers"`, user ids);
  - `NoticeContext(event: EventOut, write: Sequence[EventOut], session: OSSession, scheduler: Scheduler)`;
  - `NotificationChannel(name: str, deliver: Callable[[Delivery], None], retries: tuple[timedelta, ...] =
    WEBHOOK_RETRIES, jitter: float = 0.1)`;
  - `Delivery(notice_id: uuid.UUID, kind: str, recipient: User, level: Literal["full", "private", "ids"], subject:
    BookingOut | SeriesOut | PrivateBookingOut | None, workspace_id: uuid.UUID | None, workspace_name: str | None,
    actor_name: str | None, comment: str | None, texts: Callable[[str, str], RenderedTexts])`;
    `RenderedTexts(title: str, lines: tuple[str, ...])`;
  - `Plugins.notice_kinds: dict[str, NoticeKind]`, `Plugins.notice_kind_plugins: dict[str, str]`,
    `Plugins.channels: dict[str, NotificationChannel]`;
  - `hooks.UserDirectory`, `hooks.PermissionHolders`, `hooks.NotificationPreferences` (runtime-checkable);
  - `PluginOut.notice_kinds: list[NoticeKindOut]` (`name`, `email_default`), `PluginOut.channels: list[str]`.

- [ ] **Step 1:** Tests first, with test plugins: kinds and channels collected and listed; each refusal names the
  plugin (`PluginError`): a name without the plugin's prefix, `inbox`, a channel over 56 characters, a duplicate, a
  kind hearing no events, a non-callable `make` or `deliver`, a bad schedule; the exemption for the plugin named
  `notices` (tested with a stand-in plugin of that name; the real one comes in Task 5); the protocols recognized on a
  host's hooks, and `JwtHooks` implementing none of them. Run: FAIL.
- [ ] **Step 2:** The code. Run: PASS. Snapshot 2.

### Task 3: Holders and the shared check

**Files:**
- Create: `service/holders.py`, `tests/service/test_holders.py`, `tests/service/test_visibility_may.py`
- Modify: `service/visibility.py` (`may`), `service/bookings.py` and `service/series.py` (their action checks through
  `may`), `service/__init__.py` (`Scheduler.holders`)

**Interfaces:**
- Consumes: Task 2's protocols.
- Produces: `holders(ctx: Context, s: OSSession, workspace_id: uuid.UUID, permissions: Collection[str]) -> set[str]`
  (holders of any of them); `Scheduler.holders(tenant_id, workspace_id, permission) -> set[str]`;
  `Visibility.may(action: str, target: BookingOut | SeriesOut, *, facts: BookingFacts | None = None) -> bool`.

- [ ] **Step 1:** Tests first: holders tenant-wide and in the workspace; another workspace's not counted; a role
  without the permission; groups with and without `UserDirectory`; everyone; `permission_holders` added; library ids
  dropped; tenant isolation. `may`: agrees with the approve, decline and cancel endpoints for every preset × private
  or not × own or not × `self_approve` (a table test), for a booking and for a series with one occurrence changed
  alone; with an event's facts for a deleted booking. Run: FAIL.
- [ ] **Step 2:** The code; the endpoints' own tests still pass. Run: PASS. Snapshot 3.

### Task 4: The notice machinery

**Files:**
- Create: `service/notices.py`, `storage/migrations/versions/0012_notices.py`, `tests/service/test_notices_make.py`
- Modify: `storage/models.py` (`Notice`, `NoticeRecipient`), `service/events.py` (`append_pending` calls
  `queue_notices`), `service/context.py` (whether notices are on), `service/__init__.py` (`Scheduler.kinds` adds the
  core notice map when `isinstance(hooks, UserLookup)`)

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces: `Notice(id, kind, workspace_id, subject_kind, subject_id, event_id, event_seq, write_id, actor, comment,
  created_at)` (unique `(tenant_id, event_id, kind)`); `NoticeRecipient(notice_id, user_id, inbox: bool, read_at)`
  (unique `(tenant_id, notice_id, user_id)`); `queue_notices(s, rows, now, ctx) -> int`; `notices.make` (payload
  `{"write_id": str}`); `notice_kinds_for(scheduler) -> dict[str, jobs.Kind]`; `MAX_RECIPIENTS = 1000`.

- [ ] **Step 1:** Tests first, with a test plugin's kind and a test channel (Review Focus 3–5):
  - fail closed: `hooks=None`, hooks without `get_user`, and a bare worker: nothing queued or claimed; a plugin's
    `queue("notices.make", …)` refused;
  - two phases: the job run twice stores and queues nothing new; a failure injected in phase 1 leaves no row, and the
    retry makes everything; a failure in phase 2's write rolls all of it back;
  - audiences: people, approvers and ids united; the actor and library ids dropped; one person in three roles once;
    a candidate `get_user` doesn't know, or who fails `may`, dropped; 1,001 → 1,000 and a warning;
  - preferences: each recipient's channels; an unknown one ignored; the inbox flag;
  - pruned events: `GiveUp`;
  - the migration up and down. Run: FAIL.
- [ ] **Step 2:** The code (two phases, decision 16). Run: PASS; the whole suite green. Snapshot 4.

### Task 5: The built-in kinds

**Files:**
- Create: `notices/__init__.py`, `notices/builtin.py`, `tests/notices/test_builtin_kinds.py`
- Modify: `plugins/builtin.py` (`NoticesPlugin`)

**Interfaces:**
- Consumes: Task 4's machinery.
- Produces: the `notices` plugin's kinds, spec §2.2's table, each with `email_default` as spec §8.4 lists.

- [ ] **Step 1:** Tests first, through the API of a test host with a `UserDirectory` (Review Focus 2, 4): every row
  of spec §2.2's table, its recipients and the actor left out; `booking.cancelled` while requested reaching people
  and approvers; series approved at once, created requested, edited by pattern, edited by schedule (`_reschedule`):
  one notice each; one occurrence approved, cancelled or deleted alone: its booking notice;
  `disabled_plugins=["notices"]`: none. Run: FAIL.
- [ ] **Step 2:** The code (decision 11). Run: PASS. Snapshot 5.

### Task 6: Texts

**Files:**
- Create: `notices/texts.py`, `tests/notices/test_texts.py`
- Modify: `i18n/en.json`, `i18n/de.json` (`notice.<kind>.title`, `notice.<kind>.line.<n>`, `date.days`,
  `date.months`, `date.pattern.*`), `tests/test_i18n.py`, `plugins/manager.py` (decision 4's start-up check)

**Interfaces:**
- Produces: `render(kind: str, values: Mapping[str, str], when: tuple[datetime, datetime] | None, locale: str,
  time_zone: str, messages: Mapping[str, Mapping[str, str]]) -> RenderedTexts`.

- [ ] **Step 1:** Tests first: each built-in kind in English and German; times in the given zone, across a DST change;
  a German date's day and month names; an unknown locale falling back to English; a missing value left out, never
  `{name}` shown; a plugin kind's texts from its `messages()`; the start-up check refusing a kind without English
  texts or with a placeholder it doesn't offer; i18n parity. Run: FAIL.
- [ ] **Step 2:** The code. Run: PASS. Snapshot 6.

### Task 7: Delivery

**Files:**
- Create: `tests/service/test_notices_deliver.py`
- Modify: `service/notices.py` (the delivery kinds, levels, texts)

**Interfaces:**
- Consumes: Tasks 4–6.
- Produces: the job kinds `notices.<channel>` (payload `{"notice_id": str, "user_id": str}`, lane
  `notices.<channel>`, the channel's retries).

- [ ] **Step 1:** Tests first (Review Focus 1, 5): a test channel receives a `Delivery` per recipient and channel;
  levels after access changes between making and delivery (role loses `booking.view_private`; the type becomes
  private; the booking deleted); the comment and type name cut by level; property (Hypothesis): for random bookings,
  types, roles and comments with marker strings, no `Delivery` (subject, texts, comment) holds a marker the
  recipient's `GET /v1/bookings/{id}` doesn't; one channel retrying while another succeeds; `GiveUp`; a recipient row
  gone; a run without `get_user` raising `Retry`. Run: FAIL.
- [ ] **Step 2:** The code (decision 12). Run: PASS. Snapshot 7.

### Task 8: The inbox API

**Files:**
- Create: `api/routes/notices.py`, `tests/api/test_notices_api.py`
- Modify: `api/app.py` (the router), `tests/api/test_tenant_isolation.py` (`CHECKS`), `tests/api/test_privacy_sweep.py`
  (probes), message codes and `js/core/src/i18n/{en,de}.json` for any new problem, `openapi.json`, `schema.ts`

**Interfaces:**
- Consumes: Tasks 4–7.
- Produces: `GET /v1/notices?unread&after&limit&locale&time_zone` → `NoticePage{items: [NoticeItem{id, kind,
  created_at, read_at, workspace_id, subject_kind, subject_id, level, subject, title, lines, actor_name, comment}],
  next_cursor}`; `GET /v1/notices/count` → `{unread}`; `POST /v1/notices/read` (`{ids}` or `{all: true}`) → 204.

- [ ] **Step 1:** Tests first: each endpoint for its user only, ordered by event, paged, `unread`, the subject and
  texts at the caller's level now (Review Focus 1, with markers); reading marks; others' ids ignored; `inbox` false
  rows absent; tenant isolation; the privacy sweep. Run: FAIL.
- [ ] **Step 2:** The code; `just gen-client`. Run: PASS. Snapshot 8.

### Task 9: Retention, the engine, start-up logs, docs

**Files:**
- Create: `tests/test_notifications_done_when.py`
- Modify: `api/app.py` (`notice_retention`, start-up logs), `service/__init__.py` (`notice_retention`,
  `prune_notices`), `service/worker.py` (`_maintain`), `cli.py` (`events prune` prunes notices too, with
  `OPEN_SCHEDULER_NOTICE_RETENTION`), `server/` settings (`OPEN_SCHEDULER_NOTICE_RETENTION`),
  `docs/getting-started.md` (a "Notifications" section: kinds, the hooks, channels, the inbox, preferences, hookless
  writers, service mode), `tests/test_docs.py`, `deploy/engine/README.md`, `CLAUDE.md` (§4.1's Notifications row),
  `docs/roadmap.md` (M7: part A done)

**Interfaces:**
- Consumes: everything above.
- Produces: `Scheduler.prune_notices() -> int`; `create_app(..., notice_retention: timedelta = 90 days)`.

- [ ] **Step 1:** Tests first: retention through the worker's maintenance and the CLI; the engine's setting (and a
  bad value refused); the two start-up warnings; done-when 1–2 end to end (a FastAPI host, Alice and Bob, a test
  channel plugin, a weekly series). Run: FAIL.
- [ ] **Step 2:** The code; docs and their pins. `just lint`, `just test`, `just test-pg`: exit 0. Snapshot 9.

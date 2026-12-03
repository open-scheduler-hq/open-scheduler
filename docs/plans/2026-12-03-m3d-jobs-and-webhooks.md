# M3 Part D: Jobs and Webhooks Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Execution method chosen by the owner:** native (implemented in one session). Then a sub-agent on the Fable model
> reviews and tests the whole batch thoroughly, **before anything is committed**. The findings are fixed, and only then
> is the batch committed to `main` and pushed.

**Goal:** Part D of M3: a job table that a worker runs (in the API's process or as its own), and webhooks that receive
the tenant's events signed per Standard Webhooks, with retries, a log of attempts and network safety, so hosts and
other systems can follow what changes (spec §7). With it, M3 is done.

**Architecture:**

- **Storage:** migration 0008 adds `os_job` (a system table, like the event counter: outside the automatic tenant
  filter), `os_webhook` (a main entity of the tenant, with its secret in a column no output holds) and
  `os_webhook_attempt` (tenant-scoped, deleted with its webhook).
- **Jobs (`service/jobs.py`):** a write queues jobs in its own transaction; a worker claims due jobs with a lease
  (`FOR UPDATE SKIP LOCKED` on PostgreSQL, `BEGIN IMMEDIATE` on SQLite), runs each in a session of its tenant, and
  records the outcome only while it still holds the claim. A failed job runs again on its kind's schedule.
- **The worker (`service/worker.py`):** a thread that claims jobs for a pool of 4, woken by its own process's queueing
  and every 5 seconds; it prunes events, jobs and attempts once a day. `Scheduler.start_worker()`, `stop_worker()`,
  `run_worker()`, `run_due_jobs()`; `create_app(run_jobs=True)` starts it on the first request; `open-scheduler worker`
  runs one as a process.
- **Webhooks (`service/webhooks.py`):** tenant admins manage them; each event that matches an active webhook queues a
  delivery job in the event's transaction. **Delivery (`service/delivery.py`):** the event as the log shows it to a
  reader who may see everything (without `include_private`: private bookings' events not at all, private fields and
  comments left out), signed per Standard Webhooks, posted with the standard library's HTTP client to an address
  checked as global and pinned for the connection, within 15 seconds, and logged as an attempt.

**Tech Stack:** as parts A to C; `standardwebhooks` (MIT, test-only: the standard's reference library checks our
signatures). Nothing new at run time: `http.client`, `ssl`, `socket`, `ipaddress`, `hmac` from the standard library.

**Spec:** [`docs/specs/2026-12-03-m3-permissions-events.md`](../specs/2026-12-03-m3-permissions-events.md), and the
sections of it that apply to part D:

- §1.3 and §1.4 (done-when 8), §5.2 (`webhook` events), §5.4 (the worker prunes), §7 (all of it), §8 (row D),
  §9 (D), §10 (jobs and webhooks; the privacy sweep's webhook bodies and secret marker; every write route's events),
  §11 (the guide's "webhooks and the worker").

M1's, M2's and parts A's to C's specs and plans stay binding wherever this plan is silent.

## Global Constraints

- Everything in parts A's to C's Global Constraints still holds (codes with English and German messages,
  tenant-isolation entries and privacy-sweep probes for every new route, every write route in the event table,
  SQLite and PostgreSQL, `just gen-client` after API changes, nothing committed before the Fable review, commits as
  `tony158` with sign-off and no co-author trailer).
- **Job statuses:** `queued`, `running`, `done`, `failed`. Lease 5 minutes; done jobs kept 7 days, failed 30; a
  claim is identified by the job's `attempts` after the claim, and a worker records an outcome only for its own claim.
- **Webhook events:** `webhook.created`, `webhook.updated` (rotating the secret too), `webhook.deleted`; a ping and a
  delivery append nothing; deactivation after a 410 is `webhook.updated` by the actor `open-scheduler`.
- **Patterns:** `*`, `<kind>.*` or `<kind>.<action>`, with the kinds and actions of §5.2 (422 `validation` otherwise).
- **Retry schedule (webhook deliveries):** after the 1st to 9th failed attempt: 5 s, 5 min, 30 min, 2 h, 5 h, 10 h,
  14 h, 20 h, 24 h, each up to 10% later at random, or at `Retry-After` when later (at most 24 hours ahead); after the
  10th, `failed`. Pings are attempted once.
- **Headers:** `content-type: application/json`, `user-agent: open-scheduler/<version>`, `webhook-id`,
  `webhook-timestamp`, `webhook-signature: v1,<base64 HMAC-SHA256 of "<id>.<timestamp>.<body>">`.
- **Secrets:** `whsec_` + base64 of 32 random bytes (`secrets.token_bytes`); in `os_webhook.secret` only; returned by
  create and rotate only.
- **Settings:** `webhooks_allow_private_networks` (default False), `webhook_timeout` (default 15 s, positive) on
  `Scheduler()` and `create_app()`; `run_jobs` (default True) on `create_app()`; the CLI reads
  `OPEN_SCHEDULER_DATABASE_URL`, `OPEN_SCHEDULER_EVENT_RETENTION`, `OPEN_SCHEDULER_WEBHOOKS_ALLOW_PRIVATE_NETWORKS`,
  `OPEN_SCHEDULER_WEBHOOK_TIMEOUT`.

## Review Focus

1. **At least once, never twice at the same time:** two workers (two schedulers on one PostgreSQL database) never run
   one job at once; a crashed worker's job runs again once its lease ends; a worker that finishes after its lease
   ended doesn't overwrite the claim that took the job over.
2. **Network safety:** loopback, private, link-local, unique-local, multicast, reserved and unspecified addresses are
   refused, IPv4 inside IPv6 too (IPv4-mapped, NAT64 `64:ff9b::/96` and `64:ff9b:1::/48`, 6to4, Teredo); a DNS answer
   can't change between the check and the connection; redirects aren't followed; TLS checks the host name; a receiver
   that drips its answer is cut at the deadline.
3. **Leaks through webhooks:** without `include_private`, no delivery of a private booking's or series' events, no
   private field of a booking, series or resource, no comment; no answer but create and rotate, no event and no log
   holds the secret; `include_private` can't be set without `workspace.view_private` where the webhook reaches.
4. **Retries over time:** the schedule, jitter and `Retry-After` by a fixed clock; 410 deactivates; a webhook deleted
   or deactivated meanwhile gets nothing more; a delivery that raises (a bug, a pruned event) fails the job, not the
   worker; the worker survives a database that's briefly gone.
5. **Tenancy:** a job runs only in its own tenant's session and reaches only that tenant's webhooks and events;
   `os_job` is touched only by queueing, the worker and pruning.

## File structure

```
python/open-scheduler/src/open_scheduler/
  storage/models.py              Job, Webhook, WebhookAttempt
  storage/migrations/versions/0008_jobs_and_webhooks.py (new)
  storage/db.py                  jobs_queued(): wake this process's worker after a commit that queued jobs
  service/jobs.py (new)          queue, claim, finish, retry, prune; the kinds and their schedules
  service/worker.py (new)        Worker: the claiming thread, the pool, waking, daily maintenance
  service/webhooks.py (new)      Webhooks (CRUD, rotate, ping, attempts); matching events; queueing deliveries
  service/delivery.py (new)      the message body, signing, the address check, the pinned HTTP(S) post
  service/events.py              append_pending also queues the deliveries of the events it appends
  service/context.py             write(): wake the worker after a commit that queued jobs
  service/__init__.py            SchedulerSession.webhooks; Scheduler(webhooks_allow_private_networks,
                                 webhook_timeout); start_worker, stop_worker, run_worker, run_due_jobs
  schemas.py                     WebhookIn, WebhookPatch, WebhookOut, WebhookSecretOut, WebhookAttemptOut
  errors.py                      WebhookUrlInvalid (422 webhook.url_invalid)
  api/routes/webhooks.py (new)   the routes of §8 row D
  api/app.py                     create_app(run_jobs, webhooks_allow_private_networks, webhook_timeout); scheduler_of
  cli.py                         worker
python/open-scheduler/tests/...  (per task)
examples/fastapi/                /demo/inbox and the demo's webhook; README
js/core/src/i18n/{en,de}.json    webhook.url_invalid
js/e2e/tests/inbox.spec.ts (new)
docs/getting-started.md ("12. Webhooks and the worker"), docs/roadmap.md (M3 done), docs/specs (M1/M2 notes)
```

## Pre-flight: shared interfaces

| Producer → consumer | What | Check |
|---|---|---|
| 1 → 2–6 | `Job`, `Webhook`, `WebhookAttempt` | `Job` is a system table; the other two tenant-scoped |
| 2 → 3, 5, 6 | `jobs.queue(s, tenant_id, kind, payload, run_at)`; `KINDS[kind] = (run, schedule)` | the worker and `run_due_jobs` share one runner |
| 4 → 5, 6 | `Webhooks` and `matches(webhook, event)` | queueing and delivery decide alike |
| 5 → 6 | job payload `{"webhook_id", "event_id"}` | the body is built when the attempt runs, from the log |
| 6 → 7, 8 | `delivery.post(...)`, `sign(...)` | the sweep's receiver and the guide verify alike |

---

### Task 1: Storage: jobs, webhooks and attempts (migration 0008)

**Files:**
- Source: `storage/models.py` (`Job`: `Base` only; `id` UUIDv7, `tenant_id` String(64), `kind` String(64),
  `payload` JSON, `run_at`, `attempts` int 0, `status` String(16) with a check, `last_error` Text null,
  `locked_until` null, `created_at`, `finished_at` null; index `(status, run_at)`. `Webhook`: `MainEntity`; `url`
  String(2048), `events` JSON list, `workspace_ids` JSON list, `include_private`, `active`, `secret` String(64),
  `secret_rotated_at` null. `WebhookAttempt`: `Record`; `webhook_id` (tenant foreign key, `ON DELETE CASCADE`),
  `message_id` Uuid, `type` String(64), `attempt` int, `attempted_at`, `duration_ms`, `status_code` null, `error`
  Text null, `response` Text, `succeeded`; index `(tenant_id, webhook_id, attempted_at)`),
  `storage/migrations/versions/0008_jobs_and_webhooks.py` (new).
- Tests: `tests/storage/test_upgrade_0008.py` (new: upgrade from 0007 with data; downgrade drops the three tables),
  `tests/storage/test_tenant_filter.py` (`os_job` isn't filtered; the other two are).

- [ ] Write the tests. Run → FAIL. Implement, run → PASS. Lint, pyright, the PostgreSQL storage tests. Save
  progress.

### Task 2: Jobs: queueing, claiming, retrying

**Files:**
- Source: `service/jobs.py` (new: `queue(s, tenant_id, kind, payload, *, run_at)` in the write's session;
  `claim(engine, now, *, limit, lease) -> list[Claimed]` (PostgreSQL: one `UPDATE … WHERE id IN (SELECT … FOR UPDATE
  SKIP LOCKED) RETURNING`; SQLite, which has RETURNING only since 3.35 (M3 part C review, I6): in `BEGIN IMMEDIATE`,
  select the due ids, update them, then read them back) taking due `queued` jobs and `running` ones whose lease ended,
  raising `attempts`; `finish`, `retry(run_at, error)`, `fail(error)` that change the job only while
  `status = 'running' AND attempts = <the claim's>`; `prune(engine, now)` (done older than 7 days, failed older than
  30); `KINDS`: kind → (run function, retry schedule)), `service/context.py` (`write()`: after a commit that queued
  jobs, `db.jobs_queued()`), `storage/db.py` (`add_jobs_listener`, `jobs_queued`), `service/__init__.py`
  (`Scheduler.run_due_jobs() -> JobsRun(done, retried, failed)`: claims and runs what's due by the scheduler's clock,
  in the calling thread, until nothing is due).
- Tests: `tests/service/test_jobs.py` (new, with a fixed clock and a test kind: a rolled-back write queues nothing; a
  job runs in a session of its own tenant; a failure retries on the schedule, then `failed` with `last_error`; a
  lease that ended is claimed again and the late finisher's outcome is dropped; pruning; on SQLite no statement of a
  claim says RETURNING, watched with a `before_cursor_execute` listener as in test_event_log.py),
  `tests/service/test_jobs_pg.py`
  (new, `-m postgres`: two threads claiming at once never get the same job; every job runs once; Review Focus 1).

- [ ] Write the tests. Run → FAIL. Implement, run → PASS (PostgreSQL included). Save progress.

### Task 3: The worker

**Files:**
- Source: `service/worker.py` (new: `Worker(scheduler, threads=4, poll_every=5 s, lease=5 min)`: a claiming thread
  that claims at most as many jobs as free threads and hands them to its pool; woken by `jobs_queued` and every
  `poll_every`; a job that raises is recorded as a failure, never stops the worker; database errors are logged and
  retried at the next wake; once a day (at start, then every 24 hours) prunes events, jobs and attempts),
  `service/__init__.py` (`start_worker()`, `stop_worker(timeout)`, `run_worker()` until `stop_worker()` or
  KeyboardInterrupt), `api/app.py` (`create_app(run_jobs=True)`: the first request starts the worker;
  `scheduler_of(app)` for hosts that start it at startup), `cli.py` (`open-scheduler worker`, with `--url` and the
  environment variables of the Global Constraints; stops on SIGINT and SIGTERM).
- Tests: `tests/service/test_worker.py` (new: runs a queued job soon after the commit, without waiting for the poll;
  a job queued by another process within the poll; a job that raises leaves the worker running; stop waits for the
  running jobs; maintenance prunes), `tests/api/test_worker_app.py` (new: the first request starts it, `run_jobs=False`
  doesn't), `tests/test_cli.py` (the command, its settings and errors).

- [ ] Write the tests. Run → FAIL. Implement, run → PASS. Save progress.

### Task 4: Webhooks: the API

**Files:**
- Source: `schemas.py` (`WebhookIn`: `url`, `events` (default `["*"]`), `workspace_ids` (default `[]`),
  `include_private` (False), `active` (True), `description`, `metadata`, `external_id`; `WebhookPatch`; `WebhookOut`
  without the secret, with `secret_rotated_at`; `WebhookSecretOut` (`WebhookOut` plus `secret`);
  `WebhookAttemptOut`), `errors.py` (`WebhookUrlInvalid`), `service/webhooks.py` (new: `Webhooks.create`, `list`,
  `get`, `update`, `delete`, `rotate_secret`, `ping`, `attempts`; all `tenant.admin`; `include_private` asks
  `workspace.view_private` for each workspace the webhook reaches, every workspace when it reaches all, on create and
  on an update that turns it on or widens the reach; events `webhook.*`), `api/routes/webhooks.py` (new),
  `api/app.py`, `js/core/src/i18n/{en,de}.json`.
- Tests: `tests/service/test_webhooks.py` (new: URLs refused (scheme, user info, no host, too long); patterns
  refused; the secret's form, returned once; rotate changes it and appends `webhook.updated` without it; the
  permission for `include_private`), `tests/api/test_webhooks_api.py` (new), `tests/api/test_tenant_isolation.py`,
  `tests/api/test_event_routes.py` (create, update, delete, rotate: their events; ping: none),
  `tests/api/test_privacy_sweep.py` (the routes' probes; a second marker: the secret in no answer but create and
  rotate), the i18n test.

- [ ] Write the tests. Run → FAIL. Implement, `just gen-client`, run → PASS. Save progress.

### Task 5: Queueing deliveries

**Files:**
- Source: `service/webhooks.py` (`matches(webhook, event_type, workspace_id) -> bool`: active, a pattern matches,
  `workspace_ids` empty or holding the event's workspace; `delivered(webhook, facts) -> bool`: without
  `include_private`, not a booking or series private before or after the change; `queue_deliveries(s, tenant_id,
  events, now)`: one read of the tenant's active webhooks, one job per event and matching webhook), `service/events.py`
  (`append_pending` calls it once the events have their ids and seqs).
- Tests: `tests/service/test_webhook_queue.py` (new: patterns, workspaces (an event of no workspace only for
  webhooks reaching all), inactive webhooks, a private booking's events without `include_private`, a rolled-back
  write and a dry run queue nothing, one read of webhooks per write).

- [ ] Write the tests. Run → FAIL. Implement, run → PASS. Save progress.

### Task 6: Delivery

**Files:**
- Source: `service/delivery.py` (new: `body(event_out, include_private) -> bytes`; `sign(secret, message_id,
  timestamp, body)`; `check(host, port, allow_private) -> list[address]` and `is_global(address)` with IPv4 unwrapped
  from IPv6; `post(url, body, headers, *, timeout, allow_private) -> Answer` over `http.client` to the checked address,
  TLS with the URL's host name, a watchdog that closes the socket at the deadline, at most 1 KiB of the answer read,
  no redirects), `service/webhooks.py` (the `webhook.deliver` and `webhook.ping` kinds: the webhook and the event read
  in the job's tenant; gone, inactive or no longer matching → the job ends without an attempt; the attempt logged; 2xx
  done; 410 deactivates (`webhook.updated` by `open-scheduler`); else retry on the schedule with `Retry-After`;
  `Scheduler.prune` of attempts older than 30 days), `api/routes/webhooks.py` (attempts newest first).
- Tests: `tests/service/test_webhook_delivery.py` (new, a local receiver on 127.0.0.1 with
  `webhooks_allow_private_networks=True` and a fixed clock: done-when 8 — a receiver that fails twice gets the event
  on the third attempt and the attempts list shows all three; signatures checked with `standardwebhooks`; the body as
  the log shows it, without private data unless `include_private`; 410; `Retry-After`; a pruned event; a deleted
  webhook), `tests/service/test_delivery_network.py` (new: `is_global` over a table of addresses, IPv4 inside IPv6
  included; a host name that resolves to a private address is refused before connecting; the connection goes to the
  checked address with the URL's host in `Host`; a redirect is a failure; a dripping receiver is cut at the
  deadline; only 1 KiB is read), `pyproject.toml` (`standardwebhooks` in the dev group).

- [ ] Write the tests. Run → FAIL. Implement, run → PASS (PostgreSQL included). Save progress.

### Task 7: The privacy sweep's webhook bodies

**Files:**
- Tests: `tests/api/test_privacy_sweep.py` (a webhook without `include_private` to a local receiver, created before
  the sweep's setup; after the setup and every probe, `run_due_jobs()`; no body carries the marker; approving a
  private booking or editing its note delivers nothing; a webhook with `include_private` gets them, as a check that
  the sweep can see them at all).
- Source: whatever the sweep finds.

- [ ] Write the tests. Run → FAIL or PASS (a PASS needs the check that the sweep sees private data with
  `include_private`). Fix what it finds. Save progress.

### Task 8: Demo, guide and end to end

**Files:**
- Source: `examples/fastapi/src/demo_host/app.py` (`/demo/inbox`: the deliveries it received, newest first, each
  with its headers, its body and whether its signature is valid; the host keeps the secret in memory),
  `examples/fastapi/src/demo_host/seed.py` (a webhook to the inbox, created before Bob's request: `--inbox-url`, from
  the port), `justfile` (the demo and e2e recipes pass it), `create_app(..., webhooks_allow_private_networks=True)`
  in the demo.
- Tests: `js/e2e/tests/inbox.spec.ts` (new: the inbox shows Bob's request as a `booking.created` with a valid
  signature), `tests/test_docs.py` (the new examples).
- Docs: `docs/getting-started.md` ("12. Webhooks and the worker", runnable: create a webhook, keep its secret, run due
  jobs to a receiver in the example, verify the signature with `hmac`), `docs/roadmap.md` (M3 done), the M1 and M2
  specs' notes, `examples/fastapi/README.md`.

- [ ] Write `inbox.spec.ts`. Run `just e2e` → FAIL. Implement, run → PASS. The guide's tests, `just lint`,
  `just test`, the PostgreSQL suites. Save progress.

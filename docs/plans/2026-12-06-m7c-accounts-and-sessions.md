# M7 Part C: Accounts and Sessions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Execution method chosen by the owner:** native (implemented in one session). Then a sub-agent on the Fable model
> reviews and tests the whole batch thoroughly, **before anything is committed**. The findings are fixed, and only then
> is the batch committed to `main` and pushed.

**Goal:** Part C of M7: the first part of **Open Scheduler, the app**, a host of the library like any other
(spec decision 1). It covers:
- a new package, `python/open-scheduler-app`, with its own tables and migration history;
- its settings, read from the environment with the engine's names;
- organizations as tenants, users of the installation, memberships and groups;
- local accounts (argon2id), sessions in the database, CSRF, throttling, response headers;
- the secret key, first-run setup, `AppHooks`;
- the app's own API (no session, and with a session);
- the CLI's `app` and `admin` commands.

It covers spec §1.4 done-when 5–8, §4, §5.1, §5.2, §5.5–§5.7, §6.1–§6.3, §12's accounts-and-sessions item for what
this part builds, and §13's lines for this part. TOTP, API tokens and the admin API are part D; OIDC, SMTP and
notification preferences part E; the web app part F.

**Architecture:**

- **One ASGI app**, `open_scheduler_app.create_app(settings, *, clock=None, outbox=None) -> Starlette`. From the outside
  in:
  - middleware: `PublicUrl` (when set) → `SecurityHeaders` → strict CORS (when `CORS_ORIGINS`, never with
    credentials) → `BodyLimit` → `Identify`;
  - routes, in this order: `/healthz`, `/readyz` (the library's, the plugins' and the app's migrations), the app's
    API mounted at `/api/app` (a FastAPI app of its own, with its own OpenAPI document), the library's API mounted at
    `/api` (`open_scheduler.api.create_app` with `AppHooks`), and nothing else in this part (the web app is part F).
  - It uses the library's public server blocks (M7 part B): `PublicUrl`, `cors_middleware`, `BodyLimit`,
    `ReadinessProbe`, `GetOnlyRoute`, `worker_lifespan`, `prepare_database`, `MigrationHistory`.
- **`Identify`**, a pure ASGI middleware, runs once per request:
  - reads the session cookie, or an `Authorization: Bearer` header (no tokens exist until part D: any bearer is a 401
    `token.invalid`, never a pass);
  - resolves the organization (the `X-Open-Scheduler-Organization` header, else the session's current one) and checks
    it against the user's memberships;
  - checks CSRF for cookie-authenticated writes, under `/api/` (both APIs);
  - puts a `Caller` in the ASGI scope (`scope["open_scheduler_app"]`), which the app's routes and `AppHooks` read.
  It answers the refusals itself, in the library's problem shape: 403 `csrf.failed`, 403 `organization.not_member`,
  403 `organization.none` (a signed-in user without an organization, on the library's API), 401 `token.invalid`.
  The database work runs in a worker thread (`anyio.to_thread.run_sync`).
- **`AppHooks`** answers the library's hooks from the `Caller`: no database read per hook, except `get_user(s)`,
  `UserDirectory` and `PermissionHolders`-free lookups of members (§4.7).
- **Storage:** the app's tables (`osa_`), its own SQLAlchemy `MetaData` and Alembic history (version table
  `osa_alembic_version`), in the library's database, through the library's `Database.engine`. The library's tenant
  filter doesn't touch them: every app query names the organization itself.
- **Services** (`accounts`, `organizations`, `sessions`, `throttle`, `codes`, `setup`, `secrets`) are plain functions
  over a SQLAlchemy `Session` and a `Clock`, called by the routes, the middleware and the CLI. No web framework in
  them, so the CLI uses them directly.
- **The CLI** registers through the library's extension point (`open_scheduler.cli` entry point): `open-scheduler app
  serve|migrate|worker|rotate-secrets` and `open-scheduler admin reset-password|create|list`.

**Tech Stack:** Python 3.11+, FastAPI, Starlette, SQLAlchemy 2.1, Alembic, argon2-cffi (MIT, new), `cryptography`
(through `open-scheduler[jwt]`), uvicorn, pytest, Hypothesis. No JS in this part.

**Spec:** `docs/specs/2026-12-06-m7-app.md`: §1.3 (C), §1.4 done-when 5–8, §4 (all), §5.1, §5.2, §5.5, §5.6, §5.7,
§6.1–§6.3, §12 (accounts and sessions, this part's share), §13 (this part's share), §14, §15 decisions 1–3, 4, 6–8.
Also M6 §3 (the engine's settings and server), M7 §3.3 (the CLI's extension point), §3.4 (the server's blocks), §3.6
(`purge_user`).

## Global Constraints

- **A host like any other:** the app imports only the library's public modules (no `_`-prefixed name, which pyright
  strict refuses anyway). If it needs something the library lacks, the library gains it first, in Task 1, with a test
  in the library's suite.
- **Every app query names the organization** it reads, or is about the installation (users, settings, setup). An
  isolation test for every app endpoint (done-when 8), registered in a `CHECKS` table that a test compares with the
  app's OpenAPI routes, as the library's `test_tenant_isolation.py` does.
- **Secrets are never stored as given** (§4.4): passwords as argon2id hashes; session ids, codes and the setup code as
  SHA-256 hashes; what must be used again encrypted with the secret key (AES-GCM, with the key's fingerprint beside
  it). No secret in a log line, an exception's text, a URL's path or query, or a `repr`.
- **Same answers for unknown accounts** (§4.5, §5.5): sign-in, forgot-password, sign-up and throttled requests answer
  alike whether the account exists, in similar time (a dummy hash is checked).
- **Tokens never in URLs** except emailed and printed codes in a link's **fragment** (§6.3, spec decision 4, which the
  owner may overturn).
- **Both databases:** every test runs on SQLite and PostgreSQL (`just test-pg`).
- **Problems** use the library's shape (`code`, `detail`, `errors`) and the library's helpers.
- **Style:** ruff, pyright strict, 120 columns, docstrings as the library's; a guide phrase the docs test checks stays
  on one line.
- **No commit and no push** until the Fable review of the whole part and its fix pass (the owner's process).

## Decisions made while planning (ledgered as rulings in Task 1)

1. **Package and tests.** `python/open-scheduler-app` joins the uv workspace (`members`, `tool.uv.sources`), with
   `src/open_scheduler_app` and `tests/` (a package named `tests`, like the library's). Two packages named `tests`
   can't share one pytest run, so its tests run in **their own pytest invocation**:
   `cd python && uv run pytest open-scheduler-app/tests` (and with `OS_TEST_POSTGRES_URL` under `just test-pg`).
   `just test`, `just test-pg` and CI gain that line. Ruff's `known-first-party` gains `open_scheduler_app`, and
   pyright's `include` gains `open-scheduler-app/src` and `open-scheduler-app/tests`, with the tests' execution
   environment relaxed as the library's.
   - Dependencies: `open-scheduler[jwt,server]` and `argon2-cffi>=23.1`. segno comes with part D (QR codes) and Jinja2
     with part E (email), each with the part that first needs it.
   - The wheel's built web app and its build hook come with part F, which builds the web app.
2. **What the library gains (Task 1):** nothing new in behaviour. `open_scheduler.api.problems` gets an `__all__`
   (`Problem`, `ProblemItem`, `problem_response`, `install_problem_handlers`, `validation_problem`) and a guide line
   in §21 that hosts may use them; `open_scheduler.server` re-exports `read_settings`, `EngineSettings`,
   `SettingsError`, `SettingsRead` and `masked_url` from its `settings` module (today reachable only by that module's
   path). A library test pins both.
3. **Settings (§4.2)** are read in two halves:
   - The engine's: `open_scheduler.server.read_settings(environ, own_hooks=True)` on a copy of the environment
     **without the app's own names**, so the engine's unknown-name check doesn't warn about them. `own_hooks=True`
     already refuses `JWT_*`, `TENANT`, `ROLE_MAP`, `KNOWN_USERS` and `KNOWN_USER_MAX_AGE`; the app also refuses
     `ROOT_PATH` and a `PUBLIC_URL` with a path other than `/`.
   - When neither `DATABASE_URL` nor `DATABASE_URL_FILE` is set, the copy gets
     `OPEN_SCHEDULER_DATABASE_URL_DEFAULT=sqlite:///<DATA_DIR>/open-scheduler.db` (the engine's existing default
     mechanism), and the data directory is created (mode 0700) when missing.
   - The app's own, in `AppSettings`: `DATA_DIR`, `SECRET_KEY` (`_FILE`), `SECRET_KEY_OLD` (`_FILE`), `SETUP_CODE`
     (`_FILE`), `SESSION_IDLE` (default `14d`), `SESSION_MAX` (`30d`, at least `SESSION_IDLE`), and the throttle's
     five limits (decision 9). `SMTP_*` and `OIDC_PROVIDERS` are part E: in this part they are known names that are
     read as "not yet" (a warning that part E will use them), so a deployment written against the guide doesn't
     stop.
   - Unknown names under `OPEN_SCHEDULER_SMTP_`, `_OIDC_`, `_SESSION_`, `_THROTTLE_` and near-misses of the app's
     names (edit distance ≤ 2) stop the app, as the engine's `JWT_*` do.
   - `PUBLIC_URL` is required unless the app listens on localhost (`HOST` is `127.0.0.1`, `::1` or `localhost`); then
     it defaults to `http://localhost:<PORT>`. Cookies are `Secure` when it's https.
   - `describe(settings)` lists the engine's lines (masked) plus the app's, with every secret shown as `(set)`.
4. **Organizations, users and the reserved tenant (§4.3).** An organization's id is a UUID, its text is the tenant id.
   The tenant `instance` is reserved for the installation's own work (§6.5): `AppHooks.get_tenant_id` answers it
   for requests without a caller, which the library then answers 401 (no user). `organization.none` and
   `organization.not_member` are answered by `Identify` before the library sees the request.
   - **Each request names its organization** with `X-Open-Scheduler-Organization`; without the header, the session's
     current organization; a session whose current organization the user left falls back to their oldest
     membership, else none. The header is checked on the app's API too, wherever a route acts in an organization.
5. **Tables of this part** (migration `osa_0001`): `osa_user` (without the TOTP columns, which part D adds in its own
   migration), `osa_organization`, `osa_membership`, `osa_group`, `osa_group_member`, `osa_session`,
   `osa_one_time_code`, `osa_invitation`, `osa_throttle`, `osa_setting`. `osa_recovery_code` and `osa_api_token` are
   part D's; `osa_oidc_provider`, `osa_identity` and `osa_notification_pref` part E's. Each part adds its own
   migration; no column is created before the part that uses it.
   - Emails are stored as given and compared through a `email_key` column (`casefold()` of the address, NFC-normalized),
     unique. Display names 1–100 characters, no control characters.
   - Ids are UUIDs (UUIDv7, the library's `open_scheduler.ids.uuid7()`), so user ids are the text of a UUID: never `open-scheduler`
     or `plugin:…`, which the library reserves.
6. **Sessions (§5.1)** are rows of `osa_session`: the id is 32 random bytes, base64url in the cookie, stored as its
   SHA-256 hex. The CSRF token (32 random bytes, base64url) is stored as given: it's no credential on its own and
   `GET /session` must give it back.
   - `start_session(s, user, *, how, address, user_agent, clock) -> SessionStarted` is **the only function that
     creates a session**. Every route that signs someone in calls it (setup, password sign-in, password reset,
     accepting an invitation as a new account). In this part it always completes: users have no second factor until
     part D, which makes it return `SecondFactorNeeded` instead for a user with TOTP. A test lists the routes that
     set the cookie and checks each goes through it (by patching it).
   - `last_seen_at` is written at most once a minute; a session ends at `last_seen_at + SESSION_IDLE` or
     `created_at + SESSION_MAX`, whichever is first; an ended session is deleted when it's next presented, and by
     the hourly housekeeping (decision 12).
   - The cookie: `__Host-os_session` with `Secure` when `PUBLIC_URL` is https, else `os_session`; always `HttpOnly`,
     `SameSite=Lax`, `Path=/`, no `Domain`, and `Max-Age` up to the session's absolute end.
7. **CSRF and Origin (§5.2):**
   - For a request authenticated by the cookie, any method but `GET`, `HEAD`, `OPTIONS` under `/api/` must carry
     `X-CSRF-Token` equal (constant-time) to the session's; else 403 `csrf.failed`. A request with a bearer header is
     judged by the bearer alone (none is valid in this part: 401), and the cookie is then ignored.
   - The routes without a session that change something (`/setup`, `/auth/login`, `/auth/sign-up`,
     `/auth/forgot-password`, `/auth/reset-password`, `/auth/verify-email`, `/invitations/inspect`) need an `Origin`
     equal to `PUBLIC_URL`'s origin, or, without `Origin`, a `Referer` whose origin is; else 403 `origin.mismatch`.
     `Origin: null` is refused.
   - Every answer of `/api/` has `Cache-Control: no-store`.
8. **Passwords (§4.5):** argon2-cffi's `PasswordHasher()` defaults; `check_needs_rehash` on sign-in rehashes. A
   module-level dummy hash, made once at import with the same parameters, is verified when the email is unknown or
   the account is disabled, so the three answer alike: 401 `auth.invalid` ("The email or password is wrong."). The
   password is 10–256 characters, compared without normalization, and may not equal the email (case-insensitively).
9. **Throttling (§5.5)** in `osa_throttle (key_hash primary key, window_start, failures, blocked_until)`, through
   `Throttle(s, settings, clock)`:
   - `wait(keys) -> timedelta | None` before an attempt; `failed(keys)`; `succeeded(keys)` (resets the
     account-and-address key only).
   - Keys: `aa:<email_key>|<address>`, `a:<email_key>`, `ip:<address>`, `mail:<email_key>`, `inv:<organization>`,
     `code:<kind>|<address>` (setup, verification and reset codes: as an account and address, decision of the spec's
     table). The email key of an unknown account is throttled the same as a known one's.
   - Limits as settings, each `<count>/<window>`: `THROTTLE_ACCOUNT_ADDRESS` (`5/15m`, then waits doubling from 1
     minute up to 1 hour), `THROTTLE_ACCOUNT` (`50/1h`, then 1 minute per attempt), `THROTTLE_ADDRESS` (`100/15m`,
     then 15 minutes blocked), `THROTTLE_EMAILS` (`3/1h`), `THROTTLE_INVITATIONS` (`100/1h`, part D's).
   - A blocked attempt is 429 `throttle.wait` with `Retry-After` (whole seconds, rounded up). Throttled emails answer
     as if sent. The first address block logs a warning naming `OPEN_SCHEDULER_FORWARDED_ALLOW_IPS`.
   - Concurrency: an upsert per key, `INSERT … ON CONFLICT DO UPDATE` on both dialects (SQLAlchemy's `sqlite` and
     `postgresql` inserts), so two failures at once both count.
   - The client's address is `scope["client"][0]`, which uvicorn's proxy headers set from `FORWARDED_ALLOW_IPS`.
10. **The secret key (§5.7):**
    - Given (`SECRET_KEY`, `_FILE`): at least 32 bytes of UTF-8. Else generated: 32 random bytes, base64url, written
      to `<DATA_DIR>/secret-key` with `O_CREAT | O_EXCL`, mode 0600, then read back (two processes starting at once
      both end up with the one file).
    - Keys derived with HKDF-SHA256 (`cryptography`): the AES-256-GCM key (`info=b"open-scheduler-app aes-gcm"`) and
      the fingerprint (`info=b"open-scheduler-app fingerprint"`, 8 bytes, hex).
    - Ciphertext as text: `v1.<fingerprint>.<base64url(nonce ‖ ciphertext)>`, 12-byte random nonce, the table and
      column as associated data, so a value can't be moved to another column.
    - At start: no stored fingerprint → store this key's; the same → fine; the stored one is `SECRET_KEY_OLD`'s →
      start, with a warning to run `open-scheduler app rotate-secrets`; else refuse to start ("the database was set
      up with another secret key …").
    - `ENCRYPTED: list[EncryptedColumn]` names every encrypted column (in this part, `osa_one_time_code.data`); parts
      D and E append theirs. `rotate-secrets` re-encrypts every value not under the current key, in one transaction,
      then stores the new fingerprint.
11. **One-time codes (§6.3):** 16 random bytes, base64url (22 characters), stored as SHA-256 hex with a kind
    (`verify_email`, `reset_password`, `invitation`; parts D and E add `second_factor` and `oidc_login`), a user or an
    email, an organization, `data` (encrypted when it holds secrets), `ends_at` and `used_at`.
    - `consume(kind, code)` is one `UPDATE … SET used_at = now WHERE hash = ? AND kind = ? AND used_at IS NULL AND
      ends_at > now RETURNING …` (rowcount 1 or nothing), so a code works once even when two requests race.
    - Lifetimes: reset 1 hour, verification 1 day, invitation 7 days (part D's organization setting changes it).
    - Links: `<PUBLIC_URL>/<page>#code=<code>`, pages `reset-password`, `verify-email`, `invitation`.
    - Sending: an `Outbox` protocol (`send(message: OutgoingEmail) -> None`), whose default (no SMTP, this part)
      logs `"email not sent (no SMTP): <kind> to <masked address>"` without the code. Part E gives the SMTP one.
12. **Housekeeping:** one asyncio task in the app's lifespan, every 10 minutes: while setup isn't done, log the setup
    code (decision 13) if this process made it; once an hour, delete ended sessions, used or ended codes older than a
    day, and throttle rows whose window and block are over. The `app worker` command runs it too.
13. **First-run setup (§4.6):**
    - At start, while setup isn't done: with `SETUP_CODE` given, store its hash; else make a code (16 Crockford base32
      characters, 80 bits, shown `XXXX-XXXX-XXXX-XXXX`), store its hash, and log it. A restart without the setting makes
      a new code (the old one stops); with several replicas the setting is required, and the guide says so.
      Codes are compared without hyphens, spaces or case, with `O`→`0`, `I`/`L`→`1`.
    - `POST /setup {code, name, email, password, organization}` under a row lock on `osa_setting['setup']` (`SELECT …
      FOR UPDATE`; SQLite serializes writes): wrong code → 403 `setup.code_invalid`, throttled as `code:setup|addr`;
      done → 409 `setup.done`.
    - Steps, recorded in `osa_setting['setup']` (`{"step": …, "user_id": …, "organization_id": …}`):
      1. the user (instance admin, email verified), the organization and the membership, in one transaction with the
         record;
      2. `Scheduler.bootstrap_owner(organization_id, user_id)` (its own write, idempotent);
      3. setup done; the code's hash deleted.
      A retry with the same code resumes after the last recorded step with the recorded user and organization (the
      body's fields are then ignored but still validated); it signs in the recorded user.
14. **The app's API** is a FastAPI app with `openapi_url="/v1/openapi.json"`, mounted at `/api/app`, so its routes
    are `/api/app/v1/…`. Its document is committed as `python/open-scheduler-app/openapi.json`; `just gen-client`
    writes it, and a drift test checks it (the web app's client is generated from it in part F).
    - Error codes live in `open_scheduler_app.errors.CODES` (code → English detail); a test checks every code the app
      raises is listed. The web app translates them (part F, with a parity test against `CODES`).
15. **What this part answers of §6.1–§6.2:**
    - `GET /status`, `POST /setup`, `POST /auth/login`, `POST /auth/sign-up`, `POST /auth/verify-email`,
      `POST /auth/forgot-password`, `POST /auth/reset-password`, `POST /invitations/inspect`;
    - `GET /session`, `PUT /session/organization`, `POST /auth/logout`, `POST /invitations/accept`, `GET` and
      `PATCH /me` (name, locale, time zone: a new email needs re-authentication, part D), `POST /me/password`,
      `GET /me/sessions`, `DELETE /me/sessions/{id}`, `DELETE /me/sessions`, `POST /organizations`,
      `POST /me/verify-email` (sends a new verification code to an unverified account's email; throttled),
      `GET /organization/people`.
    - Part D: `/auth/login/second-factor`, `/auth/confirm`, `/me/totp*`, `/me/recovery-codes`, `/me/tokens*`, the
      organization and instance admin API. Part E: OIDC, `/me/identities*`, `/me/notifications`.
    - Invitations are created by part D's admin API; this part's tests make them through the service
      (`invitations.create`).
    - `POST /organizations` follows the installation's `organization_creation` setting (`instance_admins` by default;
      part D's `PATCH /instance` changes it).
16. **`AppHooks` (§4.7):**
    - `get_tenant_id`: the caller's organization, else `instance`.
    - `get_current_user`: the caller's user with `display_name` and `groups` (their group ids in that organization),
      when signed in and a member; else None.
    - `authorize`: `open_scheduler.permissions.decide(check)` (no role map).
    - `get_user`, `get_users`: members of the organization (one query for a batch).
    - `UserDirectory`: `group_members(tenant, group)` and `all_users(tenant)`.
    - `NotificationPreferences`: not implemented in this part (every kind on every channel; part E).
    - `challenge`: `Bearer` when the request came with a bearer header, else None.
    - `credentials_expire_at`: the session's end.
    - `forget_user`: not implemented (admins remove members in the app, part D, which calls `purge_user`).
    - The worker (`app worker`, and the serving process with `RUN_JOBS`) is built with `AppHooks`, so notices are
      delivered.
17. **The CLI (§4.8):** an entry point in the app's `pyproject.toml`, `[project.entry-points."open_scheduler.cli"]
    app = "open_scheduler_app.cli:extend"`. Every command reads the same environment as `serve` (one source of
    truth): `CliCommands.add(..., database=False, plugins=False)`, and the command reads `AppSettings` itself.
    - `app serve [--check]`, `app migrate`, `app worker`, `app rotate-secrets`;
    - `admin reset-password --email E` (a reset link, 1 hour), `admin create --email E --name N` (an instance admin,
      email verified, and a link to set their password), `admin list`.
    - `admin disable-2fa` is part D's.

## Review Focus

1. **Crossing organizations:** a member of A naming B in the header, on the app's API and the library's; a session
   whose current organization the user left; two tabs naming two organizations, writing at once; `GET
   /organization/people` and `PUT /session/organization` with another organization's id; a user in no organization
   on `/api/v1/…` (403 `organization.none`, never 401 or 500).
2. **CSRF:** a cookie write without the header, with another session's token, with an empty token; `X-HTTP-Method-
   Override` (ignored); an invalid bearer next to a valid cookie (401, never a pass); the library's write routes
   through the mount; `Origin: null`, `Referer` only, both missing, and `PUBLIC_URL` with another port.
3. **Enumeration and guessing:** unknown email, wrong password and disabled account answer the same code and similar
   time; forgot-password and sign-up for an existing email answer as for a new one; throttling per account and
   address, the account from many addresses (slowed, not locked), and many accounts from one address; the clock
   moving past windows; `Retry-After`.
4. **Setup:** two setups racing with the right code (one wins, the other 409 or resumes); a crash after each step
   resuming; a wrong code throttled; the code no longer logged or accepted after setup; `SETUP_CODE` given with
   several processes.
5. **Secrets at rest and in logs:** the secret key file's mode and a race of two first starts; a second key refused;
   rotation with `SECRET_KEY_OLD`; no code, password, session id or key in a log line or exception text (a log
   capture test over the whole suite's flows).

---

### Task 1: Ledger, package skeleton and the library's touch-ups

**Files:**
- Create: `python/open-scheduler-app/pyproject.toml`, `python/open-scheduler-app/README.md`,
  `python/open-scheduler-app/src/open_scheduler_app/{__init__.py,py.typed}`,
  `python/open-scheduler-app/tests/{__init__.py,conftest.py,test_package.py}`
- Modify: `python/pyproject.toml` (workspace member, source, ruff first-party, pyright include and test environment),
  `python/uv.lock`, `justfile` (`test`, `test-pg`: the app's pytest line), `.github/workflows/ci.yml` (the same),
  `python/open-scheduler/src/open_scheduler/api/problems.py` (`__all__`),
  `python/open-scheduler/src/open_scheduler/server/__init__.py` (the settings re-exports),
  `python/open-scheduler/tests/server/test_blocks.py` (the two pins)

**Interfaces:**
- Produces: the package `open_scheduler_app` (importable, typed); the test fixtures in `tests/conftest.py`:

```python
@pytest.fixture(params=["sqlite", pytest.param("postgres", marks=pytest.mark.postgres)])
def database(request, tmp_path) -> Iterator[Database]   # an empty database, a schema of its own on PostgreSQL

class FakeClock:  # now() -> aware UTC datetime; advance(delta)
    def now(self) -> datetime: ...
    def advance(self, delta: timedelta) -> None: ...
```

- [ ] **Step 1:** Write the ledger's first lines (`.superpowers/sdd/2026-12-06-m7c-accounts-and-sessions/progress.md`):
  the plan's path, then each of the decisions above as `Task 1: Ruling: …` with its cost if wrong.
- [ ] **Step 2:** Tests first: `tests/test_package.py` imports `open_scheduler_app`, checks `__version__` equals the
  library's, and that `open_scheduler.api.problems.__all__` and `open_scheduler.server.read_settings` (with the other re-exports) exist; the library
  test pins the same two. Run both suites: FAIL (no package; no `__all__`).
- [ ] **Step 3:** The package, the workspace changes, `uv lock`, the library's two exports. Versions move together
  (`0.1.0.dev0`).
- [ ] **Step 4:** Run: `cd python && uv run pytest open-scheduler-app/tests -q` and the library's server tests: PASS.
  `just lint`: 0.

### Task 2: Settings

**Files:**
- Create: `src/open_scheduler_app/settings.py`, `tests/test_settings.py`

**Interfaces:**
- Consumes: `open_scheduler.server.read_settings`, `EngineSettings`, `SettingsError`, `masked_url`;
  `open_scheduler.env` (`duration`, `secret`, `value`).
- Produces:

```python
@dataclass(frozen=True)
class Limit:            # "<count>/<window>"
    count: int
    window: timedelta

@dataclass(frozen=True)
class ThrottleLimits:
    account_address: Limit = Limit(5, timedelta(minutes=15))
    account: Limit = Limit(50, timedelta(hours=1))
    address: Limit = Limit(100, timedelta(minutes=15))
    emails: Limit = Limit(3, timedelta(hours=1))
    invitations: Limit = Limit(100, timedelta(hours=1))

@dataclass(frozen=True)
class AppSettings:
    engine: EngineSettings          # read with own_hooks=True; public_url always set
    data_dir: Path
    secret_key: str | None          # None: generated into data_dir (Task 3)
    secret_key_old: str | None
    setup_code: str | None
    session_idle: timedelta = timedelta(days=14)
    session_max: timedelta = timedelta(days=30)
    throttle: ThrottleLimits = ThrottleLimits()
    # repr masks every secret

def read_app_settings(environ: Mapping[str, str]) -> tuple[AppSettings, list[str]]  # SettingsError with every problem
def describe(settings: AppSettings) -> list[tuple[str, str]]
```

- [ ] **Step 1:** Tests first (decision 3), each problem naming its variable, all problems at once:
  - defaults on an empty environment with `HOST=127.0.0.1`: SQLite in `./data`, `public_url == "http://localhost:8080"`;
  - `JWT_ISSUER`, `TENANT`, `ROLE_MAP`, `KNOWN_USERS`, `ROOT_PATH` each refused;
  - `PUBLIC_URL=https://x.example/app` refused (a path); `HOST=0.0.0.0` without `PUBLIC_URL` refused;
  - `OPEN_SCHEDULER_SECRET_KEY` of 31 bytes refused; `_FILE` read; both given refused (the engine's `secret` rule);
  - `SESSION_MAX` shorter than `SESSION_IDLE` refused; `THROTTLE_ACCOUNT=0/1h`, `=5`, `=5/0s` refused;
  - `OPEN_SCHEDULER_SESION_IDLE` (near-miss) and `OPEN_SCHEDULER_SMTP_HOTS` (unknown under a family) stop it;
    `OPEN_SCHEDULER_SMTP_HOST` warns "part E";
  - the app's names cause no engine warning; a plugin's own name still warns;
  - `repr(settings)` and `describe(settings)` hold no secret's value (secret key, setup code, the database
    password).
  Run: FAIL.
- [ ] **Step 2:** Implement `read_app_settings` and `describe`. Run: PASS.

### Task 3: Tables, migrations, the secret key and encryption

**Files:**
- Create: `src/open_scheduler_app/storage/{__init__.py,models.py,history.py}`,
  `src/open_scheduler_app/storage/migrations/{env.py,script.py.mako,versions/osa_0001_accounts.py}`,
  `src/open_scheduler_app/secrets.py`, `tests/test_storage.py`, `tests/test_secrets.py`

**Interfaces:**
- Consumes: `open_scheduler.server.MigrationHistory`, `prepare_database`, `readiness`; `open_scheduler.storage.Database`.
- Produces:

```python
APP_HISTORY: MigrationHistory     # name "app", version table "osa_alembic_version"
class Base(DeclarativeBase): metadata = MetaData(naming_convention=...)  # the app's own
# models: User, Organization, Membership, Group, GroupMember, Session (SessionRow), OneTimeCode, Invitation,
# ThrottleRow, Setting — columns per §4.4 and decision 5

@dataclass(frozen=True)
class EncryptedColumn: table: str; column: str
ENCRYPTED: list[EncryptedColumn]

class SecretBox:
    def __init__(self, current: bytes, old: bytes | None = None) -> None: ...
    fingerprint: str
    old_fingerprint: str | None
    def seal(self, plain: bytes, *, where: EncryptedColumn) -> str: ...
    def open(self, sealed: str, *, where: EncryptedColumn) -> bytes: ...   # SecretError when it can't
    def needs_rotation(self, sealed: str) -> bool: ...

def load_secret_key(settings: AppSettings) -> bytes          # given, or the data directory's file, made if missing
def check_fingerprint(s: Session, box: SecretBox) -> str | None   # a warning (rotating), None; SecretError to refuse
def rotate_secrets(s: Session, box: SecretBox) -> int        # values re-encrypted
```

- [ ] **Step 1:** Tests first:
  - `prepare_database(db, plugins, migrate=True, extra=[APP_HISTORY])` on an empty database creates every `osa_` table
    and `osa_alembic_version`; `readiness(..., extra=[APP_HISTORY])` is None after and names `app` before; an
    Alembic autogenerate comparison of `Base.metadata` with the migrated schema finds no difference (the library's
    pattern for its own history);
  - the unique `email_key` refuses two spellings of one address (`Alice@X.example`, `alice@x.example`);
  - `SecretBox`: round trip; another column's associated data fails; a tampered character fails; an old key's value
    opens with `old` and `needs_rotation`; a value from an unknown key fails with a message that names neither key;
  - `load_secret_key`: makes the file with mode 0600 in a fresh directory; reads it again on the next call; two threads
    racing both get the same key; a short given key is refused;
  - `check_fingerprint`: stores the first, accepts the same, warns for the old one, refuses another;
  - `rotate_secrets`: a one-time code's `data` sealed under the old key is under the new one after, and the stored
    fingerprint is the new key's.
  Run: FAIL.
- [ ] **Step 2:** Implement the models, the migration (hand-written, dialect-neutral, `sa.Uuid`, timezone-aware
  `DateTime`), `APP_HISTORY` with its `config(connection)`, and `secrets.py`. Run: PASS.

### Task 4: Accounts, organizations, groups and one-time codes

**Files:**
- Create: `src/open_scheduler_app/{clock.py,errors.py,passwords.py,accounts.py,organizations.py,codes.py,outbox.py}`,
  `tests/test_accounts.py`, `tests/test_codes.py`

**Interfaces:**
- Produces:

```python
class Clock(Protocol): def now(self) -> datetime: ...
SYSTEM_CLOCK: Clock

class AppError(Exception):            # the app's problem: status, code (in CODES), detail, items
    def __init__(self, status: int, code: str, *, detail: str | None = None, items=()) -> None: ...
CODES: Mapping[str, str]              # code → English detail

def hash_password(password: str) -> str
def verify_password(stored: str | None, password: str) -> tuple[bool, str | None]  # ok, a new hash to store
def check_new_password(password: str, email: str) -> None   # AppError 422 password.too_short / too_long / is_email

def email_key(email: str) -> str
def create_user(s, *, email, name, password: str | None, instance_admin=False, email_verified=False, clock) -> User
def user_by_email(s, email) -> User | None
def change_password(s, user, current, new, *, keep_session_id, clock) -> None  # ends other sessions
def set_password(s, user, new, *, clock) -> None       # by a reset code: ends every session (part D: tokens too)

def create_organization(s, *, name, owner: User, clock) -> Organization  # membership; the caller bootstraps the owner
def memberships(s, user_id) -> list[Organization]
def member(s, organization_id, user_id) -> Membership | None
def group_ids(s, organization_id, user_id) -> tuple[str, ...]
def people(s, organization_id, *, q: str | None, cursor: str | None, limit: int) -> Page[PersonOut]

def issue(s, kind, *, user_id=None, email=None, organization_id=None, data: dict | None, lifetime, box, clock) -> str
def consume(s, kind, code, *, box, clock) -> OneTimeCode | None
def link(settings, page: str, code: str) -> str        # <public>/<page>#code=<code>

class Outbox(Protocol): def send(self, message: OutgoingEmail) -> None: ...
class LoggingOutbox: ...                                # no SMTP: logs kind and a masked address, never the code
```

- [ ] **Step 1:** Tests first:
  - passwords: hash and verify; a rehash when the parameters change (a hasher with other costs); the length rules; a
    password equal to the email in another case refused; `verify_password(None, …)` checks the dummy hash and fails;
  - users: emails compared by key; display names trimmed, 1–100 characters, control characters refused;
  - `change_password` ends the user's other sessions and keeps the current one; `set_password` ends all;
  - `people`: members only (a user of another organization never appears), `q` by name case-insensitively, paging by
    id with a cursor, and no email in the output;
  - codes: `consume` once (a second call is None); a wrong kind, an ended code, another code are None; two threads
    consuming at once: exactly one wins (both databases); `data` round-trips encrypted; `link` puts the code in the
    fragment only;
  - `LoggingOutbox` logs no code and no full address (capture the log).
  Run: FAIL.
- [ ] **Step 2:** Implement. Run: PASS.

### Task 5: Throttling

**Files:**
- Create: `src/open_scheduler_app/throttle.py`, `tests/test_throttle.py`

**Interfaces:**
- Produces:

```python
@dataclass(frozen=True)
class Key: kind: Literal["aa", "a", "ip", "mail", "inv", "code"]; value: str
def account_keys(email_key: str, address: str) -> list[Key]       # aa, a, ip
def code_keys(kind: str, address: str) -> list[Key]                # code, ip

class Throttle:
    def __init__(self, s: Session, limits: ThrottleLimits, clock: Clock) -> None: ...
    def wait(self, keys: Sequence[Key]) -> timedelta | None        # the longest wait among the keys
    def failed(self, keys: Sequence[Key]) -> None
    def succeeded(self, keys: Sequence[Key]) -> None               # resets "aa" only
    def allow_email(self, email_key: str) -> bool                  # counts one; False past the limit
def prune(s: Session, clock: Clock) -> int
```

- [ ] **Step 1:** Tests first, with `FakeClock`:
  - five failures for one account and address, then waits of 1, 2, 4 … minutes up to 1 hour; a success resets them;
  - 50 failures for one account from 50 addresses: the 51st attempt from a new address waits 1 minute, not more;
    the owner's own address with no failures is never blocked longer than that;
  - 100 failures from one address over many accounts: blocked 15 minutes, a warning logged once naming
    `OPEN_SCHEDULER_FORWARDED_ALLOW_IPS`;
  - windows end: after the window, the count starts again;
  - emails: three an hour per address, the fourth refused silently;
  - two threads failing at once both count (both databases);
  - Hypothesis: for any sequence of failures and successes at increasing times, `wait` is never negative, never
    above an hour, and an account-and-address key's wait never decreases between two failures without a success or
    a new window.
  - `prune` removes only rows whose window and block are over.
  Run: FAIL.
- [ ] **Step 2:** Implement. Run: PASS.

### Task 6: Sessions, `Identify`, CSRF and the response headers

**Files:**
- Create: `src/open_scheduler_app/sessions.py`, `src/open_scheduler_app/web/{__init__.py,identify.py,headers.py}`,
  `tests/test_sessions.py`, `tests/web/test_identify.py`, `tests/web/test_headers.py`

**Interfaces:**
- Produces:

```python
@dataclass(frozen=True)
class SessionStarted:
    session_id: str          # the cookie's value: given once, stored hashed
    csrf_token: str
    ends_at: datetime

def start_session(s, user, *, how: str, organization_id: uuid.UUID | None, address: str, user_agent: str,
                  settings, clock) -> SessionStarted
def find_session(s, session_id: str, *, settings, clock) -> SessionRow | None  # ends idle or old ones
def end_session(s, session_id: str) -> None
def end_sessions(s, user_id, *, except_id: uuid.UUID | None = None) -> int

@dataclass(frozen=True)
class Caller:
    user: UserRow | None
    session: SessionRow | None
    organization_id: uuid.UUID | None     # checked against the memberships
    groups: tuple[str, ...]
    bearer: bool
    address: str

def caller_of(scope_or_request) -> Caller
def cookie_name(settings) -> str
def set_cookie(response, settings, started: SessionStarted) -> None
def clear_cookie(response, settings) -> None

class Identify:     # ASGI middleware(app, *, settings, database, clock)
class SecurityHeaders:   # ASGI middleware(app, *, https: bool)
```

- [ ] **Step 1:** Tests first, on a small Starlette app behind the middleware with routes that echo the `Caller`:
  - `start_session` makes a new id each time (no fixation: a cookie sent at sign-in is never reused), stores only the
    hash, and the cookie flags over http (`os_session`, no `Secure`) and https (`__Host-os_session`, `Secure`);
    always `HttpOnly`, `SameSite=Lax`, `Path=/`, no `Domain`;
  - idle end and absolute end with `FakeClock`; `last_seen_at` written at most once a minute (count the writes);
  - CSRF (Review Focus 2): every case listed there; `GET`, `HEAD`, `OPTIONS` need no token; a route outside `/api/`
    needs none;
  - the organization (Review Focus 1): header of a membership → that organization; header of another → 403
    `organization.not_member`; no header → the session's current; the current one left → the oldest membership; no
    membership → `organization_id` None, and a request under `/api/v1/` answers 403 `organization.none`;
    a malformed header → 403 `organization.not_member` (never 500);
  - a bearer header → 401 `token.invalid` with `WWW-Authenticate: Bearer`, even with a valid cookie;
  - a disabled user's session is refused (as no session);
  - the headers of §5.6 on every response (the exact CSP string), HSTS only over https, `Cache-Control: no-store` on
    `/api/` answers.
  Run: FAIL.
- [ ] **Step 2:** Implement. The middleware does its database work in `anyio.to_thread.run_sync` with one
  short-lived session, and answers refusals with the library's problem shape. Run: PASS.

### Task 7: `AppHooks` and the app's assembly

**Files:**
- Create: `src/open_scheduler_app/hooks.py`, `src/open_scheduler_app/app.py`, `src/open_scheduler_app/housekeeping.py`,
  `tests/test_hooks.py`, `tests/test_app.py`
- Modify: `src/open_scheduler_app/__init__.py` (`create_app`, `AppHooks`, `AppSettings`, `read_app_settings`)

**Interfaces:**
- Consumes: `open_scheduler.api.create_app`, `scheduler_of`; the server blocks; `open_scheduler.permissions.decide`;
  `open_scheduler.env.load_object` (plugins named by `PLUGINS`).
- Produces:

```python
class AppHooks:   # Hooks, UserLookup, UserBatchLookup, UserDirectory, Challenge, CredentialsExpiry
    def __init__(self, database: Database) -> None: ...

@dataclass(frozen=True)
class AppState:
    settings: AppSettings; database: Database; scheduler: Scheduler; box: SecretBox; outbox: Outbox; clock: Clock
def app_state(app: Starlette) -> AppState

def create_app(settings: AppSettings, *, clock: Clock | None = None, outbox: Outbox | None = None,
               plugins: Sequence[object] = ()) -> Starlette
```

- [ ] **Step 1:** Tests first:
  - hooks: the tenant is the caller's organization, else `instance`; the user carries their group ids in that
    organization only; `get_user` of a non-member is None; `get_users` reads a batch in one query; `group_members`
    and `all_users` per organization; `challenge` and `credentials_expire_at` as decision 16;
  - assembly: `/healthz` 200; `/readyz` 503 naming `app` before the app's migrations and 200 after; `/api/v1/me`
    (the library's) as a signed-in member answers their user, as a non-member 403 `organization.none`, signed out
    401; `/api/app/v1/status` reaches the app, never the library (an `/api/app/v1/x` 404 is the app's);
    a booking made through `/api/v1/…` with a session is in that organization's tenant and invisible to another's;
  - the lifespan starts the worker when `RUN_JOBS`, and the housekeeping task, and stops both;
  - with `outbox` and `clock` given, the routes use them (checked by Task 8's tests).
  Run: FAIL.
- [ ] **Step 2:** Implement. The library's app is built with `run_jobs=False` and the worker started by
  `worker_lifespan`; `ReadinessProbe(database, plugins, extra=[APP_HISTORY])`. `create_app` checks the secret key's
  fingerprint and prepares setup's code (Task 9) at start, not at import. Run: PASS.

### Task 8: The app's API

**Files:**
- Create: `src/open_scheduler_app/api/{__init__.py,deps.py,schemas.py,routes_public.py,routes_session.py}`,
  `src/open_scheduler_app/invitations.py`, `tests/api/{__init__.py,conftest.py,test_public.py,test_session.py,
  test_me.py,test_organizations.py,test_enumeration.py,test_openapi.py}`,
  `python/open-scheduler-app/openapi.json`
- Modify: `justfile` (`gen-client` writes the app's document), `.github/workflows/ci.yml` if it lists documents

**Interfaces:**
- Consumes: Tasks 2–7.
- Produces: the routes of decision 15, under `/api/app/v1`; `invitations.create(s, *, organization_id, email,
  invited_by, groups, roles, box, clock) -> str` (the code; part D's admin API calls it); `render_app_openapi() ->
  str`.

- [ ] **Step 1:** Tests first, one module per area, through `TestClient` with an `Origin` equal to `PUBLIC_URL`'s by
  default:
  - **done-when 6:** Alice signs in, gets the cookie with the flags, reads `GET /api/v1/me` (the library's) and
    `GET /api/app/v1/session` (her organizations, the current one, the CSRF token, `instance_admin`); a write without
    the CSRF header answers 403 `csrf.failed`; with it, it works; sign-out ends the session (the old cookie is 401).
  - **done-when 7:** Review Focus 3, through the routes: the same body and status for an unknown email, a wrong
    password and a disabled account; timing within a factor of 3 over 5 tries each (a coarse check, enough to catch a
    missing dummy hash); the account-and-address waits; Bob's own address isn't locked by an attacker's 50 failures
    from other addresses (at most a minute); 429 with `Retry-After`.
  - `GET /status` without a session; sign-up closed by default (403 `sign_up.closed`); open (a setting written
    directly, part D's route comes later): makes an unverified user with no organization, signs them in; `GET
    /api/v1/me` then answers 403 `organization.none`; sign-up for an existing email answers the same 201-shaped
    answer and signs no one in (the guide says the answer is "check your email"), and sends nothing new to the
    existing account but a "someone tried to sign up" note (through the outbox).
  - verify-email: a code from the outbox verifies; a second use fails; `POST /me/verify-email` throttled by the
    emails limit.
  - forgot and reset: 202 always; the code in the outbox's message is in a link's fragment; reset sets the password,
    ends every session, signs in through `start_session`; a used code fails; the old password fails after.
  - invitations: `inspect` gives the organization's name, the email and who invited, nothing for a wrong code;
    `accept` by a signed-in user whose email is the invited one joins, verifies the email and is idempotent; another
    email → 403 `invitation.email_mismatch`; sign-up with an invitation creates the account verified, joins, signs
    in.
  - `/me`: `PATCH` name, locale (a BCP 47 tag the library accepts), time zone (IANA); an email in the body → 422
    (part D); `POST /me/password` needs the current password, ends other sessions, keeps this one.
  - `/me/sessions`: lists device, address, last seen, `current`; another user's id → 404; `DELETE /me/sessions` ends
    all but this one.
  - `PUT /session/organization` with a membership sets it; another → 403 `organization.not_member`.
  - `POST /organizations`: refused for a plain user under the default `instance_admins`; an instance admin creates
    one, becomes its member and owner (`bootstrap_owner`), and can book in it through `/api/v1`.
  - `GET /organization/people` (Task 4's rules, through the route).
  - every route that sets the cookie goes through `start_session` (patched to count).
  - `test_openapi.py`: `render_app_openapi()` equals the committed document; every route raises only codes in
    `CODES` (a static check over the routes' declared responses plus a grep of `AppError(` codes in the package).
  Run: FAIL.
- [ ] **Step 2:** Implement. Routes call the services in one transaction per request; problems through the library's
  helpers; `Origin` checked by a dependency on the no-session writes (decision 7). Run: PASS.

### Task 9: First-run setup

**Files:**
- Create: `src/open_scheduler_app/setup.py`, `tests/test_setup.py`, `tests/api/test_setup_route.py`
- Modify: `src/open_scheduler_app/api/routes_public.py` (`POST /setup`), `housekeeping.py` (logging the code)

**Interfaces:**
- Produces:

```python
def prepare_setup(s, settings, clock) -> str | None    # the code to log (None: given by setting, or done)
def setup_required(s) -> bool
def run_setup(s_factory, scheduler, body: SetupIn, *, address, settings, box, clock) -> UserRow  # the steps
def normalize_code(text: str) -> str
```

- [ ] **Step 1:** Tests first (done-when 5 and Review Focus 4):
  - an empty database: `prepare_setup` makes a code of the documented form and stores only its hash; the log line
    names `<PUBLIC_URL>/setup`; `SETUP_CODE` given: no code logged, the given one works (with hyphens, spaces, lower
    case, `O` for `0`);
  - `POST /setup` with the code creates the instance admin (email verified), the organization, the membership and
    the library's owner role (the user can create a workspace through `/api/v1`), and signs in; a second setup
    answers 409 `setup.done`, and the code is no longer logged by the housekeeping;
  - a wrong code is 403 `setup.code_invalid` and throttled; the right code after five wrong ones from the address
    waits;
  - resuming: a failure injected after step 1 and after step 2 (patching `bootstrap_owner` to raise once): the next
    try with the same code completes with the recorded user and organization, with one user and one organization in
    the end;
  - two setups at once with the right code (threads, both databases): one user, one organization; the other answer
    is 409 or the same signed-in user.
  Run: FAIL.
- [ ] **Step 2:** Implement. Run: PASS.

### Task 10: The CLI

**Files:**
- Create: `src/open_scheduler_app/cli.py`, `src/open_scheduler_app/serve.py`, `tests/test_cli.py`
- Modify: `python/open-scheduler-app/pyproject.toml` (the entry point)

**Interfaces:**
- Consumes: `open_scheduler.cli.CliCommands`, `CommandContext`; `open_scheduler.server.prepare_database`,
  `worker_lifespan`; uvicorn.
- Produces: `extend(commands: CliCommands) -> None`; `serve(settings) -> int` (as the engine's: migrations under the
  lock, then uvicorn with proxy headers from `FORWARDED_ALLOW_IPS`, `server_header=False`, a graceful stop).

- [ ] **Step 1:** Tests first, through `open_scheduler.cli.main([...])` with the entry point installed (the real one,
  through the workspace install):
  - `open-scheduler --help` lists `app` and `admin`;
  - `app migrate` on an empty database migrates the three histories and exits 0; `app serve --check` prints the
    settings with every secret masked and exits 0 without migrating; with a bad setting it prints every problem and
    exits 2;
  - `app serve` in a subprocess on a free port: `/readyz` 200 within 20 seconds, the setup code in its log, a
    `SIGTERM` stops it with exit 0;
  - `app worker` runs the jobs with `AppHooks` (a notice delivered to the inbox) and the housekeeping, and stops on
    `SIGTERM`;
  - `admin create --email --name` makes an instance admin and prints a `…/reset-password#code=…` link that works once
    through `POST /auth/reset-password`; `admin reset-password --email` for an unknown email exits 1 naming it;
    `admin list` lists the instance admins;
  - `app rotate-secrets` with `SECRET_KEY_OLD` re-encrypts and the app then starts without the old key.
  Run: FAIL.
- [ ] **Step 2:** Implement. Run: PASS.

### Task 11: Isolation for every endpoint, docs, roadmap, and the whole suite

**Files:**
- Create: `tests/api/test_isolation.py`, `docs/self-hosting.md`
- Modify: `docs/roadmap.md` (M7 part C), `docs/getting-started.md` (§21: the problem helpers), `README.md` (status
  line only if it names parts), `python/open-scheduler/tests/test_docs.py` (pins for the new guide lines)

- [ ] **Step 1:** Tests first: `test_isolation.py` has a `CHECKS` registry keyed by `(method, path)` of the app's
  OpenAPI document; a test fails when a route has no check or a check names no route (done-when 8). Each check signs
  in a member of organization A and probes organization B's data through that route: the header naming B, ids of B's
  members and sessions, B's invitation codes. Run: FAIL until every route has its check; then PASS.
- [ ] **Step 2:** `docs/self-hosting.md`, first version: what the app is, installing from source (`uv`), every
  setting of this part (with defaults), the first run and the setup code, several processes (`SETUP_CODE`, the secret
  key), sessions and CSRF in short, throttling and `FORWARDED_ALLOW_IPS`, the secret key (backup, rotation), the
  recovery CLI. Compose, Helm, SMTP and OIDC come with parts E and I; the page says so. The docs test pins the
  setting names and the CLI commands against the code (each `OPEN_SCHEDULER_*` name in the page is read by
  `read_app_settings`, and each command is registered).
- [ ] **Step 3:** The roadmap's M7 row gains part C. Run everything:
  - `just lint`;
  - `just test` (the library, the app, the examples, JS);
  - `just test-pg` in the background (about 30 minutes);
  - `just gen-client` leaves no diff.
  All green, then the ledger's `Task 11: complete` line, then the Fable review of the whole part.

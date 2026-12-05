# M6 Part A: Identity Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Execution method chosen by the owner:** native (implemented in one session). Then a sub-agent on the Fable model
> reviews and tests the whole batch thoroughly, **before anything is committed**. The findings are fixed, and only then
> is the batch committed to `main` and pushed.

**Goal:** Part A of M6. The library answers its host hooks from a bearer JWT (`JwtHooks`), gives permissions from
groups by configuration (`RoleMap`), and remembers the users it has seen (`KnownUsers`), so a host with no user
directory of its own (the engine, part B) can name people and serve calendar feeds. Five optional hooks reach every
host: a 401's challenge, a credential's end, a batch of users, forgetting a user, and binding to the plugins. A live
stream ends when its token does. Spec §1.4 done-when 1–4, §2, §8, §9 (identity, role mapping, users seen, streams).

**Architecture:**

- **Hooks (library core).** `hooks.py` gains five `runtime_checkable` protocols, found with `isinstance` as
  `UserLookup` is. `create_app` calls `bind_scheduler(scheduler)` once the plugins are loaded. The route layer puts the
  challenge on every 401. Reads name people after their read closes, through `get_users` when it's there.
  `DELETE /v1/users?id=` forgets a user through `forget_user`. A live stream ends at `credentials_expire_at`, and
  `Hub.close()` ends them all.
- **`open_scheduler.identity`** (new package):
  - `settings.py`: `JwtSettings`, a frozen dataclass checked when made (no PyJWT needed);
  - `roles.py`: `RoleMap` (no PyJWT needed);
  - `users.py`: `KnownUsers`, over the new system table `os_known_user` (no PyJWT needed);
  - `keys.py`: the key sources: static PEM keys, a secret, a JWKS with its cache and fetch limits, and discovery
    (needs the `jwt` extra);
  - `tokens.py`: `TokenChecker`, which checks a token and reads its claims into a `Checked` or a `Refusal`, and logs
    refusals (needs the extra);
  - `hooks.py`: `JwtHooks`, which puts them together (needs the extra).

  `identity/__init__.py` imports the PyJWT-backed names lazily (module `__getattr__`), so `RoleMap`, `KnownUsers` and
  `JwtSettings` import without the extra, as Django and Flask hosts in part C use them.
- **PyJWT** checks the signature, `exp`, `nbf`, `iat` and `aud`. Our code picks the key and the one algorithm per
  token, and checks what PyJWT doesn't, or doesn't on every version the floor allows: `iss` equality, header keys,
  `crit`, key sizes and curves, claim shapes, ranges and control characters.

**Tech Stack:** Python 3.11+, PyJWT `>=2.10.1` with `cryptography` (the new `jwt` extra), SQLAlchemy 2.1, Alembic,
FastAPI; pytest with SQLite and PostgreSQL, Hypothesis, trustme; the stdlib's `http.server` for the test JWKS server.

**Spec:** `docs/specs/2026-12-05-m6-service-mode.md`: §1.3 (A), §1.4 done-when 1–4, §2.1–§2.8, §8, §9, §11, §12.

## Global Constraints

- Library code only: nothing here reads environment variables or starts a server (part B does).
- New dependencies only in the `jwt` extra: `PyJWT[crypto]>=2.10.1` (MIT; `cryptography` Apache-2.0/BSD). 2.10.0
  compares `iss` as a substring, so the floor is 2.10.1, and we compare `iss` ourselves as well. The PyJWT-backed
  modules raise `ImportError("pip install 'open-scheduler[jwt]'")` without it. The core never imports
  `open_scheduler.identity`.
- pyright strict and ruff clean.
- Every new problem code (`user.not_found`, `identity.keys_unavailable`, `service_unavailable`) gets English and
  German texts in `js/core/src/i18n/{en,de}.json` and an entry in `js/core/test/i18n.test.ts`;
  `tests/test_message_codes.py` proves it.
- `openapi.json` and `js/core/src/api/schema.ts` regenerated (`just gen-client`) whenever routes change; CI's drift
  job checks them.
- The new route gets its entries in `tests/api/test_tenant_isolation.py` (`CHECKS`) and
  `tests/api/test_privacy_sweep.py`, as every route does (`CLAUDE.md` §4.12).
- Tests on SQLite and PostgreSQL (`just test`, `just test-pg`). `just test` and `just lint` clean at each task's end.
- Tokens are never logged. Values from unchecked tokens are logged with `repr`, cut to 100 characters, rate-limited.
  Secrets never appear in a `repr`, an error text or a log line.
- Commits as tony158 (signed off), built after the review from per-task snapshots, as in M5.

## Decisions made while planning (ledgered as rulings in Task 1)

1. **Pruning users seen.** The worker runs without the host's hooks and so without `max_age`. `KnownUsers` prunes
   instead, once a day per process, after its first write of the day commits; the sweep never raises. `prune()` is
   public too. Spec §2.5 is amended with this plan.
2. **The hub's close** ends every open stream with `restart` and the new reason `closing`; a stream asked for on a
   closed hub answers 503 before it starts, so clients back off instead of reconnecting in a loop (core resyncs at once
   on `restart`, but backs off on 5xx: `js/core/src/live/subscribe.ts:101-106,140`). Spec §2.8 is amended.
3. **Headers on problems.** `SchedulerError` gains an optional `headers` mapping that the problem handler copies onto
   the answer (`problem_response` already takes headers, `api/problems.py:77`): the 401's `WWW-Authenticate` and the
   503's `Retry-After` ride on it.
4. **`os_known_user` is a system table** (plain `Base`, as `os_job`; `storage/models.py:527-544`), written through
   `Database.system_write()` (`storage/db.py:124-136`) in a transaction of its own, never through a tenant session:
   the tenant filter (`storage/tenant.py:66-67`) refuses ORM inserts on tenant-scoped tables without a tenant, and the
   prune sweep spans tenants. Every statement but the sweep carries an explicit `tenant_id` predicate.
5. **Per-request state.** `JwtHooks` keeps its result on `request.state.open_scheduler_token` (a `Checked` or a
   `Refusal`); `get_tenant_id`, `challenge` and `credentials_expire_at` read it from there.
6. **HTTP for keys** uses the standard library: an opener built from only `HTTPHandler`, `HTTPSHandler`,
   `ProxyHandler` (proxies from the environment) and a redirect handler that refuses, so `file:`, `ftp:` and `data:`
   URLs fail. TLS with `ssl.create_default_context()` (OpenSSL's `SSL_CERT_FILE`, `SSL_CERT_DIR`). Reads go in chunks
   against a monotonic deadline of 5 seconds in all, as `service/delivery.py:151-198` does for webhooks, with its
   `USER_AGENT`. No new dependency.
7. **`jwks_allow_http`** resolves the host at each fetch; every address must be non-global (`delivery.is_global`,
   `service/delivery.py:85-96`, which handles 100.64.0.0/10 and 6to4), else the fetch fails.
8. **Clocks.** `JwtHooks`, `KnownUsers` and the key cache take `clock: Callable[[], datetime]` (aware UTC now) and
   `monotonic: Callable[[], float]` where they time limits, so tests move time without sleeping. PyJWT has its own
   clock: `exp`, `nbf` and `iat` are always checked against real time, so tests sign tokens with real times and never
   move a fake clock across a token's validity.
9. **One token check per request.** `get_current_user` checks; another call on the same request reads the state.
10. **`RoleMap` before binding** refuses every decision and logs once; `create_app` always binds, so this is for hosts
    that use a map outside `create_app`.
11. **The batch lookup** asks for at most 500 ids per call and splits longer lists. `name_users` uses `get_users` only
    on hooks that also have `get_user` (it adds to `UserLookup`), only for the ids it asked for, and names nobody when
    it raises (logged).
12. **Settings checks** of part B (environment variables, misspelt names) are not here; `JwtSettings` checks its own
    values when made and raises one `ValueError` listing every problem, never quoting a secret.
13. **The binding hook is `bind_scheduler`**, not `bind`: `bind` is a common method name (sockets have one), and an
    `isinstance` check on a protocol only looks at names. Spec §2.4 and §2.7 are amended.
14. **`credentials_expire_at` of `JwtHooks` is `exp + leeway`**, the moment its requests stop passing; a stream that
    ended at `exp` would end at once for a token inside the leeway and loop. Spec §2.8 is amended.
15. **Keys are our own records.** A key ring answers `KeyCandidate(key, kid, alg)` (the cryptography key object, its
    `kid`, its declared `alg` or None), and `jwt.decode` gets the raw key and `algorithms=[header alg]`. A `PyJWK`
    without `alg` assumes one algorithm per key type and refuses PS256, RS384 or HS384 tokens.
16. **HMAC strength.** A secret is offered to `HS256` from 32 bytes, `HS384` from 48 and `HS512` from 64 (RFC 7518
    §3.2); PyJWT 2.11+ warns otherwise.
17. **`JwtHooks` with users** has `get_user`, `get_users` and `forget_user`; without, it has none of them. `JwtHooks.__new__`
    returns the subclass `_JwtHooksWithUsers` when `users` is given, so `isinstance(hooks, UserLookup)` tells them apart
    on every Python version and the spec's `JwtHooks(settings, users=...)` stays the API.

## Review Focus

1. **Algorithm confusion and key fit:** an HS256 token signed with an RSA public key's PEM bytes against a key
   source; an RS256 token against a secret; `ES256` with a P-384 key; a 1024-bit RSA key, static and in a JWKS; a JWKS
   key whose own `alg` differs from the token's; an `oct` key in a JWKS; a `kid` of an RSA key with `alg: ES256`; a
   header carrying `jwk` or `jku`. Expected: each refused with the reason §2.6 names; tests in Tasks 4 and 5.
2. **JWKS under failure and abuse:** 100 tokens with random `kid`s (one fetch); a JWKS that redirects, is 1 MiB + 1,
   drips a byte a second, answers 500, has an untrusted certificate; keys 24 hours past their last good fetch (503
   with `Retry-After`); a reused `kid` (refetch, then pass); discovery naming another issuer or a `file:` `jwks_uri`;
   cold start with 20 parallel first requests (all wait for the one fetch, none get 503). Expected: Task 4.
3. **Claims nobody expects:** any JSON value for `alg`, `kid`, `crit`, `exp`, `iat`, `iss`, `sub`, groups and
   tenant, `exp` of `1e30` or a numeric string, lone surrogates, control characters. Expected: Hypothesis over headers
   and claims in Task 5 (a `Checked` or a `Refusal`, never an exception), and through `JwtHooks` in Task 8.
4. **Users seen across tokens and time:** an older `iat` after a newer one keeps the newer groups and moves
   `seen_at`; 24 hours + 1 second after the last request the feed reads without groups; `DELETE` then a request in the
   same process records again at once; two tenants with the same user id stay apart; a read naming people takes no
   second connection while its own is open. Expected: Tasks 2 and 7.
5. **Mapped permissions everywhere:** a user with only a mapped `owner` gets `tenant_admin: true` from `GET /v1/me`,
   the actions from `GET /v1/workspaces?include=actions` and the timeline's, creates a workspace, assigns a role,
   streams, uses a plugin action, and may not remove the last real admin assignment. Expected: Task 6.

Each line gets its test in the task that owns the code.

---

### Task 1: Ledger, rulings, the extra and a PyJWT check

**Files:**
- Create: `.superpowers/sdd/2026-12-05-m6a-identity/progress.md` (the ledger; git-ignored),
  `private/scripts/snapshot-m6a.sh` (a copy of part F's, for this workspace)
- Modify: `python/open-scheduler/pyproject.toml`, `python/pyproject.toml` (the workspace's dev dependencies),
  `python/uv.lock`, `examples/fastapi/uv.lock`, `python/open-scheduler/tests/test_dependencies.py`

- [ ] **Step 1: The ledger.** The plan's identity line, the 17 decisions as `Task 1: Ruling:` lines, and the
  pre-flight rows:
  - Task 2 produces the protocols, `SchedulerError.headers` and `ServiceUnavailable`; Tasks 3, 4, 6 and 8 consume
    them;
  - Tasks 4–7 produce `JwtSettings`, the key rings, `TokenChecker`, `RoleMap` and `KnownUsers`; Task 8 consumes them.
- [ ] **Step 2: The extra.** `jwt = ["PyJWT[crypto]>=2.10.1"]` under `[project.optional-dependencies]` with a comment
  (MIT; cryptography Apache-2.0/BSD; 2.10.0's substring `iss` check). In `python/pyproject.toml`, where the dev group
  installs `open-scheduler[postgres]`, add the `jwt` extra. `uv lock`, `uv sync`, and the FastAPI example's lock.
- [ ] **Step 3: A floor test** in `test_dependencies.py`: a `floor_of_extra("jwt", "pyjwt")` helper and
  `test_pyjwt_floor_checks_the_issuer_exactly` (the floor is at least 2.10.1). Run it: PASS.
- [ ] **Step 4: Record the PyJWT facts** in the ledger, from the review's runs on 2.10.0–2.15.1 (re-run its script on
  the locked version):
  - `crit` ignored before 2.12: our own check;
  - ES256 with a P-384 key accepted on 2.10.x: our own curve check;
  - `jwk` and `jku` headers ignored by `decode`;
  - `require`, `verify_aud` and `leeway` as expected; a future `iat` refused;
  - `PyJWKSet` keeps `oct`, `use: enc` and private keys, and raises on a malformed entry before 2.14: we parse key by
    key;
  - `verify_sub` and `verify_jti` on by default: we pass both as False and check our own claims.
- [ ] **Step 5:** `just test`. Snapshot 1, ledger.

---

### Task 2: Hook additions, headers on problems, names after the read, and `DELETE /v1/users`

**Files:**
- Modify: `src/open_scheduler/hooks.py`, `errors.py`, `api/problems.py`, `api/routing.py`, `api/app.py`,
  `service/users.py`, `service/timeline.py` (names after the read, near line 305), `service/bookings.py` (near line
  496), `service/__init__.py` (the session's `forget_user`), `js/core/src/i18n/en.json`, `de.json`,
  `js/core/test/i18n.test.ts`, `openapi.json`, `js/core/src/api/schema.ts`, `tests/api/test_tenant_isolation.py`,
  `tests/api/test_privacy_sweep.py`
- Create: `src/open_scheduler/api/routes/users.py`, `tests/api/test_users_route.py`, `tests/test_hook_additions.py`

**Interfaces:**
- Produces (in `open_scheduler.hooks`, exported):
  - `class Challenge(Protocol): def challenge(self, request: Request) -> str | None`
  - `class CredentialsExpiry(Protocol): def credentials_expire_at(self, request: Request) -> datetime | None`
  - `class UserBatchLookup(Protocol): def get_users(self, tenant_id: str, user_ids: Collection[str]) -> Mapping[str, User]`
  - `class UserRecords(Protocol): def forget_user(self, tenant_id: str, user_id: str) -> bool`
  - `class BindScheduler(Protocol): def bind_scheduler(self, scheduler: Scheduler) -> None` (forward reference under
    `TYPE_CHECKING`)
- `SchedulerError(detail, *, code=None, params=None, headers: Mapping[str, str] | None = None)`; `.headers`
- `errors.ServiceUnavailable` (503, `service_unavailable`)
- `SchedulerSession.forget_user(user_id: str) -> None` (`tenant.admin`; `NotFound` `user.not_found`)
- `DELETE /v1/users?id=<1–255 chars>` → 204

- [ ] **Step 1: Write the failing tests.**
  - `test_hook_additions.py`, with a FastAPI host whose hooks have each method or not:
    - a 401 from a host with `challenge` carries `WWW-Authenticate` with its value, for both 401s
      (`routing.py:74,76`); without `challenge`, none; `None` adds none; a value with CR, LF or a character outside
      latin-1 is logged and adds none; a raising `challenge` is logged and adds none;
    - `create_app` calls `bind_scheduler` once with the scheduler, after plugins load (inside it,
      `scheduler.plugins.role_model` holds a test plugin's permission); an exception propagates out of `create_app`;
      a hooks object with an unrelated `bind` method is not called;
    - names: a booking list naming three people makes one `get_users` call, with exactly those ids, and none for no
      ids; without `get_users`, one `get_user` each (as now); `get_users` answering an id it wasn't asked for, or a
      user under a wrong key, is ignored and logged; a raising `get_users` names nobody and the read still answers;
      `get_users` without `get_user` is not used;
    - names take no second connection: with a `StaticPool`-like engine of one connection (`pool_size=1,
      max_overflow=0, pool_timeout=1`), a timeline read and a booking list whose `get_users` opens its own connection
      both answer (RED: the timeout today);
    - a `SchedulerError` with `headers` answers with them; `ServiceUnavailable` answers 503 as a problem.
  - `tests/api/test_users_route.py`:
    - with `UserRecords` hooks: 204 when `forget_user` says True, 404 `user.not_found` when False; called with the
      caller's tenant, after the authorizing read closed;
    - without `UserRecords`: 404 `user.not_found`;
    - 403 without `tenant.admin`; 422 for `id` missing, empty, 256 characters, or holding NUL (as
      `test_unstorable_input.py` does for filters); an id holding `/` reaches the hook whole.
  - The isolation and privacy sweeps get their `DELETE /v1/users` entries; they fail until the route exists.
  - Run `cd python && uv run pytest open-scheduler/tests/test_hook_additions.py open-scheduler/tests/api/test_users_route.py open-scheduler/tests/api/test_tenant_isolation.py open-scheduler/tests/api/test_privacy_sweep.py -q`.
    Expected: FAIL.
- [ ] **Step 2: Implement.**
  - `hooks.py`: the five protocols with docstrings naming spec §2.7; `__all__`.
  - `errors.py`: `headers` on `SchedulerError`; `ServiceUnavailable`.
  - `problems.py`: the `SchedulerError` handler passes `error.headers` to `problem_response`.
  - `routing.py`: both `Unauthenticated` raises get `headers={"WWW-Authenticate": value}` when the hooks are a
    `Challenge` and give a valid value (asked in the threadpool).
  - `app.py`: after `Scheduler(...)`, `if isinstance(hooks, BindScheduler): hooks.bind_scheduler(scheduler)`; the users
    router.
  - `service/users.py`: `name_users` asks `get_users` per 500 ids when the hooks are both `UserLookup` and
    `UserBatchLookup`; keeps only asked ids whose user's `id` matches.
  - `service/timeline.py` and `service/bookings.py`: collect the ids inside the read, call `name_users` after the read
    closes.
  - `routes/users.py` and the session's `forget_user`: authorize `tenant.admin` (target None) and check the id
    (`check_filters`), close the read, then `isinstance(hooks, UserRecords) and hooks.forget_user(tenant_id,
    user_id)`, else `NotFound(code="user.not_found")`.
  - The texts:
    - `user.not_found`: "No user with this id is known." / "Kein Benutzer mit dieser Kennung ist bekannt.";
    - `identity.keys_unavailable`: "Sign-in can't be checked right now. Try again in a moment." / "Die Anmeldung
      kann gerade nicht geprüft werden. Versuchen Sie es gleich noch einmal.";
    - `service_unavailable`: "The service is unavailable right now. Try again in a moment." / "Der Dienst ist gerade
      nicht verfügbar. Versuchen Sie es gleich noch einmal.";
    - the i18n test's code list.
  - `just gen-client`.
- [ ] **Step 3: Run** the four test files, then `just test` and `just lint`. Expected: PASS. Snapshot 2, ledger.

---

### Task 3: Streams that end with their credentials, and the hub's close

**Files:**
- Modify: `src/open_scheduler/service/stream.py`, `service/__init__.py` (`stream(..., until=)`),
  `api/routes/events.py`, `openapi.json`, `js/core/src/api/schema.ts`
- Create: `tests/service/test_stream_until.py`

**Interfaces:**
- Consumes: `CredentialsExpiry`, `ServiceUnavailable` (Task 2).
- Produces: `SchedulerSession.stream(workspace_id, after=None, *, until: datetime | None = None) -> LiveStream`
  (`until` aware); `Hub.close() -> None`; `Hub.closed -> bool`; `StreamMessage` reason `closing`.

- [ ] **Step 1: Write the failing tests** (`test_stream_until.py`, with `tests/service/test_live_stream.py`'s
  helpers):
  - a stream with `until` 2 seconds ahead (hub `max_age` 15 minutes) ends with `restart`/`max_age` after about 2
    seconds; `until` in the past ends it at its first pass; `until` beyond `max_age` changes nothing;
  - the route: a host whose `credentials_expire_at` returns now + 2 s gets a stream that ends so; None, or no method,
    gets the hub's age; a raising hook, or one returning a naive datetime, answers 500 before the stream starts
    (logged as the host's bug);
  - `Hub.close()` ends two open streams (two tenants) with `restart`/`closing` within a second; asking for a stream
    on a closed hub answers 503 `service_unavailable`; `close()` twice is harmless.
  - Run them. Expected: FAIL.
- [ ] **Step 2: Implement.**
  - `LiveStream(..., until: datetime | None)`: inside `messages()`, `deadline = min(started + max_age, started +
    (until - datetime.now(UTC)).total_seconds())`.
  - `Hub.close()`: sets `_closed` under the lock and calls every joined stream's wake; `messages()` checks
    `hub.closed` at the top of each pass and after each wait, and yields `restart`/`closing`. `SchedulerSession.stream`
    raises `ServiceUnavailable` on a closed hub.
  - The route takes `request: Request`, asks `credentials_expire_at` in the threadpool when the hooks have it, and
    refuses a naive answer; its OpenAPI text names `closing` and the 503.
  - `just gen-client`.
- [ ] **Step 3: Run** the file, `tests/service/test_live_stream.py`, `tests/api/test_stream_api.py`,
  `tests/api/test_events_api.py`, `just test`, and `just test-pg` for the stream files. Expected: PASS. Snapshot 3,
  ledger.

---

### Task 4: Settings and keys

**Files:**
- Create: `src/open_scheduler/identity/__init__.py` (lazy exports), `identity/settings.py`, `identity/keys.py`,
  `tests/identity/__init__.py`, `tests/identity/conftest.py` (key fixtures; the JWKS server over HTTP and over TLS
  with a `trustme` CA), `tests/identity/test_settings.py`, `tests/identity/test_keys.py`,
  `tests/identity/test_imports.py`

**Interfaces:**
- Consumes: `ServiceUnavailable` (Task 2), `delivery.is_global`, `delivery.USER_AGENT`.
- Produces:
  - `JwtSettings(issuer: str, audience: tuple[str, ...] = (), any_audience: bool = False, required_claims:
    Mapping[str, str] = {}, jwks_url: str | None = None, jwks_allow_http: bool = False, public_keys: tuple[str,
    ...] = (), secret: str | None = field(default=None, repr=False), algorithms: tuple[str, ...] | None = None,
    leeway: timedelta = timedelta(seconds=30), user_claim: str = "sub", name_claims: tuple[str, ...] = ("name",
    "preferred_username"), groups_claim: str = "groups", tenant: str | None = None, tenant_claim: str | None =
    None)`, frozen; `.tenant_mode` (`tenant` or `"default"` when neither is set); `.allowed_algorithms ->
    frozenset[str]`; `.key_source -> Literal["jwks", "discovery", "pem", "secret"]`
  - `@dataclass(frozen=True) class KeyCandidate: key: object; kid: str | None; alg: str | None`
  - `class KeyRing(Protocol): def candidates(self, kid: str | None, alg: str) -> Sequence[KeyCandidate]; def
    note_failure(self, kid: str | None) -> None`
  - `StaticKeys(pems)`, `SecretKey(secret)`, `JwksKeys(url, *, allow_http, clock, monotonic, fetch=default_fetch)`,
    `DiscoveredKeys(issuer, *, ...)` (no I/O when made: it reads the document at its first `candidates` and again when
    a JWKS fetch fails)
  - `class KeysUnavailable(ServiceUnavailable)` (code `identity.keys_unavailable`, `Retry-After: 30`)
  - `default_fetch(url, *, deadline_s=5.0, limit=1 << 20) -> bytes`

- [ ] **Step 1: Write the failing tests.**
  - `test_settings.py`: missing issuer; neither audience nor `any_audience`; both; `any_audience` without
    `required_claims`; two key sources; a secret of 31 bytes (32 passes; `base64:` decodes first); a bad `base64:`;
    `HS256` with keys, `RS256` with a secret, `none` anywhere; leeway over 5 minutes; `tenant` and `tenant_claim`
    both set; `tenant_claim` alone (tenant mode is the claim); neither (`default`). One `ValueError` lists every
    problem; neither `repr(settings)` nor any error text holds the secret, also for a bad `base64:`.
  - `test_keys.py`:
    - every default algorithm passes: a parametrised test signing with each of the 13 and finding a candidate in
      static keys, in a JWKS with and without `alg` on the key, and (HMAC) in a secret of 64 bytes; HS384 is not
      offered a 32-byte secret, HS512 not a 48-byte one;
    - static keys: two PEMs, a token signed by either has a candidate; an RSA key of 1024 bits is refused when
      loaded, and skipped in a JWKS (logged); a P-384 key is offered to `ES384`, not `ES256`; Ed25519 only to
      `EdDSA`; an RSA key to no `ES*`;
    - JWKS (the local server, a fake monotonic clock):
      - the first `candidates` fetches; within the hour nothing more; after the hour, a fetch;
      - an unknown `kid` fetches once, then not again for 30 seconds (100 calls, 1 fetch); after a failed fetch, the
        next waits 30 seconds too;
      - `note_failure(kid)` of a known kid refetches under the same limit; the request that hit it is refused, and
        the next one with the provider's new key under that `kid` passes;
      - a failed fetch (500, a redirect, 1 MiB + 1 byte, not JSON, a byte a second past the 5-second deadline, an
        untrusted certificate) keeps the old keys and logs; with `SSL_CERT_FILE` naming the test CA, TLS passes;
      - keys 24 hours past their last good fetch raise `KeysUnavailable` from `candidates`;
      - cold start: 20 threads asking at once with no keys make one request and all get its keys (they wait for
        it, bounded by its deadline); with keys present, a racing thread doesn't wait and uses them;
      - `use: enc`, `oct`, private keys and a malformed entry are skipped one by one, the good key beside them kept;
        a key whose `alg` differs from the token's is not offered; a token without `kid` gets at most 10 candidates;
      - `http://` refused unless `allow_http`, and then only for a non-global address (the server on 127.0.0.1
        passes; resolution stubbed to a public address and to 100.64.0.1 / a 6to4 address follows `is_global`);
    - discovery: an `issuer` with and without a trailing `/` reaches `/.well-known/openid-configuration`; a document
      naming another issuer, an `http` `jwks_uri`, or a `file:///` one gives no keys (`KeysUnavailable`), logged; a
      failed JWKS fetch reads the document again; making `DiscoveredKeys` does no I/O.
  - `test_imports.py`: with `jwt` made unimportable (`sys.modules` patched in a subprocess), `from
    open_scheduler.identity import RoleMap, KnownUsers, JwtSettings` works, and `JwtHooks` raises the `ImportError`
    naming the extra.
  - Run `uv run pytest open-scheduler/tests/identity -q`. Expected: FAIL (no package).
- [ ] **Step 2: Implement** `settings.py` and `keys.py`:
  - `default_fetch`: the opener of decision 6; reads 64 KiB chunks until the deadline or `limit + 1` bytes;
  - `JwksKeys` keeps `{kid: KeyCandidate}` plus the kid-less list, `fetched_at`, `last_attempt`, and a
    `threading.Lock`: taken with `acquire(blocking=False)` while keys exist, and with a timeout of the fetch's deadline
    when there are none;
  - key checks on load: RSA `key_size >= 2048`; EC curve by algorithm (`ES256` P-256, `ES384` P-384, `ES512`
    P-521); Ed25519 for `EdDSA`; and on offer: the key's type fits the token's algorithm.
- [ ] **Step 3: Run** the identity tests; `just test`, `just lint`. Expected: PASS. Snapshot 4, ledger.

---

### Task 5: Checking tokens, reading claims, and logging refusals

**Files:**
- Create: `src/open_scheduler/identity/tokens.py`, `tests/identity/test_tokens.py`,
  `tests/identity/test_token_properties.py`, `tests/identity/test_refusal_log.py`

**Interfaces:**
- Consumes: `JwtSettings`, `KeyRing`, `KeyCandidate`, `KeysUnavailable` (Task 4).
- Produces:
  - `@dataclass(frozen=True) class Checked: user: User; tenant_id: str; expires_at: datetime; issued_at: datetime |
    None`
  - `@dataclass(frozen=True) class Refusal: reason: str` (one of spec §2.6's texts)
  - `TokenChecker(settings, keys).check(authorization: str | None) -> Checked | Refusal | None` (None: no token at
    all); `KeysUnavailable` propagates.

- [ ] **Step 1: Write the failing tests** (`test_tokens.py`), each refusal with its §2.6 reason:
  - no header, another scheme, an empty token → None; `bearer` in lower case is accepted; 8 KiB + 1 → `the token is
    malformed`; parts that don't decode → malformed; a JWE (five parts) → malformed;
  - `alg: none`, `HS256` against keys, alg confusion (HS256 signed with the public key's PEM bytes), RS256 against a
    secret → `the token's algorithm is not allowed`; `alg` as a list or a dict → malformed;
  - `crit` in the header → malformed; a `jwk` or `jku` header with the attacker's key → `the token's signature is not
    valid` (our key is used); a known RSA `kid` with `alg: ES256` → `the token has no key that fits`; an unknown `kid`
    → no key that fits;
  - expired (and within leeway passes); `nbf` ahead and `iat` ahead → `the token is not valid yet`; no `exp` →
    malformed; `exp` of `1e30`, a numeric string, a list → malformed; `iat` of `-1e30` → malformed;
  - another issuer, a prefix of it, a substring, an empty `iss`, a non-string `iss` → `the token is from another
    issuer` (or malformed for the non-string);
  - another audience; `any_audience` with `required_claims`: passes; fails when missing; `{"scope": "scheduler"}`
    against `scope: "scheduler-admin"` fails and against `"read scheduler"` passes (space-splitting for `scope` only);
    `{"azp": "web"}` against `azp: "web2"` fails → `the token lacks a required claim`;
  - claims: `sub` missing, 256 characters, a number → `the token has no user` (PyJWT's own `sub` check off); a reserved
    id (`plugin:x`) → no user; names from `name`, then `preferred_username`, cut to 255; groups as one string; a list
    with a number, a dict and a 256-character group in it (those skipped); groups as a number or a dict (no groups);
    1001 groups → `the token has too many groups`; a control character in `sub`, a name, a group or the tenant →
    malformed; a lone surrogate anywhere → malformed;
  - paths: `realm_access.roles`; an exact `https://example.com/groups` claim; an exact `a.b` claim beside a nested
    `a.b` (exact wins);
  - tenant: default; fixed; from a claim; claim missing, a list, or 65 characters → `the token has no tenant`.
  - `test_token_properties.py` (Hypothesis): tokens built from raw bytes (base64url of any JSON header and claims,
    signed with the test key's algorithm), so headers and claims of any shape reach the checker: `check` returns
    None, a `Checked` or a `Refusal`, and never raises.
  - `test_refusal_log.py` (caplog): a refusal logs at `info` with `kid`, `iss` and `sub` as `repr` cut to 100
    characters; a NUL or newline in `sub` is escaped; the 11th refusal in a minute is not logged alone, and the next
    minute logs one count line; the raw token appears in no record on any refusal path.
  - Run them. Expected: FAIL.
- [ ] **Step 2: Implement** `TokenChecker.check`:
  1. scheme and size; `jwt.get_unverified_header` (malformed on error); `alg` must be a `str` in
     `settings.allowed_algorithms`; refuse `crit`;
  2. `keys.candidates(kid, alg)`; none → no key that fits;
  3. for each candidate: `jwt.decode(token, candidate.key, algorithms=[alg], audience=..., leeway=..., options=
     {"require": ["exp", "iss"], "verify_aud": not settings.any_audience, "verify_sub": False, "verify_jti":
     False})` inside `try` catching `jwt.PyJWTError`, `TypeError`, `ValueError` and `OverflowError`; an
     `InvalidSignatureError` with a `kid` calls `keys.note_failure(kid)`;
  4. then our own: `claims["iss"] == settings.issuer`; `exp` and `iat` numbers within years 1970–9999; required
     claims; the claim rules; the tenant;
  5. map each failure to its §2.6 reason; log the refusal through a small rate limiter (10 a minute, then a count).
- [ ] **Step 3: Run** them; `just test`, `just lint`. Expected: PASS. Snapshot 5, ledger.

---

### Task 6: Role mapping

**Files:**
- Create: `src/open_scheduler/identity/roles.py`, `tests/identity/test_role_map.py`

**Interfaces:**
- Consumes: `RoleModel`, `decide` (`open_scheduler.permissions`), `BindScheduler` (Task 2).
- Produces: `RoleMap(mapping: Mapping[str, str | Sequence[str]])`; `.bind_scheduler(scheduler) -> None`;
  `.permissions_for(user: User) -> frozenset[str]`; `.decide(check: AuthCheck) -> bool`; `.bound -> bool`

- [ ] **Step 1: Write the failing tests** (`test_role_map.py`, with a FastAPI host whose `authorize` is
  `role_map.decide` and whose `bind_scheduler` binds it; a test plugin declaring a permission in the `member` preset
  and an action that needs it; SQLite and PostgreSQL):
  - binding: a map naming the plugin's permission binds; an unknown preset, an unknown permission or a number raises
    from `create_app`; an unbound map refuses and logs once;
  - union: groups `a` → `viewer` and `*` → `member` give both; `owner` holds the plugin's permission; `member` holds
    it too (the plugin named that preset);
  - per decision, a user whose only permissions are mapped (no assignments in the tenant):
    - `owner`: `GET /v1/me` answers `tenant_admin: true`; creates a workspace; `GET /v1/workspaces?include=actions`
      lists its actions; the timeline's `actions` allow booking; creates and moves a booking; assigns a role to
      someone (`role.assign`); opens a stream; runs the plugin's action;
    - `viewer`: reads the timeline; may not book (403); `tenant_admin: false`;
    - with one real admin assignment in the tenant, the mapped `owner` may not delete it (409
      `role_assignment.last_admin`), and `GET /v1/role-assignments` lists only the real one.
  - Run them. Expected: FAIL.
- [ ] **Step 2: Implement.** `bind_scheduler` takes `scheduler.plugins.role_model`; presets expand from it;
  permission names must be in `role_model.permissions`. `decide(check)` returns
  `decide(replace(check, permissions=check.permissions | self.permissions_for(check.user)))`.
- [ ] **Step 3: Run** them on both databases; `just test`, `just lint`. Expected: PASS. Snapshot 6, ledger.

---

### Task 7: Users seen

**Files:**
- Create: `src/open_scheduler/storage/migrations/versions/0010_known_users.py`,
  `src/open_scheduler/identity/users.py`, `tests/identity/test_known_users.py`, `tests/storage/test_upgrade_0010.py`
- Modify: `src/open_scheduler/storage/models.py` (`KnownUserRow(Base)`, a system table),
  `tests/storage/test_migrations.py` (its third exception to the `(tenant_id, id)` rule, lines 48-68),
  `tests/storage/test_tenant_filter.py` (a case: the table is not tenant-scoped, and `KnownUsers` writes without a
  tenant session)

**Interfaces:**
- Produces: `KnownUsers(db: Database | Engine | str, *, max_age: timedelta | None = timedelta(days=90),
  groups_max_age: timedelta = timedelta(hours=24), memory: timedelta = timedelta(minutes=5), clock=...)`;
  `.record(tenant_id, user, *, issued_at: datetime | None) -> None`; `.get(tenant_id, user_id) -> User | None`;
  `.get_many(tenant_id, user_ids) -> dict[str, User]`; `.forget(tenant_id, user_id) -> bool`; `.prune() -> int`

- [ ] **Step 1: Write the failing tests** (`test_known_users.py`, SQLite and PostgreSQL, a fake clock):
  - the migration creates `os_known_user` with primary key (`tenant_id`, `user_id`) and an index on `seen_at`;
    downgrade drops it; `test_upgrade_0010.py` upgrades a 0009 database with data in it;
  - record then get: name and groups; again within 5 minutes with the same values: no write (count statements);
    changed groups: a write; after 5 minutes: a write that moves `seen_at`;
  - an older `issued_at` after a newer one: name, groups and `issued_at` stay the newer ones, `seen_at` moves;
  - `get` 24 hours + 1 second after `seen_at`: the user without groups; 90 days + 1 second: None; `max_age=None`:
    the user;
  - `get_many`: three users in one query, unknown ones left out, 600 ids in two queries;
  - `forget`: True then False; after `forget`, `record` writes at once (the memory was cleared);
  - two tenants with the same user id stay apart in every method;
  - pruning: the first write of a day, after it commits, deletes rows older than `max_age` in every tenant; the
    second write that day doesn't sweep; a failing sweep logs and doesn't raise; `prune()` returns the count;
  - a failing database on `record` logs and doesn't raise.
  - Run them. Expected: FAIL.
- [ ] **Step 2: Implement** the migration (core history, `0010`, after `0009_preset_permissions`), the model, and
  `KnownUsers` through `Database.system_write()`. The upsert is `INSERT … ON CONFLICT (tenant_id, user_id) DO UPDATE`
  on both dialects, with no `WHERE`: `seen_at` always takes the new value, and `display_name`, `groups` and
  `issued_at` take it by `CASE WHEN excluded.issued_at >= os_known_user.issued_at`.
- [ ] **Step 3: Run** them; `just test`, `just test-pg` for the files, `just lint`. Expected: PASS. Snapshot 7,
  ledger.

---

### Task 8: `JwtHooks` and the done-when tests

**Files:**
- Create: `src/open_scheduler/identity/hooks.py`, `tests/identity/test_jwt_hooks.py`,
  `tests/identity/test_done_when.py`
- Modify: `src/open_scheduler/identity/__init__.py` (exports)

**Interfaces:**
- Consumes: everything above.
- Produces: `JwtHooks(settings: JwtSettings, *, roles: RoleMap | None = None, users: KnownUsers | None = None,
  keys: KeyRing | None = None, clock=...)` with `get_current_user`, `get_tenant_id`, `authorize`, `challenge`,
  `credentials_expire_at` (the token's `exp` + leeway), `bind_scheduler`; with `users`, an instance of the subclass
  `_JwtHooksWithUsers` (decision 17) that adds `get_user`, `get_users`, `forget_user`.

- [ ] **Step 1: Write the failing tests.**
  - `test_jwt_hooks.py`:
    - `get_current_user` checks once per request (a counting key ring); a refusal leaves `None` and the reason on the
      request; `KeysUnavailable` raises out of it, so the API answers 503 with `Retry-After: 30`;
    - `challenge`: `Bearer realm="open-scheduler"` without a token; with `error="invalid_token"` and the reason after
      a refusal;
    - `credentials_expire_at` is `exp` + leeway;
    - `authorize` without `roles` is `decide(check)`; with `roles`, `roles.decide(check)`;
    - `isinstance(hooks, UserLookup)` is False without `users`, True with, on the test's Python; the `ics` plugin
      leaves itself out without (`GET /v1/plugins` lists no `ics`);
    - every accepted token records its user with `iat`;
    - Hypothesis through `JwtHooks` with `KnownUsers`: any header and claims (as in Task 5) give a user or `None`,
      never an exception, and never a record for a refused token.
  - `test_done_when.py` (a FastAPI host mounting `create_app` with `JwtHooks`, test key pair; SQLite and
    PostgreSQL):
    1. done-when 1: `GET /v1/me` 200 with a good token; 401 with `WWW-Authenticate` and `invalid_token` for expired,
       another key, another issuer, another audience, `alg: none`;
    2. done-when 2: the role map, a workspace created by the admin group's token in an empty tenant; another token
       views but gets 403 on booking;
    3. done-when 3: Bob's token once, then the list names "Bob" (one `get_users` call); his feed reads as him;
       `DELETE /v1/users?id=bob` then the feed answers 404 until Bob's next request; 24 hours + 1 second later
       (`KnownUsers`' clock) the feed reads without his group's permissions;
    4. done-when 4: a token whose `exp` + leeway is 2 seconds away opens a stream that ends with `restart` then.
  - Run them. Expected: FAIL.
- [ ] **Step 2: Implement** `JwtHooks`.
- [ ] **Step 3: Run** the identity suite on both databases; `just test`, `just test-pg`, `just lint`. Expected:
  PASS. Snapshot 8, ledger.

---

### Task 9: Docs

**Files:**
- Modify: `docs/getting-started.md` (a new "18. Service mode" with the identity parts: tokens, keys, claims, role
  mapping, users seen and offboarding, the new hooks; the engine's own sections come in part B), `docs/roadmap.md`
  (M6 row: part A done), `python/open-scheduler/tests/test_docs.py` (pins for the new section's key phrases, and the
  count of `python` blocks, `test_docs.py:19-20`)

- [ ] **Step 1:** Write the section, with one example per identity provider for the claims settings (Keycloak's
  `realm_access.roles`, Auth0's namespaced claim, Microsoft Entra ID's `roles` and the groups overage, a backend that
  signs its own) and the hooks table of spec §2.7 for embedded hosts. Every `python` block runs offline in the docs
  test (no fetch: the examples use `public_keys` or a `secret`, or are marked as not run the way the guide marks
  them today).
- [ ] **Step 2:** `just test` (the docs test), `just lint`. Snapshot 9, ledger. Then the review (house process).

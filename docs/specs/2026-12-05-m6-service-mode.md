# M6: Service mode

> **Status:** spec (2026-12-05), under the owner's go-ahead for the whole roadmap. Part of the
> [v1 roadmap](../roadmap.md). It builds on [M1](2026-12-02-m1-walking-skeleton.md) to
> [M5](2026-12-05-m5-ui-depth.md) and doesn't repeat them. The overall design is in [`CLAUDE.md`](../../CLAUDE.md)
> (§4.2, §4.6 and §4.11 for this milestone).

## 1. Goal and scope

So far Open Scheduler runs one way: a Python host mounts the API and answers the hooks in code. M6 lets every other
backend use it too, and completes the library for v1.

- **Service mode:** a backend in any language (Java, .NET, Node, PHP, Go) runs the **engine**, a container with the
  library's API and nothing else, and calls it over REST. Users reach it with tokens the backend issues or its
  identity provider signs; the engine checks them against a JWKS.
- **Embedded mode, beyond FastAPI:** Django and Flask hosts mount the API as they mount anything else.
- **UI only:** the elements talk to the engine straight from the browser, with a token in `getHeaders`.

### 1.1 In scope

- **The identity adapter** (library): `JwtHooks`, the host hooks answered from a bearer JWT, checked against a JWKS
  URL, an issuer's discovery document, public keys or a shared secret. Claims give the user, their name, their groups
  and the tenant.
- **Role mapping** (library): `RoleMap`, which gives users permissions from their groups by configuration, tenant-wide,
  on top of the role assignments in the database.
- **Users seen** (library): the people the engine has seen in tokens, kept so it can name them in reads and read
  calendar feeds as their owner (`get_user`).
- **Hook additions** (library): optional hooks for a 401's challenge, a credential's end, a batch of users and
  forgetting a user, so every host gets what the engine needs (§2.7).
- **The engine:** `open-scheduler serve`, an ASGI server for the API with health checks, CORS, a request size limit,
  its public URL and its OpenAPI document, configured by environment variables; and its container image.
- **Live updates across tokens:** a live stream ends when its token does, and `@open-scheduler/core` reconnects with a
  fresh one (§2.8).
- **Releases:** the OpenAPI document and the engine image published with every release, by a release workflow.
- **Examples:** `examples/plain-html` (UI only, against the engine), `examples/django` and `examples/flask`
  (embedded), `examples/spring-boot` (service mode).

### 1.2 Out of scope

| Not in M6 | Comes in |
|---|---|
| The app's login, accounts, sessions, OIDC client, TOTP | M7 (app) |
| Docker Compose and Helm for the app, the app image | M7 |
| Publishing to PyPI and npm | at launch: it needs the owner's accounts (**Amended 2026-12-22:** wired, decision 10) |
| Token introspection (opaque tokens), mTLS, API keys | later: JWTs cover the identity providers v1 targets |
| Encrypted tokens (JWE) | later |
| Several issuers in one engine (e.g. Microsoft Entra ID's multi-tenant apps, an issuer per customer) | later; one engine per issuer until then |
| Workspace-scoped role mapping | later; in M6 a tenant assigns roles to groups per workspace through the API (§2.4) |
| Pushing users and groups to the engine (`PUT`) | later; M6 learns them from tokens and forgets on request (§2.5) |
| Examples in .NET, Node, PHP or Go | later; the Spring Boot example shows the pattern, and the OpenAPI document generates clients |
| A user directory API (listing people, inviting) | M7 |

### 1.3 Four parts

M6 ships in four parts, in this order. Each part has its own plan, its own review of the whole change and its own
merge into `main`. No part depends on a later one.

| Part | Delivers |
|---|---|
| **A: identity** | `JwtHooks` (§2.1–§2.3, §2.6), `RoleMap` (§2.4), users seen (§2.5), the hook additions (§2.7), streams that end with their token (§2.8, server side) |
| **B: the engine** | `open-scheduler serve` and its settings (§3), the image (§3.8), the release workflow and CI (§4), `just engine`, core's reconnect with a fresh token (§2.8, client side), `examples/plain-html` and its end-to-end test |
| **C: Django and Flask** | `examples/django` (§5) and `examples/flask` (§6) |
| **D: Spring Boot** | `examples/spring-boot` and its compose file (§7), the service-mode end-to-end test and its CI job (§9) |

### 1.4 Done when

Part A:

1. A FastAPI host using `JwtHooks` with a test key pair answers `GET /v1/me` for a token signed with the key, and 401
   with `WWW-Authenticate: Bearer error="invalid_token"` for one that has expired, is signed by another key, names
   another issuer or audience, or uses `alg: none`.
2. With the role map `{"scheduler-admins": "owner", "*": "viewer"}`, a token whose groups hold `scheduler-admins`
   may create a workspace in a tenant that has no role assignments, and any other token may view it but not book.
3. After Bob's token has been seen once, the list names him "Bob", and his calendar feed reads as him; after
   `DELETE /v1/users?id=bob`, the feed answers 404 until his next request. A day after his last request, his feed
   reads without the permissions his groups gave him.
4. A live stream opened with a token that expires in a minute ends with `restart` when it expires.

Part B:

5. `docker run` of the engine image with a public key, an issuer and an audience in the environment starts on SQLite,
   migrates, and answers `/readyz` 200, `GET /v1/me` for a signed token, and `/openapi.json`.
6. `examples/plain-html`, served from another origin listed in `OPEN_SCHEDULER_CORS_ORIGINS`, shows `<os-timeline>`
   against the engine with a token from `getHeaders`; a booking dragged there moves; live updates arrive, and keep
   arriving after the token is replaced. Its Playwright test runs in CI.
7. CI builds the image and runs its smoke test. The release workflow, run by hand, builds the image for amd64 and
   arm64 without pushing.

Part C:

8. `examples/django`: a Django user signed in with Django's login sees `<os-timeline>` at `/`; the API is mounted at
   `/scheduler/`; Django superusers are owners. Its tests pass in CI.
9. `examples/flask`: the same with Flask's session, the API mounted through an ASGI-to-WSGI adapter. Its tests pass
   in CI.

Part D:

10. `docker compose up` in `examples/spring-boot` starts the engine and the Spring Boot app. Alice signs in to the
    app, sees the Rooms timeline (which the app created through the API at its first start), books Room 1, and moves
    the booking. The app's webhook receiver checks the signatures and lists `booking.created` and `booking.updated`
    on its page.
11. Bob, signed in to the app, may book but not approve; the engine knows him from his token alone.

Every part: all tests and CI checks pass, on SQLite and PostgreSQL.

## 2. The identity adapter (part A)

`open_scheduler.identity` (new; needs the `jwt` extra, §3.8) holds `JwtHooks`, `JwtSettings`, `RoleMap` and
`KnownUsers`. They're plain library classes: the engine (§3) builds them from the environment, and an embedded host
can use them in code.

```python
from open_scheduler.identity import JwtHooks, JwtSettings, KnownUsers, RoleMap

settings = JwtSettings(issuer="https://login.example.com/realms/acme", audience=("open-scheduler",))
hooks = JwtHooks(settings, roles=RoleMap({"scheduler-admins": "owner"}), users=KnownUsers(engine))
app = create_app(engine, hooks)
```

### 2.1 Tokens

- The token comes in `Authorization: Bearer <token>`, as a signed JWT in compact form. Anything else (no header,
  another scheme, an unsigned or encrypted token, a token of more than 8 KiB) means no user, so the API answers 401
  (M1).
- The header's `alg` must be one of the allowed algorithms (§2.2). `none` never is. The header's `jwk`, `jku`, `x5u`
  and `x5c` are never used to find a key, and a token whose header lists `crit` extensions is refused.
- Checked claims:
  - `exp` is required and must be in the future;
  - `nbf` and `iat`, when present, must not be in the future;
  - each with a leeway of 30 seconds (`leeway`, at most 5 minutes);
  - `iss` must equal the configured issuer, character for character. **The issuer is required**: every identity
    provider sets it, and it keeps tokens from another issuer out even when keys are shared;
  - `aud` must contain one of the configured audiences. **The audience is required** too, so a token the issuer made
    for another application is refused. A provider whose access tokens carry no usable `aud` is configured with
    `any_audience=True` and `required_claims` instead (next item); the engine refuses to start with neither an
    audience nor that choice;
  - `required_claims`: claims the token must carry, each with a value it must equal or, for a list claim, contain.
    For example `{"azp": "scheduler-web"}`, or `{"scope": "scheduler"}`, where a space-separated `scope` counts as a
    list.
- A token stays valid until `exp`: the engine keeps no list of used or revoked tokens, so a stolen token works until
  then. Identity providers' short lifetimes (5 to 60 minutes) bound that; the docs say so.
- A token is checked once per request: `get_current_user` checks it and keeps the result on the request, and the other
  hooks read it from there.
- Why a token was refused (expired, wrong signature, wrong issuer, …) is logged at `info` with the token's `kid`, `iss`
  and `sub`, never the token itself. Those values come from an unchecked token, so they're logged escaped (`repr`) and
  cut to 100 characters, and at most 10 refusals a minute are logged one by one; the rest are counted in one line a
  minute. The reason is also named in the 401 (§2.6).

### 2.2 Keys

One key source, chosen by which setting is given:

| Setting | Keys |
|---|---|
| `jwks_url` | a JWKS document at that URL |
| none of the three | the issuer's OpenID discovery document (`<issuer>/.well-known/openid-configuration`, with one `/` between them whether or not the issuer ends in one), whose `jwks_uri` is used as `jwks_url` |
| `public_keys` | one or more PEM public keys (RSA, EC or Ed25519), so a key can be rotated: tokens signed with any of them pass |
| `secret` | a shared secret for HMAC: at least 32 bytes, as UTF-8 text, or base64 after `base64:` |

More than one of `jwks_url`, `public_keys` and `secret` is a configuration error.

- **Algorithms** (`algorithms`): by default `RS256`, `RS384`, `RS512`, `PS256`, `PS384`, `PS512`, `ES256`,
  `ES384`, `ES512` and `EdDSA` for keys, and `HS256`, `HS384` and `HS512` for a secret. HMAC algorithms are never
  allowed with keys, nor key algorithms with a secret, so a public key can't be used as an HMAC secret. A key must
  fit the token's algorithm: an RSA key of at least 2048 bits for `RS*` and `PS*`, the curve the algorithm names for
  `ES*` (P-256 for `ES256`, …), an Ed25519 key for `EdDSA`. A JWKS key with an `alg` of its own must name the token's.
- **JWKS:**
  - The URL must be `https`. `jwks_allow_http` allows `http` for a host that resolves to a loopback or private
    address only, for a JWKS on a compose network.
  - A JWKS key is used for signatures only: one with `use` other than `sig`, a private key, or a symmetric (`oct`)
    key is skipped.
  - A token's `kid` picks the key. A token without `kid` is tried with the keys that fit its algorithm, at most 10.
  - Keys are fetched at the first token, then kept for an hour. The engine fetches again, at most once every 30
    seconds, when a token's `kid` isn't among them, when a token with a known `kid` fails its signature (a provider
    that reused a `kid` for a new key), and after a failed fetch. Until a fetch brings the key, such tokens are
    refused, so made-up `kid`s can't make the engine fetch more often.
  - One fetch runs at a time; requests during a fetch use the keys there are.
  - A fetch has 5 seconds, follows no redirects and reads at most 1 MiB. It honours the usual proxy variables
    (`HTTPS_PROXY`, `NO_PROXY`) and the CA bundle OpenSSL is given (`SSL_CERT_FILE`, `SSL_CERT_DIR`), for an identity
    provider inside a company network.
  - A failed fetch keeps the keys there are, for at most 24 hours after their last successful fetch, and is logged.
    Without keys (none fetched yet, or the last ones too old), the API answers 503 `identity.keys_unavailable` with
    `Retry-After: 30` instead of 401, so clients wait rather than ask the user to sign in again.
- **Discovery:** the document is fetched with the same limits. Its `issuer` must equal the configured issuer and its
  `jwks_uri` must follow the rule for `jwks_url`; otherwise the engine logs why and has no keys. It's fetched again
  when a JWKS fetch fails.
- Keys are fetched in the threadpool the hooks run in (M1), never on the event loop.

### 2.3 Claims

| What | Setting | Default | Rules |
|---|---|---|---|
| user id | `user_claim` | `sub` | a string of 1–255 characters, else no user. The library's reserved ids (`open-scheduler`, `plugin:…`) are refused, as for every host (M4) |
| name | `name_claims` | `name`, `preferred_username` | the first that is a non-empty string, cut to 255 characters; none: an empty name, and UIs show the id |
| groups | `groups_claim` | `groups` | a list of strings, or one string; other values in the list are skipped; groups of more than 255 characters are skipped; more than 1000 groups: the token is refused (`the token has too many groups`), never cut, so a mapped group can't go missing |
| tenant | `tenant_claim`, or `tenant` | `tenant` = `default` | `tenant`: one fixed tenant for every token. `tenant_claim`: the tenant is that claim, a string of 1–64 characters; a token without it is refused. Setting both is a configuration error |

- A claim value with a control character (U+0000–U+001F, U+007F) in the user's id, a group or the tenant makes the
  token refused (`the token is malformed`): PostgreSQL can't store NUL (M1), and the others have no place in ids. In
  the name, which is only shown, each becomes a space, so a tab in a directory's display name doesn't lock its person
  out (amended with the part A review).
- A claim setting is a claim name. When the token has no claim of that exact name and the name holds dots, it's read
  as a path into nested objects: `realm_access.roles` reads `{"realm_access": {"roles": [...]}}`. A name like Auth0's
  `https://example.com/groups` is found by its exact name first. A path can't reach a key that holds a dot itself; the
  docs say so.
- Microsoft Entra ID sends at most 200 groups in a token and a link instead beyond that ("groups overage"). The docs
  say to emit app roles or a filtered group list instead; the adapter doesn't follow the link.

Groups are how a tenant gives roles to people its identity provider groups: an assignment to the principal
`{"kind": "group", "id": "staff"}` (M3 §3.2) gives its role to every token whose groups hold `staff`. Keycloak's realm
roles become groups with `groups_claim="realm_access.roles"`.

### 2.4 Role mapping

`RoleMap` gives permissions from groups by configuration, tenant-wide, without assignments in the database. It's for
hosts whose roles live in their own system: the identity provider's "admin" group maps to `owner`, and nobody has to
run `roles bootstrap`.

- It's a mapping from a group to a preset name (`viewer`, `member`, `planner`, `approver`, `admin`, `owner`, M3
  §3.2) or to a list of permissions. The key `*` applies to every signed-in user.
- A user's mapped permissions are the union of those of each of their groups in the map, and of `*`. A preset maps
  to its permissions as the library defines them, with the plugins' permissions it holds (M4), not to the tenant's
  role of that preset, which the tenant may have changed; the docs say so.
- **Binding:** the plugins' permissions are known only once the API is made, so `create_app` binds the hooks to it
  (§2.7, `bind_scheduler`) before it serves. `JwtHooks` binds its `RoleMap` then: from there on its presets hold the plugins'
  permissions, and every name in the map is checked. An unknown preset, an unknown permission, or a value that's
  neither raises there, so the engine refuses to start. A map that is never bound refuses every decision, logged.
- `JwtHooks.authorize` answers `decide()` (M3 §3.3) over the check's permissions plus the mapped ones. Mapped
  permissions are tenant-wide: they count in every workspace and for tenant-wide actions.
- `RoleMap` doesn't depend on JWTs: any host can use it in its own `authorize`, as `role_map.decide(check)`, after
  binding it with `role_map.bind_scheduler(scheduler)` from its own `bind_scheduler`.
- Mapped permissions don't count as assignments: `role_assignment.last_admin` (M3 §3.4) still counts the database's
  alone, and role assignments' reads show the database's.

Every decision of the library goes through `authorize` with the check's permissions, so mapped permissions count
wherever assigned ones do: reads, writes, the timeline's actions, `GET /v1/me`, the stream and plugin actions. A test
proves this for each kind of decision (§9).

### 2.5 Users seen

A service-mode engine has no user directory: it knows people only from their tokens. `KnownUsers` remembers them, so
the library can name people in reads (M5 §12.5) and read calendar feeds as their owner (M4 §12.4), both through
`get_user`.

- **Storage:** `os_known_user` (core migration 0010): `tenant_id`, `user_id`, `display_name`, `groups`, `issued_at`
  (the token's `iat`, or the time it was seen when it has none), `seen_at`; one row per user and tenant.
- **Recording:** after a token is accepted, `JwtHooks` records its user, unless a token issued later is already on
  record, so an older token still in use can't put back groups a newer one dropped. A process remembers what it
  recorded for 5 minutes, and writes again only when the name or the groups changed or that time is up; a failed
  write is logged and never fails the request.
- **Looking up:** `get_user(tenant_id, user_id)` answers the recorded user while `seen_at` is within `max_age`
  (default 90 days; `None`: always), with their name. **Their groups count for 24 hours** after `seen_at`
  (`groups_max_age`); after that the user is answered without groups. M4 §12.6 asks `get_user` for the user "as they
  are now", which a directory knows and a token only tells at the time: the groups a token gave count as long as a
  token of the day could still be in use, and no longer, so someone removed from a group keeps that group's access to
  feeds for a day at most. Without `seen_at` within `max_age`, the user is unknown: reads show their id, and their
  feeds answer 404, until their next request.
- **Batch:** `get_users(tenant_id, user_ids)` answers many users in one query (§2.7), so a read names its people in
  one lookup instead of one each.
- **Forgetting:** `DELETE /v1/users?id=<user id>` (new, `tenant.admin`) deletes the record and what this process
  remembers of it, 204, or 404 `user.not_found` when there's none. Use it when someone leaves or changes groups: their
  feeds stop at once. Their next request records them again with what the token says, so the identity provider must
  also stop issuing them tokens. Another engine may not record them again for up to 5 minutes; their feeds stay off
  until it does.
- **Pruning:** `KnownUsers` deletes records whose `seen_at` is older than `max_age`, once a day per process, after
  its first write of the day (the worker runs without the host's hooks, so it doesn't know `max_age`); `prune()` does
  it on demand.
- Without `users`, `JwtHooks` has no `get_user`: reads name nobody and the `ics` plugin leaves itself out (M4 §12.6),
  as for any host without one.
- `KnownUsers` takes the library's database (`Engine`, URL or `Database`), and works with any hooks: an embedded host
  may call `known_users.record(tenant_id, user, issued_at=...)` and `known_users.get(tenant_id, user_id)` from its
  own.

### 2.6 Refusals

The API's 401 (M1) stays a problem document. `create_app` adds `WWW-Authenticate` to every 401 from the hooks'
`challenge` (§2.7), as RFC 6750 says. `JwtHooks` keeps why it refused a token on the request and answers:

- no token: `Bearer realm="open-scheduler"`;
- a refused token: `Bearer realm="open-scheduler", error="invalid_token", error_description="<why>"`, where `<why>`
  is one of `the token has expired`, `the token is not valid yet`, `the token's signature is not valid`, `the token is
  from another issuer`, `the token is for another audience`, `the token lacks a required claim`, `the token's
  algorithm is not allowed`, `the token has no key that fits`, `the token has no user`, `the token has no tenant`,
  `the token has too many groups`, or `the token is malformed`.

A client refreshes its token on `invalid_token` and asks the user to sign in on a plain 401. `@open-scheduler/core`
calls `getHeaders` before each request (M1), so a host that returns a fresh token from it needs nothing more.

### 2.7 Hook additions

New optional hook methods, each found with `isinstance` on a protocol as `get_user` is (M4), so every host may add
them and none has to:

| Protocol | Method | Used for | Without it |
|---|---|---|---|
| `Challenge` | `challenge(request) -> str \| None` | the `WWW-Authenticate` of a 401 (§2.6) | no header |
| `CredentialsExpiry` | `credentials_expire_at(request) -> datetime \| None` | when a live stream ends (§2.8) | streams end at their maximum age alone |
| `UserBatchLookup` | `get_users(tenant_id, user_ids) -> Mapping[str, User]` | names in reads (M5 §12.5) | one `get_user` per person, as now |
| `UserRecords` | `forget_user(tenant_id, user_id) -> bool` | `DELETE /v1/users` (§2.5) | the route answers 404 `user.not_found` |
| `BindScheduler` | `bind_scheduler(scheduler) -> None` | binding a `RoleMap` (§2.4), or anything else that needs the plugins | nothing |

The route `DELETE /v1/users` is part of the API for every host, so the OpenAPI document has it. `JwtHooks` has all
five methods (`get_users` and `forget_user` when it has `users`).

### 2.8 Live updates and tokens

- **Server:** a live stream (M3 §6) ends with `restart` (`reason`: `max_age`) at the earlier of its maximum age (15
  minutes by default, M3 §6.5) and the time the hooks' `credentials_expire_at` gives, for `JwtHooks` the token's
  `exp` plus the leeway (§2.1), the moment its requests stop passing: a stream that ended at `exp` would end at once
  for a token inside the leeway, and the client would reconnect in a loop. A stream can't outlive its token, nor a
  change of groups by more than the token's life.
- **Engine shutdown:** `serve` closes the hub (`Hub.close()`, new) on SIGTERM, which ends every live stream with
  `restart` (`reason`: `closing`), so the elements reconnect to another engine at once. A stream asked of a closed
  hub answers 503 before it starts, so a client that reaches the closing engine again backs off instead of looping.
- **Client** (part B): `@open-scheduler/core` already reconnects after `restart` and calls `getHeaders` for it. A 401
  answering a reconnect no longer ends the stream for good when the client has `getHeaders`: it retries up to three
  times, a few seconds apart, for a host whose fresh token is a moment late, and then reports the 401 as today
  (`os-error`).

## 3. The engine (part B)

### 3.1 `open-scheduler serve`

`open-scheduler serve` runs the API with uvicorn until stopped (Ctrl+C or SIGTERM), then closes the hub (§2.8) and
lets running requests finish for up to 30 seconds. It reads every setting from the environment (§3.2); `--host` and
`--port` override theirs. It needs the `server` and `jwt` extras (§3.8).

`open_scheduler.server.create_server(settings) -> Starlette` builds the same ASGI app, for hosts that run it under
another server (gunicorn with uvicorn workers, hypercorn) or test it.

At start, `serve`:

1. reads and checks the settings, and refuses to start with every problem listed when one is wrong;
2. migrates the database (§3.5), or checks that it's up to date;
3. builds the identity adapter (§2) and the API (`create_app`, which binds the hooks, §2.7), with the plugins;
4. logs what it serves: version, address, public URL, database kind (never the URL), tenant mode, key source,
   plugins.

### 3.2 Settings

Every setting is an environment variable. A setting that holds a secret can also be read from a file: `X_FILE` names
the file, for Docker and Kubernetes secrets; giving both `X` and `X_FILE` is an error.

A mistyped name must not turn a check off. So an unknown `OPEN_SCHEDULER_JWT_*` name, or an unknown name that is
one of the engine's own names misspelt by one or two letters, is a start error; any other unknown `OPEN_SCHEDULER_*`
name is logged as a warning, since plugins may read names of their own. The variables Kubernetes adds for a Service
named `open-scheduler…` (`…_SERVICE_HOST`, `…_SERVICE_PORT…`, `…_PORT_<n>_TCP…`, and `…_PORT=tcp://…`) are skipped,
except that `OPEN_SCHEDULER_PORT=tcp://…` is an error naming `enableServiceLinks: false`.

An empty value counts as unset, as `.env` files write it. A value wrapped in quotes (`"…"` or `'…'`, which `docker
run --env-file` keeps) is an error naming the variable.

| Variable | Default | Meaning |
|---|---|---|
| `OPEN_SCHEDULER_DATABASE_URL` (`_FILE`) | `OPEN_SCHEDULER_DATABASE_URL_DEFAULT`, else none: required | SQLAlchemy URL |
| `OPEN_SCHEDULER_DATABASE_URL_DEFAULT` | empty (the image sets SQLite, §3.8) | the URL used when neither `OPEN_SCHEDULER_DATABASE_URL` nor its `_FILE` is set, so a deployment's `_FILE` doesn't collide with the image's own value |
| `OPEN_SCHEDULER_HOST` | `127.0.0.1` (the image: `0.0.0.0`) | address to listen on |
| `OPEN_SCHEDULER_PORT` | `8080` | port |
| `OPEN_SCHEDULER_PUBLIC_URL` | empty | the URL clients reach the engine at, e.g. `https://scheduler.example.com/api`; absolute URLs the API answers (feed URLs, M4 §12) are built from it (§3.4) |
| `OPEN_SCHEDULER_ROOT_PATH` | the path of `OPEN_SCHEDULER_PUBLIC_URL`, else empty | the path a proxy serves the engine under |
| `OPEN_SCHEDULER_FORWARDED_ALLOW_IPS` | `127.0.0.1` | proxies whose `X-Forwarded-*` headers count (uvicorn's setting) |
| `OPEN_SCHEDULER_MIGRATE` | `true` | migrate at start (§3.5); `false`: refuse to start unless up to date |
| `OPEN_SCHEDULER_RUN_JOBS` | `true` | run jobs in the engine's process; `false` when `open-scheduler worker` runs them (M3 §7.2) |
| `OPEN_SCHEDULER_CORS_ORIGINS` | empty | origins allowed to call the API from a browser, comma-separated (§3.4) |
| `OPEN_SCHEDULER_CORS_HEADERS` | empty | request headers to allow besides the API's own, for plugins' UIs (§3.4) |
| `OPEN_SCHEDULER_MAX_BODY_BYTES` | `1048576` | the largest request body (§3.4) |
| `OPEN_SCHEDULER_SERVE_OPENAPI` | `true` | serve `/openapi.json` |
| `OPEN_SCHEDULER_LOG_LEVEL` | `info` | `debug`, `info`, `warning` or `error` |
| `OPEN_SCHEDULER_ACCESS_LOG` | `false` | log every request (uvicorn's access log); it then holds calendar feeds' secret URLs (M4 §12) |
| `OPEN_SCHEDULER_PLUGINS`, `OPEN_SCHEDULER_DISABLED_PLUGINS` | | as for the other commands (M4) |
| `OPEN_SCHEDULER_EVENT_RETENTION`, `OPEN_SCHEDULER_WEBHOOK_TIMEOUT`, `OPEN_SCHEDULER_WEBHOOKS_ALLOW_PRIVATE_NETWORKS` | | as for `worker` (M3 §7.7) |
| `OPEN_SCHEDULER_STREAM_MAX_AGE` | `15m` | how long a live stream runs at most (M3 §6.5, §2.8): `<n>s`, `<n>m` or `<n>h` |
| `OPEN_SCHEDULER_JWT_ISSUER` | none: required | §2.1 |
| `OPEN_SCHEDULER_JWT_AUDIENCE` | none: required unless `OPEN_SCHEDULER_JWT_ANY_AUDIENCE=true` | comma-separated |
| `OPEN_SCHEDULER_JWT_ANY_AUDIENCE` | `false` | §2.1 |
| `OPEN_SCHEDULER_JWT_REQUIRED_CLAIMS` | empty | JSON object, §2.1 |
| `OPEN_SCHEDULER_JWT_JWKS_URL` | | §2.2 |
| `OPEN_SCHEDULER_JWT_JWKS_ALLOW_HTTP` | `false` | §2.2 |
| `OPEN_SCHEDULER_JWT_PUBLIC_KEYS` (`_FILE`) | | PEM, one or more keys |
| `OPEN_SCHEDULER_JWT_SECRET` (`_FILE`) | | §2.2 |
| `OPEN_SCHEDULER_JWT_ALGORITHMS` | by key source (§2.2) | comma-separated |
| `OPEN_SCHEDULER_JWT_LEEWAY` | `30s` | `<n>s` or `<n>m`, at most `5m` |
| `OPEN_SCHEDULER_JWT_USER_CLAIM` | `sub` | §2.3 |
| `OPEN_SCHEDULER_JWT_NAME_CLAIMS` | `name,preferred_username` | §2.3 |
| `OPEN_SCHEDULER_JWT_GROUPS_CLAIM` | `groups` | §2.3 |
| `OPEN_SCHEDULER_JWT_TENANT_CLAIM` | | §2.3 |
| `OPEN_SCHEDULER_TENANT` | `default` (unless a tenant claim is set) | §2.3 |
| `OPEN_SCHEDULER_ROLE_MAP` | empty | JSON object, §2.4 |
| `OPEN_SCHEDULER_KNOWN_USERS` | `true` | remember users seen (§2.5) |
| `OPEN_SCHEDULER_KNOWN_USER_MAX_AGE` | `90d` | `<n>d`, or `0` for always |

`open-scheduler serve --check` reads and checks the settings, prints them (secrets, and the database URL's password,
as `***`), and exits 0 or 1 without starting.

### 3.3 What it serves

| Path | Answers |
|---|---|
| `/v1/...` | the API (`create_app`), with `JwtHooks` |
| `GET /healthz` | 200 `{"status": "ok"}` while the process runs; no database access, for liveness probes |
| `GET /readyz` | 200 `{"status": "ready"}` when the database answers and is up to date; 503 `{"status": "not_ready", "reason": "..."}` otherwise, for readiness probes |
| `GET /openapi.json` | the OpenAPI document of the API as this engine serves it, with its plugins' routes; unless `OPEN_SCHEDULER_SERVE_OPENAPI=false` |

Every other path answers 404 as a problem document. None of these three asks for a token. `/readyz` doesn't depend on
the identity provider: an engine without keys is still ready, and answers 503 per request (§2.2).

### 3.4 HTTP

- **CORS**, for the elements on other origins (UI-only mode):
  - requests from a listed origin are allowed with methods `GET`, `POST`, `PUT`, `PATCH` and `DELETE`;
  - allowed request headers: `Authorization`, `Content-Type`, `If-Match` (the timeline's writes, M3), `Last-Event-ID`
    (the stream), and those of `OPEN_SCHEDULER_CORS_HEADERS`;
  - exposed answer headers: `ETag`, `Content-Disposition` (the CSV export's file name), `WWW-Authenticate`,
    `Retry-After` and `Location`;
  - preflights are kept 10 minutes. No credentials (cookies): the engine reads tokens, not cookies;
  - `*` allows every origin, which the docs warn against outside development. Unlisted origins get no CORS headers;
  - an origin is `http(s)://host[:port]`: scheme and host are lowercased and a default port and a trailing `/` removed,
    so `HTTPS://App.example.com:443/` matches what browsers send; a path or a query is an error.
- **Request size:** a body larger than `OPEN_SCHEDULER_MAX_BODY_BYTES` answers 413 as a problem document
  (`request.too_large`, with English and German texts in core's messages), read no further, whether the size comes in
  `Content-Length` or as it streams.
- **401** answers get `WWW-Authenticate` (§2.6), and **503** answers for missing keys get `Retry-After` (§2.2).
- **Public URL and proxies:** the API builds absolute URLs (a calendar feed's `url`, M4 §12.3) from the request.
  With `OPEN_SCHEDULER_PUBLIC_URL` set, the engine answers as if every request came to that URL (scheme, host and
  path), so a feed URL holds the address clients use, not the container's. Its path may not be `/v1` or start with
  `/v1/`, and `OPEN_SCHEDULER_ROOT_PATH` may then only be empty or that path. Without it, `OPEN_SCHEDULER_ROOT_PATH` and
  `OPEN_SCHEDULER_FORWARDED_ALLOW_IPS` behave as in uvicorn, and the docs say a feed URL then holds what the engine
  sees. Webhook payloads hold no engine address.
- **TLS** is the proxy's job; the docs say the engine expects one in production.

### 3.5 Migrations at start

- With `OPEN_SCHEDULER_MIGRATE=true`, `serve` runs `db upgrade` (the core's and the plugins' migrations, M4) before
  it listens.
- Several engines may start at once on one PostgreSQL database: the upgrade holds a PostgreSQL advisory lock
  (`pg_advisory_lock`, on a connection of its own, since each migration history runs on its own) for its whole run,
  so they migrate one after another, and the later ones find nothing to do.
- A database migrated by a newer version than the engine's makes the engine refuse to start ("the database is newer
  than this engine"), with `MIGRATE` true or false. So a rolling upgrade runs the new version's migrations first and
  replaces the old engines after; migrations within a minor version only add (tables, nullable columns), so old
  engines keep working meanwhile. The docs give the order.
- With `false`, `serve` checks that the database is up to date, as `worker` does (M4), and refuses to start otherwise.
  A `worker` started alongside an engine that migrates refuses to start until the engine has migrated; its container
  restarts until then. The docs say so.

### 3.6 Jobs

With `OPEN_SCHEDULER_RUN_JOBS=true` (the default), the engine starts the library's worker at start-up (not at the first
request, as a mounted app does), in its own process. Running several engines this way is safe: jobs are leased (M3
§7.1). A deployment that wants jobs apart runs the same image with `worker` as its command and
`OPEN_SCHEDULER_RUN_JOBS=false` on the engines. On SQLite, the engine and a worker may share the file (SQLite locks it
for each write); the docs recommend PostgreSQL for more than one process.

### 3.7 Scaling

One engine process serves many requests; live streams are held in memory per process. More engines, on PostgreSQL,
share events through `LISTEN/NOTIFY` (M3 §6.4). The engine keeps nothing besides the database that another engine
needs: its JWKS cache and what it remembers of users seen (§2.5) are caches. Any engine can serve any request; a load
balancer needs no stickiness.

### 3.8 Extras and the image

New optional dependencies of `open-scheduler`:

- `jwt`: `PyJWT[crypto]>=2.10.1` (MIT; `cryptography`, Apache-2.0 or BSD), for `open_scheduler.identity`. 2.10.0
  compares `iss` as a substring; the library also compares it itself;
- `server`: `uvicorn` (BSD-3), for `serve` and `open_scheduler.server`.

`open_scheduler.identity` and `open_scheduler.server` import them on use, and say which extra to install when one is
missing.

The image, `deploy/engine/Dockerfile`:

- built from the repository: the library's wheel with the `jwt` and `server` extras, at the versions `uv.lock` pins;
- **without PostgreSQL's driver**: psycopg is LGPL-3.0, and the project ships it only as an extra users install
  themselves, never bundled (`python/open-scheduler/pyproject.toml`). The build argument `EXTRAS` adds it:
  `--build-arg EXTRAS=jwt,server,postgres` builds an image for PostgreSQL. The docs show that build and a two-line
  `Dockerfile` `FROM` the published image that installs it; the example compose files build it so;
- based on `python:3.14-slim`; one image for `linux/amd64` and `linux/arm64`;
- runs as an unprivileged user (uid 10001), with `/data` as its working directory and volume; the docs say a host
  directory mounted there must be writable by that uid;
- sets `OPEN_SCHEDULER_HOST=0.0.0.0` and `OPEN_SCHEDULER_DATABASE_URL_DEFAULT=sqlite:////data/open-scheduler.db`, so
  a single engine runs with nothing but a key source, an issuer and an audience, and `OPEN_SCHEDULER_DATABASE_URL` or
  its `_FILE` replaces it;
- `ENTRYPOINT ["open-scheduler"]`, `CMD ["serve"]`, so `worker`, `db upgrade` and `roles bootstrap` run from the same
  image;
- `EXPOSE 8080`; no `HEALTHCHECK` of its own, since a `worker` from the same image serves nothing: compose files and
  Kubernetes probe `/readyz`, and the docs show both;
- OCI labels for its source, version, revision and license (MIT);
- under 250 MB.

The image holds the library and its built-in plugins. A deployment adds plugins in an image of its own,
`FROM` the engine's, with `pip install`; the docs show it.

`just engine` builds the image and runs it on port 8080 with a development key pair it makes on first use in
`deploy/engine/dev/` (git-ignored, never in the repository or the image), and `just engine-token alice` prints a
token for it. CI makes its own the same way.

## 4. Releases (part B)

### 4.1 The OpenAPI document

`openapi.json` in the repository is the document of the core's API with the built-in plugins (CI's drift check, M1).
Each release attaches it to the GitHub release as `openapi.json`, for generating clients. A running engine serves its
own (§3.3), which differs when it runs other plugins.

### 4.2 The release workflow

`.github/workflows/release.yml` runs on a tag `v*` and by hand:

1. checks that the tag is the version of every Python and TypeScript package (they move together, `CLAUDE.md`
   §4.10), and that the tagged commit passed CI;
2. builds the image for `linux/amd64` and `linux/arm64`;
3. on a tag: pushes it to `ghcr.io/open-scheduler-hq/open-scheduler-engine` as `<version>`, and as `latest` unless the
   version is a pre-release; attests its build provenance (`actions/attest-build-provenance`); and creates the GitHub
   release with `openapi.json` attached;
4. by hand: builds without pushing or releasing, a dry run.

Nothing in M6 pushes a tag; the first release is the owner's call. Whether provenance attestation works for a private
repository on the organization's plan is checked then, not in M6. (**Amended 2026-12-22:** on GitHub Free it works
only in a public repository; the workflow now also publishes to PyPI and npm and pushes the chart, decision 10.)

### 4.3 CI

New jobs in `ci.yml`:

- **Engine image:** builds the image and runs `deploy/engine/smoke.sh` against it: make a key pair, start the image
  with it, wait for `/readyz`, check `GET /v1/me` with a token (200), without one (401 with `WWW-Authenticate`), and
  `/openapi.json`; then stop it.
- **UI only:** the plain-HTML example's Playwright test against the engine on another origin (part B).
- **Examples:** the Django and Flask examples' lint and tests (part C).
- **Service mode:** builds the engine image and the Spring Boot app, starts them with the example's compose file, and
  runs the service-mode end-to-end test (part D, §9).

## 5. Django (part C)

`examples/django` is a small Django project (Django 5.2 LTS) that embeds Open Scheduler:

- **Mounting:** `asgi.py` routes paths under `/scheduler/` to `create_app(...)` and everything else to Django, with a
  small ASGI dispatcher that sets `root_path`. Served by uvicorn (`uv run serve`).
- **Hooks:** build a minimal Django `HttpRequest` holding the session cookie and call `django.contrib.auth.get_user`
  on it, which checks the session's auth hash (a changed password signs the session out) and `is_active`; in the
  threadpool the hooks run in, with `close_old_connections()` around it, as Django's own request handling does. They
  answer `User(id=username, display_name=full name, groups=Django group names)`. One fixed tenant.
- **Roles:** `authorize` is `RoleMap({"django:superusers": "owner", "*": "member"}).decide(check)`; the hooks add
  the group `django:superusers` for superusers and drop a real Django group of that name. `get_user` and `get_users`
  read Django's users.
- **Page:** a Django template at `/` with `<os-timeline>` and `<os-booking-form>`, behind Django's `login_required`;
  Django's own login page and admin.
- **Setup:** `uv run manage.py migrate` (Django's tables), `uv run open-scheduler db upgrade` (ours), a `seed` command
  for a workspace and two users; the README walks through it.
- **Tests (pytest):** signed out, the API answers 401; signed in through Django's login, `GET /scheduler/v1/me`
  answers the user; after a password change, the old session gets 401; a superuser may create a workspace and a
  plain user may not; the page holds the element.

## 6. Flask (part C)

`examples/flask` is the same for Flask 3:

- **Mounting:** `a2wsgi.ASGIMiddleware` (Apache-2.0) wraps `create_app(...)`, and werkzeug's `DispatcherMiddleware`
  mounts it at `/scheduler`. Served by waitress. Part C's plan starts with a spike: does a live stream reach the
  browser through a2wsgi and waitress without being held back? If not, the example serves with another WSGI server
  that streams, or says to set `live="off"`. The README says that each open stream holds one of the server's threads,
  and how to size them.
- **Hooks:** read Flask's signed session cookie with the app's own session interface; users from a small table of
  the example's. The app sets `SESSION_COOKIE_SAMESITE="Lax"` (M1 asks for it; Flask leaves it unset) and
  `SESSION_COOKIE_SECURE` outside development. Fixed tenant, `RoleMap` as in Django.
- **Page, setup and tests** as in Django, with Flask's test client.

## 7. Spring Boot (part D)

`examples/spring-boot` is a Spring Boot 4 app (Java 21, Gradle with its wrapper) that uses the engine in service mode.
It shows what a non-Python backend does:

- **Issues tokens:** the app signs short-lived JWTs (RS256, 5 minutes) for its signed-in users: `iss` the app's base
  URL, `aud` `open-scheduler`, `sub` the username, `name`, and `groups` from the user's Spring roles. Its key pair is
  made at start, or read from configuration; its `kid` is the key's RFC 7638 thumbprint, so a new key never reuses
  an old `kid`. It serves the public key as a JWKS at `/.well-known/jwks.json`.
- **Configures the engine** (compose): that JWKS URL with `OPEN_SCHEDULER_JWT_JWKS_ALLOW_HTTP=true` (the compose
  network), the app's issuer and the audience `open-scheduler`, `OPEN_SCHEDULER_ROLE_MAP='{"scheduler-admins":
  "owner", "staff": "member"}'`, the app's origin in `OPEN_SCHEDULER_CORS_ORIGINS`, and
  `OPEN_SCHEDULER_WEBHOOKS_ALLOW_PRIVATE_NETWORKS=true`, since the app's webhook receiver is on the compose network
  (M3 §7.4 refuses private addresses otherwise).
- **Signs users in:** Spring Security's form login with two users, Alice (`scheduler-admins`) and Bob (`staff`),
  passwords in the README, marked as a demo.
- **Shows the timeline:** a page at `/` loads the elements' standalone bundle (copied into the app at build) and
  shows `<os-timeline>` with `api-base` set to the engine's public URL. Its `getHeaders` asks the app for a token
  (`GET /token`, with the session cookie) and keeps it until a minute before it expires.
- **Calls the API from Java:** once the app serves (`ApplicationReadyEvent`, so its JWKS answers the engine's first
  fetch), it creates the "Rooms" workspace (a resource type, three rooms, a booking type, the tree) through the REST
  API, with a token of its own (`sub` `spring-app`, group `scheduler-admins`), using Spring's `RestClient`. It finds
  what exists by `external_id`, so a restart creates nothing twice.
- **Receives webhooks:** at the same start it finds its webhook to `/webhooks/open-scheduler` (for `booking.*`) by
  URL, creating it the first time and otherwise rotating its secret (M3 §7.4), and keeps the secret in memory: a
  restart needs no stored secret. It checks each delivery's Standard Webhooks signature with `javax.crypto` alone:
  the HMAC, the timestamp within 5 minutes, and a constant-time comparison. The page lists the last 20 events it
  accepted.
- **Runs:** `docker compose up` builds and starts the engine (from `deploy/engine/Dockerfile`, waiting for its
  `/readyz`) and the app. Without Docker: `just engine` and `./gradlew bootRun`.
- **Tests (JUnit 5, `./gradlew test`):** the token's claims and signature against the JWKS; the webhook check with a
  vector from the Standard Webhooks specification, a wrong signature, and an old timestamp; the setup's requests,
  against a stub of the API.

## 8. API summary

| Method and path | New | Needs |
|---|---|---|
| `DELETE /v1/users?id=<user id>` | forgets a user seen (§2.5); 204, 404 `user.not_found` when unknown or when the hooks keep no users | `tenant.admin` |
| `GET /healthz`, `GET /readyz`, `GET /openapi.json` | the engine's (§3.3), not the library's API | nothing |

New problem codes, with English and German texts: `user.not_found`, `identity.keys_unavailable` (503),
`request.too_large` (413).

## 9. Testing

- **Identity (part A):** an RSA key pair, an EC key, an Ed25519 key and a secret made in the tests; a local JWKS
  server (a thread) for fetching, caching, unknown `kid`s, a `kid` reused for a new key, the 30-second limit, one
  fetch at a time, redirects, size, timeouts, keys too old and the 503. Each refusal of §2.1 and §2.6, and alg
  confusion (an HMAC token signed with the public key's bytes). Discovery with an issuer that ends in `/` and one
  whose document names another issuer. Claims: paths, exact names with dots, groups' limits, control characters,
  tenants, required claims. Property-based tests (Hypothesis) for claim values: no claim value makes the hooks raise.
- **Role mapping:** for each kind of decision (a read, a write, the timeline's actions, `GET /v1/me`, a stream, a
  plugin action, `role.assign`), a user with mapped permissions and no assignment gets what an assigned user gets.
  Binding: a plugin permission in the map passes, an unknown one stops `create_app`.
- **Users seen:** recording, its 5-minute memory and an older token's groups not overwriting a newer one's; max age
  and the 24-hour groups; `DELETE /v1/users` (with its tenant-isolation test, mandatory for every endpoint); names in
  the list in one lookup; a feed read as its owner, and without the groups after a day; pruning.
- **Streams:** a stream ends with `restart` at its token's `exp`; `Hub.close()` ends every stream. Core (Vitest): a
  401 on reconnect with `getHeaders` retries, then reports.
- **The engine (part B):** settings (each error, a misspelt name, `_FILE`, `--check`'s masking); `/healthz`,
  `/readyz`, CORS (allowed, unlisted, preflight with `If-Match`, exposed headers), 413 by length and by stream,
  `WWW-Authenticate`, the public URL in a feed's `url`; two engines migrating one PostgreSQL database at once; a
  database newer than the engine; jobs started at start-up. The image's smoke test in CI.
- **Examples:** the plain-HTML example's Playwright test (part B: done-when 6). Each example's own tests in CI. The
  service-mode end-to-end test (Playwright, `js/e2e`, a project of its own that `just e2e` leaves out and
  `just e2e-service` runs) drives the Spring Boot app: done-when 10 and 11.
- Everything on SQLite and PostgreSQL.

## 10. Docs

- `docs/getting-started.md`:
  - "18. Service mode": the engine, its settings, tokens, the audience, role mapping, users seen and offboarding, the
    public URL, CORS, scaling, upgrades, the image (and PostgreSQL's driver), adding plugins, and an example per
    identity provider (Keycloak, Auth0, Microsoft Entra ID, a backend that signs its own);
  - "19. Django and Flask": mounting, hooks, and what WSGI means for live updates.
- Each example's README.
- `deploy/engine/README.md`: running the image, its settings, Kubernetes probes, the volume's owner.
- The roadmap's M6 row, and `README.md`'s status.

## 11. Risks

| Risk | Mitigation |
|---|---|
| A wrong token check lets forged tokens in | PyJWT, not our own parsing; algorithms fixed by key source; header keys never used; tests for each refusal and for alg confusion |
| A token made for another application is accepted | the audience is required, or an explicit choice with required claims |
| A JWKS outage locks everyone out | the last keys are kept for 24 hours; the API answers 503, not 401, without keys; `/readyz` stays ready |
| Made-up `kid`s make the engine fetch the JWKS endlessly | one fetch at a time, at most one per 30 seconds |
| Role mapping and assignments drift apart in what people see | mapped permissions count only through `authorize`, and every decision goes through it (tested); the docs say which to use when |
| Users seen keep feeds alive, or keep groups, after someone leaves | groups count for a day; `max_age`; `DELETE /v1/users`; the docs' offboarding steps |
| A live stream outlives its token | it ends at the token's `exp` (§2.8) |
| A mistyped setting turns a check off | unknown `OPEN_SCHEDULER_JWT_*` names and near-misses stop the engine |
| a2wsgi or waitress hold back live streams in Flask | a spike starts part C; `live="off"` is the fallback |
| Spring Boot and Gradle versions move fast | the wrapper pins Gradle; the build pins Spring Boot; CI builds the example |

## 12. Decisions

1. **Issuer and audience required.** Every provider sets `iss`, and checking it costs nothing. Without an audience
   check, any application of the same identity provider could replay its users' tokens here; a provider without a
   usable `aud` gets an explicit opt-out that comes with required claims.
2. **Role mapping maps to presets as the library defines them**, not to the tenant's roles of those presets: the
   hooks don't read the database, and a configuration that means the same in every tenant is easier to reason about.
   A tenant that wants its own roles assigns them to groups.
3. **Role mapping is tenant-wide only** in M6; workspace scopes come through assignments to groups.
4. **Users seen are in the library**, not only in the engine, so embedded hosts without a directory can use them too.
   Without them a service-mode engine would show ids instead of names and switch calendar feeds off. They're a cache
   of what tokens said, not a user directory: no listing, no editing.
5. **Groups from a token count for a day.** M4 wants feeds to read as the user is now; a token-only engine can't know
   that, and a day matches how long a day's tokens are in use. Backends that need a change to count at once forget
   the user.
6. **The engine is a separate module and command** (`open_scheduler.server`, `serve`), not part of `create_app`:
   `create_app` stays the mountable API, and the engine adds what a standalone service needs (health, CORS, limits,
   the public URL). What every host needs (the 401's challenge, streams ending with their credentials) goes in the
   library, through optional hooks.
7. **One process per engine**; scale with more engines on PostgreSQL. Several worker processes would split live
   streams for nothing.
8. **Migrate at start by default**, under an advisory lock, so one `docker run` works; deployments that migrate in a
   job of their own set `OPEN_SCHEDULER_MIGRATE=false`.
9. **The published image has no PostgreSQL driver**, keeping the project's rule that psycopg (LGPL-3.0) is never
   bundled; a build argument adds it. The owner may decide to publish a second image with it.
10. **No PyPI or npm publishing in M6**: it needs the owner's accounts, and the repository is private until launch.
    The release workflow builds and attaches what needs no account. (**Amended 2026-12-22:** publishing is wired in
    `release.yml`: a tag publishes the Python packages to PyPI and the npm packages to npm by trusted publishing, with
    no stored token and with signed provenance, and the Helm chart to GHCR as an OCI chart beside the images. The
    first upload needs the owner's accounts (PyPI's pending publishers, the npm organization and its packages' trusted
    publishers) and a public repository, which attestations, environment reviewers, tag rulesets and npm's provenance
    need on GitHub Free: [docs/developers/releasing.md](../developers/releasing.md).)
11. **The Spring Boot app signs its own tokens** rather than running an identity provider in the example: it's what
    many backends do, needs no extra container, and shows the JWKS side. The docs cover providers.
12. **Webhook signatures checked by hand in Java**, with `javax.crypto`: a few lines that show the scheme, with no
    dependency to vet.
13. **Django 5.2 LTS, Flask 3, Spring Boot 4, Java 21**: the current long-term or major versions.
14. **Amended in part A**: the binding hook is `bind_scheduler`
    (an `isinstance` check on a protocol looks only at names, and `bind` is common, e.g. sockets); `JwtHooks` ends
    streams at `exp` plus the leeway; a closed hub answers 503; `KnownUsers` prunes itself. With its review: a
    secret's default algorithms are those it is long enough for (HS384 needs 48 bytes, HS512 64), a key ring of the
    host's own comes with `custom_keys=True`, a PEM text may hold several keys, a subclass of `JwtHooks` given `users`
    has the user lookups, and control characters in a name become spaces (§2.3).
15. **Amended in part B**: the image sets
    `OPEN_SCHEDULER_DATABASE_URL_DEFAULT` instead of the URL itself, so `_FILE` works on it; the access log is off
    unless `OPEN_SCHEDULER_ACCESS_LOG=true`, since a feed's URL holds its secret; empty values are unset and quoted
    ones refused; Kubernetes' service-link variables are skipped; CORS origins are normalized; a public URL's path may
    not be `/v1`. `create_server` also takes `hooks` (or a factory given the engine's database), `keys` and
    `plugins`.
16. **Amended in part C**: the spike found streams reach the
    browser unbuffered through a2wsgi and waitress, so Flask keeps waitress and live mode. a2wsgi 1.10 never ends a
    stream whose browser went away, so Flask mounts the API with the example's `mount_asgi`, which cancels a
    response's task when the server closes or drops it before its end; waitress keeps reading busy connections
    (`channel_request_lookahead`), so a closed tab frees its thread at the stream's next ping. Django's dispatcher
    (`scheduler_site/site.py`, which `asgi.py` builds) also answers the lifespan, starting the worker and calling
    `hub.close()` at the end; since uvicorn waits for open connections first, both examples' `serve` end open streams
    (`restart`) before they stop. Flask's session holds an HMAC of the user's password hash, so a new password signs
    the other sessions out, as in Django. `DJANGO_DEBUG` and `FLASK_DEBUG` give cookies that work over plain http.
    The examples' tests run on SQLite only; the library's own tests cover PostgreSQL.
17. **Amended in part D**: the app finds
    its webhook by `external_id` (`spring-example:webhook`), as it finds everything else, rather than by URL, and
    PATCHes its URL, events and `active` when they differ, so a new webhook URL updates it rather than adding a
    second one. Without Docker, `just spring-boot` runs the engine with uv and the app with `./gradlew bootRun`,
    since `just engine`'s image holds the plain-HTML example's key and CORS origin. The tests use the JUnit Jupiter
    API at the version Spring Boot 4.2 manages (6.1). The receiver refuses bodies over 1 MiB (413) before checking
    them. The compose file runs the engine on SQLite; `compose.postgres.yaml`, an override, builds it with
    `EXTRAS=jwt,server,postgres` and adds PostgreSQL (§3.8). The app listens on `127.0.0.1` unless told otherwise,
    since its demo passwords are public.

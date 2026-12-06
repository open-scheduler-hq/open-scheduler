# M6 Part D: Spring Boot Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Execution method chosen by the owner:** native (implemented in one session). Then a sub-agent on the Fable model
> reviews and tests the whole batch thoroughly, **before anything is committed**. The findings are fixed, and only then
> is the batch committed to `main` and pushed.

**Goal:** Part D of M6, its last. `examples/spring-boot` is a Spring Boot 4 app (Java 21, Gradle with its wrapper)
that uses the engine in service mode, as a backend in any language would: it signs people in with Spring Security,
signs short-lived tokens for them and serves its JWKS, shows `<os-timeline>` against the engine, creates its "Rooms"
workspace through the REST API from Java, and checks the engine's signed webhooks. A compose file starts the engine
and the app; a Playwright project drives both (spec §1.4 done-when 10–11, §4.3's service-mode job, §7, §9, §10). With
this part, M6, and the library's v1, is done.

**Architecture:**

- **`examples/spring-boot`** (a Gradle project of its own, Kotlin DSL, package `com.example.scheduler`):
  - `ExampleProperties` (`@ConfigurationProperties("example")`): `public-url` (the app's URL as the browser reaches
    it, also the tokens' `iss`), `engine-url` (as the app reaches the engine), `engine-public-url` (as the browser
    does), `webhook-url` (as the engine reaches the app), `key-file` (optional PKCS#8 PEM), the two users' passwords.
    Each from an environment variable (`EXAMPLE_PUBLIC_URL`, …) by Spring's relaxed binding.
  - `SecurityConfig`: form login (Spring Security's own login page), two in-memory users (decision 4), CSRF on except
    for the webhook receiver, `/.well-known/jwks.json`, `/healthz` and `/webhooks/open-scheduler` open, everything
    else signed in.
  - `TokenIssuer`: the RSA key pair (made at start, or read from `key-file`), its `kid` (RFC 7638 thumbprint), tokens
    (`issue(subject, name, groups)`, RS256, 5 minutes) through Spring Security's `NimbusJwtEncoder`, the JWKS.
  - `TokenController`: `GET /token` → `{"token", "expires_in"}` for the signed-in user, `Cache-Control: no-store`;
    `JwksController`: `GET /.well-known/jwks.json`.
  - `EngineClient`: Spring's `RestClient` on `engine-url`, each call with a fresh token of the app's own (`sub`
    `spring-app`, group `scheduler-admins`); problems (`application/problem+json`) become an exception that names the
    engine's `code`.
  - `RoomsSetup`: at `ApplicationReadyEvent`, on a thread of its own, finds or creates the workspace, its resource
    type, Room 1–3, the booking type and the tree by `external_id`, then registers the webhook (decision 6); it retries
    every 2 seconds until the engine answers, and the page shows its state.
  - `WebhookVerifier` (`javax.crypto` only) and `WebhookController` (`POST /webhooks/open-scheduler`), with
    `RecentEvents`, the last 20 accepted events, in memory.
  - `PageController` and `templates/index.html` (Thymeleaf): who is signed in, a sign-out button, `<os-timeline>`
    against the engine with `getHeaders` (decision 8), the setup's state, and the events list (`GET /events`, polled).
  - The elements' standalone bundle is copied into the app's static files at build (decision 9).
  - `Dockerfile` (+ `Dockerfile.dockerignore`): the bundle built with Node, the jar with Gradle, run on a JRE, as a
    user that isn't root. `compose.yaml`: the engine (from `deploy/engine/Dockerfile`) and the app (decision 10).
- **End to end:** `js/e2e/playwright.service.config.ts` + `tests-service/spring-boot.spec.ts`: compose up (fresh
  volumes, free ports), Alice and Bob in Chromium, compose down. `just e2e-service`; `just e2e` leaves it out.
- **CI:** a job "Service mode · Spring Boot": the app's `./gradlew test`, then the end-to-end project against
  compose.
- **Tooling:** `just spring-boot` (without Docker: the engine through uv, the app through `./gradlew bootRun`), `just
  spring-boot-compose`, `just e2e-service`; `just test` runs the app's tests when a JDK 21 is on the `PATH`.
- **Docs:** the example's README; `docs/getting-started.md` section 18 points to it (a backend that signs its own
  tokens) and the guide's status line says M6 is done; the roadmap's M6 row; `README.md`'s status; the spec's §12
  gains "17. Amended with the part D plan".

**Tech Stack:** Java 21 (toolchain), Gradle 9.9.3 (wrapper, with its distribution's SHA-256), Spring Boot 4.2.0
(Apache-2.0; Spring Framework 7.1, Spring Security 7.2, Jackson 3, Thymeleaf 3.1), Nimbus JOSE+JWT through
`spring-security-oauth2-jose` (Apache-2.0), JUnit Jupiter 6 (EPL-2.0, as Spring Boot 4.2 manages it), Spring's
`MockMvc` and `MockRestServiceServer`; Docker Compose; Playwright.

**Spec:** `docs/specs/2026-12-05-m6-service-mode.md`: §1.3 (D), §1.4 done-when 10–11, §2 (what the engine checks),
§3 (its settings), §4.3 (the service-mode job), §7, §9 (examples), §10, §11 (the Spring and Gradle risk), §12. Also
M3's §7.3–§7.4 (webhooks, secrets and their rotation). Nothing in the library changes; if the example needs a library
change, that's a finding, ledgered as a ruling.

## Global Constraints

- The app uses only the engine's public REST API (`/v1/…`) and its documented settings, as a backend in another
  language would; no Python in the app.
- Dependencies (each Apache-2.0, versions from Spring Boot's BOM): `spring-boot-starter-webmvc`,
  `spring-boot-starter-security`, `spring-boot-starter-thymeleaf`, `spring-boot-starter-restclient`,
  `spring-security-oauth2-jose`; tests: `spring-boot-starter-test`, `spring-boot-starter-webmvc-test`,
  `spring-boot-starter-security-test`, `spring-boot-starter-restclient-test`. Nothing else: the webhook check is
  `javax.crypto` (spec decision 12).
- Plugins: `org.springframework.boot` 4.2.0, `io.spring.dependency-management` 1.1.7. The wrapper pins Gradle 9.9.3
  with `distributionSha256Sum` (spec §11), and its jar is 9.9.3's (checked against the published wrapper checksum;
  CI validates it). `javac` with `options.release = 21`, `-Xlint:all -Werror`: any JDK 21 or later builds it, with
  no toolchain to provision.
- No secret in the repository: the key pair is made at start (or read from a file the operator gives); the two users'
  passwords are demo values in `application.yaml`, overridable by environment, and the README says so (spec §7).
  Never a token in `localStorage` or a URL (`CLAUDE.md` §4.9): the page keeps it in memory.
- Ports: the app on 8082, the engine on 8083 (as the browser reaches them), so neither clashes with `just engine`
  (8080), `just plain-html` (8081) or the demo host (8000). In compose both are `127.0.0.1` only and overridable
  (`APP_PORT`, `ENGINE_PORT`); every URL the app and the engine are given is derived from those two, and the container
  ports stay fixed (app 8082, engine 8080). The app listens on `127.0.0.1` unless `SERVER_ADDRESS` says otherwise
  (the image sets `0.0.0.0`): its demo passwords are public.
- Every user-facing string in the example is English; the elements bring their own translations.
- Java style: 4 spaces, 120 columns, as the Python. No formatter plugin (the repository has none for Java); the
  compiler's lint with `-Werror` is the gate.
- While GitHub Actions is blocked by the account's billing, the job's exact commands run locally and their results go
  in the ledger.

## Decisions made while planning (ledgered as rulings in Task 1)

1. **Versions:** Spring Boot 4.2.0 is the current release (Maven Central, 2026-12-06); Spring Boot 4 needs Java 17+,
   and spec decision 13 says Java 21. Boot 4.2 manages JUnit Jupiter 6.1, not 5: the spec's "JUnit 5" means the JUnit
   Jupiter API, which 6 keeps; the example uses what Boot manages rather than overriding it.
2. **Without Docker** (spec §7 says "`just engine` and `./gradlew bootRun`"): `just engine` runs the engine's *image*
   (Docker), with `deploy/engine/dev/`'s key and only `http://localhost:8081` allowed by CORS, so it can't serve this
   app. `just spring-boot` instead runs the engine with uv (`open-scheduler serve`, the same settings as the compose
   file, its SQLite file in `examples/spring-boot/engine.sqlite3`, git-ignored) and the app with `./gradlew bootRun`;
   it stops both on Ctrl+C. It needs uv and a JDK 21.
3. **Ports and URLs** (Global Constraints): the app at `http://localhost:8082` is the tokens' issuer
   (`OPEN_SCHEDULER_JWT_ISSUER`), and the engine fetches its keys from `JWKS_URL`: in compose
   `http://app:8082/.well-known/jwks.json` (hence `JWKS_ALLOW_HTTP`, spec §7), without Docker
   `http://localhost:8082/…`. The browser reaches the engine at `http://localhost:8083`, which is also its
   `OPEN_SCHEDULER_PUBLIC_URL`; the app reaches it at `http://engine:8080` (compose) or `http://localhost:8083`. With other ports (`APP_PORT`,
   `ENGINE_PORT`), compose derives the app's public URL, the engine's issuer and CORS origin from `APP_PORT`, and
   the engine's public URL from `ENGINE_PORT`: the issuer is compared character for character and the origin
   exactly, so the browser (and the end-to-end test) uses `http://localhost:<port>`, never `127.0.0.1`.
4. **Users:** Spring Security's in-memory users, the passwords encoded at start with the delegating encoder (bcrypt):
   `alice` ("Alice Admin", roles `scheduler-admins` and `staff`) and `bob` ("Bob Member", role `staff`), passwords
   `alice-demo-password` and `bob-demo-password` unless `EXAMPLE_ALICE_PASSWORD` / `EXAMPLE_BOB_PASSWORD` say
   otherwise. A token's `groups` are the user's roles without Spring's `ROLE_` prefix; `name` is the display name.
   The engine's role map (spec §7): `{"scheduler-admins": "owner", "staff": "member"}`. Signed out, `/token`
   and `/events` answer 401 (Spring Security's default is a 302 to the login page, which `fetch` follows to a 200);
   the session cookie is `SameSite=Lax`; `/token` never hands out the app's own identity (`spring-app` is no user).
5. **The workspace** (spec §7, "Rooms"): resource type "Room" (`capacity_unit` `units`, capacity 1), Room 1–3, booking
   type "Meeting" with `approval: "required"` (so a member's booking waits and only an owner approves: done-when 11
   shows itself in the timeline; an owner's own booking waits too, until approved), a tree of the three rooms at its
   root. The page shows the `day` view: at the week view's 100 px a day an hour is 4 px wide. Each has an `external_id`
   (`spring-example:rooms`, `…:room-type`, `…:room-1` to `-3`, `…:meeting`); the setup looks each up with
   `?external_id=` first, creates what's missing, and adds a tree node for each room that has none, so a restart, or a
   setup cut off half way, creates nothing twice.
6. **The webhook** (spec §7, M3 §7.4; amended, spec §12.17): after the workspace, the setup finds its webhook like
   everything else, by `external_id` `spring-example:webhook` (`GET /v1/webhooks?external_id=`), so a new
   `webhook-url` updates it rather than making a second one. When its `url`, `events` or `active` differ from
   `webhook-url`, `["booking.*"]` and `true`, it PATCHes them; then it rotates its secret (`POST
   /v1/webhooks/{id}/rotate-secret`). Otherwise it creates it (`POST /v1/webhooks`, `events: ["booking.*"]`). Either answer holds the secret, which the app keeps in
   memory only. Before the secret is known, a delivery gets 503, so the engine retries it. The engine signs each
   attempt with the secret it has then, so after a restart's rotation the next attempt checks. Its retries wait 5
   seconds, then 5 minutes, whatever `Retry-After` says, so an event sent while the app restarts can be listed
   minutes late; the README says so, and that several instances must share a stored secret instead of rotating it.
7. **The webhook check** (spec decision 12, Standard Webhooks): `webhook-id`, `webhook-timestamp` and
   `webhook-signature` must be present (400 otherwise); the timestamp within 5 minutes of now, either way (401
   otherwise); the HMAC-SHA256 of `<id>.<timestamp>.<body bytes>` keyed with the base64 after `whsec_`, compared in
   constant time (`MessageDigest.isEqual`) with each space-separated `v1,<base64>` the header holds (401 if none
   matches). The body is read as bytes and checked before it's parsed. A repeated `webhook-id` is accepted (204) and
   listed once. A body over 1 MiB is refused with 413 before it's checked. A signed body that isn't an event object
   with a `type` is 400; a `webhook.ping` (no `subject_id`) is accepted. The test vector: secret `whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw`, id `msg_p5jXN8AQM9LWM0D4loKWxJek`,
   timestamp 1614265330, body `{"test": 2432232314}` → `v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=` (checked
   against the library's own `delivery.sign` while planning).
8. **The page:** at `/` (signed in), a Thymeleaf template. Its script makes `<os-timeline>` with `api-base` the
   engine's public URL, `workspace` the Rooms workspace's id and `view="week"`, every attribute set before it's added.
   Its `getHeaders` returns `{Authorization: 'Bearer …'}` with a token from `GET /token`, kept in memory until a minute
   before it expires (spec §7); one request at a time. If `/token` answers anything but 200 (the session ended), or the
   timeline reports a 401 (`os-error`), the page goes to the login page, once. Before the setup has finished, the page
   says so and reloads itself every 2 seconds. Below the timeline, the events list shows the last 20 accepted events
   (type, booking id, time), newest first, from `GET /events`, every 2 seconds.
9. **The bundle:** `processResources` copies `os-elements.js` from the Gradle property `elementsDir` (default
   `../../js/elements/dist/standalone`) to `static/elements/` when it exists; `bootRun` and `bootJar` fail at once,
   naming `just build`, when it doesn't. So `./gradlew test` needs no JavaScript build. The Dockerfile builds the bundle
   itself (a `node:24-slim` stage that copies only `js/{package.json,pnpm-lock.yaml,pnpm-workspace.yaml,.npmrc,
   tsconfig.base.json,core/,elements/}`, runs `pnpm install --frozen-lockfile` and `vite build --mode standalone` in
   `elements`), so `docker compose up` works on a fresh clone.
10. **Compose:** `engine` built from `deploy/engine/Dockerfile` (context `../..`), its SQLite file in a named volume,
    healthy when `/readyz` answers (a `python -c` probe: the image has no curl); `app` built from the example's
    `Dockerfile` (context `../..`), `depends_on` the engine being healthy, healthy when `/healthz` answers (curl, which
    the Temurin JRE image has). The engine's settings are spec §7's: `JWT_JWKS_URL`, `JWT_JWKS_ALLOW_HTTP=true`,
    `JWT_ISSUER`, `JWT_AUDIENCE=open-scheduler`, `ROLE_MAP`, `CORS_ORIGINS` (the app's origin),
    `WEBHOOKS_ALLOW_PRIVATE_NETWORKS=true`, `PUBLIC_URL`, each value unquoted (the engine refuses quoted ones). A
    top-level `name: open-scheduler-spring-boot`; the engine's health check every 2 s; the JRE image's tag pinned
    (`eclipse-temurin:21-jre-noble`, which has curl). `compose.postgres.yaml`, an override, adds a PostgreSQL service
    and builds the engine with `EXTRAS=jwt,server,postgres` (spec §3.8, §1.4): `docker compose -f compose.yaml -f
    compose.postgres.yaml up`, run by hand once, results in the ledger.
11. **Tests (JUnit, `./gradlew test`):** tokens (claims, 5 minutes, the signature checked against the JWKS with a
    `NimbusJwtDecoder`, `kid` the thumbprint, a key from a file, a new key a new `kid`); `/token` (signed out: no
    token; Alice's and Bob's groups; `no-store`); the JWKS without a session; the webhook check (the vector, a wrong
    signature, a wrong secret, timestamps 6 minutes old and ahead, several signatures one of which checks, missing or
    malformed headers, base64 that isn't) and the receiver (204 and listed, 401 and not, 503 before the secret, no CSRF
    token needed, a repeat listed once, 20 at most); the setup against `MockRestServiceServer` (a first run's requests
    in order with the app's token; a second run that only looks things up and rotates the secret; a half-done setup
    that completes; the engine down, then up; a webhook whose URL changed is PATCHed; a refusal named by its code). The
    receiver also: a body over 1 MiB → 413; a signed `webhook.ping` → 204. The page: signed out → the login page;
    signed in → the user's name, the engine's public URL and the workspace in the page; before the setup → its
    waiting message and no timeline.
12. **End to end** (spec §9, done-when 10–11): a Playwright project of its own. Its global setup runs `docker compose
    -p os-e2e-service down -v --remove-orphans` (a run that died left state), then `up -d --build --wait` with free
    ports in `APP_PORT`/`ENGINE_PORT`, printing `docker compose logs` when `up` fails; its teardown `down -v`. The
    test browses `http://localhost:<APP_PORT>`.
    Alice signs in, sees Room 1–3, drags across Room 1 to book (the timeline's dialog form, Save: POST 201), drags the
    bar an hour later (PATCH 200); the page lists `booking.created` and `booking.updated`. Bob signs in and books Room
    2 (`requested`); his bar's menu is open (it has Edit) and has no Approve; with his token from `/token`, `POST …/approve` is 403 and `GET
    /v1/me` names him ("Bob Member", group `staff`) though no one created him in the engine; Alice's timeline names "Bob Member" (the engine knows him from his token alone); Alice approves it (200), and the
    page lists `booking.approved`.
13. **CI:** the job runs `./gradlew test` (with `setup-java`'s Gradle cache), then builds the bundle-free JS
    dependencies for Playwright and runs the service project (compose builds both images). It doesn't run the
    matrix: the example is one platform. `timeout-minutes: 30` (two cold image builds); `actions/setup-java` and
    `gradle/actions/wrapper-validation` pinned by commit SHA with the release in a comment, like every other action;
    `playwright-report-service` and `test-results` uploaded on failure. actionlint through the `rhysd/actionlint:1.7.12`
    image.

## Review Focus

1. **Tokens at their edges:** a page left open past a token's 5 minutes (`getHeaders` renews it a minute early, and a
   live stream that ends at `exp` reconnects with the new one); a session that ended (`/token` answers 401 → the login
   page, once); the app restarted with a new key (new `kid`; the engine fetches the JWKS again; the open page's next
   token checks). Expected: Tasks 2 and 5.
2. **The webhook check at its edges:** the Standard Webhooks vector; a wrong or rotated secret; old and future
   timestamps; several signatures; missing, malformed or non-base64 headers; a repeated delivery; a delivery before the
   secret is known. Never a 500. Expected: Task 3.
3. **The setup, twice and in pieces:** a restart creates nothing twice and rotates the webhook's secret rather than
   making a second webhook; a setup cut off after the workspace completes; the engine not up yet (retries; the page
   says so); the engine's problems named in the log. Expected: Task 4.
4. **Roles:** Bob books but can't approve (UI and API), Alice approves; the engine knows Bob from his token alone; the
   app's own token can't be had through `/token`. Expected: Tasks 2 and 6.
5. **Running it:** `docker compose up` on a fresh clone (the bundle built in the image), again after `down` (data
   kept, nothing made twice) and after `down -v`; `just spring-boot` without Docker; other ports through `APP_PORT`
   and `ENGINE_PORT`. Expected: Tasks 5 and 6.

Each line gets its test in the task that owns the code.

---

### Task 1: Ledger and the Gradle project

**Files:**
- Create: `.superpowers/sdd/2026-12-06-m6d-spring-boot/progress.md` (git-ignored), `private/scripts/snapshot-m6d.sh`,
  `examples/spring-boot/{settings.gradle.kts,build.gradle.kts,gradlew,gradlew.bat}`,
  `gradle/wrapper/gradle-wrapper.{jar,properties}`, `src/main/java/com/example/scheduler/{SchedulerExampleApplication,
  ExampleProperties,HealthController}.java`, `src/main/resources/application.yaml`,
  `src/test/java/com/example/scheduler/ApplicationTest.java`
- Modify: `.gitignore` (`examples/spring-boot/build/`, `examples/spring-boot/.gradle/`)

**Interfaces:**
- Produces: `ExampleProperties` (record: `publicUrl`, `engineUrl`, `enginePublicUrl`, `webhookUrl`, `keyFile`,
  `alicePassword`, `bobPassword`), which every later task uses; `GET /healthz` → 200 `ok`.

- [ ] **Step 1:** The ledger (first line names this plan), decisions 1–13 as rulings, the snapshot script (as
  `snapshot-m6c.sh`, for this workspace).
- [ ] **Step 2:** `gradle wrapper --gradle-version 9.9.3 --gradle-distribution-sha256-sum <from
  services.gradle.org>`, then `./gradlew wrapper` with the same arguments, so the jar and scripts are 9.9.3's (a
  local Gradle writes its own version's jar); the jar's SHA-256 checked against services.gradle.org's; the build (Global Constraints, decision 9's copy task).
- [ ] **Step 3:** The test first: `ApplicationTest` (`@SpringBootTest`, `MockMvc`) checks the context starts with the
  properties from `application.yaml`, and `/healthz` answers 200 without a session. Run: FAIL (no classes).
- [ ] **Step 4:** The application class, the properties, `HealthController`. `./gradlew test`: PASS. Snapshot 1.

### Task 2: Users, tokens and the JWKS

**Files:**
- Create: `SecurityConfig.java`, `TokenIssuer.java`, `TokenController.java`, `JwksController.java`,
  `TokenIssuerTest.java`, `TokenControllerTest.java`

**Interfaces:**
- Consumes: Task 1's `ExampleProperties`.
- Produces: `TokenIssuer.issue(String subject, String name, List<String> groups) -> IssuedToken(String token, long
  expiresIn)`, `TokenIssuer.jwks() -> Map<String, Object>`, `TokenIssuer.keyId()`; `TokenIssuer.APP_SUBJECT =
  "spring-app"`, `ADMINS = "scheduler-admins"`, `STAFF = "staff"`, `AUDIENCE = "open-scheduler"`, `LIFETIME =
  Duration.ofMinutes(5)`.

- [ ] **Step 1:** The tests first (decision 11's tokens and `/token`, Review Focus 1 and 4). Run: FAIL.
- [ ] **Step 2:** The code (decision 4). Run: PASS. Snapshot 2.

### Task 3: The webhook receiver

**Files:**
- Create: `WebhookVerifier.java`, `WebhookSecret.java` (the secret holder), `RecentEvents.java`,
  `WebhookController.java`, `WebhookVerifierTest.java`, `WebhookControllerTest.java`

**Interfaces:**
- Produces: `WebhookVerifier.check(String id, String timestamp, String signatures, byte[] body, String secret,
  Instant now) -> Verdict` (`OK`, `MISSING`, `STALE`, `BAD_SIGNATURE`); `WebhookSecret.set(String)`, `get() ->
  Optional<String>`; `RecentEvents.add(String id, String type, String bookingId, Instant at)`, `list() ->
  List<Event>`; `GET /events`.

- [ ] **Step 1:** The tests first (decision 7, decision 11's webhook half, Review Focus 2). Run: FAIL.
- [ ] **Step 2:** The code. Run: PASS. Snapshot 3.

### Task 4: The setup through the REST API

**Files:**
- Create: `EngineClient.java`, `EngineProblem.java`, `RoomsSetup.java`, `RoomsSetupTest.java`

**Interfaces:**
- Consumes: Task 2's `TokenIssuer` (the app's token), Task 3's `WebhookSecret`.
- Produces: `RoomsSetup.state() -> State` (`waiting`, `ready`, with `workspaceId` and the last error);
  `RoomsSetup.runOnce()` (one attempt, for tests); the listener on `ApplicationReadyEvent` that runs attempts every
  2 seconds until one succeeds.

- [ ] **Step 1:** The tests first, against `MockRestServiceServer` (decisions 5 and 6, decision 11's setup half,
  Review Focus 3). Run: FAIL.
- [ ] **Step 2:** The code. Run: PASS.
- [ ] **Step 3:** Against a real engine (`uv run … open-scheduler serve` on 8083 and `./gradlew bootRun`): the
  setup succeeds, a booking's signed event is listed, a restart makes nothing twice; the transcript in the ledger.
  Snapshot 4.

### Task 5: The page, the image, compose and the README

**Files:**
- Create: `PageController.java`, `src/main/resources/templates/index.html`, `PageTest.java`,
  `examples/spring-boot/{Dockerfile,Dockerfile.dockerignore,compose.yaml,README.md}`
- Modify: `justfile` (`spring-boot`, which depends on `build` so the bundle is current, and `spring-boot-compose`;
  `test` runs `./gradlew test` when `java -version` says 21 or later, and otherwise prints that it skipped it), `.gitignore` (`examples/spring-boot/engine.sqlite3` is
  covered by `*.sqlite3`; check)

**Interfaces:**
- Consumes: Tasks 2–4.

- [ ] **Step 1:** The test first: `PageTest` (signed out → the login page; signed in → the page names the user, holds
  the engine's public URL and the workspace's id, or the setup's waiting message). Run: FAIL.
- [ ] **Step 2:** The page (decision 8); the bundle served with `Cache-Control: max-age` and compressed
  (`spring.web.resources.cache`, `server.compression`). Run: PASS.
- [ ] **Step 3:** The Dockerfile and compose file (decisions 9 and 10); `docker compose up --build` on a clean copy:
  the README's steps by hand in Chromium (Review Focus 5): Alice books and moves, the events appear; Bob books, can't
  approve; `down`, `up` again (nothing twice); `down -v`. `just spring-boot` likewise. Results in the ledger.
- [ ] **Step 4:** The README (run it, users, what it shows, how it fits together, in production: the key in a file
  every instance shares, https for the JWKS without `JWKS_ALLOW_HTTP`, real users, the webhook URL and a stored
  secret for several instances, a token working up to 5 minutes after sign-out; events late after a restart). Snapshot 5.

### Task 6: End to end, CI and docs

**Files:**
- Create: `js/e2e/playwright.service.config.ts`, `js/e2e/service-setup.ts` (global setup and teardown),
  `js/e2e/tests-service/spring-boot.spec.ts`
- Modify: `js/e2e/{tsconfig.json,package.json}`, `justfile` (`e2e-service`), `.gitignore`
  (`playwright-report-service/`), `.github/workflows/ci.yml` (the job, decision 13), `docs/getting-started.md`
  (section 18's pointer, the status line), `docs/roadmap.md` (M6 done), `README.md` (status),
  `docs/specs/2026-12-05-m6-service-mode.md` (§12: 17), `python/open-scheduler/tests/test_docs.py` (pins for the new
  words)

- [ ] **Step 1:** The end-to-end test (decision 12). Run against compose: PASS; and RED for two mutants of the page
  (no `getHeaders`, the events list not polled) and one of the app (the webhook check always refusing).
- [ ] **Step 2:** CI (actionlint clean; its commands run locally), the docs and their pins. `just lint`, `just test`:
  exit 0. Snapshot 6.

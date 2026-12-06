# Open Scheduler with Spring Boot (service mode)

A Spring Boot 4 app (Java 21) uses Open Scheduler's headless engine the way any backend in another language would:
through its REST API, with tokens of its own. There's no Python in the app.

- **Spring Security signs people in.** It uses its own login page and session, with two demo users.
- **The app issues tokens.** It signs short-lived JWTs for the signed-in user (RS256, 5 minutes) and serves its public
  key at `/.well-known/jwks.json`. The engine fetches that key and trusts the tokens, so it needs no user of its own:
  it knows Bob the moment his first token arrives.
- **The app sets up its workspace through the API.** It creates "Rooms" (Room 1–3, and a Meeting booking type whose
  bookings wait for approval) using Spring's `RestClient` and a token of its own.
- **The app receives webhooks.** It checks the engine's `booking.*` events against their Standard Webhooks signature,
  using `javax.crypto` and nothing else. The page lists the last 20 events it accepted.
- **The page at `/`** shows `<os-timeline>`, which talks to the engine directly with the app's tokens.

```
browser ──login, /token, /events──▶ the app (Spring Boot, :8082) ──setup over /v1/…──▶ the engine (:8083)
   │                                     ▲                                                │
   │                                     └────── webhooks (signed), JWKS fetches ─────────┘
   └──/v1/… with Authorization: Bearer <the app's token>──▶ the engine
```

## Run it

With Docker; nothing else is needed, since the images build the elements' bundle and the app themselves:

```sh
cd examples/spring-boot
docker compose up --build        # or, from the repository's root: just spring-boot-compose
```

Without Docker, you need uv, pnpm and a JDK 21 or later:

```sh
just spring-boot                 # the engine (uv) on :8083 and the app (Gradle) on :8082; Ctrl+C stops both
```

Open <http://localhost:8082/> and sign in as one of the two demo users:

| User | Password | Spring roles = token groups | In the engine |
|---|---|---|---|
| `alice` (Alice Admin) | `alice-demo-password` | `scheduler-admins`, `staff` | owner: approves |
| `bob` (Bob Member) | `bob-demo-password` | `staff` | member: books for himself |

**These passwords are public demo values.** The app and the engine listen on `127.0.0.1` only. Set
`EXAMPLE_ALICE_PASSWORD` and `EXAMPLE_BOB_PASSWORD` to change them.

Drag across a room to book it, and watch `booking.created` appear in the list below the timeline. Meeting bookings
wait for approval, even Alice's own: open a booking's menu as Alice to approve it. Bob can book but can't approve,
neither in his menu nor through the API (403). Sign in as each user in a different browser (or a private window: one
browser keeps one session), and watch one window follow the other's changes.

The data stays in the `engine-data` volume across `docker compose down` and `up`. Each start finds what the setup made
before, so nothing is made twice. `docker compose down -v` starts afresh.

Other ports: `APP_PORT=9082 ENGINE_PORT=9083 docker compose up --build`. Every URL the two are given is derived from
these, because the engine compares a token's issuer and the browser's origin exactly. Open `http://localhost:9082/`
(`localhost`, not `127.0.0.1`).

With PostgreSQL instead of SQLite, the engine's image is built with PostgreSQL's driver:

```sh
docker compose -f compose.yaml -f compose.postgres.yaml up --build
```

## Settings

The app reads `src/main/resources/application.yaml`, and the environment overrides it:

| Variable | Default | |
|---|---|---|
| `EXAMPLE_PUBLIC_URL` | `http://localhost:8082` | the app as the browser reaches it, and the tokens' issuer (`iss`) |
| `EXAMPLE_ENGINE_URL` | `http://localhost:8083` | the engine as the app reaches it (compose: `http://engine:8080`) |
| `EXAMPLE_ENGINE_PUBLIC_URL` | `http://localhost:8083` | the engine as the browser reaches it: the timeline's `api-base` |
| `EXAMPLE_WEBHOOK_URL` | `http://localhost:8082/webhooks/open-scheduler` | the receiver as the engine reaches it |
| `EXAMPLE_KEY_FILE` | (none: a new key at each start) | a PKCS#8 PEM file with the RSA key (2048 bits or more) that signs the tokens |
| `EXAMPLE_ALICE_PASSWORD`, `EXAMPLE_BOB_PASSWORD` | the demo values | |
| `SERVER_ADDRESS` | `127.0.0.1` | the image sets `0.0.0.0` for its network |

The engine's side is in [`compose.yaml`](compose.yaml): the JWKS URL, with `OPEN_SCHEDULER_JWT_JWKS_ALLOW_HTTP=true`
because it is fetched over the compose network; the issuer and the audience `open-scheduler`; the role map
`{"scheduler-admins": "owner", "staff": "member"}`; the app's origin for CORS; and
`OPEN_SCHEDULER_WEBHOOKS_ALLOW_PRIVATE_NETWORKS=true`, because the receiver is on the compose network.

## How it fits together

All of it is in `src/main/java/com/example/scheduler/`:

- **`SecurityConfig`**: the form login and the two users (`DemoUsers`), with passwords hashed by bcrypt. Open to
  anyone: `/healthz`, the JWKS, and the webhook receiver, which checks a signature instead of a session or a CSRF
  token. Signed out, `/token` and `/events` answer 401, which the page's script turns into a trip to the login page.
- **`TokenIssuer`** signs the tokens: `iss` the app's URL, `aud` `open-scheduler`, `sub` the username, `name`, and
  `groups` (the user's Spring roles), lasting 5 minutes. Its key's `kid` is the key's RFC 7638 thumbprint, so a new
  key never reuses an old `kid`, and the engine fetches the JWKS again when it meets a new one. `TokenController`
  (`GET /token`) and `JwksController` serve them.
- **The page** (`PageController`, `templates/index.html`) creates `<os-timeline>` with a `getHeaders` that asks
  `/token` for a token. It keeps the token in memory, never in `localStorage` or a URL, until a minute before it
  expires.
- **`RoomsSetup`** runs once the app serves, so the JWKS answers the engine's first fetch (`SetupRunner`). It retries
  every 3 seconds until the engine answers. It finds each thing by its `external_id` (`spring-example:…`) before
  creating it. The webhook's secret is shown only when the webhook is created or its secret rotated, so every start
  rotates it and keeps the new one in memory (`WebhookSecret`). `EngineClient` makes the calls with the app's own
  token (`sub` `spring-app`, group `scheduler-admins`).
- **`WebhookController`** reads at most 1 MiB, then checks the signature (`WebhookVerifier`):
  - the HMAC-SHA256 of `<webhook-id>.<webhook-timestamp>.<body>`, keyed with the secret;
  - compared in constant time;
  - a timestamp within 5 minutes.
  Only then does it parse the body. Before the setup knows the secret, it answers 503, so the engine tries again.
  `RecentEvents` keeps the last 20, and a repeated delivery is listed once.

## In production

- **Keep the signing key** in a file that every instance reads (`EXAMPLE_KEY_FILE`), so tokens survive a restart and
  any instance's tokens check. Make one with `openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out
  key.pem`. This app's JWKS holds one key, so a new file ends the old key's tokens, which the page then replaces. To
  rotate without that, publish the new key in the JWKS beside the old one before you sign with it.
- **Serve the JWKS over https** and drop `OPEN_SCHEDULER_JWT_JWKS_ALLOW_HTTP`. Give the engine the app's real
  public URL as its issuer.
- **Use real users:** your own user store or identity provider. The engine only needs what a token says.
- **Store the webhook's secret** (encrypted) when more than one instance receives webhooks. Each instance rotating
  it at start would leave the others checking an old one.
- **Know the timings:**
  - A token keeps working until it expires, up to 5 minutes after its user signs out.
  - The engine retries a failed delivery after 5 seconds, then after 5 minutes. A later `Retry-After` delays a retry,
    but an earlier one doesn't bring it forward, so an event sent while the app restarts can show up minutes late.
- **Point the webhook** at an address the engine reaches, and allow private networks in the engine only if that
  address is one.

## Tests

```sh
cd examples/spring-boot && ./gradlew test      # also part of `just test`, when a JDK 21 or later is installed
```

The tests cover:

- the tokens' claims and signature, checked against the JWKS;
- `/token` for each user, and signed out;
- the webhook check, with the Standard Webhooks specification's test vector and its edge cases;
- the receiver;
- the setup's requests, against a stub of the engine's API;
- the page.

`just e2e-service` runs the whole thing under compose in Chromium:

- Alice books and moves a meeting, and its events appear;
- Bob books but can't approve;
- Alice approves.

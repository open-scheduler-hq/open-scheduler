# The engine's image

The headless engine: Open Scheduler's REST API with its built-in plugins, for backends in any language (service mode,
`CLAUDE.md` §4.11). No login, email or admin screens: your backend signs users in and gives them tokens, and the
engine checks the tokens. [Getting started, "18. Service mode"](../../docs/getting-started.md) explains tokens and
roles, and its part "The engine" every setting, proxies, CORS, upgrades and scaling; this page is about running the
image.

## Build it

From the repository's root:

```sh
just engine-image                                   # open-scheduler-engine:dev, SQLite only
just engine-image jwt,server,postgres               # with PostgreSQL's driver
docker build -f deploy/engine/Dockerfile -t open-scheduler-engine .   # the same without just
```

The image doesn't include PostgreSQL's driver: psycopg is LGPL-3.0, and the project never bundles it. Add it with the
build argument `EXTRAS=jwt,server,postgres`, or in an image of your own, `FROM` a released one:

```dockerfile
FROM ghcr.io/open-scheduler-hq/open-scheduler-engine:<version>
USER root
RUN pip install --no-cache-dir 'psycopg[binary]>=3.2'
USER 10001:10001
```

Add plugins the same way: `pip install` them in an image `FROM` the engine's, and name them in
`OPEN_SCHEDULER_PLUGINS`. Install only plugins you trust: they run inside the engine.

## Run it

The engine needs a source of keys, the issuer and the audience of the tokens it accepts:

```sh
docker run -p 127.0.0.1:8080:8080 -v open-scheduler-data:/data \
  -e OPEN_SCHEDULER_JWT_ISSUER=https://login.example.com/realms/acme \
  -e OPEN_SCHEDULER_JWT_AUDIENCE=open-scheduler \
  -e OPEN_SCHEDULER_JWT_JWKS_URL=https://login.example.com/realms/acme/protocol/openid-connect/certs \
  --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges \
  open-scheduler-engine:dev
```

It migrates the database, logs what it serves, and answers on port 8080, on `127.0.0.1` only: publish it on another
address for a proxy (with TLS) or a backend elsewhere. It runs with a read-only root filesystem (with a `/tmp`), no
capabilities and no privilege gain, as the app does under Compose. `docker run … open-scheduler-engine:dev serve
--check` prints every setting, with secrets masked, and every problem, without serving or migrating.

The same image runs the other commands: `worker` (jobs in a process of their own), `db upgrade` (migrations in a job of
their own), `roles bootstrap` (the first owner), `events prune`. For example:

```sh
docker run --rm -v open-scheduler-data:/data open-scheduler-engine:dev roles bootstrap --tenant default --user alice
```

### For development: `just engine`

`just engine` builds the image and runs it on <http://127.0.0.1:8080> with a key pair made on first use in
`deploy/engine/dev/` (git-ignored; never use it for anything real), the issuer `open-scheduler-dev`, the audience
`open-scheduler`, members of `scheduler-admins` as owners and everyone else as members, and the origin
`http://localhost:8081` allowed. `just engine-token alice scheduler-admins` prints a token, valid for an hour:

```sh
curl -H "Authorization: Bearer $(just engine-token alice scheduler-admins)" http://127.0.0.1:8080/v1/me
```

## The data volume

The engine runs as uid 10001 and keeps its SQLite database in `/data` (`/data/open-scheduler.db`), readable by that
uid only: the directory is 0700 in the image, and the engine makes the file, and its `-wal` and `-shm`, 0600. A named
volume works as it is. A host directory mounted there must be writable by that uid, and is best kept to it:

```sh
mkdir -p /srv/open-scheduler && sudo chown 10001:10001 /srv/open-scheduler && sudo chmod 0700 /srv/open-scheduler
docker run -v /srv/open-scheduler:/data …
```

`serve --check` says so when it isn't. One engine per SQLite file, on a local disk; for several engines, or storage on
the network, use PostgreSQL. Don't copy the file while the engine runs: its newest changes are in
`open-scheduler.db-wal` beside it ([backups](../../docs/self-hosting.md#sqlites-files)).

## Settings

Every setting is an environment variable starting with `OPEN_SCHEDULER_`. The database URL and the keys may come from
a file instead (`…_FILE`, for Docker and Kubernetes secrets). Empty values count as unset. The engine refuses to start
on a name it doesn't know among the `JWT_` ones, and on a near-miss of any.

| Variable | Default | |
|---|---|---|
| `DATABASE_URL` (or `_FILE`) | `sqlite:////data/open-scheduler.db` | `postgresql+psycopg://user:password@host/db` for PostgreSQL |
| `JWT_ISSUER` | required | the tokens' `iss`, compared exactly |
| `JWT_AUDIENCE` | required | the `aud` the tokens must name; or `JWT_ANY_AUDIENCE=true` with `JWT_REQUIRED_CLAIMS` |
| `JWT_JWKS_URL`, `JWT_PUBLIC_KEYS` (or `_FILE`), `JWT_SECRET` (or `_FILE`) | the issuer's discovery document | where the keys come from: one of them |
| `JWT_ALGORITHMS` | those the key source allows | |
| `JWT_LEEWAY` | `30s` | for `exp`, `nbf` and `iat` |
| `JWT_USER_CLAIM`, `JWT_NAME_CLAIMS`, `JWT_GROUPS_CLAIM` | `sub`; `name, preferred_username`; `groups` | claim paths |
| `TENANT` or `JWT_TENANT_CLAIM` | `default` | one tenant, or the tenant from a claim |
| `ROLE_MAP` | none | JSON: groups to presets, e.g. `{"scheduler-admins": "owner", "*": "member"}` |
| `KNOWN_USERS`, `KNOWN_USER_MAX_AGE` | `true`, `90d` | remember names and groups from tokens, for lists, calendar feeds and quotas per group |
| `PUBLIC_URL` | none | the URL clients reach the engine at, e.g. `https://example.com/scheduler`; sets links and feed URLs |
| `ROOT_PATH` | none | the path a proxy strips, when there is no public URL |
| `FORWARDED_ALLOW_IPS` | `127.0.0.1` | proxies whose `X-Forwarded-Proto` and `-For` count |
| `CORS_ORIGINS`, `CORS_HEADERS` | none | origins (or `*`) whose pages may call the engine; extra request headers |
| `MAX_BODY_BYTES` | `1048576` | larger requests get 413 |
| `MIGRATE` | `true` | `false`: refuse to start on a database that isn't up to date |
| `RUN_JOBS` | `true` | `false`: leave jobs to a `worker`, which has no token hooks: keep it `true` on one engine process for notices |
| `EVENT_RETENTION`, `WEBHOOK_TIMEOUT`, `WEBHOOKS_ALLOW_PRIVATE_NETWORKS` | `30d`, `15s`, `false` | |
| `NOTICE_RETENTION` | `90d` | how long notices are kept |
| `STREAM_MAX_AGE` | `15m` | live streams restart after this |
| `PLUGINS`, `DISABLED_PLUGINS` | none | plugins to load (`module:object`), built-in ones to switch off |
| `SERVE_OPENAPI` | `true` | `/openapi.json` |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warning`, `error` |
| `ACCESS_LOG` | `false` | `true` logs every request, including calendar feeds' URLs, which hold their secrets |
| `HOST`, `PORT` | `0.0.0.0`, `8080` | |

## Probes

`GET /healthz` answers 200 while the process runs. `GET /readyz` answers 200 when the database answers and is up to
date, and 503 with the kind of wait otherwise ("the database isn't up to date"). Neither needs a token, and neither
logs anything but its access log line when `ACCESS_LOG` is on, except that `/readyz` logs which migrations are behind,
once each time its reason changes. The image has no `HEALTHCHECK` of its own, since a `worker` from it serves nothing.

Kubernetes:

```yaml
livenessProbe:
  httpGet: { path: /healthz, port: 8080 }
readinessProbe:
  httpGet: { path: /readyz, port: 8080 }
  periodSeconds: 10
securityContext:
  runAsUser: 10001
  runAsGroup: 10001
  fsGroup: 10001
```

Compose:

```yaml
healthcheck:
  test: ["CMD", "python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/readyz')"]
  interval: 10s
```

## Stopping

`SIGTERM` (what `docker stop` and Kubernetes send) ends live streams at once with `restart`, so their clients reconnect
to another engine, then waits up to 30 seconds for the other requests and up to 30 more for the running jobs, cuts off
what takes longer, and exits 0, or 1 when jobs still ran: the log names them, and each runs again within 5 minutes. It
may repeat what it already sent; a webhook then has the same `webhook-id`. Give the engine that long: `docker stop`
kills after 10 seconds unless told `-t 75`; in compose, `stop_grace_period: 75s`; in Kubernetes,
`terminationGracePeriodSeconds: 75`. A stop as it starts ends it at once too (the image's process 1 is tini,
which hands the signal on): with code 143 before it has read its settings, with 1 and a line that says how far it came
from there until it serves. No migration is half applied then, and the next start goes on from there.

# Self-hosting Open Scheduler

This page covers installing the app (with pip, Docker, Docker Compose or Helm), its accounts, sessions, first-run
setup, email, sign-in with an OIDC provider, its web app and its admin screens. The web app uses the same APIs any
client can: `/api/app/v1/…` for accounts and sessions, `/api/v1/…` for scheduling (the library's API, see [getting
started](getting-started.md)).

The Open Scheduler app is the library with what a host would otherwise build itself: people sign in with an email
and a password, belong to organizations (each one a tenant of the library), and use the library's API with their
session. It keeps its data in the same database as the library, in tables of its own (`osa_…`).

## Installing with pip

You need Python 3.11 or later, best in a virtual environment of its own:

```sh
pip install open-scheduler-app      # with PostgreSQL's driver: 'open-scheduler-app[postgres]'
open-scheduler app serve
```

That serves the app on `http://localhost:8080`, with a SQLite database and a secret key in the folder `data` (created,
mode 0700, in the folder you run it from), and logs the code for the [first-run setup](#first-run). It migrates the
database first; `open-scheduler app migrate` does only that, for deployments that migrate as a separate step.

Port 8080 taken? Then it says so in one line and stops, before it makes anything: start it with
`OPEN_SCHEDULER_PORT=8090 open-scheduler app serve` and open port 8090 instead.

**From a checkout** you need [uv](https://docs.astral.sh/uv/), and to build the web app once, Node 24 or newer,
[pnpm](https://pnpm.io/) 10 and [just](https://just.systems/). In the repository's root:

```sh
(cd js && pnpm install)
just app-web                 # the web app; again after changing js/
cd python
uv sync
uv run open-scheduler app serve
```

Without the web app the API works, and every page says that it isn't built.

`open-scheduler app serve --check` prints every setting (secrets as `(set)`) and every problem, and exits; it creates
nothing. Every other command refuses to run when the database or the secret key isn't there, naming the absolute path
it looked at, so a command run in the wrong folder can't start a second installation by accident.

`/healthz` answers 200 while the process runs; `/readyz` answers 200 once the database is migrated and the app has
started, else 503 with the kind of wait ("the database isn't up to date"); the log names which migrations are behind.

## Docker

The app's image holds the library, the app and its web app, and runs `open-scheduler app serve` on port 8080. Each
release publishes it as `ghcr.io/open-scheduler-hq/open-scheduler:<version>`, for amd64 and arm64. It has no PostgreSQL
driver: psycopg is LGPL-3.0, and the project never bundles it.

```sh
docker run -d --name open-scheduler -p 127.0.0.1:8080:8080 -v open-scheduler-data:/data \
  -e OPEN_SCHEDULER_PUBLIC_URL=http://localhost:8080 \
  --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges \
  ghcr.io/open-scheduler-hq/open-scheduler:0.1.1
docker logs open-scheduler        # "… open http://localhost:8080/setup and enter the setup code …"
```

To build the image yourself, run `just app-image` in a checkout (or
`docker build -f deploy/app/Dockerfile -t open-scheduler-app:dev .` from the repository's root), and start
`open-scheduler-app:dev` in place of the published image. `just app-image postgres`, which passes
`--build-arg EXTRAS=postgres`, builds one with the PostgreSQL driver.

- `/data` holds the SQLite database and the secret key the app makes at its first start. Keep the volume: a new key
  can't read what the old one sealed.
- **Keep `/data` on a local disk of the machine that runs the container**, not on a NAS share (NFS, SMB): SQLite's
  database can break there ([SQLite's files](#sqlites-files)). For storage on the network use PostgreSQL.
- `OPEN_SCHEDULER_PUBLIC_URL` is required: the app listens on every address of the container, and refuses to start
  without it.
- The image sets `OPEN_SCHEDULER_HOST` (`0.0.0.0`) and `OPEN_SCHEDULER_DATA_DIR` (`/data`), and the app listens on
  port 8080. Don't set those, `OPEN_SCHEDULER_PORT` or `OPEN_SCHEDULER_DATABASE_URL_DEFAULT` in a container: the
  published port and the volume depend on them.
- It runs as uid 10001. A host folder mounted on `/data` must belong to that user (`chown 10001`); if it doesn't, the
  app says so in one line and stops. So does a PostgreSQL URL in an image without the driver.
- It works with a read-only root filesystem (`--read-only`, with a `/tmp`), no capabilities and no privilege gain.
- Its `HEALTHCHECK` asks `/readyz`, and allows five minutes for a first start. A worker run from the image
  (`open-scheduler app worker`, with PostgreSQL) serves no HTTP: start it with `--no-healthcheck`.
- Give settings with `-e` or `--env-file`, and secrets as files: `OPEN_SCHEDULER_SECRET_KEY_FILE` and the other
  names ending in `_FILE` (see [Settings](#settings)).

`just app-smoke` builds the image with and without the driver and runs `deploy/app/smoke.sh`: it starts the image as
above, sets it up and signs in through the API, starts a new container on the same volume, and checks each refusal.

## Docker Compose

`deploy/compose` runs the app with Docker Compose 2.24 or later. From a checkout:

```sh
cd deploy/compose
cp .env.example .env              # optional: every setting in it is commented out
docker compose up -d --build
docker compose logs app | grep "setup code"   # "… open http://localhost:8080/setup and enter the setup code …"
```

Open `http://localhost:8080/setup`, enter the code, and make the first admin and the organization. Until it is set up,
the app logs a new code at each start: use the last one. Open `localhost`, not `127.0.0.1`: the app accepts changes
only from its public URL's origin, `http://localhost:8080` unless you set another. `just app-compose …` runs
`docker compose …` in that folder from anywhere in the checkout.

- **`.env`:** Compose reads it for its own names (`APP_PORT`, the port on `127.0.0.1`; `POSTGRES_PASSWORD`;
  `MAIL_PORT`) and passes every `OPEN_SCHEDULER_*` setting in it to the app. `.env.example` lists them all, commented,
  and says which the image sets. Never commit `.env`.
- **PostgreSQL:** `docker compose -f compose.yaml -f compose.postgres.yaml up -d --build` adds PostgreSQL 17 and
  builds the app with its driver. Set `POSTGRES_PASSWORD` in `.env` first, letters and digits only since it goes into
  a URL (`openssl rand -hex 24` makes one); without it Compose refuses to start. Give the same `-f` options to every
  command, `down` included.
- **Email:** `-f compose.mail.yaml` adds Mailpit, which catches every email the app sends; its inbox is on
  `http://localhost:8025`, without a password, so it's for trying the app only. For real email, set
  `OPEN_SCHEDULER_SMTP_HOST` and the other SMTP settings in `.env` instead.
- **Storage:** the volume `data` is on this machine's disk. Don't move it to a NAS share (NFS, SMB): SQLite's database
  can break there ([SQLite's files](#sqlites-files)).
- The app is published on `127.0.0.1` only, runs read-only without capabilities, and gets 75 seconds to stop.
- **A second copy:** `compose.yaml` names the project `open-scheduler` wherever its folder is, so a second checkout
  started beside the first would take over its container and its volume. Give the second one a project name and a
  port of its own in its `.env`, `COMPOSE_PROJECT_NAME=open-scheduler-test` and `APP_PORT=8090`, or pass
  `-p open-scheduler-test` to every command and `APP_PORT` to `up`. Both build the image `open-scheduler-app:local`
  (`:local-postgres` with PostgreSQL): when the copies are different versions, set the second one's `image:` to a tag
  of its own, or the next `up` of one runs the other's build.
- To run a published image instead of a build, remove `build:` and its two lines from `compose.yaml`, and set
  `image:` to `ghcr.io/open-scheduler-hq/open-scheduler:<version>` (with PostgreSQL, an image you built with the
  driver).

**Behind a proxy with https.** Put a proxy with TLS on the same machine in front of the app, set
`OPEN_SCHEDULER_PUBLIC_URL` to its address, and set `OPEN_SCHEDULER_FORWARDED_ALLOW_IPS=172.16.0.0/12,192.168.0.0/16`
in `.env`: the proxy reaches the container from Docker's network (its gateway, such as `172.17.0.1`), not from
`127.0.0.1`, and these are the networks Docker makes. Never `*`: it would let anything that reaches the port, or a
client through a proxy that appends to `X-Forwarded-For`, choose the address the throttles and the logs see. If your
users' own network is in these ranges, name Compose's network instead (`docker network inspect open-scheduler_default`
shows its subnet). With Caddy, which gets the certificate itself:

```
scheduler.example.com {
	reverse_proxy 127.0.0.1:8080
}
```

Caddy 2.5 and later set `X-Forwarded-For` themselves and ignore a client's own (see [Throttling](#throttling)). For a
proxy on another machine, publish the port on an address it reaches, and set `OPEN_SCHEDULER_FORWARDED_ALLOW_IPS` to
the proxy's address.

**Backups.** With SQLite, copy the whole volume with the app stopped; it holds the database, the key and the pictures:

```sh
docker compose stop app
docker compose run --rm -T --no-deps --entrypoint tar app -czf - -C /data . > open-scheduler-data.tgz
docker compose start app
```

While the app runs, never copy the database's file: the newest changes are in the files beside it (see [SQLite's
files](#sqlites-files)), and a copy made while they change can be broken. SQLite's backup command makes a whole copy
without stopping the app:

```sh
docker compose exec -T app python -c "import os, sqlite3; os.umask(0o077); \
  sqlite3.connect('/data/open-scheduler.db').backup(sqlite3.connect('/data/backup.db'))"
docker compose cp app:/data/backup.db open-scheduler-backup.db
docker compose exec -T app rm /data/backup.db
```

(Without Docker: `(umask 077; sqlite3 data/open-scheduler.db ".backup 'open-scheduler-backup.db'")`; the `umask` keeps
the copy readable by you alone.) That is the database alone.
Copy the key (`docker compose cp app:/data/secret-key .`) and the pictures (`docker compose cp app:/data/files .`)
too.

With PostgreSQL, back up the database with `pg_dump` (`docker compose -f compose.yaml -f compose.postgres.yaml exec
-T db pg_dump -U open_scheduler -Fc open_scheduler > open-scheduler.dump`), and the volume `open-scheduler_data` as
above for the key. A backup without the key can't be restored: the key seals the secrets the app stores (see
[The secret key](#the-secret-key)).

**Restoring.** With SQLite, put the volume back with the app stopped:

```sh
docker compose stop app
docker compose run --rm -T --no-deps --entrypoint sh app \
  -c 'find /data -mindepth 1 -delete && tar -xzf - -C /data' < open-scheduler-data.tgz
docker compose start app
```

That empties the volume first, so nothing of the old database stays. To put back only a copy of the database, delete
the old one's `-wal` and `-shm` files as well: SQLite would read an old `-wal` into the restored file and break it.

```sh
docker compose stop app
docker compose run --rm -T --no-deps --entrypoint sh app \
  -c 'cd /data && rm -f open-scheduler.db-wal open-scheduler.db-shm && cat > open-scheduler.db' \
  < open-scheduler-backup.db
docker compose start app
```

With PostgreSQL, restore the volume the same way (it holds the key), then the database, with the app stopped
(and a worker you run apart from it):

```sh
docker compose -f compose.yaml -f compose.postgres.yaml stop app
docker compose -f compose.yaml -f compose.postgres.yaml exec -T db \
  sh -c 'dropdb -U open_scheduler --force open_scheduler && createdb -U open_scheduler open_scheduler \
  && pg_restore -U open_scheduler -d open_scheduler --no-owner --exit-on-error' < open-scheduler.dump
docker compose -f compose.yaml -f compose.postgres.yaml start app
```

That makes the database anew first, so nothing of the old one stays. Don't restore over it with `pg_restore --clean`
instead: that removes only the tables the backup knows, so after an upgrade the newer version's tables stay, part of
the restore fails, and the next upgrade stops at a table that already exists.

**Upgrades.** Back up, then `git pull` and `docker compose up -d --build` (or a newer `image:` tag and `docker compose
up -d`). The app migrates the database as it starts. An older app refuses a database a newer one migrated ("the
database is newer than this engine"), so to go back to the version you had, restore the backup you made before:

1. Check out that version (`git checkout <commit>`), or set its `image:` tag.
2. Restore as above, but leave out every `start app`: it would start the newer version, which would migrate the
   restored database again.
3. Run `docker compose up -d --build`, or `docker compose up -d` with an image tag (with PostgreSQL, with both `-f`
   options).

## SQLite's files

The app opens its SQLite database with a write-ahead log (WAL), so people who read don't hold up a change, nor a
change them. Beside `open-scheduler.db` there are then two more files while the app runs, `open-scheduler.db-wal` and
`open-scheduler.db-shm`. They belong to the database, and `-wal` holds its newest changes:

- Don't delete, move or copy one without the others. They go away when the app stops; after a crash they stay, and the
  next start reads them.
- They have the database's mode: `app serve` and `app migrate` keep all three readable by their owner only (0600).
- **Keep the database on a local disk.** A write-ahead log doesn't work on a network file system (NFS, SMB), and there
  SQLite can't always tell: the database can break. For storage on the network use PostgreSQL.
- On a file system that refuses the mode, or with a read-only file, the app logs a warning once and works without it.
- A change that was confirmed survives a crash and a power cut: each one is synced to the disk.
- **One change at a time.** While a large import runs, which can take a minute or two for thousands of rows, everybody
  can go on reading, but another change waits for it. After half a minute (a few seconds once twenty others wait) it's
  refused, the refused write kept nothing, and the page asks to try again in a minute (the API answers 503
  `database.busy` with `Retry-After`). So import large files when few people work, or use PostgreSQL, where people go
  on booking meanwhile.

## Kubernetes (Helm)

The chart `deploy/helm/open-scheduler` runs the app on Kubernetes 1.29 or later. Each release
publishes it to GHCR as an OCI chart (Helm 3.8 or later installs those), and it runs that release's image:

```sh
helm install scheduler oci://ghcr.io/open-scheduler-hq/charts/open-scheduler --version <version> \
  --namespace scheduler --create-namespace --set publicUrl=https://scheduler.example.com
kubectl -n scheduler get secret scheduler-open-scheduler -o jsonpath='{.data.setupCode}' | base64 -d; echo
```

A version that isn't released yet installs from the folder in a checkout, with an image you build (`just app-image`)
and push to your registry, named in `image.repository` and `image.tag`:

```sh
helm install scheduler deploy/helm/open-scheduler --namespace scheduler --create-namespace \
  --set publicUrl=https://scheduler.example.com \
  --set image.repository=registry.example.com/open-scheduler --set image.tag=dev
```

`publicUrl` is required. `helm install` prints how to read the setup code, as above: it's in the Secret, never in the
log.

- **SQLite** (the default): one web pod with the database in a claim (`persistence`), replaced rather than rolled on
  upgrades. Keep SQLite off network storage (NFS, SMB, most `ReadWriteMany` classes): its locking needs a local disk.
- **PostgreSQL:** `database.existingSecret` (a Secret holding the URL under `database.existingSecretKey`) or
  `database.url`. It needs an image with the driver: build one with `--build-arg EXTRAS=postgres`, push it, and set
  `image.repository` and `image.tag`. Then `replicaCount` can be more than 1, `worker.enabled` moves the jobs to a
  worker, and `migrations.job` migrates in a Job before each install and upgrade instead of in the web pods.
- **Secrets:** without `existingSecret`, the chart makes a Secret holding the secret key and the setup code, keeps
  both on every upgrade, and keeps the Secret after `helm uninstall` (`helm.sh/resource-policy: keep`), as it keeps
  the SQLite claim; delete them yourself to delete the data. With `helm template`, `--dry-run`, Argo CD, Flux or
  another GitOps tool, the chart can't read the Secret it made and would make a new key every time: make your own and
  name it in `existingSecret`. It must hold `secretKey` (at least 32 bytes) and `setupCode` (at least 16 digits and
  letters A–Z but U); any other key in it becomes a file in `/run/secrets/open-scheduler/`, for a setting ending in
  `_FILE` in `env`. `migrations.job` needs `existingSecret` and `database.existingSecret`, since the Job runs before
  anything the chart makes. To move an installation that's already running to `existingSecret`, copy its key, never
  make a new one: the app would refuse the database the old key sealed. `kubectl -n scheduler get secret
  scheduler-open-scheduler -o jsonpath='{.data.secretKey}' | base64 -d` prints it, and the chart's README shows the
  whole step. The app reads its secrets when it starts, so after changing what a Secret holds (your `existingSecret`,
  or `database.url`, which the chart's own Secret holds), restart the pods: `kubectl -n scheduler rollout restart
  deployment -l app.kubernetes.io/instance=<release>`.
- **Ingress:** `ingress.enabled`, `ingress.className`, `ingress.hosts` and `ingress.tls`, and `forwardedAllowIps` set
  to the ingress pods' addresses or their network: without it everyone shares the ingress's address and its sign-in
  limits.
- **Settings:** `env` takes any other setting by name, `extraEnv` whole entries. The pods read secrets from files,
  never from `env` values.
- **Upgrades:** back up, then `helm upgrade` with the new chart and image (from GHCR: the same `oci://` address with
  the new `--version` and your values). With SQLite the old pod stops before the new one starts. An older version
  refuses the migrated database: going back means restoring the backup too.
- **Backups:** the database (the claim, with the pod scaled to 0, or `pg_dump`) and the Secret holding the key: one
  without the other can't be restored. Restore a dump into a new, empty database, never over the old one with
  `pg_restore --clean` (see [Restoring](#docker-compose) under Docker Compose).
- **PgBouncer** in transaction mode breaks the migration's advisory lock and the live updates' `LISTEN`/`NOTIFY`:
  connect the app to PostgreSQL directly, or through PgBouncer in session mode.
- **Pictures:** `files.kind` is `local` (in `/data/files`), `s3` or `"off"`. With SQLite they're in the data claim.
  With PostgreSQL every pod must see the same pictures: name a `ReadWriteMany` claim in
  `files.persistence.existingClaim` (mounted on `/data/files` in every pod), or use `s3` with
  `OPEN_SCHEDULER_S3_BUCKET` and the rest in `env` and the keys as files from `existingSecret`
  (`OPEN_SCHEDULER_S3_SECRET_ACCESS_KEY_FILE: /run/secrets/open-scheduler/s3SecretAccessKey`). The chart refuses
  PostgreSQL with `local` pictures and no shared claim. An ingress has its own body limit: let it pass 5 MiB
  (ingress-nginx: the annotation `nginx.ingress.kubernetes.io/proxy-body-size: 6m`).
- Give each web pod at least 512 MiB (`resources`, see [Memory](#memory)).

`values.yaml` describes every value, and the chart's README the rest. `just helm-check` lints and renders the chart,
validates the manifests and tests each pod's environment, without a cluster.

## Settings

Every setting is an environment variable. A setting ending in `_FILE` reads its value from a file instead (a Docker
or Kubernetes secret): `OPEN_SCHEDULER_DATABASE_URL_FILE`, `OPEN_SCHEDULER_SECRET_KEY_FILE`,
`OPEN_SCHEDULER_SECRET_KEY_OLD_FILE`, `OPEN_SCHEDULER_SETUP_CODE_FILE`, `OPEN_SCHEDULER_S3_SECRET_ACCESS_KEY_FILE`. A misspelt name is an error, with the name it
probably meant.

| Setting | Default | What it does |
|---|---|---|
| `OPEN_SCHEDULER_DATA_DIR` | `data` | the folder for the SQLite database and the secret key, made absolute from where the command runs |
| `OPEN_SCHEDULER_DATABASE_URL` | SQLite in the data folder | a SQLAlchemy URL; PostgreSQL (`postgresql+psycopg://user:password@host/db`) for production and for several processes. `OPEN_SCHEDULER_DATABASE_URL_DEFAULT` is the fallback an image may set |
| `OPEN_SCHEDULER_HOST` | `127.0.0.1` | the address to listen on |
| `OPEN_SCHEDULER_PORT` | `8080` | the port to listen on |
| `OPEN_SCHEDULER_PUBLIC_URL` | `http://localhost:<PORT>` | the address people open, without a path; required unless the app listens on localhost. Links in emails and printed links use it, and writes without a session must come from its origin. With `https` the session cookie is `__Host-os_session` and `Secure` |
| `OPEN_SCHEDULER_FORWARDED_ALLOW_IPS` | `127.0.0.1` | the proxies whose `X-Forwarded-For` and `X-Forwarded-Proto` are trusted (see [Throttling](#throttling)) |
| `OPEN_SCHEDULER_MIGRATE` | `true` | `app serve` migrates the database first; `false`: it only checks the database is up to date |
| `OPEN_SCHEDULER_RUN_JOBS` | `true` | the serving process runs the jobs (notices, webhooks); `false` leaves them to `open-scheduler app worker` |
| `OPEN_SCHEDULER_SCHEDULES` | `true` | the jobs process queues the periodic jobs (such as the hourly carry-over of quotas); `false` when you start them yourself with `POST /v1/schedules/{name}/run` |
| `OPEN_SCHEDULER_LOCALE` | `en` | the language of texts the library writes into data, such as a carry-over's note, for organizations that chose none |
| `OPEN_SCHEDULER_CORS_ORIGINS` | none | other origins whose pages may call the API with tokens (never with the session cookie) |
| `OPEN_SCHEDULER_MAX_BODY_BYTES` | `1048576` | the largest request body, but for an uploaded picture |
| `OPEN_SCHEDULER_FILES` | `local` | where pictures are kept: `local` (in `OPEN_SCHEDULER_FILES_DIR`), `s3` or `off` (see [Pictures and QR codes](#pictures-and-qr-codes)) |
| `OPEN_SCHEDULER_FILES_DIR` | `files` in the data folder | the folder for pictures with `local`, made and checked at the start |
| `OPEN_SCHEDULER_MAX_FILE_BYTES` | `5242880` | the largest picture (5 MiB) |
| `OPEN_SCHEDULER_S3_BUCKET` | none | with `s3`: the bucket; optionally `OPEN_SCHEDULER_S3_ENDPOINT_URL` (MinIO, Garage, Ceph, …; AWS without it), `OPEN_SCHEDULER_S3_REGION`, `OPEN_SCHEDULER_S3_PREFIX`, and the keys `OPEN_SCHEDULER_S3_ACCESS_KEY_ID` and `OPEN_SCHEDULER_S3_SECRET_ACCESS_KEY` (or `_FILE`; without them `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`) |
| `OPEN_SCHEDULER_LOG_LEVEL` | `info` | the log's level: `debug`, `info`, `warning`, … |
| `OPEN_SCHEDULER_ACCESS_LOG` | `false` | a log line per request |
| `OPEN_SCHEDULER_PLUGINS` | none | plugins to load besides the installed ones, as `module:attribute`, comma-separated |
| `OPEN_SCHEDULER_DISABLED_PLUGINS` | none | plugins to switch off, by name |
| `OPEN_SCHEDULER_EVENT_RETENTION` | `30d` | how long the event log keeps events; keep it above the webhooks' retries (about three days), since a delivery whose event was pruned fails without an attempt |
| `OPEN_SCHEDULER_NOTICE_RETENTION` | `90d` | how long notices stay in the inbox |
| `OPEN_SCHEDULER_WEBHOOK_TIMEOUT` | `15s` | how long a webhook call may take |
| `OPEN_SCHEDULER_WEBHOOKS_ALLOW_PRIVATE_NETWORKS` | `false` | whether webhooks may call addresses of private networks |
| `OPEN_SCHEDULER_STREAM_MAX_AGE` | `15m` | how long a live stream stays open before the client reconnects |
| `OPEN_SCHEDULER_SECRET_KEY` | kept in the data folder | the key that seals the secrets the app stores; at least 32 bytes (see [The secret key](#the-secret-key)) |
| `OPEN_SCHEDULER_SECRET_KEY_OLD` | none | the previous key, while rotating |
| `OPEN_SCHEDULER_SETUP_CODE` | made at the first start | the first-run setup code; required with several processes (see [First run](#first-run)) |
| `OPEN_SCHEDULER_SESSION_IDLE` | `14d` | a session ends after this long without a request |
| `OPEN_SCHEDULER_SESSION_MAX` | `30d` | and after this long in any case; at least `SESSION_IDLE` |
| `OPEN_SCHEDULER_THROTTLE_ACCOUNT_ADDRESS` | `5/15m` | wrong passwords for one account from one address before it waits |
| `OPEN_SCHEDULER_THROTTLE_ACCOUNT` | `50/1h` | wrong passwords for one account from any address |
| `OPEN_SCHEDULER_THROTTLE_ADDRESS` | `100/15m` | failed sign-ins from one address, for any accounts |
| `OPEN_SCHEDULER_THROTTLE_EMAILS` | `3/1h` | emails to one address (verification, reset) |
| `OPEN_SCHEDULER_THROTTLE_INVITATIONS` | `100/1h` | invitations an organization sends |
| `OPEN_SCHEDULER_THROTTLE_SIGN_UPS` | `20/1h` | accounts made from one address without an invitation |
| `OPEN_SCHEDULER_THROTTLE_OIDC` | `300/10m` | sign-ins through a provider started from one address |
| `OPEN_SCHEDULER_THROTTLE_LOOKUPS` | `30/1h` | colleagues one user looks up by email, to name a stand-in |
| `OPEN_SCHEDULER_THROTTLE_SECOND_FACTOR` | `20/1d` | wrong second-factor codes for one account before it takes none for a period, but from places it passed the second factor from within 30 days |
| `OPEN_SCHEDULER_SMTP_HOST` | none | the SMTP server; with it, `OPEN_SCHEDULER_SMTP_FROM` (the sender, such as `Scheduler <scheduler@example.com>`), and optionally `OPEN_SCHEDULER_SMTP_PORT` (`587`, `465` with `tls`, `25` with `none`), `OPEN_SCHEDULER_SMTP_SECURITY` (`starttls`, `tls` or `none`), `OPEN_SCHEDULER_SMTP_USERNAME` and `OPEN_SCHEDULER_SMTP_PASSWORD` (or `_FILE`). Set here, they win over what an instance admin saves in the app |
| `OPEN_SCHEDULER_OIDC_PROVIDERS` | none | OIDC providers to sign in with, as a JSON array (or `_FILE`), besides those an instance admin saves in the app |

The app refuses `OPEN_SCHEDULER_ROOT_PATH`, `OPEN_SCHEDULER_SERVE_OPENAPI` and `OPEN_SCHEDULER_CORS_HEADERS`, which
only the bare engine uses, and the engine's token settings, such as `OPEN_SCHEDULER_JWT_ISSUER`: the app signs people
in itself.

## First run

While no one has set the installation up, `app serve` makes a setup code, stores only its hash, and logs it:

```
Open Scheduler isn't set up yet: open http://localhost:8080/setup and enter the setup code 7KQ2-M9XA-3RTB-VW4P
```

Open that address: the setup screen asks for the code, your name, email and password, and the name of the first
organization. Or set up through the API; the request needs an `Origin` header with the public URL's origin, as every
write without a session does:

```sh
curl -X POST http://localhost:8080/api/app/v1/setup \
  -H 'Content-Type: application/json' -H 'Origin: http://localhost:8080' \
  -d '{"code": "7KQ2-M9XA-3RTB-VW4P", "name": "Ada Admin", "email": "ada@example.com",
       "password": "a long passphrase", "organization": "Acme"}'
```

That makes the instance admin (email verified) and the first organization, with the admin as its member and the owner
of its tenant, and signs them in. Setup happens once; afterwards the code is gone, and the request answers 409
`setup.done`. Wrong codes are throttled per address. If the request fails halfway (the database went away), the same
request again finishes what was recorded, with the user and organization of the first try.

The code is typed as it's shown, or in lower case, without the hyphens, or with `O` for `0` and `I` or `L` for `1`. A
restart makes a new code, and the old one stops working. To choose the code yourself, give `OPEN_SCHEDULER_SETUP_CODE`:
at least 16 characters of digits and letters but `I`, `L`, `O` and `U` (hyphens and spaces are ignored); it's never
logged. One way to make one:

```sh
python -c "import secrets; print(secrets.token_hex(10).upper())"
```

## Products and sample data

Right after setup, "Set up your organization" asks three things in turn. **Your company**: its country and region
(their public holidays), its time zone and the language of emails to people who chose none; the products start from
them. **Products**: the products the installation offers, each added with "Add" and its few questions, or "Later".
**People**: invite the people who use it, now or later. The steps are worked out from what's stored (the company
step shows while the organization has no time zone), so a reload, or coming back the next day at
`/o/<organization>/start`, resumes where it was. Later, Admin → Products adds, switches off and on, and deletes a
product's data.

"Try it with sample data", under Admin → Products and in the getting-started list, makes a separate organization,
"Sample company", with every product the installation offers and their sample data, so your own stays clean; you're
its owner, and you delete it like any organization. It's the installation's one: whoever comes later is pointed to
its admins. Without products, it isn't offered.

The app installs the `open-scheduler-products` package, whose templates are three ready-made workspaces, vacation and
absence, equipment booking and project staffing, each with sample people, things and bookings
([docs/developers/templates.md](developers/templates.md)). An organization's admin makes one under Advanced →
Workspaces → "New workspace", from a template (with "Add the template’s sample bookings") or empty.

The engine image (service mode) has no templates. To offer them there, install the package in an image of your own; the
engine finds its plugin by the package's entry point ([deploy/engine/README.md](../deploy/engine/README.md)):

```dockerfile
FROM ghcr.io/open-scheduler-hq/open-scheduler-engine:<version>
USER root
RUN pip install open-scheduler-products==<version>
USER 10001:10001
```

The package's version moves with the engine's: install the same one, from PyPI. For a version
that isn't released yet, copy `python/open-scheduler-products` from a checkout into the build and `pip install` that
folder instead.

## The web app

`app serve` serves the web app at every path but `/api/…`, `/healthz` and `/readyz`: the setup screen at `/setup`,
sign-in and sign-up, invitations and the emailed links, the workspaces of each organization (timeline, calendar and
list), approvals, the person's bookings, notifications and the account's settings. It's English and German (the
person's choice, else the browser's languages) and works on a phone. It ships inside the app's wheel; in a checkout,
`just app-web` builds it (`js/app-web`, with Vite) into the package's `web_dist` folder, which git ignores. Rebuild it
after changing `js/`.

An organization's pages are its products' (M10): the header's switcher picks the product, when there's more than one,
and the sidebar lists its pages, those the person's roles show, then People and Locations for those who may open
them, Products, Advanced and Organization admin for its admins, and the organization's other workspaces. The button at
its top collapses it to its icons and expands it again; the browser remembers which, for each person. The name over the
other workspaces opens their list, and so does the last icon of the collapsed sidebar. On a phone the sidebar is a bar
at the bottom with four pages, or three and "More". `/o/<organization>` opens the product used last, else the first;
without products it lists the workspaces. The account's settings and the installation's keep the sidebar of the
organization the person was in. Beside the bell, approvers find "Approvals" with its count; the user menu, behind the
person's initials at the top right, has "My bookings".

Every page has a switch at its top right for light, dark or, as at first, whatever the system is set to; on a phone,
once signed in, it's in the user menu, and so is the list of the person's organizations. The browser remembers the
choice.

Each page names its organization in its address (`/o/<organization>/…`), and its requests say so too, so two tabs can
show two organizations at once. A page reads the session when it opens and the counts in the header (notifications,
approvals) every minute and when its tab comes back to the front; a workspace's views follow its changes live.

To work on the web app, `just app` starts the backend on fresh data in `.app-data/` (port 8080, no email, the setup
code `DEV0-DEV0-DEV0-DEV0`) and Vite's development server on `http://localhost:5173`, which proxies `/api` to the
backend without changing the origin: open it, set up, and the page reloads on every change to `js/app-web`. Restart it
for changes to Python or to the other JS packages.

`just e2e-app` runs the web app's end-to-end tests (`js/e2e/tests-app`): it builds the web app, serves it with
`app serve` on a free port and a fresh SQLite database, with a test identity provider and SMTP server
(`python/open-scheduler-app/tests/e2e_servers.py`), and drives Chromium on a desktop, in German and on a phone, WebKit
as an iPhone, and Firefox. How the web app's look is built and checked is in
[the web app's look](developers/web-app.md).

## Several processes

Behind a load balancer, every process must share:

- the database: PostgreSQL. Migrations run under an advisory lock, so processes starting together migrate once.
- the secret key: `OPEN_SCHEDULER_SECRET_KEY`, or the same data folder.
- the setup code, until setup is done: `OPEN_SCHEDULER_SETUP_CODE`. Without it each process makes its own code, and
  each start replaces the last one.
- the pictures: `OPEN_SCHEDULER_FILES=s3`, or a `local` folder every process mounts (see
  [Pictures and QR codes](#pictures-and-qr-codes)). A folder only one process sees loses the others' uploads.

The jobs can run in the web processes (`RUN_JOBS=true`, the default; they share the work) or in a process of their
own: `OPEN_SCHEDULER_RUN_JOBS=false` for the web processes, and `open-scheduler app worker` with the same settings. A
worker also runs the housekeeping (ended sessions and used codes deleted) and never makes a setup code.

The jobs process also runs the periodic schedules: `quotas.carry_over` every hour, which gives every quota that carries
over its carried days within an hour of a new period, `bookings.overdue` every 5 minutes, which tells the borrower
and the staff when a loan that was checked out is past its end, and `files.cleanup` every hour, which removes pictures
uploaded more than a day ago that no resource shows. To run them from your own cron instead, set
`OPEN_SCHEDULER_SCHEDULES=false` and call `POST /api/v1/schedules/{name}/run` for each organization, with an
organization admin's API token (see [API tokens](#api-tokens)) and its `X-Open-Scheduler-Organization` header; it queues
that organization's job, which the jobs process runs:

```sh
curl -X POST -H "Authorization: Bearer $TOKEN" -H "X-Open-Scheduler-Organization: $ORG" \
  https://scheduler.example/api/v1/schedules/quotas.carry_over/run
```

Call `bookings.overdue` the same way, as often as you want an overdue loan noticed; it tells about each loan once.

## Pictures and QR codes

An admin can give a resource type a picture field and upload a PNG, JPEG or WebP picture for each resource, at most
`OPEN_SCHEDULER_MAX_FILE_BYTES` (5 MiB). The server tells a picture by its bytes: an SVG, or anything else renamed
`.png`, is refused. Pictures show in the timeline's tooltip, the booking form's resource list and the resource's page,
and in Equipment & rooms on the cards of Find & book too.

- **Where they're kept.** By default in `files` in the data folder, so the Docker volume and the backups of the data
  folder already hold them. `OPEN_SCHEDULER_FILES=s3` keeps them in any S3-compatible bucket instead (AWS S3, MinIO,
  Garage, Ceph, …); `off` keeps none, and adding a picture field to a type is refused. A folder that
  can't be made or written stops the start with a message naming `OPEN_SCHEDULER_FILES_DIR`.
- **On AWS S3,** set `OPEN_SCHEDULER_S3_REGION` for a bucket outside `us-east-1`: without it the first upload fails,
  not the start. Use a bucket name without dots, since the bucket's own host name
  (`<bucket>.s3.<region>.amazonaws.com`) doesn't match AWS's certificate when it has some. The keys are read once,
  at the start: static access keys (an `AWS_SESSION_TOKEN` too, but it isn't renewed), with no instance or pod roles
  and no role chaining. A bucket that doesn't exist only shows as pictures that aren't found.
- **Back them up** with the database: a resource names its picture by id, so a database restored without its
  pictures shows none, and pictures restored without the database are removed within a day.
- **Cleanup.** A picture no resource shows (an upload whose form was never saved, or one replaced) is removed by the
  hourly `files.cleanup` job a day after its upload.
- **Behind a reverse proxy,** let the proxy pass bodies of the picture limit: nginx takes at most 1 MiB by default.

```nginx
client_max_body_size 6m;
```

**A resource's page** is `/o/<organization>/r/<resource>`: its picture and fields, who has it if it's lent out (or
since when it's overdue), the next two weeks in each workspace that has it, and "Book", which opens that workspace's form
over the page (for a person, Leave's or Resource planning's own). **"Print QR codes"**, in a
workspace's admin, prints a code per resource of its tree, or of a group of it, on A4 or Letter. Each code holds the
resource page's address from `OPEN_SCHEDULER_PUBLIC_URL`, so a sticker keeps working when the resource moves to
another workspace; scanning it signed out asks to sign in first, then opens the page. Set the public URL before
printing: with `localhost` the codes open on no phone, and the page warns.

## Projects

The Project staffing template is for staffing: people in a tree by team, booked onto projects in hours a day or a share
of their time, with a utilization strip that turns red above 100 %. In a workspace's admin, under "Booking types":

- **A type per project.** Each project is a booking type with its own color. "Category" groups projects, for example
  by client: the filter panel lists the types under their categories, and the field offers the categories already used.
- **"May be tentative"** lets the project's bookings be marked tentative: pencilled in, drawn hatched, and shown as
  their own share of the utilization strip. They still count against capacity and budgets. Calendar feeds mark them
  tentative, and "Hide tentative" in the filter hides them.
- **"Archived"** retires a finished project: nobody can book it any more, the form and the filter stop offering it,
  and its bookings stay, still counted and editable. Untick it to bring the project back.
- **"Budget"**, in a type's row, gives the project an hour budget: the hours its bookings may use in all, counted by
  each booking's share of the people's working hours. Its dialog shows what's booked and what's left, and going over
  warns rather than refuses. The budget is a quota of the workspace, and its own page under "Quotas" has the rest.
- **A project lead** makes, budgets and archives projects, which needs administering the workspace: give them the
  **Admin** preset role in that workspace alone. Someone who only books people onto projects needs **Planner**.

## Sessions

People sign in at `POST /api/app/v1/auth/login` and get a session cookie: `os_session`, or `__Host-os_session` over
https; `HttpOnly`, `SameSite=Lax`. A session ends after `OPEN_SCHEDULER_SESSION_IDLE` without a request, after
`OPEN_SCHEDULER_SESSION_MAX` in any case, and when its user signs out, resets their password or changes it (their
other sessions), or is disabled. `GET /api/app/v1/me/sessions` lists a user's sessions, and they can end each one.

- Every write with a session carries the session's CSRF token in `X-CSRF-Token`; the sign-in's answer and `GET
  /api/app/v1/session` give it.
- Every write without a session (sign-in, sign-up, password reset, setup) must come from the public URL's origin: its
  `Origin` header, or else its `Referer`.
- A request to the library's API (`/api/v1/…`) names the organization it acts in with
  `X-Open-Scheduler-Organization: <id>`; writes must, reads default to the session's current organization. Someone
  who isn't a member of it gets 403 `organization.not_member`, an instance admin too.

Sign-up is closed by default: people join through invitations, and an instance admin can open it (below).

Changing an account's email or second factor, making an API token, changing the password of an account with a second
factor, and every instance admin's write need a recent confirmation: `POST /api/app/v1/auth/confirm` with the password
(and, with a second factor, a code), after which they pass for ten minutes; otherwise they answer 403
`reauth.required`.

## Throttling

Guessing is slowed down before a password or a code is even checked. After the limits above, the answer is 429
`throttle.wait` with `Retry-After`. For an account from one address the wait doubles with each further failure, from
one minute up to an hour; for an account from anywhere it's a minute; for an address, 15 minutes. Someone who signed
in successfully from an address in the last 30 days keeps signing in from it while their account is under attack from
elsewhere. Codes (email verification, reset, invitations, setup) are limited per address the same way.

The address is the client's: behind a reverse proxy, set `OPEN_SCHEDULER_FORWARDED_ALLOW_IPS` to the proxy's address
(or addresses), so the app reads `X-Forwarded-For`. Otherwise every request seems to come from the proxy, and the
address limit soon makes everyone wait; the first time that happens the app logs a warning naming the setting.

The proxy must set `X-Forwarded-For` itself, replacing any the client sent. One that passes a client's own header on
lets the client choose its address, and with it the limits its guesses count against. With nginx:

```nginx
proxy_set_header X-Forwarded-For $remote_addr;
proxy_set_header X-Forwarded-Proto $scheme;
```

Without a proxy, leave the setting as it is: it trusts only `127.0.0.1`.

### Booking links behind a proxy

The limits on [booking links](products/equipment.md#booking-links) go by the same address: behind a proxy the app
doesn't know of, all visitors together would soon reach the limit meant for one.

The app limits what visitors ask for, but not how often somebody looks. On the open internet, let the proxy limit the
requests from one client address to the paths below `/api/v1/plugins/products/visitors/`:

- `items`, `times` and `picture` cost the most: each reads calendars or a file.
- `link`, `ask`, `visit`, `visit/confirm`, `visit/cancel` and `visit/forget` are the others.

About 120 requests a minute with 60 at once is plenty: a category's page asks for up to 20 pictures together. With
nginx, for example, beside your `location /` and with the same proxy settings:

```nginx
limit_req_zone $binary_remote_addr zone=visitors:10m rate=120r/m;  # in the http block

location /api/v1/plugins/products/visitors/ {
    limit_req zone=visitors burst=60 nodelay;
    limit_req_status 429;
    proxy_pass http://127.0.0.1:8080;
}
```

The code of a link or of a visitor's page is never in these paths, nor in any other address the browser requests, so
it's in no access log.

## Second factor

Anyone can add an authenticator app (TOTP) to their account. `POST /api/app/v1/me/totp` makes a secret and answers it
as text, an `otpauth://` link and a QR code; `POST /api/app/v1/me/totp/confirm` with a code from the app turns it on,
ends the account's other sessions, and answers ten recovery codes, shown once. Each recovery code works once, in place
of a code from the app; `POST /api/app/v1/me/recovery-codes` replaces them all, and `DELETE /api/app/v1/me/totp`
switches the second factor off.

With a second factor on, `POST /api/app/v1/auth/login` answers `{"status": "second_factor"}` and a short-lived pending
sign-in instead of a session; `POST /api/app/v1/auth/login/second-factor` with `{"code": …}` or
`{"recovery_code": …}` finishes it. Wrong codes count on the same limits as wrong passwords, and on one more: after 20
wrong codes for an account in a day (`OPEN_SCHEDULER_THROTTLE_SECOND_FACTOR`), it takes codes for a day only from
places it passed the second factor from within 30 days, and its owner is told once by email. A password reset ends
that pause: its emailed code proves the mailbox.

An organization's admins can ask for a second factor with `require_2fa` (`PATCH /api/app/v1/organization`): `off`,
`admins` or `everyone`. Someone it asks keeps signing in, but until they set one up the organization's data answers
403 `second_factor.setup_required`, and `GET /api/app/v1/session` says so.

**Who signs in through a provider that checks a second factor itself** (`checks_second_factor`, below) isn't asked for
another:

- An account is exempt, with its sessions, its API tokens and the assistants that use them (MCP), while it has no
  password, at least one sign-in at a provider, and every one of them is at an enabled provider with
  `checks_second_factor`.
- Only a provider that acts for the organization asking counts: one without an `organization_id`, or one bound to
  that organization. A provider bound to another organization exempts nobody here.
- An account with another way in (a password, or a sign-in at any other provider) is exempt only in a session such a
  provider began, or that began by proving a link to it, while that sign-in stays linked and the provider's issuer stays
  the same. Its API tokens need a second factor of its own, and so does a
  session that began with the password.
- Both are checked on every request, so they end at once when an instance admin turns `checks_second_factor` or the
  provider off. The account's exemption also ends when it gets a password (a reset gives one) or a sign-in at another
  provider that doesn't check. Its tokens then answer 403 `second_factor.setup_required` until a second factor is set
  up; they aren't deleted (a password reset itself still revokes them all).

Making an API token needs a recent confirmation, which an account without a password gives at its provider. Where the
provider can't confirm (Google; see "Confirming at a provider" below), it takes a password, and so a second factor too.

Someone who lost their authenticator app and their recovery codes asks an instance admin, who switches the second
factor off (`DELETE /api/app/v1/instance/users/{id}/second-factor`, which emails the account), or someone with shell
access to the server: `open-scheduler admin disable-2fa --email E`. Either ends the account's sessions.

## API tokens

Integrations and assistants use API tokens instead of a session. `POST /api/app/v1/me/tokens` with a `name` makes one
for the organization the request acts in (or `organization_id`), `read_only` or not, ending at `ends_at` or never; the
answer holds the token (`osat_` and 43 characters), which nothing shows again. An organization's `token_max_days`
(`PATCH /api/app/v1/organization`) caps how long its tokens last. Someone has at most 100.

A request sends it as `Authorization: Bearer osat_…`, without a cookie or a CSRF token. A token is its user in its
organization: it reaches the library's API there with the user's permissions (a read-only one only reads), and of the
app's API only `GET /api/app/v1/me` and `GET /api/app/v1/organization/people`; anything else answers 403
`token.session_required`, and another organization 403 `token.other_organization`.

`GET /api/app/v1/me/tokens` lists someone's tokens by name and hint; `DELETE /api/app/v1/me/tokens/{id}` revokes one at
once. A token is also revoked when its user is disabled, leaves the organization or resets their password. Disabling
an account and resetting its password also end the addresses of its calendar feeds, for good: the feeds stay, and
"New address" gives each a new one.

## Administering an organization

An organization's admins (the library's `tenant.admin` permission) manage it through `/api/app/v1/organization`, with
the organization's `X-Open-Scheduler-Organization` header:

- `GET`/`PATCH /api/app/v1/organization`: its name, `require_2fa`, `default_groups` (the groups new members join),
  `invitation_days` and `token_max_days`.
- `/api/app/v1/organization/members`: the members, their groups, second factor and last sign-in; `PATCH …/{id}` sets
  someone's groups, `DELETE …/{id}` removes them (their roles there go and their tokens there stop).
- `/api/app/v1/organization/groups`: groups to give roles to; `PUT …/{id}/members` sets who's in one.
- `/api/app/v1/organization/invitations`: an invitation emails a link that joins the organization with its groups and
  roles. An admin gives only what they hold: a group or role they couldn't give themselves is refused
  (403 `forbidden`), and an invitation whose inviter can no longer give all of it by the time it's accepted is refused
  as a whole (403 `invitation.not_allowed`): an admin invites again. `POST …/{id}/link` answers a new link for the
  admin to pass on themselves (the emailed one stops); accepting a passed-on link doesn't verify the email address,
  though it links the account to the person in People the invitation was sent to.
  `DELETE …/{id}` withdraws one. An organization sends at most `OPEN_SCHEDULER_THROTTLE_INVITATIONS`.

An organization always keeps an admin: a change that would remove the last one (removing them, taking them out of the
group that makes them one) answers 409 `member.last_admin`. If an organization still loses all its admins (their
accounts disabled, say), an instance admin gives it one: `POST /api/app/v1/instance/organizations/{id}/owner` with a
`user_id` or an `email` (an owner invitation). Without an instance admin, `open-scheduler admin create` makes one first.

**Deleting an organization.** `DELETE /api/app/v1/organizations/{id}` with `{"name": "<its name>"}` deletes it with
everything in it: its members' places in it, groups, invitations, tokens, a sign-in provider bound to it, and all its
workspaces, resources, bookings, quotas and pictures. An instance admin may delete any organization, its owner (given
its `owner` role directly) their own; it needs a recent confirmation, and the name typed exactly (422
`organization.name_mismatch`). The installation's only organization can't be deleted (409 `organization.only`).
Accounts stay, as members of their other organizations. There's no undo: back up first. If deleting the scheduling
data stops half way, the hourly housekeeping finishes it, and runs it again for a day after, for writes that were
under way.

**Deleting an account or removing a member** takes their place in the app at once, and then what the scheduling library
keeps of them, such as their roles and calendar feeds; their bookings stay. If that second part fails, the hourly
housekeeping repeats it until it has worked. Whoever is a member again by then keeps what they were given since.
No screen shows what is still open; the log does, after each try: "the library still keeps account … in organization …;
housekeeping tries again", with the two ids. An organization's last admin keeps that role until there is another admin:
then the log says "the library keeps account … in organization …, its last admin, for now". Give the organization
another admin, and the next round removes it.

### The screens

The web app has the same, at `/o/<organization>/admin`: the user menu's "Administration" link, shown to whoever holds
`tenant.admin` in the organization (the library's `GET /api/v1/me` says so) or `workspace.admin` in one of its
workspaces (the workspaces' `actions` say where). Anyone else who opens the address reads that only the admins can.
Its sections come in four groups. **Products** (the organization's admins only): each product the installation
offers, with its description and whether the organization has it. "Add" asks the product's questions and opens it;
"Switch off" hides its pages from everyone, after asking, while its data stays, and "Switch on" brings them back.
"Delete the product’s data" deletes its workspace with everything booked in it once the product's name is typed;
its roles stay, and it can be added again. **People**:

- **Organization**: the settings above. Default groups offer only groups set here: a group a provider syncs is
  shown, but can't be chosen.
- **Members**: searched and paged, with their groups, second factor and last sign-in (when and how). "Groups" changes
  someone's groups (a group a provider syncs stays as the provider set it); "Remove" asks first. Whoever administers
  the organization is marked "Organization admin", with the group they have it from if it isn't their own. "Make an
  organization admin" gives someone the preset role with the permission "Administer the organization" (**Owner**;
  without it, another role that has it) for the whole organization; "Take administration away" takes every such role of
  their own back. Both ask first. The preset role **Admin** administers workspaces, not the organization. Below them are
  the invitations, pending and ended: "Invite someone" sends one with groups and roles (in the whole organization or one
  workspace); without email the link shows at once, to pass on yourself. It's shown once: "New link" makes another, and
  the old one stops.
- **Groups**: each group's members and where they come from ("Set here" or a provider's name). A group's page adds
  members, several at once, and removes them, gives it roles and deletes it; "Edit" changes its name and description.
  A group a provider syncs shows its members and name, but only its description and roles change here.
  Disabled members leave the group with the next change to its members, since only active members can be put in one:
  the page says so before. Only people with an account can be in a group; "Add members" leads to where you invite the
  others.
- **Roles**: "Add missing preset roles" creates the six presets the organization doesn't have yet and brings the
  others up to date. A role opens over the list, with its permissions: core's, then each plugin's, named by the
  plugin's text `<plugin>.permission.<rest>` (else by the permission's own name). There it also says where the role is
  given, and deletes one that isn't given anywhere any more.
- **Assignments**: every role given, to whom and where, filtered by where on the page; "Add an assignment" gives a
  role to a member, a group or everyone. The line under the role says what it allows there.

**Advanced**, the scheduling screens under the products (their addresses are `/o/<organization>/admin/advanced/…`).
Each lists what there is. "New …" and an entry's name open its form in a dialog over the list; only a workspace's name
leads to pages of its own. The dialog has an address of its own (`…/calendars/new`, `…/calendars/<id>`), so it can be
linked to and the browser's Back closes it:

- **Workspaces**: each workspace with its time zone, a product's marked with its product. "New workspace" makes one
  empty, from an installed template or from "A template file" (one exported here, say); the template's parameters
  show with it, and "Check" tries it first, naming what it would leave out. A workspace's page changes its name, time
  zone and description, and "Download template" exports it as a file, with the tree's resources if asked, to make
  another from. Deleting a workspace takes everything in it, its bookings too, so it asks for typing its name first.
  The page of a product's workspace says it holds the product instead: it goes only with the product's data, under
  Admin → Products. Only the workspace's own admins change it. A workspace's page has its own sections, beside them:
  - **Settings**: the name, time zone and description, "Views" (the view its page opens in at first, the range, how
    rows are grouped and what the utilization strip shows), the template download and the deletion above.
  - **Tree**: its entries, resources and groups, as the server keeps them (any entry can hold others: site → lab →
    instrument). Each entry's "Actions" rename a group, "Move up", "Move down", "Move into the entry above", "Move out"
    or "Remove" it (with everything under it; the resources themselves stay). Dragging an entry onto another puts it
    before that one, onto "Into …" last inside one, onto "At the end" last at the top. "Add resources" finds resources
    by name and adds one or several at once, "Add a group" makes a group, each under the entry chosen in "Add under".
    The tree is read again after each change.
  - **Booking types**: a type's name, color, what it blocks, what happens when it conflicts, its granularity ("Whole
    days", half days, a step of minutes or any time), whether it needs approval, its privacy (a private type shows
    others only its label), its custom fields and its rules, from the rule kinds the server's plugins offer. "Budget" in
    its row sets how many hours its bookings may use in all ([Projects](#projects)).
  - **Quotas**: a quota's booking types, unit, whose balance it keeps (the workspace's, each member's, each resource's
    or each of the groups it names), period, allowance and what happens when it's exceeded. A quota has a page of its
    own: what it is set to, with "Edit" for its form, its Balances on a day (today in the workspace's zone at first),
    its grants and allowances, each added and changed in a dialog, and "Compute usage again" from a date on. A booking
    counts in each of a quota's groups its person is in when it is saved; after a group's members change, "Compute
    usage again" counts with today's members.
  - **Blocked periods**: the current and coming ones by start, the past ones folded below. A period is all day (its
    first and last day) or from a start to an end, in the workspace's zone, for every booking type or the chosen
    types, every entry or the chosen entries, and refuses or warns about a booking that falls in it.
  - **Assignments**: the roles given in this workspace, and "Add an assignment" with the workspace fixed. Removing one
    asks first.
  - **Data**: the three CSV exports below, for this workspace only.
  - **Print QR codes**: a code per resource of its tree ([Pictures and QR codes](#pictures-and-qr-codes)).
  - Then a workspace's settings panels that the server's plugins add.

  An admin of a workspace only (`workspace.admin` there, without `tenant.admin`) finds only **Workspaces** in
  Administration, and in it the workspaces they may see; each of the organization's other sections says that only
  its admins can open it. On a workspace's Assignments they give a role to a member or to everyone, since the
  organization's groups and members aren't theirs to read; a group's assignment reads "A group". The exports read
  what their own roles let them read.
- **Resource types**: a type's capacity unit and default, calendar and custom fields: each field's label, key, type
  (the core five, then the plugins' types), whether it's required or private, and a choice field's options, one per
  line (`value = label`). A required "Yes or no" field must be answered, and No is an answer: its form asks with
  two buttons, Yes and No, neither picked at first.
- **Resources**: searched by name, filtered by type and paged. A resource's type, capacity and calendar (else its
  type's), the member it is, if it's a person (linking one needs `workspace.view_private` across the organization),
  and its type's custom fields, with the plugins' editors.
- **Calendars**: a calendar's parent and time zone; its working weeks (its own, each from a date on; the parent's; or
  "Open around the clock"); public holidays by country and region, with their categories, and "Move to a weekday
  when it falls on a weekend"; exceptions, closed or with their hours, each counting as part of a working day. "Working
  hours" in a calendar's row shows a month's working time day by day, with the reason a day is off.

**Integrations**:

- **Webhooks**: a webhook's URL, events (every event, all of a kind's or single ones), workspaces (every one or those
  chosen), private details or not, and whether it's on. Its "Signing secret" is shown once, when it's made, and again
  only when "Rotate the secret" makes a new one; the page keeps it nowhere. A webhook's page says what it sends, and
  "Edit" changes it. "Send a ping" tries the receiver out and says how it went; the recent attempts show below. The
  list says for each webhook how its last delivery went, and which are switched off.
- **AI**: whether the organization uses the instance's key, its own or none, what AI may do there, and its use (see
  [AI](#ai)).
- **Plugins**: each plugin the server runs, what it's for, the name `OPEN_SCHEDULER_DISABLED_PLUGINS` knows it by, its
  version and what it adds (permissions, field types, rule kinds, templates, notification channels, API endpoints, a
  user interface), and their settings panels for the organization. Over them it says which ways notices go out.
- **Data**: CSV exports of a workspace's bookings over some days, the resources (every workspace's or one's) and a
  quota's balances on a day, in the screen's language. Without the `csv` plugin it reads "CSV exports are turned off
  on this server."

A refusal shows where it happened, in its row or its form. Giving or taking away more than you hold yourself is
refused with "You can only give or take away what you hold yourself." and taking away the last admin with
`member.last_admin`; nothing changes then.

## The instance admin

Instance admins (`instance_admin` on `GET /api/app/v1/session`) run the installation. They see every organization's
name and size and every account, but none of an organization's data unless they're its member. Their routes need a
session (never a token), and their writes a recent confirmation (403 `reauth.required`).

- `GET`/`PATCH /api/app/v1/instance`: `instance_name`; `sign_up` (`closed` or `open`: anyone may make an account,
  at most `OPEN_SCHEDULER_THROTTLE_SIGN_UPS` from one address); `organization_creation` (`instance_admins` or
  `everyone`).
- `/api/app/v1/instance/organizations`: lists them (`q`, pages); `POST` makes one with its owner, an account
  (`user_id`) or an address (`email`, an owner invitation whose link is answered too); `PATCH …/{id}` renames one or
  sets its `auto_join_domains`: an account that signs up with an address at exactly one of those domains (no
  subdomains) joins it, with its default groups, once the address is verified. A verification link proves the
  mailbox, not the account (whoever signed up holds the password), so every verification, and every confirmation of
  a new email, must come with that account's session: without it the answer is 403 `verification.sign_in_required`
  and the link keeps working after signing in. Someone whose address another person signed up with takes the account
  with "Forgot your password?" first. A verified member's email links them to their person in People. An unverified
  account can't set up a second factor (409 `email.unverified`), and a password reset of it removes its sign-ins at
  providers and any second factor, which the reset doesn't ask for. Only instance admins set the domains, so no
  organization can claim a mail provider's domain.
- `/api/app/v1/instance/users`: lists the accounts (`q`, pages); `PATCH …/{id}` sets `disabled` (their sessions end
  and their tokens and calendar feed addresses are revoked, for good), `instance_admin` and `email_verified`. The
  last active instance admin can't be demoted, disabled or deleted (409 `instance.last_admin`).
- `POST /api/app/v1/instance/users/{id}/reset-link`: a link that sets the account's password, once, within an hour,
  as `open-scheduler admin reset-password` prints; the second factor is still asked for.
- `DELETE /api/app/v1/instance/users/{id}`: deletes the account, its memberships, sessions, tokens and roles; its
  bookings keep its id. Refused while it's an organization's last admin (409 `member.last_admin`, naming the
  organization).

### The screens

The web app has the same, at `/admin/settings`, `/admin/email`, `/admin/ai`, `/admin/sign-in`, `/admin/organizations`
and `/admin/users`: the user menu's "Instance administration" link, shown to instance admins only (anyone else gets the
not-found page). Each write that the server answers with 403 `reauth.required` asks for your password (and second
factor), then is sent again; cancelling leaves the form as it was.

- **Settings**: the instance's name, sign-up and who creates organizations.
- **Email**: the environment's SMTP settings shown read-only, else the form (the password is never shown: leave it
  empty to keep it, unless you change the host, the port or the username) and "Remove"; "Send a test email" sends one
  to you.
- **AI**: the provider, key, model and limits (see [AI](#ai)); the environment's values read-only; "Test"; the use per
  organization.
- **Sign-in providers**: each with its redirect URI to copy into the provider's settings. The environment's providers
  are read-only, and a saved one the environment replaces says "Replaced by the environment". The form's slug and
  issuer can't change once saved, and the client secret is write-only.
- **Organizations**: searched and paged; "New organization" makes one with its owner (a user, or an email whose
  invitation link is shown once). A row's "Actions" rename it, set its auto-join domains, one per line, and give it
  another owner.
- **Users**: searched and paged. A row's "Actions" disable or enable the account, make it an instance admin or not,
  mark its email verified, make a reset link (shown once), remove its second factor and delete it. Your own row can't
  be disabled, demoted or deleted, and the last instance admin is kept (`instance.last_admin`).

## Email (SMTP)

Without SMTP the app sends no email: invitations and password resets give admins links to pass on
(`POST /api/app/v1/organization/invitations/{id}/link`, `POST /api/app/v1/instance/users/{id}/reset-link`), new
accounts stay unverified until an instance admin verifies them, nobody is offered notices by email, and what visitors
ask for through a [booking link](products/equipment.md#booking-links) always waits for an approver.
`GET /api/app/v1/status` says whether emails go out (`smtp`).

Give the SMTP server in the environment (`OPEN_SCHEDULER_SMTP_HOST` and the others, above) or let an instance admin save
it: `GET`/`PUT`/`DELETE /api/app/v1/instance/smtp` (`host`, `port`, `security`, `username`, `password`, `from`). The
environment's settings win as a whole, and saving answers 409 `smtp.environment` while they're set. The password is
sealed with the secret key and never answered: only whether there is one. A `PUT` without `password` keeps the saved
one only while the host, the port and the username stay the same; with another, it's 422 with `value.required` at
`password`, so the saved password never goes to another server. That includes a `security` whose usual port, taken when
`port` is left out, is another one. A username with `security: none` is refused unless the host is this machine, since
the password would cross the network in clear.

`POST /api/app/v1/instance/smtp/test` sends a test email to the calling admin, and only to them, at once: 200 once the
server took it, 409 `smtp.off` without SMTP, or 502 `smtp.failed` with the server's reply.

Every email is a job, so no request waits on the server. A temporary failure (a 4xx, a timeout, a dropped connection,
a refused login) is retried after 1, 10 and 60 minutes; a permanent one (a 5xx, a refused `STARTTLS`) gives up. A queued
email is sealed with the secret key until it's sent. An address whose local part isn't ASCII (`jürgen@…`) needs a
server that offers `SMTPUTF8`; domains are sent in their ASCII form. The app sends account emails (verification,
reset, invitations, a changed email or password, a removed or paused second factor, a provider linked) in the account's
language, and notices to those who chose email for them. For someone who chose no language, an email their own request
sends (a sign-up's verification, a reset, a changed email or password) is in the language their browser asks for, as the
web app is; any other is in the organization's language (for an account's own emails, the one all their organizations
set), else English. Notices show times in the person's time zone, or the workspace's when they set none.

## AI

AI is optional and off until an admin adds a key; [the AI guide](ai.md) says what is sent, kept and counted. The app
installs the AI plugin. Turn it on for the whole instance on **Instance → AI** (`/admin/ai`;
`GET`/`PUT`/`DELETE /api/app/v1/instance/ai`, `POST /api/app/v1/instance/ai/test`, `GET …/usage`, `GET …/models`), or
in the environment, whose values win field by field and show read-only there:

| Setting | What it does |
|---|---|
| `OPEN_SCHEDULER_AI_PROVIDER` | `anthropic`, `openai` or `openai_compatible` |
| `OPEN_SCHEDULER_AI_API_KEY` | the key (or `OPEN_SCHEDULER_AI_API_KEY_FILE`) |
| `OPEN_SCHEDULER_AI_MODEL` | the model's id |
| `OPEN_SCHEDULER_AI_BASE_URL` | for `openai_compatible`: the endpoint, such as an Ollama's `http://ollama:11434/v1` |
| `OPEN_SCHEDULER_AI_PRIVATE_NETWORKS` | `true` lets compatible endpoints be on private networks (default `false`) |
| `OPEN_SCHEDULER_AI_ALLOWED_BASE_URLS` | compatible endpoints organizations may choose for their own keys, comma-separated |
| `OPEN_SCHEDULER_AI_FEATURES` | `setup,booking,mcp` by default; leave any out |
| `OPEN_SCHEDULER_AI_SHARE` | `all` or `none`: whether organizations may use the instance's key; unset, it's shared only while instance admins alone create organizations, and closing creation again saves `none` (docs/ai.md) |
| `OPEN_SCHEDULER_AI_PROPOSAL_URL` | the engine's link for an assistant's proposal (the app makes its own) |
| `OPEN_SCHEDULER_AI_TURN_SECONDS` | how long one setup turn may take (default `180`) |

A misspelt `OPEN_SCHEDULER_AI_*` name stops `app serve` (and `app serve --check`) with a sentence naming it. The keys
an admin saves are sealed with the secret key, so `open-scheduler app rotate-secrets` re-seals them too (see [The
secret key](#the-secret-key)). Requests to the provider go out through `HTTPS_PROXY` (and `NO_PROXY`) when set; the
providers' own variables (`ANTHROPIC_API_KEY`, `OPENAI_BASE_URL`, …) are not read. Each organization's admins choose
on **Organization → AI** whether to use the instance's key, their own, or none.

Members' assistants connect through the MCP server at `/api/v1/plugins/ai/mcp` once an organization's admin turns it
on (**Let members connect their assistants**), with an API token and no AI key; behind a reverse proxy, that path
needs nothing of its own (plain `POST`s, no streaming). An assistant's proposals link to the workspace's page under
`OPEN_SCHEDULER_PUBLIC_URL`. See [Connecting an assistant](ai.md#connecting-an-assistant-mcp).

## Notification preferences

Each member chooses, per organization, how they hear about each kind of notice: `GET`/`PUT
/api/app/v1/me/notifications`, in the organization the request names. The channels are `inbox`, `email.email` while
the installation sends email, and those of installed plugins; a `PUT` changes only the settings it gives (422 for a
kind or a channel there's no such of). On the page each box is saved as soon as it's pressed.

## Signing in with OIDC

People can sign in through any OpenID Connect provider. Give providers in `OPEN_SCHEDULER_OIDC_PROVIDERS` (a JSON
array, read-only in the app) or let an instance admin save them: `GET`/`POST /api/app/v1/instance/oidc-providers`,
`PATCH`/`DELETE …/{id}`. Saving reads the provider's discovery document, so a wrong issuer is noticed at once (422
`oidc.discovery_failed`). An environment provider wins over a saved one with the same `slug`, which is then listed as
`shadowed`. Deleting a provider deletes its sign-ins and makes its groups manual.

Register the app at the provider with this redirect URI, where `<slug>` is the provider's slug here:

```
<OPEN_SCHEDULER_PUBLIC_URL>/api/app/v1/auth/oidc/<slug>/callback
```

| Field | Default | What it does |
|---|---|---|
| `slug` | required | the provider's name in URLs: lowercase letters, digits and `-`; fixed once saved |
| `name` | required | what the sign-in button says |
| `issuer` | required | the provider's issuer URL, exactly as its discovery document gives it; https (http only on this machine); fixed once saved |
| `client_id`, `client_secret` | required, none | the app's registration there; without a secret the app is a public client (PKCE only) |
| `scopes` | `openid email profile` | the scopes asked for |
| `email_verified_claim` | `email_verified` | the claim that says the email is verified |
| `allow_sign_up` | `false` | whether someone without an account or an invitation gets one |
| `link_by_email` | `false` | whether a verified email at the provider signs in to the account with that email |
| `checks_second_factor` | `false` | the provider asks for a second factor itself, so the app doesn't, and `require_2fa` passes (see [Second factor](#second-factor)) |
| `enabled` | `true` | whether the button shows and sign-ins work |
| `organization_id`, `default_groups` | none | the organization new accounts from this provider join, and its groups they join (else that organization's default groups); with one, the provider acts only within that organization (below) |
| `groups_claim`, `sync_groups` | none, `false` | the claim with the person's groups (a path such as `realm_access.roles` works), and whether a sign-in sets their membership of the organization's groups from it |
| `email_domains` | none | the only domains whose addresses the provider is trusted for, such as `["example.com"]` (exactly, no subdomains); an address elsewhere is `oidc.not_allowed`, though an account's identity there, once linked, still signs in |

**Who gets in.** The app trusts only a verified email: a provider without one answers `oidc.email_unverified`. A
sign-in whose email has no account makes one only when the provider has `allow_sign_up`, an invitation for that email
is waiting and can still be accepted (its inviter may still give what it gives), or an organization auto-joins its
domain; otherwise `oidc.not_allowed` (ask for an invitation). An account is never linked to a provider by its email
unless the provider has `link_by_email`, the account's own email is verified, and the account isn't an instance
admin's (they link from their settings). An account with a password or a second factor is linked only after its owner
proves it: the sign-in stops at `/sign-in/link`, where `POST /api/app/v1/auth/oidc/link` takes the password and, with
a second factor, a code. Every link emails the account.

**Whom a provider is trusted for.** Whoever runs a provider can make it say any address is verified. A provider
without an `organization_id` is trusted for **every address on the instance**: it can sign up anyone an invitation is
waiting for (an owner invitation included), auto-join any organization, and with `link_by_email` sign in to any
account without a password or second factor. Add only providers you trust that far, and give the others an
`organization_id` or `email_domains`. A provider with an `organization_id` acts only within that organization: it
takes only that organization's invitations and auto-join, a new account through it joins that organization alone,
and with `link_by_email` it links at once only an account that is a member of that organization and of no other; any
other account proves itself first (as above), and one with neither a password nor a second factor is refused. The
email of a new account it makes counts as verified only at one of its `email_domains` or a domain its organization
auto-joins (both set by an instance admin); anywhere else the account stays unverified until its holder verifies it
from their settings, so it can't set up a second factor, and the address's owner takes it with "Forgot your
password?", its sign-ins at providers removed.
Addresses match exactly, domains under IDNA 2008: `straße.de` and `strasse.de` are two domains.

**Linking from settings.** `GET /api/app/v1/me/identities` lists someone's sign-ins at providers;
`POST /api/app/v1/me/identities/{slug}` (after a recent confirmation) answers the provider's address to link one, and
`DELETE …/{id}` removes one, except an account's last way to sign in (409 `identity.last_way`). An account without a
password confirms itself at a provider: `POST /api/app/v1/auth/confirm/oidc/{slug}` (`/auth/confirm` answers 409
`reauth.needs_provider` naming them), which asks the provider to sign the person in again.

**Confirming at a provider** needs the provider to say when the person signed in there: the ID token's `auth_time`,
within five minutes. The app asks with `prompt=login` and `max_age=0`. Keycloak and Authentik send it; Microsoft Entra
ID does once `auth_time` is added as an optional claim (below). Google supports neither `prompt=login` nor `max_age`,
so an account that signs in only through Google can't confirm there: it sets a password with a reset (or an instance
admin's reset link) and confirms with that. A sign-in through a provider counts as a recent confirmation in the same
way: only when its `auth_time` is that recent, never on a provider's session of hours ago.

**Groups.** With `sync_groups`, `groups_claim` and `organization_id`, each sign-in of a member of that organization
sets their membership of its groups that come from this provider, by name; groups not there yet are made, up to 100
per provider. Their members can't be set in the app (409 `group.synced`), and roles are given to them as to any group.
A group of the same name made in the app is left alone. A missing claim changes nothing (Entra ID leaves `groups` out
for someone in too many groups), and the last admin is never taken out of the group that makes them one.

Sign-ins through providers start at most `OPEN_SCHEDULER_THROTTLE_OIDC` times from one address.

### Keycloak

1. In the realm: **Clients** → **Create client**, type OpenID Connect, a client ID; turn on **Client authentication**
   and **Standard flow**; set **Valid redirect URIs** to the redirect URI above.
2. Copy the secret from the client's **Credentials** tab.
3. For groups: in **Client scopes** → `<client>-dedicated` → **Add mapper** → **By configuration** → **Group
   Membership**, with **Token Claim Name** `groups` and **Full group path** off; then `groups_claim: "groups"`.
4. The issuer is `https://keycloak.example.com/realms/<realm>`. Keycloak sends `email_verified` as each user's
   **Email verified** flag.

### Authentik

1. **Applications** → **Providers** → **Create** → **OAuth2/OpenID Provider**: client type **Confidential**, the
   redirect URI above (strict), and a **Signing Key**. Without a key Authentik signs with the client secret (HS256),
   which the app refuses.
2. Make an **Application** with that provider. The issuer is
   `https://authentik.example.com/application/o/<application-slug>/`, with its trailing slash.
3. Since 2025.10 Authentik's default `email` mapping sends `email_verified: false`, so the app refuses every
   sign-in. Add a scope mapping for `email` that says whether the address is verified (Authentik's guide
   "Verify email address" shows one), and use it in place of the default.
4. Authentik's `profile` scope sends `groups`: `groups_claim: "groups"`.

### Microsoft Entra ID

1. **App registrations** → **New registration**, accounts in this organizational directory only, a **Web**
   redirect URI as above. Under **Certificates & secrets** make a client secret.
2. The issuer is `https://login.microsoftonline.com/<tenant-id>/v2.0`.
3. Entra ID sends no `email_verified`. Under **Token configuration** add the optional ID-token claims `email`,
   `xms_edov` (true when the email's domain is verified by the tenant) and `auth_time`, and set
   `email_verified_claim: "xms_edov"`.
4. For groups, Entra ID sends group ids, not names. Give the app roles instead (**App roles**, assigned to groups in
   **Enterprise applications**) and set `groups_claim: "roles"`: the app's groups are named after the roles.

### Google

1. In the Google Cloud console set up the OAuth consent screen, then **Credentials** → **Create credentials** →
   **OAuth client ID** → **Web application**, with the redirect URI above under **Authorized redirect URIs**.
2. The issuer is `https://accounts.google.com`. Google sends `email_verified`, no groups, and no `auth_time`, so
   people confirm with a password here (above).

## Offboarding

Someone removed at the provider keeps what they have here: their session and API tokens live until they end, or
until they're disabled in the app. When someone leaves, disable them here too (`PATCH
/api/app/v1/instance/users/{id}` with `disabled`, or remove them from the organization), or keep sessions short
(`OPEN_SCHEDULER_SESSION_IDLE`, `OPEN_SCHEDULER_SESSION_MAX`). The provider can't end sessions here yet.

## The secret key

The app seals the secrets it stores (second-factor secrets, the SMTP password and providers' client secrets an
instance admin saves, queued emails, the AI keys of the instance and of organizations, the addresses of booking links)
with a key. Unless you give `OPEN_SCHEDULER_SECRET_KEY`, `app serve` or `app migrate` makes one at the first start and
keeps it in the data folder as `secret-key` (mode 0600). The database records the key's fingerprint, and the app refuses
to start with another key ("the database was set up with another secret key"), so a wrong folder or a lost key is
noticed at once.

- **Back it up** with the database: a restored database needs its key.
- **To rotate:** move the key to `OPEN_SCHEDULER_SECRET_KEY_OLD`, set a new `OPEN_SCHEDULER_SECRET_KEY`, and run
  `open-scheduler app rotate-secrets`, which seals everything with the new key in one transaction. The app runs
  meanwhile (it warns that the database still uses the old key); afterwards the old key can go.

## When you're locked out

These commands act on the database directly, for someone with shell access to the server, with the app's settings in
the environment:

| Command | Does |
|---|---|
| `open-scheduler admin list` | lists the instance admins |
| `open-scheduler admin create --email E --name N` | makes an instance admin and prints a link to set their password; it ends the first-run setup, as `/setup` would |
| `open-scheduler admin reset-password --email E` | prints a link to set a new password |
| `open-scheduler admin disable-2fa --email E` | switches off the account's second factor and its recovery codes, and ends its sessions |

A printed link works once, within an hour, and its code is in the part after `#`, which browsers never send to a
server. Without email (no SMTP set up) the app logs `email not sent (no SMTP)` where it would send one, without the
link: use these commands to give people links.

The other commands: `open-scheduler app serve`, `open-scheduler app migrate`, `open-scheduler app worker` and
`open-scheduler app rotate-secrets`, above.

## Memory

Passwords are hashed with argon2id, which uses 64 MiB for each hash or check, by design: that's what makes guessing
slow. The app runs at most four at once and makes further sign-ins wait their turn, so hashing needs up to 256 MiB on
top of the rest. Give the app at least 512 MiB.

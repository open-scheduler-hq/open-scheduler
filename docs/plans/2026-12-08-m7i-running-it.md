# M7 Part I: Running It (Image, Compose, Helm) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Execution method chosen by the owner:** native (implemented in one session). A sub-agent on the Fable model
> reviews this plan before it is committed. After the last task, another reviews and tests the whole batch
> thoroughly, **before anything is committed**. The findings are fixed, and only then is the batch committed to `main`
> and pushed.

**Goal:** M7's last part (spec §11): the app as one container image (`deploy/app/Dockerfile`) that runs anywhere,
Docker Compose files for SQLite, PostgreSQL and a mail catcher, a Helm chart for Kubernetes, the `just` recipes, CI
jobs and the release's image, and the self-hosting guide's pages for each; so that `docker compose up -d` and the
setup code from the log give a working Open Scheduler (spec §1.4 done-when 16 and 17).

**Architecture:** The engine's image (M6, `deploy/engine/`) is the model: a build from the repository's root with an
allowlist `.dockerignore`, the locked requirements exported by uv and installed with hashes, a slim runtime as uid
10001 with `/data` as the volume, no PostgreSQL driver unless a build argument adds it (psycopg is LGPL-3.0). The app's
image adds a Node stage that builds the web app into the app package's `web_dist`, which the package's build hook then
finds and leaves alone. Compose and Helm set only the app's existing settings; the app itself gains a `postgres` extra
and one start check (decision 2). The compose files' and the chart's properties are checked by pytest over their YAML
and over the rendered manifests, including the app's own settings reader run on each rendered pod's environment, so a
chart the app would refuse fails here without a cluster. `helm` and `kubeconform` run from images pinned by digest
(the owner allowed the pulls on 2026-12-08), so nothing is installed on the machine.

**Tech Stack:** Docker (BuildKit), Docker Compose v2.24 or later, Helm 4 (chart `apiVersion: v2`), kubeconform
v0.8.0, actionlint 1.7.12, bash; `python:3.14-slim` runtime (as the engine's), uv 0.13.12, `node:24-slim` and pnpm
10.28.2 (the `packageManager` field) in the build stage; PostgreSQL 17, Mailpit; pytest with PyYAML (a new dev
dependency, MIT) for the YAML checks.

**Spec:** `docs/specs/2026-12-06-m7-app.md` §11 (the image, compose, Helm, just), §1.3 row I, §1.4 done-when 16–17,
§5 (settings, the secret key §5.7, the setup code), §12 (testing), §13 (docs); `docs/specs/2026-12-05-m6-service-mode.md`
§3.5 (migrations under a lock), §4.3 and §12.9 (the engine's image, no psycopg); CLAUDE.md §4.6 (deployment: minimal
dependencies, nothing cloud-specific, SQLite by default, no Redis), §4.9 (secrets), §4.10 (CI: a Docker image on
GHCR). Revised after its independent review (2026-12-08); review notes: `private/ledgers/2026-12-08-m7i-plan-review.md`.

## Global Constraints

- **Nothing cloud-specific is ever required** (CLAUDE.md §4.6): plain Kubernetes objects, no provider annotations by
  default, any Ingress class, any storage class.
- **No PostgreSQL driver in the published image** (M6 §12.9): psycopg is LGPL-3.0. `EXTRAS=postgres` adds it in a
  local build; the compose override builds that way, and the chart's PostgreSQL mode names an image built so.
- **SQLite is the default**, one process; PostgreSQL for several. No Redis, no RabbitMQ.
- **Secrets never in an image, a URL, a ConfigMap, a pod's `env` value or a log line the app doesn't already write**:
  the secret key, the setup code, the database URL, an SMTP password and OIDC client secrets come from a Secret
  mounted as files (Helm) or from `.env` (compose, git-ignored by the root `.gitignore`).
- **The app changes only as decision 2 says** (an extra, and its start commands checking the database first); every
  other behavior the files rely on exists: settings, `app serve`, `app migrate`, `app worker`, `/healthz`, `/readyz`,
  the logged setup code.
- **Pinned:** base images by tag, as the engine's Dockerfile pins them (Ruling: a digest pin would hold back the
  distribution's security updates in a repository without automated updates); the check tools' images (helm,
  kubeconform, actionlint) by tag and digest; actions by commit SHA, as `ci.yml` does.
- **The repository stays private**; nothing is pushed to a registry from here: the release workflow is edited, never
  run, and no tag is pushed.
- Docs: plain English, short sentences, `.example`/`.test` domains only.

## Review Focus

1. **A fresh `docker compose up -d` works as the guide says, and keeps working:** the app answers on
   `http://localhost:8080`, the setup code is in `docker compose logs app`, setup and sign-in work, and after `down`
   and `up` the data, the setup's state and the key are kept (no "the database was set up with another secret key").
   Behind a proxy on the host, a person's own address reaches the app (`FORWARDED_ALLOW_IPS`), not the bridge's.
2. **The image runs read-only and unprivileged, and every refusal at start is one sentence, never a traceback:** no
   `PUBLIC_URL` on `0.0.0.0`, a misspelt setting, a `/data` the process can't write, a PostgreSQL URL in an image
   without the driver.
3. **The build context and the image hold only what they should:** no psycopg in the published image; nothing from
   `private/`, `.superpowers/`, `.app-data/`, `.env`, `deploy/engine/dev/`, any `node_modules`, or a stale local
   `web_dist`.
4. **The chart can't put two pods on one SQLite file, and keeps its key:** the refusals at render time; one
   environment for web, worker and migration Job (apart from `MIGRATE` and `RUN_JOBS`); secrets only in Secrets,
   mounted as files; the key survives an upgrade, switching the migration Job on, and `helm uninstall`.
5. **What the chart renders is what the app accepts at start, checked without a cluster:** no service-link variables
   in the pods, a setup code and a key the app's rules accept, and the app's settings reader run on each rendered
   pod's environment.

## Decisions

1. **The image** (`deploy/app/Dockerfile`, built from the repository's root; arguments `UV_VERSION=0.13.12`,
   `PYTHON_IMAGE=python:3.14-slim`, `NODE_IMAGE=node:24-slim`, `EXTRAS=` empty).
   - Stage `web`, `FROM --platform=$BUILDPLATFORM ${NODE_IMAGE}` (the arm64 release then runs Node natively, not
     under QEMU; its output is platform-free): `corepack enable`, the allowlisted `js/` files, `pnpm install
     --frozen-lockfile --filter "@open-scheduler/app-web..."` with the store in a cache mount, then `pnpm --filter
     "@open-scheduler/app-web..." build`, which writes `../../python/open-scheduler-app/src/open_scheduler_app/web_dist`
     (Vite's `outDir`), so the stage makes that folder first. If pnpm refuses the lockfile because workspace members
     (`e2e`, `react/react18`, `../examples/react`) are missing from the context, their `package.json` files alone are
     allowlisted (Task 1 rules on which, in the ledger).
   - Stage `build`, as the engine's: uv from its image, `COPY python/ ./`, the web stage's `web_dist` copied into the
     app's package, `uv export --frozen --no-dev --package open-scheduler-app --no-emit-workspace` with `--extra` for
     each of `EXTRAS`, `uv build --wheel` for `open-scheduler` and `open-scheduler-app` (the build hook finds
     `web_dist/index.html` and runs nothing), `pip install --require-hashes` of the requirements and `--no-deps` of the
     two wheels under `/install`, native libraries stripped.
   - Runtime from `python:3.14-slim`. Ruling against §11.1's 3.13: the engine's image is 3.14, and one Python for both
     images keeps one set of wheels (CI's test matrix is 3.11 and 3.15; the engine's smoke runs 3.14). User and group
     10001, `/data` the volume and working folder, `EXPOSE 8080`, `ENTRYPOINT ["open-scheduler"]`, `CMD ["app",
     "serve"]`, environment `OPEN_SCHEDULER_HOST=0.0.0.0`, `OPEN_SCHEDULER_DATA_DIR=/data`, `PYTHONDONTWRITEBYTECODE=1`,
     `PYTHONUNBUFFERED=1`. OCI labels as the engine's ("Open Scheduler", the app's description).
   - `HEALTHCHECK --interval=30s --timeout=5s --start-period=300s --retries=3` with Python's `urllib` on
     `http://127.0.0.1:8080/readyz` (no curl in a slim image; the start period covers a first migration). A worker
     from the same image disables it (compose `healthcheck: disable: true`; Kubernetes ignores it).
   - `PUBLIC_URL` has no default: on `0.0.0.0` the app refuses to start without it, in its own sentence, which is
     what a person running the image bare should read. The image listens on 8080; the guide says not to set
     `OPEN_SCHEDULER_PORT`, `HOST`, `DATA_DIR` or `DATABASE_URL_DEFAULT` in a container.
2. **The app's changes.**
   - A `postgres` extra (`open-scheduler-app[postgres]` = `open-scheduler[postgres]`), since `uv export --package
     open-scheduler-app` takes the app's extras; `uv.lock` updated.
   - `app serve`, `app migrate` and `app worker` call the library's `database_problems(settings.engine.database_url)`
     before anything else (the engine's `serve` does; the app never did): an unwritable data folder and a missing
     driver end today in a SQLAlchemy traceback. Each problem is printed as one line and the command exits 1. RED
     first in `python/open-scheduler-app/tests/test_cli.py`.
   - The library's two sentences that name the engine's image become image-neutral: the driver sentence says
     "install open-scheduler[postgres], or use an image built with PostgreSQL's driver (EXTRAS=…postgres)", and the
     unwritable-folder sentence "the image runs as uid 10001: give that user the volume". Their library tests and the
     engine's smoke follow (Task 1 reads `deploy/engine/smoke.sh` for any check of the old words).
3. **The allowlist** (`deploy/app/Dockerfile.dockerignore`, as the engine's, which starts with `*`): the engine's
   `python/` entries; the app's `pyproject.toml`, `README.md`, `hatch_build.py` and `src/`, then
   `python/open-scheduler-app/src/open_scheduler_app/web_dist` excluded again (a stale local build would merge with
   the new one's hashed files); `js/package.json`, `js/pnpm-lock.yaml`, `js/pnpm-workspace.yaml`, `js/.npmrc`,
   `js/tsconfig*.json`, and the `js/core`, `js/elements`, `js/react` and `js/app-web` folders, then `**/node_modules`,
   `**/dist`, `js/*/test`, `**/coverage`, `**/__pycache__`, `**/*.py[co]`, `**/*.db`, `**/.DS_Store` excluded. The
   context is checked by listing it, not by its size: `deploy/app/check-context.sh` builds a `FROM scratch AS
   context` stage (`COPY . /`) with `--target context --output type=tar,dest=-`, lists the archive, and fails on any
   path under `private/`, `.superpowers/`, `.app-data/`, `deploy/engine/dev/`, `.venv`, a `node_modules`, a
   `web_dist`, or a file named `.env`.
4. **The smoke test** (`deploy/app/smoke.sh IMAGE [POSTGRES_IMAGE]`, bash as the engine's, cleaning up its containers
   and volume on exit):
   - (a) on `0.0.0.0` without `PUBLIC_URL` the container exits non-zero with the app's sentence;
   - (b) started `--read-only --cap-drop ALL --security-opt no-new-privileges --tmpfs /tmp`, a named volume on
     `/data`, `-p 127.0.0.1:<port>:8080` and `PUBLIC_URL=http://localhost:<port>`: `/healthz` and `/readyz` answer
     200; `docker exec … id -u` is 10001; `/` serves the web app's `index.html` with a `Content-Security-Policy`
     header; the log holds "enter the setup code"; `POST /api/app/v1/setup` with that code and
     `Origin: http://localhost:<port>` answers 200 and signs in, and `GET /api/app/v1/session` with that cookie jar
     names the admin; `POST /api/app/v1/auth/login` with a fresh jar answers 200;
   - (c) that container removed and a new one run on the same volume: `/readyz` 200, sign-in works (the key and the
     data kept), and its log holds no setup code;
   - (d) `OPEN_SCHEDULER_SMTP_HSOT` set: exits non-zero, naming it;
   - (e) `/data` owned by root (`--tmpfs /data:uid=0,gid=0,mode=0755`, which behaves the same on Linux CI and Docker
     Desktop): exits non-zero with one sentence naming `/data`, and the log holds no "Traceback";
   - (f) `OPEN_SCHEDULER_DATABASE_URL=postgresql+psycopg://user:pass@db.invalid/x` in the published image: exits
     non-zero with the driver sentence and no "Traceback";
   - (g) `python -c "import psycopg"` fails in the published image (as `deploy/engine/smoke.sh` checks), and with a
     `POSTGRES_IMAGE` given, succeeds there;
   - (h) the unpacked size, measured as the engine's smoke measures it, run without `--cap-drop ALL` so root can read
     `/data`; the bound is the engine's plus 20 MB (the web app is about 4 MB), and the ledger notes the figure.
5. **Compose** (`deploy/compose/`).
   - `compose.yaml`: `name: open-scheduler` (else the project is named after the folder, `compose`); service `app`
     built from `../..` with `deploy/app/Dockerfile` as `open-scheduler-app:local`, `127.0.0.1:${APP_PORT:-8080}:8080`
     (Ruling: `APP_PORT`, without the prefix, as `examples/spring-boot/compose.yaml` does; an `OPEN_SCHEDULER_PORT`
     would also reach the app through `env_file` and move its listening port), the named volume `data` on `/data`,
     `env_file: [{path: .env, required: false}]` (Compose 2.24 or later), `OPEN_SCHEDULER_PUBLIC_URL:
     ${OPEN_SCHEDULER_PUBLIC_URL:-http://localhost:8080}` in `environment`, `restart: unless-stopped`,
     `read_only: true`, `tmpfs: [/tmp]`, `cap_drop: [ALL]`, `security_opt: [no-new-privileges:true]`,
     `stop_grace_period: 75s` (the app drains for 30 s, then its jobs; the engine's README says 75 s).
   - `compose.postgres.yaml` (an override): service `db` from `postgres:17` (`POSTGRES_USER`/`POSTGRES_DB`
     `open_scheduler`, `POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?set POSTGRES_PASSWORD in .env}`, a `pg_isready`
     healthcheck, its own volume, no published port); the app built with `EXTRAS: postgres` as its own tag
     `open-scheduler-app:local-postgres` (so a plain `up` earlier doesn't leave a driverless image in use),
     `OPEN_SCHEDULER_DATABASE_URL: postgresql+psycopg://open_scheduler:${POSTGRES_PASSWORD:?…}@db:5432/open_scheduler`
     in `environment` (never forgotten in `.env`, so the app can't silently run on SQLite beside an idle database),
     `depends_on: {db: {condition: service_healthy}}`.
   - `compose.mail.yaml` (an override): `axllent/mailpit` with its web UI on `127.0.0.1:8025`, and the app's
     `OPEN_SCHEDULER_SMTP_*` settings pointing at it (host `mail`, port 1025, no TLS, a `.test` sender).
   - `.env.example`: comments in the guide's words, in three parts: compose's own names (`APP_PORT`,
     `POSTGRES_PASSWORD`); every setting the guide's Settings table names, commented, with values that work in a
     container; and a comment naming what the image sets and a person mustn't (`HOST`, `PORT`, `DATA_DIR`,
     `DATABASE_URL_DEFAULT`). It says a `SETUP_CODE` given there is not logged.
   - **Behind a proxy** (Ruling): compose sets no `FORWARDED_ALLOW_IPS`. A proxy on the host reaches the container from
     the bridge's gateway, not `127.0.0.1`, so the guide says: with the port on `127.0.0.1` (the default) and the proxy
     on the same host, `OPEN_SCHEDULER_FORWARDED_ALLOW_IPS=*`; otherwise the proxy's address. `.env.example` carries it
     commented with that sentence.
   - Ruling: compose builds from source (the image isn't published while the repository is private); the guide says
     how to use the published image once it is (`image:` instead of `build:`).
   - Ruling: `postgres:17`, `node:24-slim` and `axllent/mailpit` (its author's image) are the product's named parts
     (spec §11.1–11.2), pulled as the build and Task 2's runs need them; the owner's ask-first rule covered the check
     tools, which the owner allowed on 2026-12-08. The final report lists every image pulled.
6. **Helm** (`deploy/helm/open-scheduler`, `apiVersion: v2`, `version: 0.1.0-dev.0` (SemVer, npm's spelling of the
   packages' `0.1.0.dev0`), `appVersion: "0.1.0.dev0"` (the image tag the release pushes), `kubeVersion:
   ">=1.29.0-0"` (so `v1.29.x-gke.N` and `-eks-…` pass); `scripts/check-release-tag.py` reads the chart's two
   versions too, so they can't drift).
   - **Values** (each commented in `values.yaml`, typed in `values.schema.json`, which allows `global`):
     `publicUrl` (required); `image.repository` (`ghcr.io/open-scheduler-hq/open-scheduler`), `image.tag` (default
     `appVersion`), `image.pullPolicy`, `imagePullSecrets`; `replicaCount: 1`; `database.url`,
     `database.existingSecret`, `database.existingSecretKey: databaseUrl`; `existingSecret`; `worker.enabled`,
     `worker.replicaCount`, `worker.resources`; `migrations.job: false`; `persistence.enabled: true`,
     `persistence.size: 1Gi`, `persistence.storageClass`, `persistence.accessModes: [ReadWriteOnce]`,
     `persistence.existingClaim`; `ingress.enabled`, `ingress.className`, `ingress.annotations`, `ingress.hosts`,
     `ingress.tls`; `forwardedAllowIps`; `env` (a map) and `extraEnv` (a list of EnvVar); `startupSeconds: 300`;
     `terminationGracePeriodSeconds: 75`; `resources: {}`; `podSecurityContext` and `securityContext` (defaults below,
     overridable, e.g. for OpenShift's own uids); `nodeSelector`, `tolerations`, `affinity`, `podAnnotations`.
   - **Modes.** SQLite when both `database.url` and `database.existingSecret` are empty; PostgreSQL otherwise.
     `fail` owns every rule across values (the schema owns types), each with its own message: no `publicUrl`; SQLite
     with `replicaCount` other than 1; SQLite with `worker.enabled`; SQLite with `migrations.job` (the Job can't share
     the ReadWriteOnce volume before the pod); `migrations.job` without `existingSecret`, or with `database.url`
     instead of `database.existingSecret` (decision 6's Secret rule).
   - **Secrets.** Without `existingSecret`, the chart's Secret holds `secretKey` (`randAlphaNum 48`) and `setupCode`
     (`randAlphaNum 40 | sha256sum | trunc 20 | upper`: 20 characters of Crockford's base32 the app accepts), each
     kept on upgrade through `lookup`, and `databaseUrl` when `database.url` is set. It is never a hook (a hook Secret
     leaves the release's manifest and is deleted after an upgrade, so the next `lookup` makes a new key the
     database refuses). It carries `helm.sh/resource-policy: keep`. `existingSecret` must hold `secretKey` and
     `setupCode` (a given setup code is harmless after setup, which ignores it); any other key in it becomes a file
     too, for an `…_FILE` setting in `env` (e.g. `OPEN_SCHEDULER_SMTP_PASSWORD_FILE`). Every pod mounts one projected
     volume read-only at `/run/secrets/open-scheduler`: the chart's Secret or `existingSecret` whole, and the database
     URL as the file `database-url` (from `database.existingSecret`'s key, or the chart's Secret). The pods read
     `OPEN_SCHEDULER_SECRET_KEY_FILE`, `OPEN_SCHEDULER_SETUP_CODE_FILE` and, with PostgreSQL,
     `OPEN_SCHEDULER_DATABASE_URL_FILE`: files, not `env` values, so `kubectl describe` shows none of them. `lookup`
     finds nothing under `helm template`, `--dry-run` or a GitOps tool, so the docs and `values.yaml` say those
     installs use `existingSecret`.
   - **Pods.** One helper template gives web, worker and Job the same environment and mounts: the secrets' files,
     `OPEN_SCHEDULER_PUBLIC_URL` from `publicUrl`, `OPEN_SCHEDULER_FORWARDED_ALLOW_IPS` from `forwardedAllowIps` when
     set, `env` and `extraEnv`. They differ only in `OPEN_SCHEDULER_MIGRATE=false` (web and worker, with the Job) and
     `OPEN_SCHEDULER_RUN_JOBS=false` (web, with the worker). Every pod spec: `enableServiceLinks: false` (a Service
     named `open-scheduler` would otherwise put `OPEN_SCHEDULER_PORT=tcp://…` in the environment, which the app
     refuses), `automountServiceAccountToken: false`, `terminationGracePeriodSeconds`, `podSecurityContext`
     (`runAsNonRoot`, uid and gid 10001, `fsGroup` 10001, seccomp `RuntimeDefault`) and the container's
     `securityContext` (`readOnlyRootFilesystem`, `allowPrivilegeEscalation: false`, capabilities drop ALL), an
     `emptyDir` on `/tmp`. `/data` is the PVC with SQLite (`existingClaim` or the chart's, which carries
     `helm.sh/resource-policy: keep`), and an `emptyDir` with PostgreSQL (the key is in the Secret and the database
     outside; file storage comes with M8, which adds its own volume).
   - **Web Deployment:** `strategy: Recreate` with SQLite, `RollingUpdate` with PostgreSQL; probes: startup on
     `/readyz` (period 5 s, `startupSeconds / 5` failures), readiness `/readyz`, liveness `/healthz`. **Worker
     Deployment** (`open-scheduler app worker`): no probes (it serves no HTTP); it restarts until a web pod or the Job
     has migrated (M6 §3.5). **Migration Job** (`migrations.job`): `open-scheduler app migrate`, hook
     `pre-install,pre-upgrade`, weight 0, delete policy `before-hook-creation,hook-succeeded`, `backoffLimit: 1`.
   - **Service** (ClusterIP, port 8080) and the optional **Ingress** (class, annotations, hosts, TLS from values).
   - **PostgreSQL needs an image with the driver**: `NOTES.txt`, the chart's README and the guide say to build with
     `EXTRAS=postgres`, push it to one's registry, and set `image.repository`/`image.tag`; NOTES warns when PostgreSQL
     is used with the default repository.
   - **`NOTES.txt`:** the address; the setup code by `kubectl get secret … -o jsonpath='{.data.setupCode}' | base64
     -d` (a given code is never logged); that `helm uninstall` keeps the Secret and the PVC, and how to delete them; a
     warning when `ingress.enabled` and `forwardedAllowIps` is unset (every person would then share the ingress's
     address and its sign-in limits).
7. **The chart's checks** (`deploy/helm/check.sh`, `just helm-check`): `alpine/helm:4.3.2` and
   `ghcr.io/yannh/kubeconform:v0.8.0`, each by tag and digest, run as the caller's uid with Helm's cache and config
   homes under `/tmp`. For each values file in `deploy/helm/ci/` (`sqlite.yaml`; `postgres.yaml` with two replicas,
   the worker and an image built with the driver; `postgres-job.yaml` with `existingSecret`,
   `database.existingSecret` and the Job; `existing-secret.yaml` with SQLite, `existingSecret`, an Ingress and TLS):
   `helm lint --strict --kube-version 1.29.0 -f`, `helm template --kube-version 1.29.0 -f` into
   `$OS_HELM_RENDERED/<name>.yaml`, and `kubeconform -strict -summary -kubernetes-version 1.29.0` on it (kubeconform
   downloads Kubernetes' schemas from its author's repository as it runs, which the owner allowed with the pull).
   Then the expected failures, `deploy/helm/ci/fail/*.yaml`, each starting with a `# expect: <message>` line: SQLite
   with two replicas, SQLite with the worker, SQLite with the Job, the Job without existing Secrets, no `publicUrl`;
   each must fail with its message. Last, `OS_HELM_RENDERED=… uv run pytest open-scheduler-app/tests/test_helm.py`:
   the test is skipped without the variable and fails when it is set but a rendered file is missing. It asserts
   decision 6 on the manifests, and builds each rendered web, worker and Job container's environment (each `…_FILE`
   pointing at the decoded Secret value, or a stand-in of the documented shape for an existing Secret) and runs the
   app's `read_app_settings` on it: no `SettingsError`.
8. **Compose's checks:** pytest (`python/open-scheduler-app/tests/test_compose.py`) over the YAML: the project name;
   the published ports on `127.0.0.1` only; read-only, capabilities dropped, `no-new-privileges`, `/tmp` a tmpfs, the
   75 s grace, the volume on `/data`; the PostgreSQL override's own image tag, its URL in `environment` with the
   `:?` guard, its password nowhere but `.env`; no secret value in any file; `.env.example`'s three parts as decision
   5 says, with every `OPEN_SCHEDULER_*` in it one the app or the engine reads, every setting the guide's Settings
   table names present but the image's four, and those four absent. `just app-compose-check` runs `docker compose …
   config -q` for the four combinations (base, with PostgreSQL, with Mailpit, with both), `POSTGRES_PASSWORD` set in
   its environment.
9. **Just:** `just app-image extras=""` (as `engine-image`), `just app-smoke` (`check-context.sh`, the build, then
   `smoke.sh`, and with `postgres` built too for check (g)), `just app-compose *ARGS` (`cd deploy/compose && docker
   compose {{ARGS}}`), `just app-compose-check`, `just helm-check`. `just app` and `just app-web` exist (part F) and
   stay.
10. **CI and release** (edited, not run: CI is blocked by GitHub's billing, which the owner knows), checked with
    `rhysd/actionlint:1.7.12` (already on this machine). `ci.yml` gains a job `app-image` (the context check, the
    build with the GitHub Actions cache, `smoke.sh`) and a job `deploy-files` (`just app-compose-check`, `just
    helm-check`, `test_compose.py`). `release.yml` builds the app's image for `linux/amd64` and `linux/arm64`, pushes
    it to `ghcr.io/open-scheduler-hq/open-scheduler` as the version, with provenance, as it does the engine's. Ruling:
    the chart isn't published to a chart repository yet; people install it from the repository's folder until one is
    chosen. Nothing runs from here.
11. **Docs.**
    - `docs/self-hosting.md`: the status banner at its top no longer says part I is to come; new sections "Docker"
      (the image, its settings, the volume, read-only, the four settings a container mustn't set), "Docker Compose"
      (Compose 2.24 or later; `docker compose up -d`; the setup code from `docker compose logs app`, the last one if
      the app restarted before setup; open `localhost`, not `127.0.0.1`, since the public URL's origin is the only
      one accepted; `.env`; the PostgreSQL and Mailpit overrides; behind a proxy with https, with Caddy as the
      example and `FORWARDED_ALLOW_IPS`; backups: the volume copied with the app stopped, or `pg_dump`; upgrades: back
      up, rebuild or pull, `up -d`, and no downgrade ("the database is newer than this engine")), and "Kubernetes
      (Helm)" (install from the folder, `publicUrl`, SQLite or PostgreSQL with an image built with the driver, the
      worker, the migration Job with existing Secrets, the Ingress and `forwardedAllowIps`, `existingSecret` and its
      keys, GitOps installs, reading the setup code from the Secret, upgrades, uninstall keeping the Secret and the
      PVC, backups naming the Secret, SQLite never on network storage, PgBouncer's transaction mode breaking the
      migration lock and LISTEN/NOTIFY, and the Memory section for limits).
    - `deploy/app/README.md`, `deploy/compose/README.md`, `deploy/helm/open-scheduler/README.md`: short, pointing at
      the guide; the chart's README names its values.
    - `README.md`: a new "Quick start" section (three commands and the setup code).
    - `docs/roadmap.md`: part I done, and M7 done. Spec §11.1's Python amended (decision 1). Ruling for spec §1.3's
      row I ("the whole app's end-to-end tests"): parts F–H delivered them (`just e2e-app`, CI's `app-e2e` job), and
      part I adds the smoke test.
    - Docs tests: the guide's new phrases; every `just` recipe the guide names exists; every value the chart's README
      names is in `values.yaml`; every setting `.env.example` names is one the app or the engine reads.
12. **Bookkeeping:** the ledger at `.superpowers/sdd/2026-12-08-m7i-running-it/progress.md` (Task 1 creates it),
    a snapshot after each task (`private/scripts/snapshot-m7i.sh <n>`), the commits built at the end by
    `private/scripts/build-m7i-commits.py` (four task commits and one of fixes, as tony158 with a `Signed-off-by` line
    and no other trailer).

## Tasks

### Task 1: The app's start check, the image and its smoke test

**Files:** Create `deploy/app/Dockerfile`, `deploy/app/Dockerfile.dockerignore`, `deploy/app/check-context.sh`,
`deploy/app/smoke.sh`, `deploy/app/README.md`. Modify `python/open-scheduler-app/pyproject.toml` (`postgres` extra),
`python/uv.lock`, `python/open-scheduler-app/src/open_scheduler_app/cli.py` (decision 2),
`python/open-scheduler/src/open_scheduler/server/database.py` (the two sentences) and their tests,
`python/open-scheduler-app/tests/test_cli.py`, `justfile` (`app-image`, `app-smoke`).

- [ ] **Step 1:** the ledger (decision 12), its first line naming this plan.
- [ ] **Step 2: failing tests.** `test_cli.py`: `app serve`, `app migrate` and `app worker` with a data folder the
  process can't write, and with a `postgresql+psycopg://` URL while psycopg can't be imported (patched), each exit 1
  with one line naming the problem and no traceback; the library's tests expect the image-neutral sentences. Run:
  `cd python && uv run pytest open-scheduler-app/tests/test_cli.py open-scheduler/tests -k "database_problems or
  driver or writable"`. Expected: the new cases FAIL (a traceback, the old words).
- [ ] **Step 3:** decision 2's code and sentences. The same run: PASS. `grep -n "EXTRAS=jwt" deploy/engine/smoke.sh`
  and the engine's docs: any check of the old words follows.
- [ ] **Step 4: failing smoke.** `deploy/app/smoke.sh` and `check-context.sh` written, every check of decisions 3 and
  4. Run `deploy/app/smoke.sh open-scheduler-engine:dev` (the engine's image, built if missing with `just
  engine-image`). Expected: FAIL at an app check ((a)'s sentence or `/` not serving the web app), not at a script
  error.
- [ ] **Step 5:** the extra and `uv lock`, the Dockerfile and the ignore file, the recipes. `just app-smoke`:
  the context check and every smoke check PASS; the ledger notes the context's listing count, the image's size, and
  the rulings (the pnpm workspace members, if any).
- [ ] **Step 6:** `just engine-image && deploy/engine/smoke.sh open-scheduler-engine:dev` and `just e2e-service`
  (the lock and the library's sentences changed under the engine); `just lint`; `cd python && uv run pytest
  open-scheduler-app/tests open-scheduler/tests/server -q`. Snapshot `t1`; ledger.

### Task 2: Docker Compose

**Files:** Create `deploy/compose/compose.yaml`, `compose.postgres.yaml`, `compose.mail.yaml`, `.env.example`,
`README.md`, `python/open-scheduler-app/tests/test_compose.py`. Modify `python/pyproject.toml` (PyYAML in the dev
group), `python/uv.lock`, `justfile` (`app-compose`, `app-compose-check`).

- [ ] **Step 1: failing tests.** `test_compose.py` (decision 8). Run: `cd python && uv run pytest
  open-scheduler-app/tests/test_compose.py`. Expected: FAIL (the files are missing).
- [ ] **Step 2:** the files. The same run: PASS. `just app-compose-check`: four combinations valid.
- [ ] **Step 3: by hand, as the guide will say**, each run's commands and results in the ledger:
  - `cp .env.example .env`, `docker compose up -d --build`, the setup code from `docker compose logs app`, setup and
    sign-in through the API (as the smoke test), `down`, `up -d`, sign-in again, no new setup code;
  - with `OPEN_SCHEDULER_FORWARDED_ALLOW_IPS=*` in `.env`: a sign-in with `X-Forwarded-For: 203.0.113.9`, and
    `GET /api/app/v1/me/sessions` shows that address;
  - with `-f compose.yaml -f compose.postgres.yaml` and a password in `.env`: the log says `database: postgresql
    (migrated)`, setup and sign-in work; without the password, `config` refuses with the `:?` message;
  - with `-f compose.mail.yaml`: a password reset's email appears in Mailpit's API
    (`GET http://127.0.0.1:8025/api/v1/messages`);
  - after each, `down -v`, `.env` removed: the machine left as found.
  Snapshot `t2`; ledger.

### Task 3: The Helm chart

**Files:** Create `deploy/helm/open-scheduler/` (`Chart.yaml`, `values.yaml`, `values.schema.json`, `README.md`,
`.helmignore`, `templates/_helpers.tpl`, `deployment.yaml`, `worker.yaml`, `service.yaml`, `ingress.yaml`,
`secret.yaml`, `pvc.yaml`, `migrate-job.yaml`, `NOTES.txt`), `deploy/helm/ci/*.yaml`, `deploy/helm/ci/fail/*.yaml`,
`deploy/helm/check.sh`, `python/open-scheduler-app/tests/test_helm.py`. Modify `justfile` (`helm-check`),
`scripts/check-release-tag.py` and its test (the chart's versions).

- [ ] **Step 1: failing tests.** `test_helm.py` over a rendered folder: decision 6's properties (one replica and
  `Recreate` with SQLite; replicas, the worker and `RUN_JOBS=false` with PostgreSQL; one environment for the three
  kinds of pod; the Job as a hook and `MIGRATE=false` in the pods with it; `enableServiceLinks: false` and the
  security contexts on every pod; the probes; the projected secrets volume; no secret value in `env`, a ConfigMap or
  an annotation; `resource-policy: keep` on the Secret and the PVC; the Ingress with TLS) and `read_app_settings` on
  each container's environment. `check-release-tag.py`'s test with the chart's versions. Run: `cd python &&
  OS_HELM_RENDERED=$(mktemp -d) uv run pytest open-scheduler-app/tests/test_helm.py` and the script's test. Expected:
  FAIL (no rendered files; the chart not read).
- [ ] **Step 2:** the chart, `check.sh`, the values files. `just helm-check`: lint, template and kubeconform PASS for
  the four values files; the five expected failures fail with their messages; pytest PASS.
- [ ] **Step 3:** no cluster here: the ledger says so, and the review is asked to read the templates with a cluster's
  eyes. Snapshot `t3`; ledger.

### Task 4: CI, release, docs, the whole verification

**Files:** Modify `.github/workflows/ci.yml`, `.github/workflows/release.yml`, `docs/self-hosting.md`, `README.md`,
`docs/roadmap.md`, `docs/specs/2026-12-06-m7-app.md` (§11.1's Python), `python/open-scheduler-app/tests/
test_self_hosting_docs.py`, `python/open-scheduler/tests/test_docs.py` if the guide's library facts change.

- [ ] **Step 1: failing tests.** The docs tests' new phrases and checks (decision 11). Run: `cd python && uv run
  pytest open-scheduler-app/tests/test_self_hosting_docs.py`. Expected: FAIL on the new phrases.
- [ ] **Step 2:** the workflows (`docker run --rm -v "$PWD":/repo -w /repo rhysd/actionlint:1.7.12@sha256:…`: no
  findings), the docs. The docs tests: PASS.
- [ ] **Step 3: the whole verification:** `just lint`, `just test`, `just test-pg`, `just e2e-app`, `just e2e`,
  `just e2e-ui-only`, `just e2e-examples`, `just e2e-service`, `just app-smoke`, `just app-compose-check`, `just
  helm-check`, and the engine's smoke. Snapshot `t4`; ledger.

### After Task 4

Fable reviews the whole batch before any commit (this plan's Review Focus verbatim, the ledger's rulings), with Docker
and the pulled tool images available to it. One fix pass, each fix RED then GREEN. Then the commits (decision 12),
`python3 private/scripts/scan_push.py origin/main..main` read, a fast-forward push, the ledger copied to
`private/ledgers/`, memory updated. M7 is then done; M8 is next.

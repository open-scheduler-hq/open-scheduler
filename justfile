# Open Scheduler task runner. `just --list` shows every recipe.
set shell := ["bash", "-euo", "pipefail", "-c"]

default:
    @just --list

# Install Python and JS dependencies, and the Chromium that the end-to-end tests drive.
setup:
    cd python && uv sync
    cd examples/fastapi && uv sync
    cd examples/django && uv sync
    cd examples/flask && uv sync
    cd js && pnpm install
    cd js/e2e && pnpm exec playwright install chromium webkit

# Lint, format check and type check everything.
lint:
    cd python && uv run ruff check . ../deploy ../scripts && uv run ruff format --check . ../deploy ../scripts && uv run pyright
    cd examples/fastapi && uv run ruff check . && uv run ruff format --check . && uv run pyright
    cd examples/django && uv run ruff check . && uv run ruff format --check . && uv run pyright
    cd examples/flask && uv run ruff check . && uv run ruff format --check . && uv run pyright
    cd js && pnpm lint && pnpm typecheck
    cd python && uv run python ../scripts/third_party_notices.py --check

# Apply formatting and safe lint fixes.
fmt:
    cd python && uv run ruff format . ../deploy ../scripts && uv run ruff check --fix . ../deploy ../scripts
    cd examples/fastapi && uv run ruff format . && uv run ruff check --fix .
    cd examples/django && uv run ruff format . && uv run ruff check --fix .
    cd examples/flask && uv run ruff format . && uv run ruff check --fix .
    cd js && pnpm format

# Run the Python tests on SQLite (library and demo host) and the JS unit tests, the time-zone ones under four
# process zones.
test:
    cd python && uv run pytest
    cd python && uv run pytest open-scheduler-app/tests
    cd python && uv run pytest open-scheduler-products/tests
    cd python && uv run pytest open-scheduler-ai/tests
    cd examples/fastapi && uv run pytest
    cd examples/django && uv run pytest
    cd examples/flask && uv run pytest
    cd js && pnpm test && pnpm -C core test:zones
    if java -version 2>&1 | grep -Eq 'version "(2[1-9]|[3-9][0-9])'; then cd examples/spring-boot && ./gradlew test --console=plain -q; else echo "Skipped examples/spring-boot's tests: they need a JDK 21 or later."; fi

# Run the Python tests on SQLite and on a throwaway PostgreSQL container.
test-pg *ARGS:
    #!/usr/bin/env bash
    set -euo pipefail
    port=$(python3 -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')
    name="os-test-pg-$port"
    docker run -d --rm --name "$name" -e POSTGRES_PASSWORD=os -e POSTGRES_DB=os_test \
        -p "127.0.0.1:$port:5432" "postgres:${OS_TEST_POSTGRES_VERSION:-17}" >/dev/null
    trap 'docker rm -f "$name" >/dev/null' EXIT
    # Over TCP: the image's first-start server, which runs the init and then restarts, answers on its socket only.
    ready() { docker exec "$name" pg_isready -h 127.0.0.1 -U postgres -d os_test >/dev/null 2>&1; }
    for _ in $(seq 240); do ready && break; sleep 0.5; done
    ready || { echo "test-pg: PostgreSQL isn't ready after 2 minutes" >&2; exit 1; }
    cd python
    export OS_TEST_POSTGRES_URL="postgresql+psycopg://postgres:os@127.0.0.1:$port/os_test"
    if [ -z "{{ARGS}}" ]; then
        uv run pytest  # the library's
        uv run pytest open-scheduler-app/tests  # the app's: a second package named tests, so a run of its own
        uv run pytest open-scheduler-products/tests  # the packs' (M8 part G): a third
        uv run pytest open-scheduler-ai/tests  # the AI plugin's (M9): a fourth
    else
        uv run pytest {{ARGS}}
    fi

# Run the Python tests on SQLite with the lowest versions each package allows (`uv sync --resolution lowest-direct`), in
# a throwaway copy of the files as they are, so uv.lock and the working environment stay. On PostgreSQL too when
# OS_TEST_POSTGRES_URL names a throwaway database. The library's and the template packs' API references are left out:
# they're generated with the locked versions.
test-lowest:
    #!/usr/bin/env bash
    set -euo pipefail
    copy=$(mktemp -d)
    trap 'rm -rf "$copy"' EXIT
    git ls-files -z --cached --others --exclude-standard | while IFS= read -r -d '' file; do
        if [ -e "$file" ]; then printf '%s\0' "$file"; fi
    done | tar --null -T - -cf - | tar -xf - -C "$copy"
    cd "$copy/python"
    unset VIRTUAL_ENV UV_LOCKED UV_FROZEN
    uv sync --resolution lowest-direct --python 3.11
    uv run --no-sync pytest --ignore=open-scheduler/tests/test_openapi_drift.py
    uv run --no-sync pytest open-scheduler-app/tests
    uv run --no-sync pytest \
        --deselect=open-scheduler-products/tests/test_openapi.py::test_the_committed_document_is_current \
        open-scheduler-products/tests
    uv run --no-sync pytest open-scheduler-ai/tests

# Run the AI smoke cases against the provider in OPEN_SCHEDULER_AI_* (docs/ai.md), for a person to judge:
# `just ai-smoke setup`, the two setup descriptions; `booking`, the ten texts (`just ai-smoke "setup booking"`: both).
# It spends the key's tokens; never in CI.
ai-smoke CASES="setup":
    cd python && uv run python -m open_scheduler_ai.smoke {{CASES}}

# Regenerate the OpenAPI documents from the code, and the TypeScript types from them (core's and the web app's).
gen-client:
    cd python && uv run open-scheduler openapi > ../openapi.json
    cd python && uv run python -c 'import sys; from open_scheduler_app.api import render_app_openapi; sys.stdout.write(render_app_openapi())' > open-scheduler-app/openapi.json
    cd python && uv run python -c 'import sys; from open_scheduler_ai.openapi import render_openapi; sys.stdout.write(render_openapi())' > open-scheduler-ai/openapi.json
    cd python && uv run python -c 'import sys; from open_scheduler_products.openapi import render_openapi; sys.stdout.write(render_openapi())' > open-scheduler-products/openapi.json
    cd python && uv run python -m open_scheduler_ai.setup --write
    cd js/core && pnpm exec openapi-typescript ../../openapi.json -o src/api/schema.ts --default-non-nullable=false
    cd js/core && pnpm exec openapi-typescript ../../python/open-scheduler-app/openapi.json -o ../app-web/src/api/app-schema.ts --default-non-nullable=false
    cd js/core && pnpm exec openapi-typescript ../../python/open-scheduler-ai/openapi.json -o ../app-web/src/api/ai-schema.ts --default-non-nullable=false
    cd js/core && pnpm exec openapi-typescript ../../python/open-scheduler-products/openapi.json -o ../app-web/src/api/products-schema.ts --default-non-nullable=false
    cd js && pnpm exec biome check --write app-web/src/api/ai-schema.ts app-web/src/api/products-schema.ts

# Rewrite THIRD_PARTY_NOTICES.md from the licenses in js/node_modules (after a JS dependency changes; `just lint` checks
# it's current). The web build and the elements' package ship it.
third-party-notices:
    cd python && uv run python ../scripts/third_party_notices.py

# Set every package's version (Python's, npm's, the chart's, the pins between them, the OpenAPI documents, the locks):
# `just bump-version 0.1.0`. `--dry-run` lists the files it would change.
bump-version version *ARGS:
    cd python && uv run python ../scripts/bump_version.py {{version}} {{ARGS}}

# Build the JS packages.
build:
    cd js && pnpm build

# As the release's build job does: in dist/python the four packages' sdists and wheels (the app's with the web app,
# built first), in dist/npm the npm tarballs (`pnpm pack`, whose prepack adds LICENSE and the notices), in dist/chart
# the Helm chart with LICENSE added and the version set, linted and rendered with each values file in deploy/helm/ci/;
# then scripts/check_dists.py checks them against the packages' version, or the one given (`just dists 0.1.0`). Helm
# from the PATH, else deploy/helm/check.sh's image (Docker).
# Build what a release publishes into dist/ (git-ignored), and check it.
dists version="": app-web
    #!/usr/bin/env bash
    set -euo pipefail
    root=$PWD
    version="{{version}}"
    if [ -z "$version" ]; then
        version=$(cd python && uv run python ../scripts/check-release-tag.py --same-version | sed -n 's/^version=//p')
    fi
    # Python's spelling and npm's (scripts/bump_version.py): the chart's appVersion and its version.
    spelled=$(cd python && uv run python -c 'import sys; sys.path.insert(0, "../scripts"); import bump_version as b
    print(*b.spellings(sys.argv[1]))' "$version")
    read -r version npm_version <<< "$spelled"
    rm -rf dist
    mkdir -p dist/python dist/npm dist/chart
    # The build backend pinned by hash (python/build-constraints.txt).
    (cd python && uv build --build-constraints build-constraints.txt --require-hashes --all-packages --no-sources \
        --no-create-gitignore --out-dir ../dist/python)
    for package in core elements react; do
        (cd "js/$package" && pnpm pack --pack-destination ../../dist/npm)
    done
    helm_image=$(sed -n 's/^helm_image=//p' deploy/helm/check.sh)
    kube_version=$(sed -n 's/^kube_version=//p' deploy/helm/check.sh)
    helm() {
        if [ -n "$(type -P helm)" ]; then command helm "$@"; return; fi
        docker run --rm --network none --user "$(id -u):$(id -g)" -e HELM_CACHE_HOME=/tmp/helm/cache \
            -e HELM_CONFIG_HOME=/tmp/helm/config -e HELM_DATA_HOME=/tmp/helm/data -v "$root:/repo" -w /repo \
            "$helm_image" "$@"
    }
    echo "dists: Helm $(helm version --short)"
    # Helm packs the chart's folder only: the LICENSE goes into a copy (as the npm packages' prepack copies it in).
    trap 'rm -rf "$root/dist/.chart"' EXIT
    mkdir dist/.chart
    cp -R deploy/helm/open-scheduler dist/.chart/
    cp LICENSE dist/.chart/open-scheduler/
    helm package dist/.chart/open-scheduler --version "$npm_version" --app-version "$version" --destination dist/chart
    rm -rf dist/.chart
    chart="dist/chart/open-scheduler-$npm_version.tgz"
    for values in deploy/helm/ci/*.yaml; do
        helm lint --strict --quiet --kube-version "$kube_version" -f "$values" "$chart"
        helm template open-scheduler "$chart" --namespace scheduler --kube-version "$kube_version" -f "$values" \
            > /dev/null
        echo "dists: the chart lints and renders with $values"
    done
    cd python && uv run python ../scripts/check_dists.py ../dist --version "$version"

# The backend runs on 127.0.0.1:8080 on fresh data in .app-data/ (no email), with the setup code DEV0-DEV0-DEV0-DEV0;
# Vite's server proxies /api to it without changing the origin, so cookies and the origin check see one site.
# Work on the web app: open http://localhost:5173 (it reloads on every change; restart for Python changes).
app:
    #!/usr/bin/env bash
    set -euo pipefail
    if curl -fsS -o /dev/null http://127.0.0.1:8080/readyz 2>/dev/null; then
        echo "Something already answers on port 8080: stop it first." >&2
        exit 1
    fi
    (cd js && pnpm --filter "@open-scheduler/app-web^..." build)
    rm -rf .app-data
    mkdir .app-data
    (
        cd python/open-scheduler-app
        export OPEN_SCHEDULER_DATA_DIR="$OLDPWD/.app-data" OPEN_SCHEDULER_PORT=8080 \
            OPEN_SCHEDULER_PUBLIC_URL=http://localhost:5173 OPEN_SCHEDULER_SETUP_CODE=DEV0-DEV0-DEV0-DEV0
        exec uv run open-scheduler app serve
    ) &
    trap "kill $! 2>/dev/null || true" EXIT
    for _ in $(seq 1 120); do
        curl -fsS -o /dev/null http://127.0.0.1:8080/readyz 2>/dev/null && break
        kill -0 $! 2>/dev/null || { echo "The backend stopped." >&2; exit 1; }
        sleep 0.5
    done
    echo
    echo "Open http://localhost:5173 and set it up with the setup code DEV0-DEV0-DEV0-DEV0."
    echo
    cd js/app-web && node_modules/.bin/vite

# Build the web app (js/app-web) into the app package's web_dist, which `open-scheduler app serve` serves.
app-web:
    cd js && pnpm --filter @open-scheduler/app-web... build

# Run the end-to-end tests: <os-timeline> in the demo host, in Chromium (touch and phones in WebKit too), on fresh data.
e2e *ARGS: build
    cd js/e2e && pnpm exec playwright test {{ARGS}}

# Work on <os-timeline>: serve the demo with fresh sample data and rebuild the element's bundle on every change (reload
# the page to see it; restart for Python changes). Not secure, like `just demo`.
dev port="8000": build
    #!/usr/bin/env bash
    set -euo pipefail
    (cd js/elements && exec node_modules/.bin/vite build --mode standalone --watch --logLevel warn) &
    trap "kill $! 2>/dev/null || true" EXIT
    cd examples/fastapi
    uv run demo-seed --fresh --db demo.db --inbox-url http://127.0.0.1:{{port}}/demo/inbox
    uv run demo-host --db demo.db --port {{port}}

# Run the end-to-end test of UI-only mode: examples/plain-html against the engine, in Chromium, each on a free port
# with a key pair of their own (js/e2e/playwright.ui-only.config.ts). `just e2e` leaves it out.
e2e-ui-only *ARGS: build
    cd js/e2e && pnpm exec playwright test -c playwright.ui-only.config.ts {{ARGS}}

# The app is served by `open-scheduler app serve` on a free port and a fresh SQLite data folder, with a test identity
# provider and SMTP server (python/open-scheduler-app/tests/e2e_servers.py; js/e2e/playwright.app.config.ts).
# Run the app's end-to-end tests: the web app, built first, in Chromium on a desktop, in German and on a phone, and in WebKit.
e2e-app *ARGS: app-web
    cd js/e2e && pnpm exec playwright test -c playwright.app.config.ts {{ARGS}}

# Run the end-to-end tests of the Django and Flask examples' pages, in Chromium, each example on a free port and a fresh
# database (js/e2e/playwright.examples.config.ts). `just e2e` leaves them out.
e2e-examples *ARGS: build
    cd js/e2e && pnpm exec playwright test -c playwright.examples.config.ts {{ARGS}}

# End-to-end test of service mode: the Spring Boot example and the engine, built and started with the example's compose
# file (project os-e2e-service, removed afterwards), in Chromium. Needs Docker.
e2e-service *ARGS:
    cd js/e2e && pnpm exec playwright test -c playwright.service.config.ts {{ARGS}}

# Run the plain-HTML example (examples/plain-html) on http://localhost:8081 against `just engine`; start that first.
# Its tokens come from deploy/engine/dev/'s key pair (not secure: a demo).
plain-html port="8081": build
    PORT={{port}} node examples/plain-html/server.mjs

# The Django example (examples/django): Django's and Open Scheduler's tables in examples/django/db.sqlite3; on first use,
# two users (their passwords are printed) and a workspace. Django's admin is at /admin/.
# Run the Django example on http://127.0.0.1:8000, over plain http (DJANGO_DEBUG=1).
django port="8000": build
    cd examples/django && uv run manage.py migrate --verbosity 0
    cd examples/django && uv run open-scheduler db upgrade --url sqlite:///db.sqlite3
    cd examples/django && DJANGO_DEBUG=1 uv run manage.py seed
    cd examples/django && DJANGO_DEBUG=1 uv run serve --port {{port}}

# The Flask example (examples/flask): its users table and Open Scheduler's tables in examples/flask/db.sqlite3; on first
# use, two users (their passwords are printed) and a workspace.
# Run the Flask example on http://127.0.0.1:8000, over plain http (FLASK_DEBUG=1).
flask port="8000": build
    cd examples/flask && uv run flask --app scheduler_app init-db
    cd examples/flask && FLASK_DEBUG=1 uv run flask --app scheduler_app seed
    cd examples/flask && FLASK_DEBUG=1 uv run serve --port {{port}}

# The Spring Boot example (examples/spring-boot) without Docker: the engine (uv) on http://localhost:8083, its data in
# examples/spring-boot/engine.sqlite3, and the app (Gradle) on http://localhost:8082. Alice: alice-demo-password, Bob:
# bob-demo-password (demo values: the app listens on 127.0.0.1). Ctrl+C stops both. Needs a JDK 21 or later.
spring-boot: build
    #!/usr/bin/env bash
    set -euo pipefail
    data="$PWD/examples/spring-boot/engine.sqlite3"
    (
        cd python
        export OPEN_SCHEDULER_DATABASE_URL="sqlite:///$data" OPEN_SCHEDULER_PORT=8083 \
            OPEN_SCHEDULER_PUBLIC_URL=http://localhost:8083 \
            OPEN_SCHEDULER_JWT_JWKS_URL=http://localhost:8082/.well-known/jwks.json OPEN_SCHEDULER_JWT_JWKS_ALLOW_HTTP=true \
            OPEN_SCHEDULER_JWT_ISSUER=http://localhost:8082 OPEN_SCHEDULER_JWT_AUDIENCE=open-scheduler \
            OPEN_SCHEDULER_ROLE_MAP='{"scheduler-admins": "owner", "staff": "member"}' \
            OPEN_SCHEDULER_CORS_ORIGINS=http://localhost:8082 OPEN_SCHEDULER_WEBHOOKS_ALLOW_PRIVATE_NETWORKS=true
        exec uv run --package open-scheduler --extra jwt --extra server open-scheduler serve
    ) &
    engine=$!
    trap 'kill "$engine" 2>/dev/null || true; wait "$engine" 2>/dev/null || true' EXIT
    cd examples/spring-boot && ./gradlew bootRun --console=plain

# The Spring Boot example with Docker: the engine's image and the app's, on http://localhost:8082 (see its README).
spring-boot-compose *ARGS:
    cd examples/spring-boot && docker compose up --build {{ARGS}}

# Run the React example (examples/react) on http://127.0.0.1:5173 against the demo; start `just demo` first. Vite's dev
# server reloads on every change to the example.
react-demo: build
    cd examples/react && pnpm exec vite --host 127.0.0.1 --port 5173 --strictPort

# Run the demo on http://127.0.0.1:8000 with fresh sample data in examples/fastapi/demo.db (not secure); its webhook
# inbox is http://127.0.0.1:8000/demo/inbox.
demo port="8000": build
    cd examples/fastapi && uv run demo-seed --fresh --db demo.db --inbox-url http://127.0.0.1:{{port}}/demo/inbox
    cd examples/fastapi && uv run demo-host --db demo.db --port {{port}}

# Build the engine's image (deploy/engine/Dockerfile) as open-scheduler-engine:dev. Without PostgreSQL's driver unless
# asked: `just engine-image jwt,server,postgres`.
engine-image extras="jwt,server":
    docker build -f deploy/engine/Dockerfile --build-arg EXTRAS={{extras}} \
        --build-arg REVISION="$(git rev-parse HEAD 2>/dev/null || echo unknown)" -t open-scheduler-engine:dev .

# Build the app's image (deploy/app/Dockerfile: the library, the app and its web app) as open-scheduler-app:dev, or
# open-scheduler-app:<extras> with extras (`just app-image postgres` adds PostgreSQL's driver, LGPL-3.0).
app-image extras="":
    docker build -f deploy/app/Dockerfile --build-arg EXTRAS={{extras}} \
        --build-arg REVISION="$(git rev-parse HEAD 2>/dev/null || echo unknown)" \
        -t open-scheduler-app:{{ if extras == "" { "dev" } else { extras } }} .

# Check the app's build context, build its image with and without PostgreSQL's driver, and run its smoke test
# (deploy/app/smoke.sh: start, setup, sign-in, a restart on the same volume, and the refusals at start).
app-smoke:
    deploy/app/check-context.sh
    just app-image
    just app-image postgres
    deploy/app/smoke.sh open-scheduler-app:dev open-scheduler-app:postgres

# Run `docker compose` in deploy/compose (the app with Docker Compose): `just app-compose up -d --build`,
# `just app-compose logs app`, `just app-compose -f compose.yaml -f compose.postgres.yaml up -d --build`.
app-compose *ARGS:
    cd deploy/compose && docker compose {{ARGS}}

# Validate deploy/compose's four combinations of files (the app; with PostgreSQL; with Mailpit; with both), and test
# them (python/open-scheduler-app/tests/test_compose.py).
app-compose-check:
    #!/usr/bin/env bash
    set -euo pipefail
    cd deploy/compose
    export POSTGRES_PASSWORD=compose-check-only
    for files in "" "-f compose.yaml -f compose.postgres.yaml" "-f compose.yaml -f compose.mail.yaml" \
        "-f compose.yaml -f compose.postgres.yaml -f compose.mail.yaml"; do
        # shellcheck disable=SC2086
        docker compose $files config -q
        echo "app-compose-check: ok: docker compose ${files:-(compose.yaml)}"
    done
    cd ../../python && uv run pytest open-scheduler-app/tests/test_compose.py -p no:cacheprovider

# Check the Helm chart without a cluster (deploy/helm/check.sh): lint, render and validate it with each values file in
# deploy/helm/ci/, check that each file in deploy/helm/ci/fail/ fails with its message, and test the rendered pods.
helm-check:
    deploy/helm/check.sh

# Run the engine's image on http://127.0.0.1:8080 with a development key pair (deploy/engine/dev/, made on first use,
# git-ignored; never for production), its data in the Docker volume open-scheduler-engine-dev, scheduler-admins as
# owners and everyone else as members. `just engine-token alice scheduler-admins` prints a token for it.
engine port="8080": engine-image
    #!/usr/bin/env bash
    set -euo pipefail
    public=$(cd python && uv run python ../deploy/engine/dev.py key)
    exec docker run --rm --name open-scheduler-engine-dev -p 127.0.0.1:{{port}}:8080 \
        -e OPEN_SCHEDULER_JWT_ISSUER=open-scheduler-dev \
        -e OPEN_SCHEDULER_JWT_AUDIENCE=open-scheduler \
        -e OPEN_SCHEDULER_JWT_PUBLIC_KEYS="$(cat "$public")" \
        -e 'OPEN_SCHEDULER_ROLE_MAP={"scheduler-admins":"owner","*":"member"}' \
        -e OPEN_SCHEDULER_CORS_ORIGINS=http://localhost:8081 \
        -v open-scheduler-engine-dev:/data \
        open-scheduler-engine:dev

# Print a token, valid for an hour, for the engine `just engine` runs: `just engine-token alice scheduler-admins`.
engine-token user *groups:
    cd python && uv run python ../deploy/engine/dev.py token {{user}} {{groups}}

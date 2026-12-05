# Open Scheduler task runner. `just --list` shows every recipe.
set shell := ["bash", "-euo", "pipefail", "-c"]

default:
    @just --list

# Install Python and JS dependencies, and the Chromium that the end-to-end tests drive.
setup:
    cd python && uv sync
    cd examples/fastapi && uv sync
    cd js && pnpm install
    cd js/e2e && pnpm exec playwright install chromium

# Lint, format check and type check everything.
lint:
    cd python && uv run ruff check . && uv run ruff format --check . && uv run pyright
    cd examples/fastapi && uv run ruff check . && uv run ruff format --check . && uv run pyright
    cd js && pnpm lint && pnpm typecheck

# Apply formatting and safe lint fixes.
fmt:
    cd python && uv run ruff format . && uv run ruff check --fix .
    cd examples/fastapi && uv run ruff format . && uv run ruff check --fix .
    cd js && pnpm format

# Run the Python tests on SQLite (library and demo host) and the JS unit tests, the time-zone ones under four
# process zones.
test:
    cd python && uv run pytest
    cd examples/fastapi && uv run pytest
    cd js && pnpm test && pnpm -C core test:zones

# Run the Python tests on SQLite and on a throwaway PostgreSQL container.
test-pg *ARGS:
    #!/usr/bin/env bash
    set -euo pipefail
    port=$(python3 -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')
    name="os-test-pg-$port"
    docker run -d --rm --name "$name" -e POSTGRES_PASSWORD=os -e POSTGRES_DB=os_test \
        -p "127.0.0.1:$port:5432" "postgres:${OS_TEST_POSTGRES_VERSION:-17}" >/dev/null
    trap 'docker rm -f "$name" >/dev/null' EXIT
    for _ in $(seq 60); do docker exec "$name" pg_isready -U postgres -d os_test >/dev/null 2>&1 && break; sleep 0.5; done
    cd python
    OS_TEST_POSTGRES_URL="postgresql+psycopg://postgres:os@127.0.0.1:$port/os_test" uv run pytest {{ARGS}}

# Regenerate openapi.json from the code and the TypeScript types from openapi.json.
gen-client:
    cd python && uv run open-scheduler openapi > ../openapi.json
    cd js/core && pnpm exec openapi-typescript ../../openapi.json -o src/api/schema.ts --default-non-nullable=false

# Build the JS packages.
build:
    cd js && pnpm build

# Run the end-to-end tests: <os-timeline> in the demo host, in Chromium, on fresh sample data.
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

# Run the React example (examples/react) on http://127.0.0.1:5173 against the demo; start `just demo` first. Vite's dev
# server reloads on every change to the example.
react-demo: build
    cd examples/react && pnpm exec vite --host 127.0.0.1 --port 5173 --strictPort

# Run the demo on http://127.0.0.1:8000 with fresh sample data in examples/fastapi/demo.db (not secure); its webhook
# inbox is http://127.0.0.1:8000/demo/inbox.
demo port="8000": build
    cd examples/fastapi && uv run demo-seed --fresh --db demo.db --inbox-url http://127.0.0.1:{{port}}/demo/inbox
    cd examples/fastapi && uv run demo-host --db demo.db --port {{port}}


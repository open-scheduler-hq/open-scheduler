#!/usr/bin/env bash
# Smoke test of the engine's image (M6 spec §4.3): start it with a key pair made here, and check what a deployment
# relies on. Usage: deploy/engine/smoke.sh IMAGE (e.g. open-scheduler-engine:dev, from `just engine-image`).
# Needs Docker, curl and uv (dev.py runs in the Python workspace's environment). Prints the containers' logs when a
# check fails, and always removes them.
set -Eeuo pipefail

image=${1:?usage: smoke.sh IMAGE}
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
work=$(mktemp -d)
containers=()

cleanup() {
    for container in "${containers[@]+"${containers[@]}"}"; do docker rm -f "$container" >/dev/null 2>&1 || true; done
    rm -rf "$work"
}
trap cleanup EXIT

fail() {
    ((BASH_SUBSHELL == 0)) || exit 1 # in a subshell or a command substitution: the main shell reports it
    echo "smoke: FAIL: $*" >&2
    for container in "${containers[@]+"${containers[@]}"}"; do
        echo "--- the log of $container ---" >&2
        docker logs "$container" >&2 2>&1 || true
    done
    exit 1
}

pass() { echo "smoke: ok: $*"; }

trap 'fail "a command failed at line $LINENO"' ERR

dev() { (cd "$repo/python" && uv run python "$here/dev.py" "$@"); }

free_port() { python3 -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])'; }

# start PORT [docker run options...]: the image with the key pair, the issuer and the audience; prints the container.
start() {
    local port=$1
    shift
    docker run -d --rm -p "127.0.0.1:$port:8080" \
        -e OPEN_SCHEDULER_JWT_ISSUER=open-scheduler-dev \
        -e OPEN_SCHEDULER_JWT_AUDIENCE=open-scheduler \
        -e "OPEN_SCHEDULER_JWT_PUBLIC_KEYS=$(cat "$work/keys/public.pem")" \
        "$@" "$image"
}

ready() {
    local port=$1
    for _ in $(seq 120); do
        if curl -fsS "http://127.0.0.1:$port/readyz" >/dev/null 2>&1; then return 0; fi
        sleep 0.5
    done
    return 1
}

# stop CONTAINER: `docker stop`, waiting up to 75 seconds as compose does; prints how many seconds it took and the exit
# code (the containers are started with --rm, so `docker wait` reads it as they end).
stop() {
    local began=$SECONDS waiter
    docker wait "$1" >"$work/code" &
    waiter=$!
    docker stop -t 75 "$1" >/dev/null
    wait "$waiter" || true
    echo "$((SECONDS - began)) $(cat "$work/code")"
}

status() { curl -s -o /dev/null -w '%{http_code}' "$@"; }

docker image inspect "$image" >/dev/null 2>&1 || fail "there is no image $image: build it with just engine-image"

dev key --dir "$work/keys" >/dev/null
token=$(dev token alice --dir "$work/keys")

# --- one engine on the image's default database ---
port=$(free_port)
container=$(start "$port") || fail "the image didn't start"
containers+=("$container")
ready "$port" || fail "/readyz didn't answer 200 within 60 seconds"
pass "/readyz"

[[ $(status "http://127.0.0.1:$port/healthz") == 200 ]] || fail "/healthz isn't 200"
pass "/healthz"

[[ $(status -H "Authorization: Bearer $token" "http://127.0.0.1:$port/v1/me") == 200 ]] ||
    fail "GET /v1/me with a token isn't 200"
pass "GET /v1/me with a token"

headers=$(curl -s -D - -o /dev/null "http://127.0.0.1:$port/v1/me")
grep -q '^HTTP/1.1 401' <<<"$headers" || fail "GET /v1/me without a token isn't 401"
grep -qi '^www-authenticate: Bearer' <<<"$headers" || fail "the 401 has no WWW-Authenticate"
pass "GET /v1/me without a token: 401 with WWW-Authenticate"

# AI, built in and off until a key is set (M9 part A).
ai=$(curl -fsS -H "Authorization: Bearer $token" "http://127.0.0.1:$port/v1/plugins/ai/status") ||
    fail "GET /v1/plugins/ai/status didn't answer"
[[ $ai == '{"setup":false,"booking":false,"mcp":false}' ]] || fail "AI isn't off: $ai"
docker exec "$container" python -c 'import anthropic, openai, open_scheduler_ai' || fail "the AI package or an SDK is missing"
pass "AI: off, both SDKs installed"

licenses='
import sys
from importlib.metadata import files
for name in sys.argv[1:]:
    found = [file for file in files(name) or [] if file.match("*.dist-info/licenses/LICENSE") and file.locate().is_file()]
    if not found: sys.exit(name)
'
docker exec "$container" python -c "$licenses" open-scheduler open-scheduler-ai ||
    fail "an installed package has no LICENSE"
pass "every package of ours carries its LICENSE"

document=$(curl -fsS "http://127.0.0.1:$port/openapi.json") || fail "/openapi.json didn't answer"
grep -q '"openapi"' <<<"$document" || fail "/openapi.json isn't the document"
pass "/openapi.json"

if docker exec "$container" python -c 'import psycopg' >/dev/null 2>&1; then
    fail "psycopg is in the image (LGPL-3.0: only with --build-arg EXTRAS=jwt,server,postgres)"
fi
pass "no psycopg"

[[ $(docker exec "$container" id -u) == 10001 ]] || fail "the engine doesn't run as uid 10001"
pass "uid 10001"

# Unpacked, as the container sees it: what `docker image inspect` reports differs between image stores.
kib=$(docker exec --user 0 "$container" du -sxk / | cut -f1)
[[ $kib =~ ^[0-9]+$ ]] || fail "du gave no size: $kib"
size=$((kib * 1024))
# 250 MB before M9, raised by the AI plugin's two SDKs (anthropic 41 MB, openai 31 MB) and cryptography (12 MB).
((size < 340000000)) || fail "the image is $((size / 1000000)) MB unpacked, more than 340 MB"
pass "$((size / 1000000)) MB unpacked"

docker exec "$container" test -f /data/open-scheduler.db || fail "the default database isn't /data/open-scheduler.db"
pass "the default database in /data"

# --- stopping: at once also right after the start, when the server has no handler yet (tini hands the signal on) ---
read -r took code <<<"$(stop "$container")"
[[ $code == 0 ]] || fail "a stopped engine exited ${code:-with no code}"
((took < 15)) || fail "a ready engine took $took seconds to stop"
pass "a ready engine stops in $took s and exits 0"
port=$(free_port)
container=$(start "$port") || fail "the image didn't start again"
containers+=("$container")
read -r took code <<<"$(stop "$container")"
((took < 10)) || fail "a stop right after the start took $took seconds: the signal didn't reach the engine"
pass "a stop right after the start takes $took s"

# --- the database URL from a file (a Docker or Kubernetes secret) ---
mkdir -p "$work/secrets"
echo "sqlite:////data/other.db" >"$work/secrets/database-url"
chmod 755 "$work/secrets" && chmod 644 "$work/secrets/database-url"
port=$(free_port)
container=$(start "$port" -v "$work/secrets:/run/secrets:ro" \
    -e OPEN_SCHEDULER_DATABASE_URL_FILE=/run/secrets/database-url) || fail "the image didn't start with _FILE"
containers+=("$container")
ready "$port" || fail "/readyz didn't answer 200 within 60 seconds with OPEN_SCHEDULER_DATABASE_URL_FILE"
docker exec "$container" test -f /data/other.db || fail "OPEN_SCHEDULER_DATABASE_URL_FILE wasn't used"
pass "OPEN_SCHEDULER_DATABASE_URL_FILE"

echo "smoke: all passed"

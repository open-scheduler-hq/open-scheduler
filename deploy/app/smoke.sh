#!/usr/bin/env bash
# Smoke test of the app's image (M7 spec §11.1): start it as a deployment would, set it up
# through its API, start it again on the same volume, and check that every refusal at start is one sentence.
# Usage: deploy/app/smoke.sh IMAGE [POSTGRES_IMAGE] (e.g. open-scheduler-app:dev from `just app-image`, and an image
# built with `just app-image postgres`). Needs Docker and curl. Prints the containers' logs when a check fails, and
# always removes its containers and its volume.
set -Eeuo pipefail

image=${1:?usage: smoke.sh IMAGE [POSTGRES_IMAGE]}
postgres_image=${2:-}
volume="open-scheduler-app-smoke-$$"
containers=()
work=$(mktemp -d)

cleanup() {
    for container in "${containers[@]+"${containers[@]}"}"; do docker rm -f "$container" >/dev/null 2>&1 || true; done
    docker volume rm -f "$volume" >/dev/null 2>&1 || true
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

free_port() { python3 -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])'; }

# The hardened way a deployment runs it: read-only, no capabilities, no privilege gain, /tmp in memory.
hardened=(--read-only --cap-drop ALL --security-opt no-new-privileges --tmpfs /tmp)

# start PORT [docker run options...]: the image on the smoke volume, its public URL on localhost; prints the container.
start() {
    local port=$1
    shift
    docker run -d -p "127.0.0.1:$port:8080" "${hardened[@]}" -v "$volume:/data" \
        -e "OPEN_SCHEDULER_PUBLIC_URL=http://localhost:$port" "$@" "$image"
}

# refused NAME [docker run options...]: the image must exit non-zero; prints what it wrote.
refused() {
    local name=$1 out code=0
    shift
    out=$(docker run --rm "${hardened[@]}" "$@" "$image" 2>&1) || code=$?
    ((code != 0)) || fail "$name: the app started"
    grep -q 'Traceback' <<<"$out" && fail "$name: a traceback instead of a sentence: $out"
    printf '%s' "$out"
}

ready() {
    local port=$1
    for _ in $(seq 240); do
        if curl -fsS "http://127.0.0.1:$port/readyz" >/dev/null 2>&1; then return 0; fi
        sleep 0.5
    done
    return 1
}

# app PORT JAR METHOD PATH [curl options...]: a request as a browser at the public URL sends it; prints the status.
app() {
    local port=$1 jar=$2 method=$3 path=$4
    shift 4
    curl -s -o "$work/body" -w '%{http_code}' --resolve "localhost:$port:127.0.0.1" -b "$jar" -c "$jar" \
        -X "$method" -H "Origin: http://localhost:$port" "$@" "http://localhost:$port$path"
}

# stop CONTAINER: `docker stop`, waiting up to 75 seconds as compose does; prints how many seconds it took.
stop() {
    local began=$SECONDS
    docker stop -t 75 "$1" >/dev/null
    echo $((SECONDS - began))
}

json() { python3 -c 'import json, sys; print(json.dumps(dict(zip(sys.argv[1::2], sys.argv[2::2]))))' "$@"; }

docker image inspect "$image" >/dev/null 2>&1 || fail "there is no image $image: build it with just app-image"

# --- (a) on 0.0.0.0 without a public URL: the app's own sentence ---
out=$(refused "no public URL")
grep -q 'OPEN_SCHEDULER_PUBLIC_URL is required' <<<"$out" || fail "no public URL: not the app's sentence: $out"
pass "no public URL: refused in one sentence"

# --- (b) a first start, read-only and unprivileged, set up through the API ---
docker volume create "$volume" >/dev/null
port=$(free_port)
container=$(start "$port") || fail "the image didn't start"
containers+=("$container")
ready "$port" || fail "/readyz didn't answer 200 within 2 minutes"
pass "/readyz"
[[ $(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/healthz") == 200 ]] || fail "/healthz isn't 200"
pass "/healthz"

[[ $(docker exec "$container" id -u) == 10001 ]] || fail "the app doesn't run as uid 10001"
pass "uid 10001"

licenses='
import sys
from importlib.metadata import files
for name in sys.argv[1:]:
    found = [file for file in files(name) or [] if file.match("*.dist-info/licenses/LICENSE") and file.locate().is_file()]
    if not found: sys.exit(name)
'
docker exec "$container" python -c "$licenses" open-scheduler open-scheduler-templates open-scheduler-ai \
    open-scheduler-app ||
    fail "an installed package has no LICENSE"
pass "every package of ours carries its LICENSE"

headers=$(curl -s -D - -o "$work/index" "http://127.0.0.1:$port/")
grep -q '^HTTP/1.1 200' <<<"$headers" || fail "/ isn't 200"
grep -qi '^content-security-policy:' <<<"$headers" || fail "/ has no Content-Security-Policy"
grep -qi '<script type="module"' "$work/index" || fail "/ isn't the web app's index.html"
pass "/ serves the web app with a content security policy"

code=$(docker logs "$container" 2>&1 | sed -n 's/.*enter the setup code \([0-9A-Z-]*\).*/\1/p' | tail -1)
[[ -n $code ]] || fail "the log holds no setup code"
pass "the setup code is in the log"

password="smoke-$(python3 -c 'import secrets; print(secrets.token_hex(12))')"
email=admin@smoke.example
setup=$(json code "$code" name "Smoke Admin" email "$email" password "$password" organization "Smoke")
[[ $(app "$port" "$work/jar" POST /api/app/v1/setup -H 'Content-Type: application/json' -d "$setup") == 200 ]] ||
    fail "the setup API didn't answer 200: $(cat "$work/body")"
[[ $(app "$port" "$work/jar" GET /api/app/v1/session) == 200 ]] || fail "no session after setup"
grep -q "$email" "$work/body" || fail "the session doesn't name the admin"
pass "setup through the API signs the admin in"

login=$(json email "$email" password "$password")
sign_in() {
    rm -f "$work/fresh"
    [[ $(app "$1" "$work/fresh" POST /api/app/v1/auth/login -H 'Content-Type: application/json' -d "$login") == 200 ]]
}
sign_in "$port" || fail "sign-in didn't answer 200: $(cat "$work/body")"
pass "sign-in"

# --- (b2) the three templates through the library's API, with their samples (M8 part G, done-when 9) ---
field() { python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))[sys.argv[2]])' "$work/body" "$1"; }
[[ $(app "$port" "$work/jar" GET /api/app/v1/session) == 200 ]] || fail "no session to apply the templates with"
csrf=$(field csrf_token)
organization=$(field current_organization)
library() {
    local method=$1 path=$2
    shift 2
    app "$port" "$work/jar" "$method" "/api/v1$path" -H "X-CSRF-Token: $csrf" \
        -H "X-Open-Scheduler-Organization: $organization" "$@"
}
window=$(python3 -c 'import datetime as d; t = d.date.today(); print(f"from={t - d.timedelta(100)}T00:00:00Z&to={t + d.timedelta(290)}T00:00:00Z")')
for template in vacation equipment staffing; do
    [[ $(library POST /templates/apply -H 'Content-Type: application/json' \
        -d "{\"template\": \"templates.$template\", \"locale\": \"en\"}") == 201 ]] ||
        fail "templates.$template didn't apply: $(cat "$work/body")"
    workspace=$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["workspace"]["id"])' "$work/body")
    [[ $(library GET "/bookings?workspace_id=$workspace&$window&limit=5") == 200 ]] ||
        fail "templates.$template: its bookings didn't read: $(cat "$work/body")"
    python3 -c 'import json, sys; sys.exit(0 if json.load(open(sys.argv[1]))["items"] else 1)' "$work/body" ||
        fail "templates.$template: no sample bookings"
done
[[ $(library GET "/resources?external_id=templates.person.anna") == 200 ]] || fail "the people didn't read"
python3 -c 'import json, sys; sys.exit(0 if len(json.load(open(sys.argv[1]))["items"]) == 1 else 1)' "$work/body" ||
    fail "vacation and staffing didn't share their people: $(cat "$work/body")"
pass "the three templates apply, with sample bookings and shared people"

# --- (b3) AI, built in and off until an admin adds a key (M9 part A) ---
[[ $(library GET /plugins/ai/status) == 200 ]] || fail "the AI status didn't answer: $(cat "$work/body")"
python3 -c 'import json, sys; sys.exit(0 if json.load(open(sys.argv[1])) == {"setup": False, "booking": False, "mcp": False} else 1)' \
    "$work/body" || fail "AI isn't off: $(cat "$work/body")"
[[ $(app "$port" "$work/jar" GET /api/app/v1/instance/ai) == 200 ]] || fail "Instance → AI didn't answer: $(cat "$work/body")"
python3 -c 'import json, sys; b = json.load(open(sys.argv[1])); sys.exit(0 if b["key_set"] is False and b["provider"] is None else 1)' \
    "$work/body" || fail "Instance → AI isn't empty: $(cat "$work/body")"
docker exec "$container" python -c 'import anthropic, openai, open_scheduler_ai' || fail "the AI package or an SDK is missing"
pass "AI: off, its screens answer, both SDKs installed"

# --- (c) a new container on the same volume: the data and the key kept, no setup code ---
docker rm -f "$container" >/dev/null
port=$(free_port)
container=$(start "$port") || fail "the image didn't start again"
containers+=("$container")
ready "$port" || fail "/readyz didn't answer 200 on the kept volume"
sign_in "$port" || fail "sign-in failed on the kept volume: $(cat "$work/body")"
if grep -q 'setup code' <<<"$(docker logs "$container" 2>&1)"; then fail "a set-up installation logged a setup code"; fi
pass "a new container on the same volume keeps the data and the key"

for _ in $(seq 60); do
    [[ $(docker inspect -f '{{.State.Health.Status}}' "$container") == healthy ]] && break
    sleep 1
done
[[ $(docker inspect -f '{{.State.Health.Status}}' "$container") == healthy ]] || fail "the HEALTHCHECK isn't healthy"
pass "the HEALTHCHECK"

if docker exec "$container" python -c 'import psycopg' >/dev/null 2>&1; then
    fail "psycopg is in the image (LGPL-3.0: only with --build-arg EXTRAS=postgres)"
fi
pass "no psycopg"

# --- (c2) stopping: a ready app finishes and exits 0; one stopped as it starts ends at once, not after 75 seconds ---
took=$(stop "$container")
code=$(docker inspect -f '{{.State.ExitCode}}' "$container")
[[ $code == 0 ]] || fail "a stopped app exited $code"
((took < 15)) || fail "a ready app took $took seconds to stop"
pass "a ready app stops in $took s and exits 0"
port=$(free_port)
container=$(start "$port") || fail "the image didn't start again"
containers+=("$container")
took=$(stop "$container")
((took < 10)) || fail "a stop right after the start took $took seconds: the signal didn't reach the app"
pass "a stop right after the start takes $took s"

# --- (d) a misspelt setting ---
out=$(refused "a misspelt setting" -e OPEN_SCHEDULER_PUBLIC_URL=http://localhost:8080 -e OPEN_SCHEDULER_SMTP_HSOT=x)
grep -q 'OPEN_SCHEDULER_SMTP_HSOT' <<<"$out" || fail "a misspelt setting: not named: $out"
pass "a misspelt setting: refused, named"

# --- (d2) a misspelt AI setting (M9 part A) ---------------------------------------------------------------------------
out=$(refused "a misspelt AI setting" -e OPEN_SCHEDULER_PUBLIC_URL=http://localhost:8080 -e OPEN_SCHEDULER_AI_FEATRUES=setup)
grep -q 'OPEN_SCHEDULER_AI_FEATRUES' <<<"$out" || fail "a misspelt AI setting: not named: $out"
pass "a misspelt AI setting: refused, named"

# --- (e) a /data the app's user can't write ---
out=$(refused "a root-owned /data" -e OPEN_SCHEDULER_PUBLIC_URL=http://localhost:8080 \
    --tmpfs /data:uid=0,gid=0,mode=0755)
grep -q "/data isn't writable by this process" <<<"$out" || fail "a root-owned /data: not the sentence: $out"
pass "a root-owned /data: refused in one sentence"

# --- (e2) the same /data with the database elsewhere: the key would be made there, after migrating --------------------
out=$(refused "a root-owned /data, the database elsewhere" -e OPEN_SCHEDULER_PUBLIC_URL=http://localhost:8080 \
    -e OPEN_SCHEDULER_DATABASE_URL=sqlite:////tmp/elsewhere.db --tmpfs /data:uid=0,gid=0,mode=0755)
grep -q "/data isn't writable by this process, and the app keeps its secret key there" <<<"$out" ||
    fail "a root-owned /data, the database elsewhere: not the sentence: $out"
pass "a root-owned /data, the database elsewhere: refused before migrating"

# --- (f) PostgreSQL without its driver ---
out=$(refused "PostgreSQL without psycopg" -e OPEN_SCHEDULER_PUBLIC_URL=http://localhost:8080 \
    -e OPEN_SCHEDULER_DATABASE_URL=postgresql+psycopg://user:hunter2@db.invalid/x --tmpfs /data:uid=10001,gid=10001)
grep -q 'PostgreSQL needs psycopg' <<<"$out" || fail "PostgreSQL without psycopg: not the sentence: $out"
grep -q 'hunter2' <<<"$out" && fail "PostgreSQL without psycopg: the password was printed"
pass "PostgreSQL without psycopg: refused in one sentence"

# --- (g) the image built with PostgreSQL's driver has it ---
if [[ -n $postgres_image ]]; then
    docker run --rm --entrypoint python "$postgres_image" -c 'import psycopg' ||
        fail "$postgres_image has no psycopg"
    pass "$postgres_image has psycopg"
fi

# --- (h) the size, unpacked, as the container sees it (as root, without the hardening, so du reads everything) ---
kib=$(docker run --rm --user 0 --entrypoint du "$image" -sxk / | cut -f1)
[[ $kib =~ ^[0-9]+$ ]] || fail "du gave no size: $kib"
size=$((kib * 1024))
# 270 MB before M9, raised by the AI plugin's two SDKs (anthropic 41 MB, openai 31 MB): 332 MB measured in part A.
((size < 350000000)) || fail "the image is $((size / 1000000)) MB unpacked, more than 350 MB"
pass "$((size / 1000000)) MB unpacked"

echo "smoke: all passed"

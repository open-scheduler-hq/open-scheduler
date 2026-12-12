#!/usr/bin/env bash
# The app's build context holds only what the image is built from (part I plan, decision 3): builds the Dockerfile's
# `source` stage, a copy of the context and nothing else, as a tar archive, and lists it. Fails on any private,
# local or generated path; prints how many files the build sees. Run from anywhere; needs Docker with BuildKit.
set -euo pipefail

repo=$(cd "$(dirname "$0")/../.." && pwd)
listing=$(docker build -q -f "$repo/deploy/app/Dockerfile" --target source --output type=tar,dest=- "$repo" | tar -t)

forbidden='(^|/)(private|\.superpowers|\.app-data|\.venv|node_modules|web_dist|dist|coverage|__pycache__)(/|$)|(^|/)\.env$|^deploy/engine/dev(/|$)|\.db$|(^|/)\.DS_Store$'
if found=$(grep -E "$forbidden" <<<"$listing"); then
    echo "check-context: FAIL: the build context holds what it mustn't:" >&2
    head -20 <<<"$found" >&2
    exit 1
fi
# A wheel builds without its LICENSE and says nothing, so each package's is asked for.
for needed in LICENSE THIRD_PARTY_NOTICES.md python/open-scheduler/LICENSE python/open-scheduler-ai/LICENSE \
    python/open-scheduler-app/LICENSE python/open-scheduler-templates/LICENSE python/open-scheduler/README.md \
    python/uv.lock python/open-scheduler-app/hatch_build.py python/open-scheduler-templates/pyproject.toml \
    python/open-scheduler-ai/pyproject.toml python/open-scheduler-ai/src/open_scheduler_ai/__init__.py \
    python/open-scheduler-templates/src/open_scheduler_templates/vacation.json js/pnpm-lock.yaml js/app-web/index.html \
    js/core/src/index.ts; do
    grep -qx "$needed" <<<"$listing" || {
        echo "check-context: FAIL: the build context lacks $needed" >&2
        exit 1
    }
done
echo "check-context: ok: $(grep -cv '/$' <<<"$listing") files, nothing private, local or generated"

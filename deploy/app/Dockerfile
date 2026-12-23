# syntax=docker/dockerfile:1@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183
# The app (M7 spec §11.1): the library, the app and its web app, `open-scheduler app serve` on port 8080.
# Build from the repository's root (`just app-image` does):
#
#   docker build -f deploy/app/Dockerfile -t open-scheduler-app:dev .
#
# Its context is filtered by Dockerfile.dockerignore, an allowlist: only the Python packages and the JS packages the
# web app is built from reach the builder (deploy/app/check-context.sh lists it).
#
# Without PostgreSQL's driver: psycopg is LGPL-3.0, and the project never bundles it. For PostgreSQL, build with
#   --build-arg EXTRAS=postgres

# Every image is pinned by digest, its tag kept for the reader: a tag can be moved to other contents. Dependabot
# (.github/dependabot.yml) proposes new digests; uv's version moves with the workflows' UV_VERSION.

FROM ghcr.io/astral-sh/uv:0.13.12@sha256:9a080616fc96583cc7014041433121eec66b0e00d255a25b4d9ba81397716fbb AS uv

# --- the build context, and nothing else: check-context.sh builds this stage to list it ----------------------------
FROM scratch AS source
COPY . /

# --- the web app, built into the app's package (its output is the same on every platform, so it builds natively) ---
FROM --platform=$BUILDPLATFORM node:24-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS web
SHELL ["/bin/bash", "-e", "-u", "-o", "pipefail", "-c"]
ENV CI=true
WORKDIR /src/js
COPY js/ ./
# The web build copies the licenses into web_dist, so they ship in the wheel and the image.
COPY LICENSE THIRD_PARTY_NOTICES.md /src/
RUN corepack enable
# Vite writes the build to ../../python/open-scheduler-app/src/open_scheduler_app/web_dist (app-web's outDir).
RUN --mount=type=cache,id=open-scheduler-pnpm,target=/root/.local/share/pnpm/store \
    mkdir -p /src/python/open-scheduler-app/src/open_scheduler_app \
 && pnpm install --frozen-lockfile --filter "@open-scheduler/app-web..." \
 && pnpm --filter "@open-scheduler/app-web..." build \
 && test -f /src/python/open-scheduler-app/src/open_scheduler_app/web_dist/index.html \
 && test -f /src/python/open-scheduler-app/src/open_scheduler_app/web_dist/THIRD_PARTY_NOTICES.md

# --- the packages, installed under /install: the locked requirements of the extras asked for, and the four wheels ---
FROM python:3.14-slim@sha256:f184ac0582d6fbb935f7398493e0e2dc0a378afb0ee0ce9fe9cf42529e419f76 AS build
SHELL ["/bin/bash", "-e", "-u", "-o", "pipefail", "-c"]
# hadolint ignore=DL3008
RUN apt-get update \
 && apt-get install -y --no-install-recommends binutils \
 && rm -rf /var/lib/apt/lists/*
COPY --from=uv /uv /usr/local/bin/uv
ARG EXTRAS=
WORKDIR /src/python
COPY python/ ./
# The web app is in the package before the wheel is built, so its build hook finds it and runs nothing.
COPY --from=web /src/python/open-scheduler-app/src/open_scheduler_app/web_dist \
    open-scheduler-app/src/open_scheduler_app/web_dist
RUN set --; \
    for extra in $(echo "$EXTRAS" | tr ',' ' '); do set -- "$@" --extra "$extra"; done; \
    # The workspace's members are the wheels; the export is everything else, locked and hashed.
    uv export --frozen --no-dev --package open-scheduler-app --no-emit-workspace "$@" -o /dist/requirements.txt; \
    # The build backend pinned by hash (python/build-constraints.txt).
    for package in open-scheduler open-scheduler-products open-scheduler-ai open-scheduler-app; do \
        uv build --build-constraints build-constraints.txt --require-hashes --package "$package" --wheel \
            --out-dir /dist; \
    done; \
    pip install --no-cache-dir --no-warn-script-location --prefix=/install --require-hashes -r /dist/requirements.txt; \
    pip install --no-cache-dir --no-warn-script-location --prefix=/install --no-deps /dist/*.whl; \
    # Debug symbols are a third of the native libraries' size (cryptography's, pydantic-core's), and no use here.
    find /install -name '*.so' -exec strip --strip-unneeded {} +

# --- the app -----------------------------------------------------------------------------------------------------
FROM python:3.14-slim@sha256:f184ac0582d6fbb935f7398493e0e2dc0a378afb0ee0ce9fe9cf42529e419f76
ARG VERSION=dev
ARG REVISION=unknown
LABEL org.opencontainers.image.title="Open Scheduler" \
      org.opencontainers.image.description="Open Scheduler: one timeline for people and things, self-hosted" \
      org.opencontainers.image.source="https://github.com/open-scheduler-hq/open-scheduler" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${REVISION}"
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PIP_ROOT_USER_ACTION=ignore
# tini is process 1: it hands the stop signal on and reaps children (-s: also when it isn't, as under
# `docker run --init`). Process 1 itself ignores a SIGTERM it has no handler for, so without tini a stop in the first
# second, before the server has one, waited out the whole grace period.
# hadolint ignore=DL3008
RUN apt-get update \
 && apt-get install -y --no-install-recommends tini \
 && rm -rf /var/lib/apt/lists/*
COPY --from=build /install /usr/local
RUN useradd --system --uid 10001 --user-group --home-dir /data --no-create-home --shell /usr/sbin/nologin open-scheduler \
 && mkdir /data \
 && chown 10001:10001 /data \
 && chmod 0700 /data
# The app listens on every address of the container, keeps its SQLite file and its key in /data, and needs
# OPEN_SCHEDULER_PUBLIC_URL: the address people open (it refuses to start without it, saying so).
ENV OPEN_SCHEDULER_HOST=0.0.0.0 \
    OPEN_SCHEDULER_DATA_DIR=/data
WORKDIR /data
VOLUME ["/data"]
USER 10001:10001
EXPOSE 8080
# No curl in a slim image: Python asks. The start period covers a first migration; a worker started from this image
# turns it off (it serves no HTTP).
HEALTHCHECK --interval=30s --timeout=5s --start-period=300s --start-interval=5s --retries=3 \
    CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/readyz', timeout=4)"]
STOPSIGNAL SIGTERM
ENTRYPOINT ["tini", "-s", "--", "open-scheduler"]
CMD ["app", "serve"]

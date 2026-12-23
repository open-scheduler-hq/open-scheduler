# syntax=docker/dockerfile:1@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183
# The headless engine (M6 spec §3.8): the library's API with its built-in plugins, `open-scheduler serve` on port 8080.
# The AI plugin (`open-scheduler-ai`, M9 spec §2.1) is built in with both providers' SDKs, off until a key is set.
# Build from the repository's root (`just engine-image` does):
#
#   docker build -f deploy/engine/Dockerfile -t open-scheduler-engine:dev .
#
# Its context is filtered by Dockerfile.dockerignore, an allowlist: only python/ reaches the builder.
#
# Without PostgreSQL's driver: psycopg is LGPL-3.0, and the project never bundles it. For PostgreSQL, build with
#   --build-arg EXTRAS=jwt,server,postgres

# Every image is pinned by digest, its tag kept for the reader: a tag can be moved to other contents. Dependabot
# (.github/dependabot.yml) proposes new digests; uv's version moves with the workflows' UV_VERSION.

FROM ghcr.io/astral-sh/uv:0.13.12@sha256:9a080616fc96583cc7014041433121eec66b0e00d255a25b4d9ba81397716fbb AS uv

# --- the engine's packages, installed under /install: the locked requirements of the extras asked for, and the wheels -
FROM python:3.14-slim@sha256:f184ac0582d6fbb935f7398493e0e2dc0a378afb0ee0ce9fe9cf42529e419f76 AS build
SHELL ["/bin/bash", "-e", "-u", "-o", "pipefail", "-c"]
# hadolint ignore=DL3008
RUN apt-get update \
 && apt-get install -y --no-install-recommends binutils \
 && rm -rf /var/lib/apt/lists/*
COPY --from=uv /uv /usr/local/bin/uv
ARG EXTRAS=jwt,server
WORKDIR /src/python
COPY python/ ./
RUN set --; \
    # The AI plugin's: the library's sealed secrets and both providers' SDKs, whatever EXTRAS asks for.
    for extra in $(echo "$EXTRAS" | tr ',' ' ') secrets anthropic openai; do set -- "$@" --extra "$extra"; done; \
    # The workspace root's own dependencies would add psycopg: export the library's and the AI plugin's alone.
    uv export --frozen --no-dev --package open-scheduler --package open-scheduler-ai --no-emit-workspace "$@" \
        -o /dist/requirements.txt; \
    # The build backend pinned by hash (python/build-constraints.txt).
    for package in open-scheduler open-scheduler-ai; do \
        uv build --build-constraints build-constraints.txt --require-hashes --package "$package" --wheel \
            --out-dir /dist; \
    done; \
    pip install --no-cache-dir --no-warn-script-location --prefix=/install --require-hashes -r /dist/requirements.txt; \
    pip install --no-cache-dir --no-warn-script-location --prefix=/install --no-deps /dist/*.whl; \
    # Debug symbols are a third of the native libraries' size (cryptography's, pydantic-core's), and no use here.
    find /install -name '*.so' -exec strip --strip-unneeded {} +

# --- the engine ---------------------------------------------------------------------------------------------------
FROM python:3.14-slim@sha256:f184ac0582d6fbb935f7398493e0e2dc0a378afb0ee0ce9fe9cf42529e419f76
ARG VERSION=dev
ARG REVISION=unknown
LABEL org.opencontainers.image.title="Open Scheduler engine" \
      org.opencontainers.image.description="The headless Open Scheduler engine: the scheduling API for any backend" \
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
# A single engine runs with nothing but a key source, an issuer and an audience; OPEN_SCHEDULER_DATABASE_URL or
# OPEN_SCHEDULER_DATABASE_URL_FILE replaces the default database.
ENV OPEN_SCHEDULER_HOST=0.0.0.0 \
    OPEN_SCHEDULER_DATABASE_URL_DEFAULT=sqlite:////data/open-scheduler.db
WORKDIR /data
VOLUME /data
USER 10001:10001
EXPOSE 8080
# No HEALTHCHECK: a worker from the same image serves nothing; probe /readyz (deploy/engine/README.md).
ENTRYPOINT ["tini", "-s", "--", "open-scheduler"]
CMD ["serve"]

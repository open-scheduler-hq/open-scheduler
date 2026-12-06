# syntax=docker/dockerfile:1
# The Spring Boot example's app (M6 spec §7), with the elements' standalone bundle built from the repository, so a
# fresh clone needs nothing but Docker. Build from the repository's root (compose.yaml does):
#
#   docker build -f examples/spring-boot/Dockerfile -t open-scheduler-spring-boot-example .
#
# Its context is filtered by Dockerfile.dockerignore, an allowlist: the JavaScript workspace's core and elements, and
# this example.

ARG NODE_IMAGE=node:24-slim
ARG JDK_IMAGE=eclipse-temurin:21-jdk-noble
ARG JRE_IMAGE=eclipse-temurin:21-jre-noble

# --- the elements' standalone bundle: os-elements.js, Bryntum included -------------------------------------------
FROM ${NODE_IMAGE} AS elements
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
WORKDIR /src/js
# Only the packages the bundle is built from; pnpm installs those the workspace lists and finds.
COPY js/package.json js/pnpm-lock.yaml js/pnpm-workspace.yaml js/.npmrc js/tsconfig.base.json ./
COPY js/core/ core/
COPY js/elements/ elements/
RUN corepack enable \
 && pnpm install --frozen-lockfile \
 && pnpm --filter @open-scheduler/elements exec vite build --mode standalone

# --- the app's jar ------------------------------------------------------------------------------------------------
FROM ${JDK_IMAGE} AS app
WORKDIR /src/examples/spring-boot
COPY examples/spring-boot/ ./
COPY --from=elements /src/js/elements/dist/standalone/os-elements.js /elements/os-elements.js
RUN --mount=type=cache,target=/root/.gradle \
    ./gradlew bootJar --no-daemon --console=plain -PelementsDir=/elements \
 && cp build/libs/*.jar /app.jar

# --- the app ------------------------------------------------------------------------------------------------------
FROM ${JRE_IMAGE}
LABEL org.opencontainers.image.title="Open Scheduler: Spring Boot example" \
      org.opencontainers.image.source="https://github.com/open-scheduler-hq/open-scheduler" \
      org.opencontainers.image.licenses="MIT"
RUN useradd --system --uid 10001 --no-create-home example
COPY --from=app /app.jar /app/app.jar
USER 10001
# The app listens on 127.0.0.1 unless told otherwise; in its container it must answer the network.
ENV SERVER_ADDRESS=0.0.0.0
EXPOSE 8082
ENTRYPOINT ["java", "-jar", "/app/app.jar"]

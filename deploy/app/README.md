# The app's image

Open Scheduler as one container: the library, the app (sign-in, accounts, organizations, administration) and its web
app, `open-scheduler app serve` on port 8080. [The self-hosting guide](../../docs/self-hosting.md) explains every
setting, Docker Compose, Kubernetes, proxies, backups and upgrades; this page is about building and running the image
itself.

## Build it

From the repository's root:

```sh
just app-image                                      # open-scheduler-app:dev, SQLite only
just app-image postgres                             # open-scheduler-app:postgres, with PostgreSQL's driver
docker build -f deploy/app/Dockerfile -t open-scheduler-app:dev .   # the same without just
```

The image doesn't include PostgreSQL's driver: psycopg is LGPL-3.0, and the project never bundles it. The build
argument `EXTRAS=postgres` adds it.

## Run it

```sh
docker run -d --name open-scheduler -p 127.0.0.1:8080:8080 -v open-scheduler-data:/data \
  -e OPEN_SCHEDULER_PUBLIC_URL=http://localhost:8080 \
  --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges \
  open-scheduler-app:dev
docker logs open-scheduler        # "… open http://localhost:8080/setup and enter the setup code XXXX-XXXX-XXXX-XXXX"
```

- `OPEN_SCHEDULER_PUBLIC_URL` is the address people open. The app refuses to start without it, and accepts changes
  only from that address's origin, so open `localhost`, not `127.0.0.1`.
- `/data` holds the SQLite database and the secret key the app makes at its first start. Keep the volume: a new key
  can't read what the old one protected. Back it up with the app stopped.
- The image sets `OPEN_SCHEDULER_HOST`, `OPEN_SCHEDULER_DATA_DIR` and the port; don't set them, or
  `OPEN_SCHEDULER_PORT` and `OPEN_SCHEDULER_DATABASE_URL_DEFAULT`, in a container.
- It runs as uid 10001. A host folder mounted on `/data` must belong to that user (`chown 10001`); the app says so
  and stops if it doesn't.
- It works with a read-only root filesystem and no capabilities, as above.
- `HEALTHCHECK` asks `/readyz`. A worker from the same image (`open-scheduler app worker`, with PostgreSQL) serves no
  HTTP: turn the health check off for it.

`deploy/app/smoke.sh IMAGE` checks all of this (`just app-smoke`).

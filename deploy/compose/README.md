# Docker Compose

Open Scheduler on one machine with Docker Compose 2.24 or later. [The self-hosting guide](../../docs/self-hosting.md)
("Docker Compose") explains it step by step; this page is the short version.

```sh
cd deploy/compose
cp .env.example .env                 # optional: every setting in it is commented out
docker compose up -d --build
docker compose logs app | grep "setup code"   # "… open http://localhost:8080/setup and enter the setup code …"
```

Open `http://localhost:8080/setup`, enter the code (after a restart, the last one logged), and make the first admin
and the organization. Then set it up: the company, the products it uses and its people. "Try it with sample data" makes
a separate "Sample company" with every product to look around in
([products and sample data](../../docs/self-hosting.md#products-and-sample-data)). `just app-compose …` runs
`docker compose …` in this folder from anywhere in the checkout.

| File | What it adds |
|---|---|
| `compose.yaml` | the app, built from this checkout, on `127.0.0.1:8080` (`APP_PORT`), SQLite and the secret key in the volume `open-scheduler_data` |
| `compose.postgres.yaml` | PostgreSQL 17 and the app built with its driver; `POSTGRES_PASSWORD` in `.env` |
| `compose.mail.yaml` | Mailpit, which catches the app's emails; its inbox on `127.0.0.1:8025` (`MAIL_PORT`), without a password: for trying the app only |

```sh
docker compose -f compose.yaml -f compose.postgres.yaml up -d --build
docker compose -f compose.yaml -f compose.postgres.yaml -f compose.mail.yaml up -d --build
```

- The app runs read-only, without capabilities, as uid 10001.
- It's published on `127.0.0.1` only. To open it to others, put a proxy with TLS in front of it, set
  `OPEN_SCHEDULER_PUBLIC_URL` to the proxy's address and, with the proxy on this machine,
  `OPEN_SCHEDULER_FORWARDED_ALLOW_IPS=172.16.0.0/12,192.168.0.0/16`, Docker's networks, which the proxy reaches the
  app from (`.env.example` says why, and why never `*`).
- `docker compose down` keeps the volumes; `down -v` deletes them, and the data with them.
- With the PostgreSQL file, use the same `-f` options for every command, `down` included.
- `compose.yaml` names the project `open-scheduler`, wherever the folder is. A second copy beside the first, from
  another checkout, needs a project name and a port of its own, or it takes over the first one's container and volume:
  `COMPOSE_PROJECT_NAME=<name>` and `APP_PORT=<port>` in its `.env` (or `-p <name>` on every command). Both copies
  build the image `open-scheduler-app:local`, so give a copy of another version an `image:` tag of its own.
- `just app-compose-check` validates the four combinations of files.

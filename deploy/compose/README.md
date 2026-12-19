# Docker Compose

Open Scheduler on one machine with Docker Compose 2.24 or later. [The self-hosting guide](../../docs/self-hosting.md)
("Docker Compose") explains it step by step; this page is the short version.

```sh
cd deploy/compose
cp .env.example .env                 # optional: every setting in it is commented out
docker compose up -d --build
docker compose logs app              # "… open http://localhost:8080/setup and enter the setup code …"
```

Open `http://localhost:8080/setup`, enter the code, and make the first admin and the organization, then start with the
sample workspaces or skip them ([templates](../../docs/developers/templates.md)). `just app-compose
…` runs `docker compose …` in this folder from anywhere in the checkout.

| File | What it adds |
|---|---|
| `compose.yaml` | the app, built from this checkout, on `127.0.0.1:8080` (`APP_PORT`), SQLite and the secret key in the volume `open-scheduler_data` |
| `compose.postgres.yaml` | PostgreSQL 17 and the app built with its driver; `POSTGRES_PASSWORD` in `.env` |
| `compose.mail.yaml` | Mailpit, which catches the app's emails; its inbox on `127.0.0.1:8025` (`MAIL_PORT`) |

```sh
docker compose -f compose.yaml -f compose.postgres.yaml up -d --build
docker compose -f compose.yaml -f compose.postgres.yaml -f compose.mail.yaml up -d --build
```

- The app runs read-only, without capabilities, as uid 10001.
- It's published on `127.0.0.1` only. To open it to others, put a proxy with TLS in front of it, set
  `OPEN_SCHEDULER_PUBLIC_URL` to the proxy's address and, with the proxy on this machine,
  `OPEN_SCHEDULER_FORWARDED_ALLOW_IPS=*` (`.env.example` says why).
- `docker compose down` keeps the volumes; `down -v` deletes them, and the data with them.
- With the PostgreSQL file, use the same `-f` options for every command, `down` included.
- `just app-compose-check` validates the four combinations of files.

# Open Scheduler in Flask

A small Flask 3 app that embeds Open Scheduler, the way a Python team would add it to an app of its own:

- **Flask signs people in.** The app's own login page and session; Open Scheduler's API trusts Flask's session cookie.
- **The API is mounted at `/scheduler/`** through werkzeug's `DispatcherMiddleware` and a2wsgi, served by waitress.
- **The app's admins are the tenant's owners**, everyone else a member: no role to set up.
- **The page at `/`** shows `<os-timeline>` and `<os-booking-form>` on the first workspace, with live updates.
- **One SQLite file** holds the app's `users` table and Open Scheduler's tables (`os_…`, and the built-in plugins'
  `osp_…`).

It uses the library from this repository. A project of your own will install `open-scheduler` from PyPI once it's
published; until then, it installs it from a checkout too.

## Run it

You need [uv](https://docs.astral.sh/uv/) and, for the elements' bundle, the repository's JavaScript build (Node and
pnpm, `just setup`). From the repository's root, `just flask` does all of the following on http://127.0.0.1:8000. By
hand:

```sh
just build                                            # the elements' bundle, js/elements/dist/standalone (once)
cd examples/flask
uv run flask --app scheduler_app init-db              # the users table and Open Scheduler's tables
FLASK_DEBUG=1 uv run flask --app scheduler_app seed   # Alice (an admin) and Bob, and a workspace of meeting rooms
FLASK_DEBUG=1 uv run serve                            # http://127.0.0.1:8000
```

`seed` prints each user's password once (or give both one with `--password`); run again, it changes nothing. Forgot a
password? `uv run flask --app scheduler_app set-password alice`.

Sign in as Alice and book a room in the form beside the timeline; open a second, private window, sign in as Bob, and
watch the timeline follow what the other one does. Bob may book, but not make workspaces: only owners may.

**Why `FLASK_DEBUG=1`?** Without it, the session cookie is `Secure`, meant for https. Chrome, Edge and curl keep it
from `http://localhost` and `http://127.0.0.1` too, but other browsers and HTTP clients may not, and then the login
fails with "The form's CSRF token is missing or wrong". Leave it off in production, where the site is served over
https.

**Use `uv run serve`, not `flask run`**: Flask's development server is for development only; `serve` runs waitress,
with threads for the live streams and a stop that ends them first.

## Settings

| Variable | What it does |
|---|---|
| `FLASK_DEBUG` | `1`: Flask's debug mode, and a session cookie that works over plain http. Off by default. |
| `FLASK_SECRET_KEY` | The app's secret key. Without it, one is made once in `instance/secret_key` (readable only by its owner). |
| `EXAMPLE_DB` | The SQLite file (default `db.sqlite3` here). |

`uv run serve` takes `--host`, `--port`, `--threads` (default 32), `--trusted-proxy` and `--url-prefix`.

## How it fits together

- **`scheduler_app/__init__.py`**: `create_app`, the app factory. It makes Open Scheduler's API (`create_app` of the
  library) and mounts it with `DispatcherMiddleware(app.wsgi_app, {"/scheduler": mount_asgi(api)})`, so the URLs the
  API makes (a calendar feed's) hold the mount. The login and logout forms carry a CSRF token kept in the session. WSGI
  has no startup event, so Open Scheduler's worker starts at the API's first request.
- **`scheduler_app/mount.py`**: `mount_asgi`, a2wsgi's `ASGIMiddleware` and one thing it lacks. When a browser goes
  away, waitress closes the response at the stream's next write; a2wsgi 1.10 then leaves the API's task waiting, so the
  stream would never end. `mount_asgi` cancels the task when a response is closed (or dropped) before its end.
- **`scheduler_app/hooks.py`**: the host hooks. `get_current_user` opens Flask's session cookie with the app's own
  session interface (its key, salt and lifetime). The session holds the username and an HMAC of the user's password
  hash, so a new password, a deactivated or a deleted user signs the session out at the next request. Admins get the
  group `flask:admins`, which `RoleMap({"flask:admins": "owner", "*": "member"})` makes owners. `get_user` and
  `get_users` read the users table, for calendar feeds and for the names in lists.
- **`scheduler_app/users.py`**: the example's `users` table, with passwords hashed by werkzeug. A real app has its own.
- **`scheduler_app/templates/index.html`**: the page. The elements call the API on the same origin, so the session
  cookie signs their requests: no token in the page. The cookie is HTTP-only and `SameSite=Lax`, and the API takes JSON
  bodies only, which is what keeps other sites from booking in a user's name.
- **`scheduler_app/serve.py`**: waitress. Each open timeline holds one of waitress's threads for its live stream, so
  `--threads` is the number of timelines open at once plus a few for everything else. A stop (Ctrl+C or SIGTERM) ends
  the open streams first, with `restart`, so browsers reconnect to the next server and the stop doesn't wait for them.
- **`scheduler_app/cli.py`**: `init-db`, `seed` (the users, and the workspace of `rooms.json`, a template document) and
  `set-password`.

## In production

- Serve it over https, without `FLASK_DEBUG`, with `FLASK_SECRET_KEY` set.
- **Size the threads:** more open timelines than `--threads` and new pages wait. Each stream ends after 15 minutes at
  most (the browser reconnects at once), and a closed tab frees its thread at the stream's next ping, within 15 seconds.
- **Behind a proxy**, start `uv run serve --trusted-proxy <the proxy's address>` and have the proxy send
  `X-Forwarded-Proto`, `X-Forwarded-Host` and `X-Forwarded-For`: the app and Open Scheduler then see `https` and the
  public host, and calendar feeds get the right address. If the proxy serves the site under a path, add
  `--url-prefix /that/path`.
- **PostgreSQL:** give `create_app` a `postgresql+psycopg://…` URL (with `open-scheduler[postgres]`); Open Scheduler's
  tables keep their prefix and their own migration history, beside the app's.

## Tests

```sh
uv run pytest           # the hooks, the mount, the page, the commands and serve
uv run ruff check . && uv run ruff format --check . && uv run pyright
```

The page's script runs in a real browser in the repository's end-to-end tests: `just e2e-examples` from the root.

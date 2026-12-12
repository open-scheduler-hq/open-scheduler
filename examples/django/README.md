# Open Scheduler in Django

A small Django 5.2 project that embeds Open Scheduler, the way a Python team would add it to a site of its own:

- **Django signs people in.** Its own login page and admin; Open Scheduler's API trusts Django's session cookie.
- **The API is mounted at `/scheduler/`** in the same ASGI app, served by uvicorn.
- **Django superusers are the tenant's owners**, everyone else a member: no role to set up.
- **The page at `/`** shows `<os-timeline>` and `<os-booking-form>` on the first workspace, with live updates.
- **One SQLite file** holds Django's tables and Open Scheduler's (`os_…`, and the built-in plugins' `osp_…`).

It uses the library from this repository. A project of your own will install `open-scheduler` from PyPI once it's
published; until then, it installs it from a checkout too.

## Run it

You need [uv](https://docs.astral.sh/uv/) and, for the elements' bundle, the repository's JavaScript build (Node and
pnpm, `just setup`). From the repository's root, `just django` does all of the following on
http://127.0.0.1:8000. By hand:

```sh
just build                                  # the elements' bundle, js/elements/dist/standalone (once)
cd examples/django
uv run manage.py migrate                    # Django's tables
uv run open-scheduler db upgrade --url sqlite:///db.sqlite3   # Open Scheduler's
DJANGO_DEBUG=1 uv run manage.py seed        # Alice (a superuser) and Bob, and a workspace of meeting rooms
DJANGO_DEBUG=1 uv run serve                 # http://127.0.0.1:8000
```

`seed` prints each user's password once (or give both one with `--password`); run again, it changes nothing. Forgot a
password? `uv run manage.py changepassword alice`.

Sign in as Alice and book a room in the form beside the timeline; open a second, private window, sign in as Bob, and
watch the timeline follow what the other one does. Bob may book, but not make workspaces: only owners may. Django's
admin is at http://127.0.0.1:8000/admin/; make someone a superuser there and they are an owner at their next click.

**Why `DJANGO_DEBUG=1`?** Without it, Django's session and CSRF cookies are `Secure`, meant for https. Chrome and Edge
keep them from `http://localhost` and `http://127.0.0.1` too, but other browsers and HTTP clients may not, and then the
login fails with "CSRF verification failed". Leave it off in production, where the site is served over https.

**`manage.py runserver` doesn't serve Open Scheduler's API**: it is Django's own server. Use `uv run serve`. Plain
`uvicorn scheduler_site.asgi:application` serves it too, but at a stop it waits for open timelines' live streams, for
up to 15 minutes; `serve` ends them first.

## Settings

All from environment variables (`scheduler_site/settings.py`):

| Variable | What it does |
|---|---|
| `DJANGO_DEBUG` | `1`, `true`, `yes` or `on`: Django's debug mode, and cookies that work over plain http. Off by default. |
| `DJANGO_SECRET_KEY` | Django's secret key. Without it, one is made once in `DJANGO_SECRET_KEY_FILE`. |
| `DJANGO_SECRET_KEY_FILE` | Where that key is kept (default `.secret_key` here, readable only by its owner). |
| `DJANGO_ALLOWED_HOSTS` | The host names the site answers to, comma-separated (default `localhost,127.0.0.1,[::1]`). |
| `DJANGO_CSRF_TRUSTED_ORIGINS` | Origins Django's login accepts besides its own, comma-separated, e.g. `https://scheduler.example.com`. |
| `EXAMPLE_DB` | The SQLite file (default `db.sqlite3` here). |

`uv run serve` takes `--host`, `--port`, `--forwarded-allow-ips` and `--root-path`.

## How it fits together

- **`scheduler_site/site.py`**: the ASGI app, a dispatcher of a few lines. Paths from `/scheduler` on go to Open
  Scheduler's API (`create_app`), with `root_path` grown by `/scheduler` as Starlette's `Mount` does, so the URLs the
  API makes (a calendar feed's) hold the mount; `/elements/` serves the elements' bundle; everything else is Django's.
  The dispatcher has the lifespan, which Django's handler refuses: it starts Open Scheduler's worker, and at the end
  closes the live streams.
- **`scheduler_site/hooks.py`**: the host hooks. `get_current_user` hands Django's session cookie to
  `django.contrib.auth.get_user`, so a changed password or a deactivated user signs the session out, as in Django.
  Superusers get the group `django:superusers`, which `RoleMap({"django:superusers": "owner", "*": "member"})` makes
  owners; a Django group of that name gives nothing. `get_user` and `get_users` read Django's users, for calendar
  feeds and for the names in lists.
- **`scheduler_site/views.py`, `templates/index.html`**: the page, behind `login_required`. The elements call the API on
  the same origin, so Django's session cookie signs their requests: no token in the page. The cookie is HTTP-only and
  `SameSite=Lax`, and the API takes JSON bodies only, which is what keeps other sites from booking in a user's name.
- **`scheduler_site/serve.py`**: uvicorn, with a stop that ends open live streams first (uvicorn waits for open
  connections before it stops, and a timeline's stream stays open for up to 15 minutes).
- **`scheduler_site/management/commands/seed.py`**: the users, and the workspace of `rooms.json`, a template document.

## In production

- Serve it over https, without `DJANGO_DEBUG`, with `DJANGO_SECRET_KEY` and `DJANGO_ALLOWED_HOSTS` set.
- **Behind a proxy**, have it pass the `Host` header on and send `X-Forwarded-Proto`, and start
  `uv run serve --forwarded-allow-ips <the proxy's address>`: Django and Open Scheduler then see `https` and the public
  host, and calendar feeds get the right address. If the proxy serves the site under a path, also give uvicorn
  `--root-path`.
- **Static files:** here Django serves the admin's CSS itself (`ASGIStaticFilesHandler`). In production, run
  `manage.py collectstatic` and let the proxy serve them at `/static/`: Django's links to them (from `STATIC_URL`)
  don't carry a `--root-path`.
- **PostgreSQL:** set Django's `DATABASES` and give Open Scheduler the same database's URL
  (`postgresql+psycopg://…`, with `open-scheduler[postgres]`); its tables keep their prefix and their own migration
  history, beside Django's.

## Tests

```sh
uv run pytest           # the hooks, the mount, the page, seed and serve
uv run ruff check . && uv run ruff format --check . && uv run pyright
```

The tests sign in through Django's own login, over https as in production.
The page's script runs in a real browser in the repository's end-to-end tests: `just e2e-examples` from the root.

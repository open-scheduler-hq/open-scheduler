# M6 Part C: Django and Flask Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Execution method chosen by the owner:** native (implemented in one session). Then a sub-agent on the Fable model
> reviews and tests the whole batch thoroughly, **before anything is committed**. The findings are fixed, and only then
> is the batch committed to `main` and pushed.

**Goal:** Part C of M6. Two small host projects embed Open Scheduler the way a Python team would: `examples/django`
(Django 5.2 LTS, served by uvicorn) and `examples/flask` (Flask 3, served by waitress through a2wsgi). In each, a user
signed in with the framework's own login sees `<os-timeline>` and `<os-booking-form>` at `/`, the API is mounted under
`/scheduler/`, the framework's administrators are owners, and live updates work. Spec §1.4 done-when 8–9, §5, §6, §4.3
(the examples' CI job), §10 (section 19 of the guide).

**Architecture:**

- **`examples/django`** (a uv project of its own, like `examples/fastapi`):
  - `scheduler_site/settings.py`: Django's settings from environment variables (decision 3): one SQLite file
    (`EXAMPLE_DB`, default `db.sqlite3` in the example's folder) holds Django's tables and Open Scheduler's (`os_`, and
    the built-in plugins' `osp_`), as an embedded host's database would.
  - `scheduler_site/hooks.py`: `DjangoHooks`, the host hooks: the session cookie → Django's `get_user` (decision 4).
  - `scheduler_site/site.py`: `SchedulerSite`, the ASGI app: a small dispatcher in front of the API (`create_app`)
    under `/scheduler`, the elements' bundle under `/elements/`, and Django (decision 2). `scheduler_site/asgi.py` is
    one line: `application = build_site()`.
  - `scheduler_site/views.py` + `templates/`: the page (`login_required`), Django's login page
    (`django.contrib.auth.urls`) and admin.
  - `scheduler_site/management/commands/seed.py`: the users and a workspace (decision 8).
  - `serve.py`: `uv run serve` runs uvicorn with a `Server` that closes the hub before it waits for connections.
- **`examples/flask`** (a uv project of its own):
  - `scheduler_app/__init__.py`: `create_app(...) -> Flask` (Flask finds a factory by that name): the app, login and
    logout with a CSRF token of their own, the page, `/elements/`, and the API mounted at `/scheduler` through
    `mount_asgi` (decision 6).
  - `scheduler_app/users.py`: the example's `users` table (SQLAlchemy Core, next to `os_` in the same file).
  - `scheduler_app/hooks.py`: `FlaskHooks`: the session cookie → the app's own session interface → the user
    (decision 5).
  - `scheduler_app/mount.py`: `mount_asgi(asgi_app) -> WSGIApplication`: a2wsgi's `ASGIMiddleware`, plus the end of a
    stream when the WSGI server closes it (decision 1).
  - `scheduler_app/cli.py`: `flask --app scheduler_app init-db | seed | set-password`; `serve.py`: `uv run serve`
    runs waitress with enough threads (decision 1).
- **CI and tooling:** `ci.yml` gains "Examples · Django and Flask" (lint, types, tests); `just setup`, `lint`, `fmt`,
  `test` cover both; `just django` and `just flask` run them on local http.
- **Docs:** `docs/getting-started.md` "19. Django and Flask" (and its line 89, which says they come later); each
  example's README; the roadmap's M6 row; `README.md`; the spec's §12 gains "16. Amended with the part C plan".

**Tech Stack:** Python 3.11+ (each example's `.python-version` pins 3.14 for uv: Django 5.2 supports 3.10–3.14,
decision 13), Django 5.2 LTS, Flask 3.1, a2wsgi 1.10 (Apache-2.0), waitress 3.0 (ZPL 2.1), uvicorn, SQLAlchemy Core;
pytest, pytest-django (BSD-3), django-types (MIT, for pyright), Starlette's `TestClient`, Flask's test client.

**Spec:** `docs/specs/2026-12-05-m6-service-mode.md`: §1.3 (C), §1.4 done-when 8–9, §4.3 (the examples' job), §5,
§6, §9 (examples), §10 ("19. Django and Flask"), §11 (the a2wsgi risk), §12. Nothing in the library changes; if an
example needs a library change, that's a finding, ledgered as a ruling.

## Global Constraints

- Both examples use only the library's public API (`open_scheduler.api.create_app`, `scheduler_of`, `hooks`,
  `identity.RoleMap`, `service.Scheduler`, `schemas`), as an outside project would. Each is its own uv project with
  `open-scheduler = { path = "../../python/open-scheduler", editable = true }`, like `examples/fastapi`.
- Dependencies, each with its licence in a comment: Django `>=5.2,<5.3`, Flask `>=3.1,<4`, a2wsgi `>=1.10`, waitress
  `>=3.0.2`, uvicorn `>=0.34`; dev groups: pytest, pytest-django `>=4.11` and django-types (Django only), ruff,
  pyright (strict, as the demo host), httpx2 for Starlette's `TestClient`. Where a2wsgi's types and Starlette's
  differ, a `cast` with a comment.
- Sessions: the session cookie is HTTP-only and `SameSite=Lax` in both, `Secure` unless the debug variable is set (M1
  spec §5.1: with JSON-only bodies, `SameSite=Lax` is the API's CSRF protection; the API answers 415 to any other
  body); never a token in `localStorage` or a URL (`CLAUDE.md` §4.9).
- One fixed tenant (`"default"`). Roles come from `RoleMap` only; nobody needs `roles bootstrap`.
- Every user-facing string in the examples is English (they're samples, not product UI); the elements bring their own
  translations.
- No secret, password or personal data in the repository: the seed's passwords are given or generated and printed
  once; each framework's secret key comes from the environment or a git-ignored file made on first use (mode 0600).
- Each example's tests run in `just test` and in CI; lint and types in `just lint` and in CI. While GitHub Actions is
  blocked by the account's billing, the job's exact commands run locally and their results go in the ledger.

## Decisions made while planning (ledgered as rulings in Task 1)

1. **The spike (spec §6, §11's a2wsgi risk), run on 2026-12-06 with Flask 3.1.3, werkzeug 3.1.9, a2wsgi 1.10.11 and
   waitress 3.0.2:** the API mounted with `DispatcherMiddleware` + a2wsgi's `ASGIMiddleware`, served by waitress. A
   live stream's pings (set to every second) arrived at 1.04 s, 2.04 s, 3.04 s, 4.04 s; a change made by another
   request (a workspace renamed) reached the stream 0.01 s after its write. Nothing is held back, so the example
   streams with waitress and needs no `live="off"`. Two costs:
   - **Threads:** each open stream holds one of waitress's threads (with `threads=1`, a page request waited behind
     an open stream until it timed out). A stream ends at `stream_max_age` (`create_app`'s, 15 minutes by default)
     with `restart`, and the page opens the next one at once, so an open timeline holds a thread for as long as it's
     open. `serve.py` starts waitress with `--threads` (default 32); the README says: one thread per open timeline
     (each browser tab), plus room for the other requests.
   - **Leaving clients (found in the plan's review):** when waitress closes the response of a client that went away
     (at the stream's next write, a ping within 15 seconds), a2wsgi 1.10.11 leaves the ASGI task blocked in `send`,
     so the stream never leaves the hub. `mount_asgi` fixes it in the example: its ASGI side puts a callback in
     `scope["wsgi_environ"]` that cancels the task, and its WSGI side wraps the response so that `close()` calls it.
     The README and section 19 show it; reporting it to a2wsgi is for the owner.
2. **Mounting Django** (`SchedulerSite.__call__`): `http` requests whose path, after the scope's own `root_path`, is
   `/scheduler` or starts with `/scheduler/` go to the API with `root_path` extended by `/scheduler` and the path left
   whole (Starlette's convention, as its `Mount` does), so the API's own URLs (feed URLs, OpenAPI) hold `/scheduler`;
   `/scheduler` alone gets the API's 404, as when FastAPI mounts it; `/schedulerx` goes to Django. `/elements/` goes
   to a Starlette `Mount` of `StaticFiles(directory=elements_dir, check_dir=False)` (a missing file is a 404, never
   a 500). Everything else goes to Django: `ASGIStaticFilesHandler(get_asgi_application())`, which also serves the
   admin's CSS (under uvicorn nothing else does; production collects static files for its proxy, says the README).
   `lifespan` is the dispatcher's own (Django's `ASGIHandler` refuses it): startup starts the worker when `run_jobs`
   (the API is made with `run_jobs=False`, as in the demo host); shutdown closes the hub and stops the worker in a
   thread. uvicorn waits for open connections *before* the lifespan's shutdown, so `serve.py` also closes the hub in
   `Server.shutdown`, as the engine's `serve` does: on Ctrl+C open streams end with `restart` at once.
3. **Django's settings:** `DJANGO_DEBUG` (`1`/`true`, default off). `SECRET_KEY` from `DJANGO_SECRET_KEY`, else
   made once in `.secret_key` in the example's folder (git-ignored, 0600). `ALLOWED_HOSTS` from
   `DJANGO_ALLOWED_HOSTS` (comma-separated; default `localhost,127.0.0.1,[::1]`), `CSRF_TRUSTED_ORIGINS` from
   `DJANGO_CSRF_TRUSTED_ORIGINS`. `SESSION_COOKIE_SAMESITE = "Lax"`, `SESSION_COOKIE_HTTPONLY`, and
   `SESSION_COOKIE_SECURE` and `CSRF_COOKIE_SECURE` unless debug: over plain http a browser drops Secure cookies,
   so `just django` and the README's local steps set `DJANGO_DEBUG=1`. `LOGIN_URL = "login"`, `LOGIN_REDIRECT_URL`
   and `LOGOUT_REDIRECT_URL` `"/"`, templates in `templates/`. Behind a proxy: `serve.py --forwarded-allow-ips`
   (uvicorn's proxy headers, so Django and the API both see `https` and the right host, and feed URLs are right).
   `manage.py runserver` doesn't serve the mount (it's Django's own WSGI server): the README says to use `uv run
   serve`.
4. **Django's hooks** (spec §5): `get_current_user(request)` builds a minimal `HttpRequest` with `COOKIES` from the
   Starlette request and a session from the `SESSION_ENGINE`'s `SessionStore` whose `cycle_key` does nothing (a hook
   can't set a cookie: with `SECRET_KEY_FALLBACKS`, Django cycles the key, and the browser's next request would carry
   a deleted key), then calls `django.contrib.auth.get_user(django_request)`, which checks the session's auth hash
   (a changed password signs the session out) and that the backend still finds the user (`is_active`). Every hook
   that uses the ORM (`get_current_user`, `get_user`, `get_users`) has `close_old_connections()` before and after it,
   as Django's request handling does, since the hooks run in the API's thread pool. One function makes the `User`
   for all three: `User(id=username, display_name=get_full_name() or username, groups=...)`, the user's Django group
   names without `django:superusers`, plus `django:superusers` for a superuser (so a superuser's calendar feed reads
   as an owner too). `get_users(tenant, ids)` reads active users by username with their groups in a fixed number of
   queries. `authorize(check)` is `RoleMap({"django:superusers": "owner", "*": "member"}).decide(check)`, and
   `bind_scheduler` binds the map. Tenant `"default"`.
5. **Flask's hooks** (spec §6): `get_current_user(request)` builds `flask.Request({"HTTP_COOKIE": ...})` from the
   request's `Cookie` header and calls `app.session_interface.open_session(app, flask_request)`, so the cookie is
   checked with the app's own key, salt and `PERMANENT_SESSION_LIFETIME`. The session holds `user` (the username) and
   `auth`, an HMAC-SHA256 of the user's password hash under the secret key: the hooks (and the page) accept the
   session only while it matches, so a password change signs the other sessions out, as in Django. Users from the
   example's `users` table (`username`, `full_name`, `password_hash` from `werkzeug.security`, `is_admin`,
   `is_active`); groups `("flask:admins",)` for an admin. `get_user` and `get_users` read the same table (one query).
   `RoleMap({"flask:admins": "owner", "*": "member"})`.
6. **Flask's app** (`create_app(database_url=None, *, secret_key=None, elements_dir=ELEMENTS_DIR, run_jobs=True,
   debug=None) -> Flask`): the API is `app.extensions["open_scheduler"]`; `DispatcherMiddleware(app.wsgi_app,
   {"/scheduler": mount_asgi(api)})` replaces `app.wsgi_app`. `FLASK_SECRET_KEY` from the environment, else a key made
   once in Flask's instance folder (`instance/secret_key`, git-ignored, 0600). `SESSION_COOKIE_SAMESITE="Lax"`,
   `SESSION_COOKIE_HTTPONLY=True`, `SESSION_COOKIE_SECURE` unless debug (`FLASK_DEBUG`, as Flask reads it, unless
   `debug` is given). Login and logout are POST forms with a CSRF token kept in the session
   (`secrets.compare_digest`). `/elements/<path>` is `send_from_directory(elements_dir, path)` (404 when missing).
   WSGI has no lifespan: with `run_jobs`, the API's worker starts at its first request (`create_app`'s default);
   the worker's threads are daemon threads, so the process still stops at once. Behind a proxy: `serve.py
   --trusted-proxy ADDRESS` (waitress's `trusted_proxy`, with `x-forwarded-proto`, `-host` and `-for`).
7. **Databases:** each example keeps its own tables and Open Scheduler's in one SQLite file, the embedded story
   (`CLAUDE.md` §4.2: our prefix and our own migration history). Setup: Django: `uv run manage.py migrate`, then `uv
   run open-scheduler db upgrade --url sqlite:///db.sqlite3`; Flask: `uv run flask --app scheduler_app init-db` makes
   its `users` table and runs `migrate()` for ours. Tests: a fresh Open Scheduler database per test (`tmp_path`), passed
   to `build_site(database_url=...)` / `create_app(database_url=...)` with `run_jobs=False`; Django's tables in
   pytest-django's test database, an SQLite file, with `transaction=True` (the API reads Django's users from other
   threads; with the default, wrapped-in-a-transaction fixture, the login answers 200 and `/me` 401).
8. **Seed:** `uv run manage.py seed` / `uv run flask --app scheduler_app seed`: users `alice` (superuser / admin,
   "Alice Admin") and `bob` ("Bob Member"); `--password` gives both that password (for trying it out), otherwise each
   gets a random one, printed once. Then the workspace of the example's `rooms.json` template document (a resource
   type "Room", Room 1–3, booking type "Meeting", no approval), applied with `Scheduler(url)` (no hooks: every
   operation allowed, as the demo host's seed does) as Alice through `s.templates.apply(...)`, unless the tenant has a
   workspace already. Run twice, it changes nothing and says so. Flask also has `set-password USER` (asks twice).
9. **The page:** a template at `/` (Django: `login_required`; Flask: the same check, by hand) that shows who is signed
   in, a sign-out button, and `<os-timeline>` with `<os-booking-form>` beside it; a small script fetches
   `/scheduler/v1/workspaces`, picks the first, and creates both elements with every attribute set before they're
   added (so neither sends a request before it knows its workspace). Without a workspace it says to run `seed`. A
   401 from either (`os-error` with status 401) goes to the login page once (`?next=/`), never in a loop.
10. **Tests** (spec §5, §6): signed out, `GET /scheduler/v1/me` answers 401; signed in through the framework's own
    login, it answers the user (with full name and groups); after a password change, the old session gets 401; a
    superuser / admin may create a workspace and a plain user may not (403); the page holds `<os-timeline` and
    `<os-booking-form` and the bundle's URL, and sends a signed-out user to the login; a live stream answers through
    the mount and its first message arrives (pings every 0.2 s through `scheduler_of(api).hub.ping_every`); a closed
    stream leaves the hub (`hub.tenants` empty within 2 s; Flask: through `mount_asgi`); a stop with an open stream
    sends it `restart` (Django: `make_server` in a thread, `should_exit`); `/elements/os-elements.js` from a temporary
    `elements_dir` (CI builds no JS) and a missing file's 404; `get_users` in a fixed number of queries (Django:
    `django_assert_max_num_queries`); a real Django group named `django:superusers` gives a plain user nothing; a
    tampered or foreign session cookie is 401, never 500; `seed` twice. Django's tests sign in over
    `https://testserver` with a `Referer` (the cookies are Secure, as in production), and check the cookies' flags.
    The examples run on SQLite only: the library's tests cover PostgreSQL, and the examples add no SQL of their own
    beyond Flask's `users` table, which SQLAlchemy Core writes the same on both; the demo host's tests run on SQLite
    only too (`ci.yml`, a ruling that amends §9's "everything on SQLite and PostgreSQL" for examples).
11. **CI:** one job, "Examples · Django and Flask", without the matrix (a matrix's `UV_PYTHON` would override
    `.python-version`), running in each folder `uv run ruff check . && uv run ruff format --check . && uv run
    pyright && uv run pytest`. The demo host keeps its own steps.
12. **Guide, section 19** ("Django and Flask"): mounting, the hooks, sessions and CSRF, settings for http and
    proxies, and what WSGI means for live streams (threads and `mount_asgi`, decision 1). Its code is excerpts of the
    examples, in ```` ```py ```` blocks, which the docs test doesn't run (it runs ```` ```python ```` ones); instead a
    new test checks that each such block in section 19 appears in the examples' files (whitespace at line ends
    ignored), so the excerpts can't drift from tested code.
13. **Python versions:** Django 5.2 supports Python 3.10–3.14, Flask and waitress 3.9 and later; each example's
    `requires-python` is `>=3.11` and its `.python-version` is `3.14`, so uv doesn't pick 3.15, which Django 5.2
    doesn't support.

## Review Focus

1. **Sessions and roles at their edges:** an expired, tampered or foreign session cookie (another secret key); a
   session whose user was deleted, deactivated, or demoted from superuser / admin (the next request has the lesser
   role); two cookies of the same name; no `Cookie` header; a real group named `django:superusers` or `flask:admins`:
   401 or the lesser user, never 500, never a role by name. Expected: Tasks 2 and 4.
2. **The first run, over plain http and behind a proxy:** the README's steps on an empty folder over
   `http://127.0.0.1` sign in (debug set) and refuse to without it in a way the README explains; a proxy that sends
   `X-Forwarded-Proto: https` and another host: login (CSRF origin), and a feed URL with `https` and that host.
   Expected: Tasks 3 and 5.
3. **Streams ending:** a client that goes away (the stream leaves the hub, the thread frees), a server stopped with
   open streams (`restart` at once; exit within seconds), waitress with fewer threads than open timelines. Expected:
   Tasks 2, 3, 4 and 5.
4. **The mount's paths:** `/scheduler`, `/scheduler/`, `/schedulerx`, `/scheduler/v1/me?x=1`, a percent-encoded path,
   an outer `root_path`, a feed URL and the OpenAPI document's server URL under the mount; Django's `APPEND_SLASH` and
   admin (with its CSS) still work. Expected: Tasks 2 and 4.
5. **Setup from scratch, twice:** each README's steps on an empty folder; `seed` twice; the page before `seed` (no
   workspace: it says how to make one instead of failing); the page before `just build` (`serve` refuses, naming
   it). Expected: Tasks 3 and 5.

Each line gets its test in the task that owns the code.

---

### Task 1: Ledger and the Django project

**Files:**
- Create: `.superpowers/sdd/2026-12-06-m6c-django-flask/progress.md` (git-ignored), `private/scripts/snapshot-m6c.sh`,
  `examples/django/pyproject.toml`, `.python-version`, `manage.py`, `scheduler_site/{__init__,settings,urls}.py`,
  `tests/{__init__,conftest}.py`, `tests/test_settings.py`; `examples/django/uv.lock` (`uv lock`)
- Modify: `.gitignore` (`examples/django/.secret_key`, `examples/flask/instance/`; `*.sqlite3` is ignored already)

**Interfaces:**
- Produces: `scheduler_site.settings` (decision 3); `EXAMPLE_DIR: Path`, `database_url() -> str` (from `EXAMPLE_DB`)
  in `scheduler_site/__init__.py`, which every later Django task uses.

- [ ] **Step 1:** The ledger (first line names this plan), decisions 1–13 as rulings, the snapshot script (as
  `snapshot-m6b.sh`, for this workspace).
- [ ] **Step 2:** The test first: `test_settings.py` checks, by importing the settings module in a subprocess with a
  chosen environment, that without `DJANGO_DEBUG` the session and CSRF cookies are Secure and `SameSite=Lax`, that
  `DJANGO_DEBUG=1` turns Secure off, that `DJANGO_ALLOWED_HOSTS` and `DJANGO_CSRF_TRUSTED_ORIGINS` are read, and that
  without `DJANGO_SECRET_KEY` a key is made once in a given folder (mode 0600) and read again. Run: FAIL (no module).
- [ ] **Step 3:** The project: `pyproject.toml` (decision 13, Global Constraints), the settings (decisions 3 and 7;
  `INSTALLED_APPS` with admin, auth, contenttypes, sessions, messages, staticfiles and `scheduler_site`), `manage.py`,
  `urls.py` (admin, `accounts/`), a conftest that points pytest-django at the settings with the test database in a
  file. `uv run manage.py check` passes; `uv run pytest`: PASS. Snapshot 1, ledger.

### Task 2: Django: the hooks and the site

**Files:**
- Create: `scheduler_site/hooks.py`, `scheduler_site/site.py`, `scheduler_site/asgi.py`, `tests/test_hooks.py`,
  `tests/test_site.py`

**Interfaces:**
- Consumes: Task 1's settings and `database_url()`.
- Produces: `DjangoHooks` (`get_tenant_id`, `get_current_user`, `authorize`, `bind_scheduler`, `get_user`,
  `get_users`); `ROLES: RoleMap`; `SUPERUSERS = "django:superusers"`; `ELEMENTS_DIR: Path` (the repository's
  `js/elements/dist/standalone`); `class SchedulerSite` (ASGI; attributes `api: FastAPI`, `scheduler: Scheduler`);
  `build_site(database_url: str | None = None, *, elements_dir: Path = ELEMENTS_DIR, run_jobs: bool = True) ->
  SchedulerSite`; `asgi.application`.

- [ ] **Step 1:** The tests first (decision 10's API half and Review Focus 1, 3 and 4), with a Starlette `TestClient`
  over `build_site(tmp, elements_dir=tmp_elements, run_jobs=False)` on `https://testserver`: signed out → 401; signed
  in through `/accounts/login/` (the CSRF token from the form, a `Referer`) → `/scheduler/v1/me` names the user, full
  name and groups, and the session cookie is Secure, HTTP-only, `SameSite=Lax`; a password change → the old session
  401; a superuser creates a workspace (201), a plain user can't (403); a real `django:superusers` group gives
  nothing; a demoted superuser is a member at the next request; a deactivated or deleted user → 401; a tampered or
  foreign cookie → 401; `get_user` of a superuser has `django:superusers`; `get_users` in a fixed number of queries;
  `/scheduler`, `/scheduler/`, `/schedulerx`, a query string, a percent-encoded path, an outer `root_path`; a feed URL
  holding `/scheduler`; `/elements/os-elements.js` and a missing file (404); `/admin/` (redirect) and
  `/static/admin/css/base.css` (200); the lifespan's shutdown closes the hub; a stream's first ping arrives, and
  after the client closes, `hub.tenants` is empty within 2 s. Run: FAIL (no module).
- [ ] **Step 2:** `hooks.py` (decision 4), `site.py` and `asgi.py` (decision 2). Run: PASS. `uv run ruff check . &&
  uv run ruff format --check . && uv run pyright` clean. Snapshot 2, ledger.

### Task 3: Django: the page, seed, serve and README

**Files:**
- Create: `scheduler_site/views.py`, `templates/index.html`, `templates/registration/login.html`,
  `scheduler_site/management/__init__.py`, `management/commands/{__init__,seed}.py`, `scheduler_site/rooms.json`,
  `serve.py`, `tests/test_page.py`, `tests/test_seed.py`, `tests/test_serve.py`, `examples/django/README.md`
- Modify: `urls.py`, `pyproject.toml` (`[project.scripts] serve`), `justfile` (`django`)

**Interfaces:**
- Consumes: Task 2's `build_site`, `SchedulerSite.scheduler`.
- Produces: `serve.make_server(site: SchedulerSite, *, host: str, port: int, forwarded_allow_ips: str) ->
  uvicorn.Server`; `serve.main(argv) -> int`.

- [ ] **Step 1:** Tests first: the page signed out redirects to the login; signed in it holds both elements, the
  bundle's URL and the user's name, and its 401 handling goes to the login URL; `seed` makes the users (Alice a
  superuser) and the workspace, prints the generated passwords, a second run changes nothing, `--password` is used;
  `make_server` run in a thread with an open stream: after `should_exit`, the stream gets `restart` within 2 s and
  the thread ends within 5 s; `main` without the bundle exits 1 naming `just build`; behind a proxy
  (`X-Forwarded-Proto: https`, `X-Forwarded-Host`, from an allowed address), a feed URL holds `https` and that
  host. Run: FAIL.
- [ ] **Step 2:** The view and templates (decision 9), `seed` (decision 8), `serve.py` (uvicorn on 127.0.0.1:8000,
  `--host`, `--port`, `--forwarded-allow-ips`; decision 2's `Server`), `just django` (`DJANGO_DEBUG=1`, migrate, db
  upgrade, serve). Run: PASS; lint clean.
- [ ] **Step 3:** By hand, from an empty folder, the README's steps: `uv sync`, `migrate`, `db upgrade`, `seed`,
  `DJANGO_DEBUG=1 uv run serve`; sign in as Alice, see the timeline, book with the form, watch a second window (Bob)
  follow live; Bob may book, not create a workspace; the admin has its CSS; Ctrl+C with both windows open stops at
  once. Without `DJANGO_DEBUG` the login over http fails as the README says. Snapshot 3, ledger.

### Task 4: Flask: the app, the hooks and the mount

**Files:**
- Create: `examples/flask/pyproject.toml`, `.python-version`, `scheduler_app/{__init__,hooks,users,mount}.py`,
  `scheduler_app/templates/{index,login}.html`, `tests/{__init__,conftest,test_hooks,test_mount,test_page}.py`,
  `examples/flask/uv.lock`

**Interfaces:**
- Produces: `create_app(database_url: str | None = None, *, secret_key: str | None = None, elements_dir: Path =
  ELEMENTS_DIR, run_jobs: bool = True, debug: bool | None = None) -> Flask` (the API at
  `app.extensions["open_scheduler"]`); `FlaskHooks`; `ADMINS = "flask:admins"`; `mount_asgi(app: ASGIApp) ->
  WSGIApplication`; `users.py`: `USERS: Table`, `add_user(engine, username, full_name, password, *, admin=False)`,
  `set_password(engine, username, password)`, `check_password(engine, username, password) -> Row | None`,
  `session_auth(secret_key, password_hash) -> str`.

- [ ] **Step 1:** Tests first, with Flask's test client (decision 10 and Review Focus 1, 3 and 4): the same cases as
  Django's, the login and logout forms with their CSRF token (a POST without it: 400), the cookie's flags with and
  without debug; a live stream through `mount_asgi` delivers its first message (`buffered=False`), and after
  `response.close()` the hub's `tenants` is empty within 2 s (with plain `ASGIMiddleware` it isn't: the test names
  why `mount_asgi` exists); `/elements/` and a missing file. Run: FAIL.
- [ ] **Step 2:** `users.py`, `hooks.py` (decision 5), `mount.py` (decision 1), `create_app` (decision 6; the page and
  the login as decision 9). Run: PASS; lint clean. Snapshot 4, ledger.

### Task 5: Flask: commands, serve and README

**Files:**
- Create: `scheduler_app/cli.py` (`init-db`, `seed`, `set-password`), `scheduler_app/rooms.json`, `serve.py`,
  `tests/test_cli.py`, `tests/test_serve.py`, `examples/flask/README.md`
- Modify: `pyproject.toml` (`[project.scripts] serve`), `justfile` (`flask`)

**Interfaces:**
- Consumes: Task 4's `create_app`, `users.py`.
- Produces: `serve.main(argv) -> int` (waitress; `--host`, `--port`, `--threads` default 32, `--trusted-proxy`).

- [ ] **Step 1:** Tests first (Flask's `CliRunner`): `init-db` makes the tables (twice is fine); `seed` as in Django;
  `set-password` changes the hash and signs other sessions out; `serve.main` without the bundle exits 1 naming `just
  build`, and passes `threads` and the proxy settings to waitress (waitress's `create_server` checked with the
  options it was given, not run). Run: FAIL.
- [ ] **Step 2:** The commands (decisions 7, 8) and `serve.py` (decisions 1 and 6), `just flask` (`FLASK_DEBUG=1`,
  init-db, serve). Run: PASS; lint clean.
- [ ] **Step 3:** By hand, the README's steps from an empty folder, as in Task 3, plus: with `--threads 2`, two open
  timelines and a page load (the README's sizing advice holds); a closed tab frees its thread within 15 s. Snapshot
  5, ledger.

### Task 6: CI, tooling and docs

**Files:**
- Modify: `.github/workflows/ci.yml` (job "Examples · Django and Flask", decision 11), `justfile` (`setup`, `lint`,
  `fmt`, `test`), `docs/getting-started.md` (line 89 and section 19, decision 12), `docs/specs/2026-12-05-m6-service-mode.md`
  (§12: "16. Amended with the part C plan": decisions 1's `mount_asgi`, 2's shutdown, 3's debug variable, 10's
  SQLite-only examples), `docs/roadmap.md`, `README.md`, `python/open-scheduler/tests/test_docs.py`

- [ ] **Step 1:** The docs test first: section 19 exists; its ```` ```py ```` blocks each appear in the examples'
  files; pins for the spec's points (mounting, `root_path`, the session's auth hash, `SameSite=Lax`, the debug
  variables, one thread per open timeline, `mount_asgi`, `close_old_connections`). Run: FAIL.
- [ ] **Step 2:** Section 19 and line 89, the spec's amendment, the roadmap (part C done), the README's status; the CI
  job and the justfile recipes. actionlint clean; `just lint`, `just test`, and the CI job's commands in each
  example: PASS. Snapshot 6, ledger. Then the review (house process).

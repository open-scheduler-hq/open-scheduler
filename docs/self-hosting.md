# Self-hosting Open Scheduler

> **Status:** M7 part F. This page covers the app's accounts, sessions, first-run setup, email, sign-in with an OIDC
> provider and its web app, run from a checkout of the repository. The Docker image, Compose and Helm come with part
> I. The web app uses the same APIs any client can: `/api/app/v1/…` for accounts and sessions, `/api/v1/…` for
> scheduling (the library's API, see [getting started](getting-started.md)).

The Open Scheduler app is the library with what a host would otherwise build itself: people sign in with an email
and a password, belong to organizations (each one a tenant of the library), and use the library's API with their
session. It keeps its data in the same database as the library, in tables of its own (`osa_…`).

## Installing from source

You need Python 3.11 or later and [uv](https://docs.astral.sh/uv/). From the repository's `python` folder:

```sh
uv sync
uv run open-scheduler app serve
```

That serves the app on `http://localhost:8080`, with a SQLite database and a secret key in the folder `data` (created,
mode 0700, in the folder you run it from). From a checkout, build the web app once first (`just app-web`, see
[The web app](#the-web-app)); without it the API works and every page says the web app isn't built. It migrates the database first; `open-scheduler app migrate` does only
that, for deployments that migrate as a separate step.

`open-scheduler app serve --check` prints every setting (secrets as `(set)`) and every problem, and exits; it creates
nothing. Every other command refuses to run when the database or the secret key isn't there, naming the absolute path
it looked at, so a command run in the wrong folder can't start a second installation by accident.

`/healthz` answers 200 while the process runs; `/readyz` answers 200 once the database is migrated and the app has
started, else 503 with the reason.

## Settings

Every setting is an environment variable. A setting ending in `_FILE` reads its value from a file instead (a Docker
or Kubernetes secret): `OPEN_SCHEDULER_DATABASE_URL_FILE`, `OPEN_SCHEDULER_SECRET_KEY_FILE`,
`OPEN_SCHEDULER_SECRET_KEY_OLD_FILE`, `OPEN_SCHEDULER_SETUP_CODE_FILE`. A misspelt name is an error, with the name it
probably meant.

| Setting | Default | What it does |
|---|---|---|
| `OPEN_SCHEDULER_DATA_DIR` | `data` | the folder for the SQLite database and the secret key, made absolute from where the command runs |
| `OPEN_SCHEDULER_DATABASE_URL` | SQLite in the data folder | a SQLAlchemy URL; PostgreSQL (`postgresql+psycopg://user:password@host/db`) for production and for several processes. `OPEN_SCHEDULER_DATABASE_URL_DEFAULT` is the fallback an image may set |
| `OPEN_SCHEDULER_HOST` | `127.0.0.1` | the address to listen on |
| `OPEN_SCHEDULER_PORT` | `8080` | the port to listen on |
| `OPEN_SCHEDULER_PUBLIC_URL` | `http://localhost:<PORT>` | the address people open, without a path; required unless the app listens on localhost. Links in emails and printed links use it, and writes without a session must come from its origin. With `https` the session cookie is `__Host-os_session` and `Secure` |
| `OPEN_SCHEDULER_FORWARDED_ALLOW_IPS` | `127.0.0.1` | the proxies whose `X-Forwarded-For` and `X-Forwarded-Proto` are trusted (see [Throttling](#throttling)) |
| `OPEN_SCHEDULER_MIGRATE` | `true` | `app serve` migrates the database first; `false`: it only checks the database is up to date |
| `OPEN_SCHEDULER_RUN_JOBS` | `true` | the serving process runs the jobs (notices, webhooks); `false` leaves them to `open-scheduler app worker` |
| `OPEN_SCHEDULER_CORS_ORIGINS` | none | other origins whose pages may call the API with tokens (never with the session cookie) |
| `OPEN_SCHEDULER_MAX_BODY_BYTES` | `1048576` | the largest request body |
| `OPEN_SCHEDULER_LOG_LEVEL` | `info` | the log's level: `debug`, `info`, `warning`, … |
| `OPEN_SCHEDULER_ACCESS_LOG` | `false` | a log line per request |
| `OPEN_SCHEDULER_PLUGINS` | none | plugins to load besides the installed ones, as `module:attribute`, comma-separated |
| `OPEN_SCHEDULER_DISABLED_PLUGINS` | none | plugins to switch off, by name |
| `OPEN_SCHEDULER_EVENT_RETENTION` | `30d` | how long the event log keeps events |
| `OPEN_SCHEDULER_NOTICE_RETENTION` | `90d` | how long notices stay in the inbox |
| `OPEN_SCHEDULER_WEBHOOK_TIMEOUT` | `15s` | how long a webhook call may take |
| `OPEN_SCHEDULER_WEBHOOKS_ALLOW_PRIVATE_NETWORKS` | `false` | whether webhooks may call addresses of private networks |
| `OPEN_SCHEDULER_STREAM_MAX_AGE` | `15m` | how long a live stream stays open before the client reconnects |
| `OPEN_SCHEDULER_SECRET_KEY` | kept in the data folder | the key that seals the secrets the app stores; at least 32 bytes (see [The secret key](#the-secret-key)) |
| `OPEN_SCHEDULER_SECRET_KEY_OLD` | none | the previous key, while rotating |
| `OPEN_SCHEDULER_SETUP_CODE` | made at the first start | the first-run setup code; required with several processes (see [First run](#first-run)) |
| `OPEN_SCHEDULER_SESSION_IDLE` | `14d` | a session ends after this long without a request |
| `OPEN_SCHEDULER_SESSION_MAX` | `30d` | and after this long in any case; at least `SESSION_IDLE` |
| `OPEN_SCHEDULER_THROTTLE_ACCOUNT_ADDRESS` | `5/15m` | wrong passwords for one account from one address before it waits |
| `OPEN_SCHEDULER_THROTTLE_ACCOUNT` | `50/1h` | wrong passwords for one account from any address |
| `OPEN_SCHEDULER_THROTTLE_ADDRESS` | `100/15m` | failed sign-ins from one address, for any accounts |
| `OPEN_SCHEDULER_THROTTLE_EMAILS` | `3/1h` | emails to one address (verification, reset) |
| `OPEN_SCHEDULER_THROTTLE_INVITATIONS` | `100/1h` | invitations an organization sends |
| `OPEN_SCHEDULER_THROTTLE_SIGN_UPS` | `20/1h` | accounts made from one address without an invitation |
| `OPEN_SCHEDULER_THROTTLE_OIDC` | `300/10m` | sign-ins through a provider started from one address |
| `OPEN_SCHEDULER_SMTP_HOST` | none | the SMTP server; with it, `OPEN_SCHEDULER_SMTP_FROM` (the sender, such as `Scheduler <scheduler@example.com>`), and optionally `OPEN_SCHEDULER_SMTP_PORT` (`587`, `465` with `tls`, `25` with `none`), `OPEN_SCHEDULER_SMTP_SECURITY` (`starttls`, `tls` or `none`), `OPEN_SCHEDULER_SMTP_USERNAME` and `OPEN_SCHEDULER_SMTP_PASSWORD` (or `_FILE`). Set here, they win over what an instance admin saves in the app |
| `OPEN_SCHEDULER_OIDC_PROVIDERS` | none | OIDC providers to sign in with, as a JSON array (or `_FILE`), besides those an instance admin saves in the app |

The app refuses `OPEN_SCHEDULER_ROOT_PATH`, `OPEN_SCHEDULER_SERVE_OPENAPI` and `OPEN_SCHEDULER_CORS_HEADERS`, which
only the bare engine uses, and the engine's token settings, such as `OPEN_SCHEDULER_JWT_ISSUER`: the app signs people
in itself.

## First run

While no one has set the installation up, `app serve` makes a setup code, stores only its hash, and logs it:

```
Open Scheduler isn't set up yet: open http://localhost:8080/setup and enter the setup code 7KQ2-M9XA-3RTB-VW4P
```

Open that address: the setup screen asks for the code, your name, email and password, and the name of the first
organization. Or set up through the API; the request needs an `Origin` header with the public URL's origin, as every
write without a session does:

```sh
curl -X POST http://localhost:8080/api/app/v1/setup \
  -H 'Content-Type: application/json' -H 'Origin: http://localhost:8080' \
  -d '{"code": "7KQ2-M9XA-3RTB-VW4P", "name": "Ada Admin", "email": "ada@example.com",
       "password": "a long passphrase", "organization": "Acme"}'
```

That makes the instance admin (email verified) and the first organization, with the admin as its member and the owner
of its tenant, and signs them in. Setup happens once; afterwards the code is gone, and the request answers 409
`setup.done`. Wrong codes are throttled per address. If the request fails halfway (the database went away), the same
request again finishes what was recorded, with the user and organization of the first try.

The code is typed as it's shown, or in lower case, without the hyphens, or with `O` for `0` and `I` or `L` for `1`. A
restart makes a new code, and the old one stops working. To choose the code yourself, give `OPEN_SCHEDULER_SETUP_CODE`:
at least 16 characters of digits and letters but `I`, `L`, `O` and `U` (hyphens and spaces are ignored); it's never
logged. One way to make one:

```sh
python -c "import secrets; print(secrets.token_hex(10).upper())"
```

## The web app

`app serve` serves the web app at every path but `/api/…`, `/healthz` and `/readyz`: the setup screen at `/setup`,
sign-in and sign-up, invitations and the emailed links, the workspaces of each organization (timeline, calendar and
list), approvals, the person's bookings, notifications and the account's settings. It's English and German (the
person's choice, else the browser's languages) and works on a phone. It ships inside the app's wheel; in a checkout,
`just app-web` builds it (`js/app-web`, with Vite) into the package's `web_dist` folder, which git ignores. Rebuild it
after changing `js/`.

Each page names its organization in its address (`/o/<organization>/…`), and its requests say so too, so two tabs can
show two organizations at once. A page reads the session when it opens and the counts in the header (notifications,
approvals) every minute and when its tab comes back to the front; a workspace's views follow its changes live.

To work on the web app, `just app` starts the backend on fresh data in `.app-data/` (port 8080, no email, the setup
code `DEV0-DEV0-DEV0-DEV0`) and Vite's development server on `http://localhost:5173`, which proxies `/api` to the
backend without changing the origin: open it, set up, and the page reloads on every change to `js/app-web`. Restart it
for changes to Python or to the other JS packages.

`just e2e-app` runs the web app's end-to-end tests (`js/e2e/tests-app`): it builds the web app, serves it with
`app serve` on a free port and a fresh SQLite database, with a test identity provider and SMTP server
(`python/open-scheduler-app/tests/e2e_servers.py`), and drives Chromium on a desktop, in German and on a phone.

## Several processes

Behind a load balancer, every process must share:

- the database: PostgreSQL. Migrations run under an advisory lock, so processes starting together migrate once.
- the secret key: `OPEN_SCHEDULER_SECRET_KEY`, or the same data folder.
- the setup code, until setup is done: `OPEN_SCHEDULER_SETUP_CODE`. Without it each process makes its own code, and
  each start replaces the last one.

The jobs can run in the web processes (`RUN_JOBS=true`, the default; they share the work) or in a process of their
own: `OPEN_SCHEDULER_RUN_JOBS=false` for the web processes, and `open-scheduler app worker` with the same settings. A
worker also runs the housekeeping (ended sessions and used codes deleted) and never makes a setup code.

## Sessions

People sign in at `POST /api/app/v1/auth/login` and get a session cookie: `os_session`, or `__Host-os_session` over
https; `HttpOnly`, `SameSite=Lax`. A session ends after `OPEN_SCHEDULER_SESSION_IDLE` without a request, after
`OPEN_SCHEDULER_SESSION_MAX` in any case, and when its user signs out, resets their password or changes it (their
other sessions), or is disabled. `GET /api/app/v1/me/sessions` lists a user's sessions, and they can end each one.

- Every write with a session carries the session's CSRF token in `X-CSRF-Token`; the sign-in's answer and `GET
  /api/app/v1/session` give it.
- Every write without a session (sign-in, sign-up, password reset, setup) must come from the public URL's origin: its
  `Origin` header, or else its `Referer`.
- A request to the library's API (`/api/v1/…`) names the organization it acts in with
  `X-Open-Scheduler-Organization: <id>`; writes must, reads default to the session's current organization. Someone
  who isn't a member of it gets 403 `organization.not_member`, an instance admin too.

Sign-up is closed by default: people join through invitations, and an instance admin can open it (below).

Changing an account's email or second factor, making an API token, changing the password of an account with a second
factor, and every instance admin's write need a recent confirmation: `POST /api/app/v1/auth/confirm` with the password
(and, with a second factor, a code), after which they pass for ten minutes; otherwise they answer 403
`reauth.required`.

## Throttling

Guessing is slowed down before a password or a code is even checked. After the limits above, the answer is 429
`throttle.wait` with `Retry-After`. For an account from one address the wait doubles with each further failure, from
one minute up to an hour; for an account from anywhere it's a minute; for an address, 15 minutes. Someone who signed
in successfully from an address in the last 30 days keeps signing in from it while their account is under attack from
elsewhere. Codes (email verification, reset, invitations, setup) are limited per address the same way.

The address is the client's: behind a reverse proxy, set `OPEN_SCHEDULER_FORWARDED_ALLOW_IPS` to the proxy's address
(or addresses), so the app reads `X-Forwarded-For`. Otherwise every request seems to come from the proxy, and the
address limit soon makes everyone wait; the first time that happens the app logs a warning naming the setting.

The proxy must set `X-Forwarded-For` itself, replacing any the client sent. One that passes a client's own header on
lets the client choose its address, and with it the limits its guesses count against. With nginx:

```nginx
proxy_set_header X-Forwarded-For $remote_addr;
proxy_set_header X-Forwarded-Proto $scheme;
```

Without a proxy, leave the setting as it is: it trusts only `127.0.0.1`.

## Second factor

Anyone can add an authenticator app (TOTP) to their account. `POST /api/app/v1/me/totp` makes a secret and answers it
as text, an `otpauth://` link and a QR code; `POST /api/app/v1/me/totp/confirm` with a code from the app turns it on,
ends the account's other sessions, and answers ten recovery codes, shown once. Each recovery code works once, in place
of a code from the app; `POST /api/app/v1/me/recovery-codes` replaces them all, and `DELETE /api/app/v1/me/totp`
switches the second factor off.

With a second factor on, `POST /api/app/v1/auth/login` answers `{"status": "second_factor"}` and a short-lived pending
sign-in instead of a session; `POST /api/app/v1/auth/login/second-factor` with `{"code": …}` or
`{"recovery_code": …}` finishes it. Wrong codes count on the same limits as wrong passwords.

An organization's admins can ask for a second factor with `require_2fa` (`PATCH /api/app/v1/organization`): `off`,
`admins` or `everyone`. Someone it asks keeps signing in, but until they set one up the organization's data answers
403 `second_factor.setup_required`, and `GET /api/app/v1/session` says so.

Someone who lost their authenticator app and their recovery codes asks an instance admin, who switches the second
factor off (`DELETE /api/app/v1/instance/users/{id}/second-factor`, which emails the account), or someone with shell
access to the server: `open-scheduler admin disable-2fa --email E`. Either ends the account's sessions.

## API tokens

Integrations and assistants use API tokens instead of a session. `POST /api/app/v1/me/tokens` with a `name` makes one
for the organization the request acts in (or `organization_id`), `read_only` or not, ending at `ends_at` or never; the
answer holds the token (`osat_` and 43 characters), which nothing shows again. An organization's `token_max_days`
(`PATCH /api/app/v1/organization`) caps how long its tokens last. Someone has at most 100.

A request sends it as `Authorization: Bearer osat_…`, without a cookie or a CSRF token. A token is its user in its
organization: it reaches the library's API there with the user's permissions (a read-only one only reads), and of the
app's API only `GET /api/app/v1/me` and `GET /api/app/v1/organization/people`; anything else answers 403
`token.session_required`, and another organization 403 `token.other_organization`.

`GET /api/app/v1/me/tokens` lists someone's tokens by name and hint; `DELETE /api/app/v1/me/tokens/{id}` revokes one at
once. A token is also revoked when its user is disabled, leaves the organization or resets their password.

## Administering an organization

An organization's admins (the library's `tenant.admin` permission) manage it through `/api/app/v1/organization`, with
the organization's `X-Open-Scheduler-Organization` header:

- `GET`/`PATCH /api/app/v1/organization`: its name, `require_2fa`, `default_groups` (the groups new members join),
  `invitation_days` and `token_max_days`.
- `/api/app/v1/organization/members`: the members, their groups, second factor and last sign-in; `PATCH …/{id}` sets
  someone's groups, `DELETE …/{id}` removes them (their roles there go and their tokens there stop).
- `/api/app/v1/organization/groups`: groups to give roles to; `PUT …/{id}/members` sets who's in one.
- `/api/app/v1/organization/invitations`: an invitation emails a link that joins the organization with its groups and
  roles. An admin gives only what they hold: a group or role they couldn't give themselves is refused
  (403 `forbidden`), and an invitation whose inviter can no longer give all of it by the time it's accepted is refused
  as a whole (403 `invitation.not_allowed`): an admin invites again. `POST …/{id}/link` answers a new link for the
  admin to pass on themselves (the emailed one stops); accepting a passed-on link doesn't verify the email address.
  `DELETE …/{id}` withdraws one. An organization sends at most `OPEN_SCHEDULER_THROTTLE_INVITATIONS`.

An organization always keeps an admin: a change that would remove the last one (removing them, taking them out of the
group that makes them one) answers 409 `member.last_admin`. If an organization still loses all its admins (their
accounts disabled, say), an instance admin gives it one: `POST /api/app/v1/instance/organizations/{id}/owner` with a
`user_id` or an `email` (an owner invitation). Without an instance admin, `open-scheduler admin create` makes one first.

### The screens

The web app has the same, at `/o/<organization>/admin`: the user menu's "Administration" link, shown to whoever holds
`tenant.admin` in the organization (the library's `GET /api/v1/me` says so) or `workspace.admin` in one of its
workspaces (the workspaces' `actions` say where). Anyone else who opens the address reads that only the admins can.
Its sections come in three groups. **People**:

- **Organization**: the settings above. Default groups offer only groups set here: a group a provider syncs is
  shown, but can't be chosen.
- **Members**: searched and paged, with their groups, second factor and last sign-in (when and how). "Groups" changes
  someone's groups (a group a provider syncs stays as the provider set it); "Remove" asks first. Below them are the
  invitations, pending and ended: "Invite someone" sends one with groups and roles (in the whole organization or one
  workspace); without email the link shows at once, to pass on yourself. It's shown once: "New link" makes another,
  and the old one stops.
- **Groups**: each group's members and where they come from ("Set here" or a provider's name). A group's page adds
  and removes members, gives it roles, renames and deletes it. A group a provider syncs shows its members and name,
  but only its description and roles change here. Disabled members leave the group with the next change to its
  members, since only active members can be put in one: the page says so before.
- **Roles**: "Add missing preset roles" creates the six presets the organization doesn't have yet and brings the
  others up to date. A role's page sets its permissions: core's, then each plugin's, named by the plugin's text
  `<plugin>.permission.<rest>` (else by the permission's own name). It lists where the role is given, and deletes a
  role that isn't given anywhere any more.
- **Assignments**: every role given, to whom and where, filtered by where on the page; "Add an assignment" gives a
  role to a member, a group or everyone.

**Scheduling**:

- **Workspaces**: each workspace with its time zone. "New workspace" makes one empty, from an installed template or
  from "A template file" (one exported here, say); the template's parameters show with it, and "Check" tries it
  first, naming what it would leave out. A workspace's page changes its name, time zone and description, and
  "Download template" exports it as a file, with the tree's resources if asked, to make another from. Deleting a
  workspace takes everything in it, its bookings too, so it asks for typing its name first. Only the workspace's own
  admins change it. A workspace's page has its own sections, beside them:
  - **Settings**: the name, time zone and description, the template download and the deletion above.
  - **Tree**: its entries, resources and groups, as the server keeps them (any entry can hold others: site → lab →
    instrument). Each entry's actions rename a group, "Move up", "Move down", "Move into the entry above", "Move out"
    or "Remove" it (with everything under it; the resources themselves stay). Dragging an entry onto another puts it
    before that one, onto "Into …" last inside one, onto "At the end" last at the top. A resource is added by name,
    a group by its name, under the entry chosen in "Add under". The tree is read again after each change.
  - **Booking types**: a type's name, color, what it blocks, what happens when it conflicts, its granularity ("Whole
    days", half days, a step of minutes or any time), whether it needs approval, its privacy (a private type shows
    others only its label), its custom fields and its rules, from the rule kinds the server's plugins offer.
  - **Quotas**: a quota's booking types, unit, whose balance it keeps (the workspace's, each member's or each
    resource's), period, allowance and what happens when it's exceeded. A quota's page shows its Balances on a day
    (today in the workspace's zone at first), its grants and allowances, and "Compute usage again" from a date on.
  - **Blocked periods**: the current and coming ones by start, the past ones folded below. A period is all day (its
    first and last day) or from a start to an end, in the workspace's zone, for every booking type or the chosen
    types, every entry or the chosen entries, and refuses or warns about a booking that falls in it.
  - **Assignments**: the roles given in this workspace, and "Add an assignment" with the workspace fixed. Removing one
    asks first.
  - **Data**: the three CSV exports above, for this workspace only.
  - Then a workspace's settings panels that the server's plugins add.

  An admin of a workspace only (`workspace.admin` there, without `tenant.admin`) finds only **Workspaces** in
  Administration, and in it the workspaces they may see; each of the organization's other sections says that only
  its admins can open it. On a workspace's Assignments they give a role to a member or to everyone, since the
  organization's groups and members aren't theirs to read; a group's assignment reads "A group". The exports read
  what their own roles let them read.
- **Resource types**: a type's capacity unit and default, calendar and custom fields: each field's label, key, type
  (the core five, then the plugins' types), whether it's required or private, and a choice field's options, one per
  line (`value = label`).
- **Resources**: searched by name, filtered by type and paged. A resource's type, capacity and calendar (else its
  type's), the member it is, if it's a person (linking one needs `workspace.view_private` across the organization),
  and its type's custom fields, with the plugins' editors.
- **Calendars**: a calendar's parent and time zone; its working weeks (its own, each from a date on; the parent's; or
  "Open around the clock"); public holidays by country and region, with their categories, and "Move to a weekday
  when it falls on a weekend"; exceptions, closed or with their hours, each counting as part of a working day. Under
  the form, a month's working time day by day, with the reason a day is off.

**Integrations**:

- **Webhooks**: a webhook's URL, events (every event, all of a kind's or single ones), workspaces (every one or those
  chosen), private details or not, and whether it's on. Its "Signing secret" is shown once, when it's made, and again
  only when "Rotate the secret" makes a new one; the page keeps it nowhere. "Send a ping" tries the receiver out, and
  the recent attempts show below.
- **Plugins**: each plugin the server runs, its version and what it adds (permissions, field types, rule kinds,
  templates, notification channels, API endpoints, a user interface), and their settings panels for the
  organization.
- **Data**: CSV exports of a workspace's bookings over some days, the resources (every workspace's or one's) and a
  quota's balances on a day, in the screen's language. Without the `csv` plugin it reads "CSV exports are turned off
  on this server."

A refusal shows where it happened, in its row or its form. Giving or taking away more than you hold yourself is
refused with "You can only give or take away what you hold yourself." and taking away the last admin with
`member.last_admin`; nothing changes then.

## The instance admin

Instance admins (`instance_admin` on `GET /api/app/v1/session`) run the installation. They see every organization's
name and size and every account, but none of an organization's data unless they're its member. Their routes need a
session (never a token), and their writes a recent confirmation (403 `reauth.required`).

- `GET`/`PATCH /api/app/v1/instance`: `instance_name`; `sign_up` (`closed` or `open`: anyone may make an account,
  at most `OPEN_SCHEDULER_THROTTLE_SIGN_UPS` from one address); `organization_creation` (`instance_admins` or
  `everyone`).
- `/api/app/v1/instance/organizations`: lists them (`q`, pages); `POST` makes one with its owner, an account
  (`user_id`) or an address (`email`, an owner invitation whose link is answered too); `PATCH …/{id}` renames one or
  sets its `auto_join_domains`: an account that signs up with an address at exactly one of those domains (no
  subdomains) joins it, with its default groups, once the address is verified. The link proves the mailbox, not the
  account, so the verification must come with that account's session: without it the answer is 403
  `verification.sign_in_required` and the link keeps working after signing in. Only instance admins set the domains,
  so no organization can claim a mail provider's domain.
- `/api/app/v1/instance/users`: lists the accounts (`q`, pages); `PATCH …/{id}` sets `disabled` (their sessions end
  and their tokens are revoked, for good), `instance_admin` and `email_verified`. The last active instance admin
  can't be demoted, disabled or deleted (409 `instance.last_admin`).
- `POST /api/app/v1/instance/users/{id}/reset-link`: a link that sets the account's password, once, within an hour,
  as `open-scheduler admin reset-password` prints; the second factor is still asked for.
- `DELETE /api/app/v1/instance/users/{id}`: deletes the account, its memberships, sessions, tokens and roles; its
  bookings keep its id. Refused while it's an organization's last admin (409 `member.last_admin`, naming the
  organization).

### The screens

The web app has the same, at `/admin/settings`, `/admin/email`, `/admin/sign-in`, `/admin/organizations` and
`/admin/users`: the user menu's "Instance administration" link, shown to instance admins only (anyone else gets the
not-found page). Each write that the server answers with 403 `reauth.required` asks for your password (and second
factor), then is sent again; cancelling leaves the form as it was.

- **Settings**: the instance's name, sign-up and who creates organizations.
- **Email**: the environment's SMTP settings shown read-only, else the form (the password is never shown: leave it
  empty to keep it) and "Remove"; "Send a test email" sends one to you.
- **Sign-in**: each provider with its redirect URI to copy into the provider's settings. The environment's providers
  are read-only, and a saved one the environment replaces says "Replaced by the environment". The form's slug and
  issuer can't change once saved, and the client secret is write-only.
- **Organizations**: searched and paged; "New organization" makes one with its owner (a user, or an email whose
  invitation link is shown once); each can be renamed, get auto-join domains, one per line, and get another owner.
- **Users**: searched and paged; disable or enable, make or remove instance admin, mark the email verified, a reset
  link (shown once), remove the second factor, delete. Your own row can't be disabled, demoted or deleted, and the
  last instance admin is kept (`instance.last_admin`).

## Email (SMTP)

Without SMTP the app sends no email: invitations and password resets give admins links to pass on
(`POST /api/app/v1/organization/invitations/{id}/link`, `POST /api/app/v1/instance/users/{id}/reset-link`), new
accounts stay unverified until an instance admin verifies them, and nobody is offered notices by email.
`GET /api/app/v1/status` says whether emails go out (`smtp`).

Give the SMTP server in the environment (`OPEN_SCHEDULER_SMTP_HOST` and the others, above) or let an instance admin save
it: `GET`/`PUT`/`DELETE /api/app/v1/instance/smtp` (`host`, `port`, `security`, `username`, `password`, `from`). The
environment's settings win as a whole, and saving answers 409 `smtp.environment` while they're set. The password is
sealed with the secret key and never answered: only whether there is one. A username with `security: none` is refused
unless the host is this machine, since the password would cross the network in clear.

`POST /api/app/v1/instance/smtp/test` sends a test email to the calling admin, and only to them, at once: 200 once the
server took it, 409 `smtp.off` without SMTP, or 502 `smtp.failed` with the server's reply.

Every email is a job, so no request waits on the server. A temporary failure (a 4xx, a timeout, a dropped connection,
a refused login) is retried after 1, 10 and 60 minutes; a permanent one (a 5xx, a refused `STARTTLS`) gives up. A queued
email is sealed with the secret key until it's sent. An address whose local part isn't ASCII (`jürgen@…`) needs a
server that offers `SMTPUTF8`; domains are sent in their ASCII form. The app sends account emails (verification,
reset, invitations, a changed email or password, a removed second factor, a provider linked) in the account's
language, and notices to those who chose email for them.

## Notification preferences

Each member chooses, per organization, how they hear about each kind of notice: `GET`/`PUT
/api/app/v1/me/notifications`, in the organization the request names. The channels are `inbox`, `email.email` while
the installation sends email, and those of installed plugins; a `PUT` changes only the settings it gives (422 for a
kind or a channel there's no such of).

## Signing in with OIDC

People can sign in through any OpenID Connect provider. Give providers in `OPEN_SCHEDULER_OIDC_PROVIDERS` (a JSON
array, read-only in the app) or let an instance admin save them: `GET`/`POST /api/app/v1/instance/oidc-providers`,
`PATCH`/`DELETE …/{id}`. Saving reads the provider's discovery document, so a wrong issuer is noticed at once (422
`oidc.discovery_failed`). An environment provider wins over a saved one with the same `slug`, which is then listed as
`shadowed`. Deleting a provider deletes its sign-ins and makes its groups manual.

Register the app at the provider with this redirect URI, where `<slug>` is the provider's slug here:

```
<OPEN_SCHEDULER_PUBLIC_URL>/api/app/v1/auth/oidc/<slug>/callback
```

| Field | Default | What it does |
|---|---|---|
| `slug` | required | the provider's name in URLs: lowercase letters, digits and `-`; fixed once saved |
| `name` | required | what the sign-in button says |
| `issuer` | required | the provider's issuer URL, exactly as its discovery document gives it; https (http only on this machine); fixed once saved |
| `client_id`, `client_secret` | required, none | the app's registration there; without a secret the app is a public client (PKCE only) |
| `scopes` | `openid email profile` | the scopes asked for |
| `email_verified_claim` | `email_verified` | the claim that says the email is verified |
| `allow_sign_up` | `false` | whether someone without an account or an invitation gets one |
| `link_by_email` | `false` | whether a verified email at the provider signs in to the account with that email |
| `checks_second_factor` | `false` | the provider asks for a second factor itself, so the app doesn't, and `require_2fa` passes |
| `enabled` | `true` | whether the button shows and sign-ins work |
| `organization_id`, `default_groups` | none | the organization new accounts from this provider join, and its groups they join (else that organization's default groups) |
| `groups_claim`, `sync_groups` | none, `false` | the claim with the person's groups (a path such as `realm_access.roles` works), and whether a sign-in sets their membership of the organization's groups from it |

**Who gets in.** The app trusts only a verified email: a provider without one answers `oidc.email_unverified`. A
sign-in whose email has no account makes one only when the provider has `allow_sign_up`, an invitation for that email
is waiting, or an organization auto-joins its domain; otherwise `oidc.not_allowed` (ask for an invitation). An
account is never linked to a provider by its email unless the provider has `link_by_email`, the account's own email
is verified, and the account isn't an instance admin's (they link from their settings). An account with a password
or a second factor is linked only after its owner proves it: the sign-in stops at `/sign-in/link`, where
`POST /api/app/v1/auth/oidc/link` takes the password and, with a second factor, a code. Every link emails the account.

**Linking from settings.** `GET /api/app/v1/me/identities` lists someone's sign-ins at providers;
`POST /api/app/v1/me/identities/{slug}` (after a recent confirmation) answers the provider's address to link one, and
`DELETE …/{id}` removes one, except an account's last way to sign in (409 `identity.last_way`). An account without a
password confirms itself at a provider: `POST /api/app/v1/auth/confirm/oidc/{slug}` (`/auth/confirm` answers 409
`reauth.needs_provider` naming them), which asks the provider to sign the person in again.

**Confirming at a provider** needs the provider to say when the person signed in there: the ID token's `auth_time`,
within five minutes. The app asks with `prompt=login` and `max_age=0`. Keycloak and Authentik send it; Microsoft Entra
ID does once `auth_time` is added as an optional claim (below). Google supports neither `prompt=login` nor `max_age`,
so an account that signs in only through Google can't confirm there: it sets a password with a reset (or an instance
admin's reset link) and confirms with that. A sign-in through a provider counts as a recent confirmation in the same
way: only when its `auth_time` is that recent, never on a provider's session of hours ago.

**Groups.** With `sync_groups`, `groups_claim` and `organization_id`, each sign-in of a member of that organization
sets their membership of its groups that come from this provider, by name; groups not there yet are made, up to 100
per provider. Their members can't be set in the app (409 `group.synced`), and roles are given to them as to any group.
A group of the same name made in the app is left alone. A missing claim changes nothing (Entra ID leaves `groups` out
for someone in too many groups), and the last admin is never taken out of the group that makes them one.

Sign-ins through providers start at most `OPEN_SCHEDULER_THROTTLE_OIDC` times from one address.

### Keycloak

1. In the realm: **Clients** → **Create client**, type OpenID Connect, a client ID; turn on **Client authentication**
   and **Standard flow**; set **Valid redirect URIs** to the redirect URI above.
2. Copy the secret from the client's **Credentials** tab.
3. For groups: in **Client scopes** → `<client>-dedicated` → **Add mapper** → **By configuration** → **Group
   Membership**, with **Token Claim Name** `groups` and **Full group path** off; then `groups_claim: "groups"`.
4. The issuer is `https://keycloak.example.com/realms/<realm>`. Keycloak sends `email_verified` as each user's
   **Email verified** flag.

### Authentik

1. **Applications** → **Providers** → **Create** → **OAuth2/OpenID Provider**: client type **Confidential**, the
   redirect URI above (strict), and a **Signing Key**. Without a key Authentik signs with the client secret (HS256),
   which the app refuses.
2. Make an **Application** with that provider. The issuer is
   `https://authentik.example.com/application/o/<application-slug>/`, with its trailing slash.
3. Since 2025.10 Authentik's default `email` mapping sends `email_verified: false`, so the app refuses every
   sign-in. Add a scope mapping for `email` that says whether the address is verified (Authentik's guide
   "Verify email address" shows one), and use it in place of the default.
4. Authentik's `profile` scope sends `groups`: `groups_claim: "groups"`.

### Microsoft Entra ID

1. **App registrations** → **New registration**, accounts in this organizational directory only, a **Web**
   redirect URI as above. Under **Certificates & secrets** make a client secret.
2. The issuer is `https://login.microsoftonline.com/<tenant-id>/v2.0`.
3. Entra ID sends no `email_verified`. Under **Token configuration** add the optional ID-token claims `email`,
   `xms_edov` (true when the email's domain is verified by the tenant) and `auth_time`, and set
   `email_verified_claim: "xms_edov"`.
4. For groups, Entra ID sends group ids, not names. Give the app roles instead (**App roles**, assigned to groups in
   **Enterprise applications**) and set `groups_claim: "roles"`: the app's groups are named after the roles.

### Google

1. In the Google Cloud console set up the OAuth consent screen, then **Credentials** → **Create credentials** →
   **OAuth client ID** → **Web application**, with the redirect URI above under **Authorized redirect URIs**.
2. The issuer is `https://accounts.google.com`. Google sends `email_verified`, no groups, and no `auth_time`, so
   people confirm with a password here (above).

## Offboarding

Someone removed at the provider keeps what they have here: their session and API tokens live until they end, or
until they're disabled in the app. When someone leaves, disable them here too (`PATCH
/api/app/v1/instance/users/{id}` with `disabled`, or remove them from the organization), or keep sessions short
(`OPEN_SCHEDULER_SESSION_IDLE`, `OPEN_SCHEDULER_SESSION_MAX`). The provider can't end sessions here yet.

## The secret key

The app seals the secrets it stores (second-factor secrets, the SMTP password and providers' client secrets an
instance admin saves, queued emails) with a key. Unless
you give `OPEN_SCHEDULER_SECRET_KEY`, `app serve` or `app migrate` makes one at the first start and keeps it in the data
folder as `secret-key` (mode 0600). The database records the key's fingerprint, and the app refuses to start with
another key ("the database was set up with another secret key"), so a wrong folder or a lost key is noticed at once.

- **Back it up** with the database: a restored database needs its key.
- **To rotate:** move the key to `OPEN_SCHEDULER_SECRET_KEY_OLD`, set a new `OPEN_SCHEDULER_SECRET_KEY`, and run
  `open-scheduler app rotate-secrets`, which seals everything with the new key in one transaction. The app runs
  meanwhile (it warns that the database still uses the old key); afterwards the old key can go.

## When you're locked out

These commands act on the database directly, for someone with shell access to the server, with the app's settings in
the environment:

| Command | Does |
|---|---|
| `open-scheduler admin list` | lists the instance admins |
| `open-scheduler admin create --email E --name N` | makes an instance admin and prints a link to set their password |
| `open-scheduler admin reset-password --email E` | prints a link to set a new password |
| `open-scheduler admin disable-2fa --email E` | switches off the account's second factor and its recovery codes, and ends its sessions |

A printed link works once, within an hour, and its code is in the part after `#`, which browsers never send to a
server. Without email (until part E) the app logs `email not sent (no SMTP)` where it would send one, without the
link: use these commands to give people links.

The other commands: `open-scheduler app serve`, `open-scheduler app migrate`, `open-scheduler app worker` and
`open-scheduler app rotate-secrets`, above.

## Memory

Passwords are hashed with argon2id, which uses 64 MiB for each hash or check, by design: that's what makes guessing
slow. The app runs at most four at once and makes further sign-ins wait their turn, so hashing needs up to 256 MiB on
top of the rest. Give the app at least 512 MiB.

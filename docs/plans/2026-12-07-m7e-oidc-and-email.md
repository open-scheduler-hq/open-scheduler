# M7 Part E: OIDC and Email Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Execution method chosen by the owner:** native (implemented in one session). A sub-agent on the Fable model
> reviewed this plan before it was committed. After the last task, another reviews and tests the whole batch
> thoroughly, **before anything is committed**. The findings are fixed, and only then is the batch committed to `main`
> and pushed.

**Goal:** Part E of M7, on top of parts C and D's app package `python/open-scheduler-app`. It covers:
- email over SMTP: the settings (environment or saved by an instance admin), sending as jobs with retries, every
  account email in English and German, from Jinja2 templates;
- the email notification channel and each person's notification preferences;
- OIDC sign-in with any provider: the providers (environment or saved), the authorization code flow with PKCE,
  identities and linking, sign-up through a provider, re-authentication through one, and groups from the provider.

It covers spec §1.4 done-when 11–12, §4.2's `SMTP_*` and `OIDC_PROVIDERS`, §4.4's `osa_oidc_provider`,
`osa_identity`, `osa_notification_pref` and the session's "whether the second factor passed", §5.3's re-authentication
through a provider, §6.1's `/status` and OIDC rows, §6.2's `/me/identities` and `/me/notifications`, §6.5's
`/instance/smtp` and `/instance/oidc-providers`, §7, §8, §12's OIDC and email items and §13's lines for this part.
Revised after its independent review (2026-12-07). The web app (the pages these flows land on) is part F.

**Architecture:**

- **Email is a job.** The outbox part C built (`Outbox.send`, called after the request's write commits) gains an
  SMTP form: it seals the message into the app's table `osa_email` (codes in links are secrets) and queues an
  `email.send` job on the library's queue, in the reserved tenant `instance` (spec §6.5), in a lane of its own. The
  app's built-in plugin `email` runs the job: it opens the message, renders it, sends it with `smtplib` under a total
  deadline, and deletes the row; a temporary failure is retried after 1, 10 and 60 minutes. A request never waits on
  SMTP, but the admin's test email, which is the point.
- **One renderer.** Every email, account emails and notices alike, is one Jinja2 layout (HTML and text, autoescaped)
  filled with texts from the app's message files (`en.json`, `de.json`), in the recipient's language.
- **The email channel** (`email.email`) is the same plugin's: the library hands it a notice for a recipient, and it
  sends at once inside the library's delivery job, which owns the retries. **Preferences** are the app's table, read
  by `AppHooks.notice_channels`.
- **OIDC is ours** (spec decision 5): the library's discovery and key fetching (`DiscoveredKeys`, `default_fetch`),
  PyJWT for the signature, and our checks of every claim. A login record (a one-time code whose code *is* the
  `state`) holds the PKCE verifier and the nonce, sealed, for 10 minutes; a cookie names it. The callback resolves the
  identity to an account by §7.3's rules and signs in through part D's `start_session`, so the second factor applies.
- **The provider is untrusted input.** Every value from it is bounded and checked before use; an identity is bound to
  the provider's slug *and* issuer; a refusal lands on the sign-in page with a public code and logs the reason, never
  a token. One catch-all turns anything unexpected in the callback into `oidc.failed`, never a 500.

**Tech Stack:** Python 3.11+, FastAPI, Starlette, SQLAlchemy 2.1, Alembic, the standard library's `smtplib`,
`email.message`, `email.policy`, `ssl`, `socketserver` and `http.server` (the tests' servers), PyJWT and
`cryptography` (already the library's), Jinja2 (new: BSD-3-Clause, spec decision 13), pytest, Hypothesis. No JS.

**Spec:** `docs/specs/2026-12-06-m7-app.md`: §1.4 done-when 11–12, §4.2, §4.3, §4.4, §4.5 (the password-changed
email), §5.1, §5.3, §6.1, §6.2, §6.3, §6.4 (synced groups, the last admin), §6.5, §7, §8, §2.6–§2.7, §12, §13, §14, §15
decisions 5, 13, 18. Also M6 §2.2–§2.3 (discovery, keys, claim paths), M4 §4 (jobs), and parts C and D's plans and
ledgers for the conventions they set.

## Global Constraints

- **A host like any other:** the app imports only the library's public modules (`open_scheduler.identity.keys` is
  public: M6 documents `DiscoveredKeys` and `default_fetch` there). What it lacks goes into the library first, in Task
  1, with a test in the library's suite.
- **Every app query names the organization** it reads, or is about the installation or the user themselves. An
  isolation probe for every new route in `tests/api/test_isolation.py`'s `CHECKS`.
- **Secrets are never stored as given** (§4.4): OIDC client secrets, the saved SMTP password and queued emails (their
  links carry codes) are sealed with the secret key and re-sealed by `rotate-secrets`; a login record's verifier and
  nonce are sealed too, but not rotated (they live 10 minutes; a record the rotation made unreadable is `oidc.expired`).
  The `state` and the pending link's code are stored as SHA-256 hashes. No secret, token, code or recipient address in
  a log line, an exception's text (a failed job's error is stored), a URL's query or a `repr`.
- **Never two writers:** no library write inside an app write or the reverse; network calls (SMTP, the provider) and
  argon2 run with no transaction open.
- **Unverified emails are trusted for nothing** (§14, decision 18 of the spec): no linking, no invitation, no
  auto-join, no notice email; an account whose own email is unverified links no identity.
- **Same answers** (§4.5, §5.5): nothing this part adds tells whether an email has an account to someone who hasn't
  proved they own that email.
- **Both databases:** every test runs on SQLite and PostgreSQL (`just test-pg`).
- **Problems** use the library's shape; every new code is in `errors.CODES`; a 422 about fields is `validation_failed`
  with the items.
- **Style:** ruff, pyright strict, 120 columns, docstrings as parts C and D's; a guide phrase the docs test checks
  stays on one line.
- **No commit and no push** until the Fable review of the whole part and its fix pass.

## Decisions made while planning (ledgered as rulings in Task 1)

1. **Scope.** As the goal above. Beyond the spec, and needed by it: re-authentication through a provider for accounts
   without a password (§5.3 names it; part D left 409 `reauth.needs_provider`), the "password changed" email (§4.5;
   part C planned it, nobody queued it), an "identity linked" email (decision 21), an organization's `language` (§8.2
   names it; §6.4's settings lacked it), `DELETE /instance/smtp`, `email_verified_claim` (decision 11) and
   `safe_next` (§6.1's rule, which no route needed until now).
2. **The library gains** (Task 1): `Delivery.tenant_id` (a channel links into the notice's organization and reads the
   host's own data for it); `open_scheduler.identity.claim_value(claims, path)`, the claim reader M6's `groups_claim`
   uses (an exact name first, else a dotted path), public so a host reads a provider's `groups_claim` the same way.
3. **`osa_email`** (id, kind, sealed message, created at): the queued message, sealed under
   `EncryptedColumn("osa_email", "message")` (in `ENCRYPTED`, so `rotate-secrets` re-seals it); the library's job holds
   only `{"email_id"}`. The job deletes the row once sent or given up; housekeeping deletes rows older than 7 days.
4. **The outbox** decides at send time: with SMTP set (environment or saved) and the `email` plugin active,
   `JobOutbox.send` writes the row (an app write), then queues the job (a library write,
   `Scheduler.session("instance", APP_USER)`, `plugins.queue`), each committing on its own; otherwise it logs as
   today. A failure of either is logged without the address, and the request's answer stays (part C's rule).
   `OutgoingEmail` gains `to_name` and `organization_id` (for the display name and the organization's language).
5. **Sending** (`mail/smtp.py`): `smtplib` with `local_hostname` set (`PUBLIC_URL`'s host, so no DNS lookup), a 30 s
   socket timeout and a **total deadline of 60 s** (a watchdog timer closes the socket, as the library's
   `delivery.post` does), so a server trickling bytes can't hold a job past its 5-minute lease and send twice.
   `security`: `starttls` (permanent failure when the server doesn't offer it), `tls` (`SMTP_SSL`) or `none`; TLS with
   the state's `tls()` context (default `ssl.create_default_context()`; tests trust a test CA); `login` when a username
   is set. Addresses: the domain IDNA-encoded for the envelope and the headers; a non-ASCII local part needs the
   server's `SMTPUTF8` (permanent failure otherwise). A 5xx to `MAIL`, `RCPT` or `DATA` and a refused `STARTTLS` or
   `SMTPUTF8` are permanent; anything else (4xx, a timeout, a dropped connection, a refused login) is temporary. Every
   failure leaves as `SendFailed(permanent, reply)` whose text holds the reply code and the server's first line with
   addresses removed, never the message.
6. **The job** `email.send`: `lane` `"send"` (one SMTP conversation at a time per process' tenant `instance`, so a dead
   server holds one worker thread, not all four), retries 1, 10 and 60 minutes. A temporary failure retries; a
   permanent one gives up and deletes the row; SMTP switched off meanwhile retries (an admin may be changing it) until
   the last attempt, then gives up.
7. **Rendering:** `mail/messages/{en,de}.json` hold `<kind>.subject`, `<kind>.intro`, `<kind>.action` (a button's
   label, when the kind has a link), `<kind>.outro`, with `{name}` placeholders filled from the message's values, and
   the layout's own texts; picked with the library's `i18n.pick`. Jinja2 renders `layout.html` (autoescape on,
   `StrictUndefined`) and `layout.txt`. The language: the message's `locale` (the recipient's setting), else its
   organization's `language`, else English. A test checks every kind in `outbox.KINDS` has every text in both
   languages, and the code queues no other kind.
8. **Headers** (`mail/render.py`'s `build`): `EmailMessage` with `policy.SMTP` (`policy.SMTPUTF8` for a non-ASCII local
   part); `From` the setting; `To` the recipient's display name and address; `Subject`; `Date`; `Message-ID` at the
   sender's domain; `Auto-Submitted: auto-generated`; `multipart/alternative` (text, then HTML), UTF-8, no images.
   Every display name and the subject have control characters (C0, C1, U+2028/2029) replaced by spaces and are cut to
   200 characters, so nothing a user or a provider typed can add a header.
9. **SMTP settings.** The environment (`OPEN_SCHEDULER_SMTP_HOST`, `_PORT` (default 587, 465 with `tls`, 25 with
   `none`), `_SECURITY` (default `starttls`), `_USERNAME`, `_PASSWORD`(`_FILE`), `_FROM`, required with `_HOST` and
   checked as the API's) wins as a whole over the saved settings (`osa_setting` key `smtp`; the password sealed as a
   field of its JSON under a fixed row id, re-sealed by `rotate-secrets` through a list `SEALED_SETTINGS`). A username
   with `security: none` is refused unless the host is a loopback address (a password in clear over a network).
   `GET /instance/smtp` → `{source: environment|saved|none, host, port, security, username, password_set, from}`;
   `PUT` saves (the password write-only: absent keeps it, `null` removes it; 409 `smtp.environment` while the
   environment sets SMTP); `DELETE` removes the saved settings; `POST /instance/smtp/test` sends a test email **to the
   calling admin only**, synchronously, under decision 5's deadline: 200, 409 `smtp.off`, or 502 `smtp.failed` with the
   reply code. `/status.smtp` and the outbox read one function, `smtp_config(state)`, which is None while the `email`
   plugin is disabled (`DISABLED_PLUGINS`); the saved settings are cached for 10 s.
10. **The email channel** sends a notice to a recipient who is a member of the notice's organization, active, with a
    verified email, while SMTP is set; otherwise it delivers nothing (no error, no retry). Its retries are 1, 10 and
    60 minutes (not the webhook schedule the declaration defaults to). The email: the notice's title as the subject;
    its lines; a button to the booking (`<PUBLIC_URL>/o/<organization_id>/bookings/<booking_id>`, or `…/series/<id>`),
    or to the inbox (`<PUBLIC_URL>/o/<organization_id>/inbox`) for a notice without one; a footer link to
    `<PUBLIC_URL>/o/<organization_id>/settings/notifications`, also in `List-Unsubscribe`. These paths are new to the
    spec (§9.2 names screens, not paths): part F's plan must serve them; the ledger says so. The recipient's language
    and time zone: theirs, else the organization's language and UTC.
11. **OIDC providers** (`osa_oidc_provider`) and the environment's (`OPEN_SCHEDULER_OIDC_PROVIDERS`(`_FILE`), a JSON
    array of the same objects, client secrets inline, read-only) are one list. Fields as §7.1, plus
    **`email_verified_claim`** (default `email_verified`), the claim that says the email is verified: Microsoft Entra ID
    sends no `email_verified`, but sends `xms_edov` (the email's domain is verified by its owner) when configured; an
    admin names that. No setting trusts an email unconditionally. A `slug` is `^[a-z0-9][a-z0-9-]{0,39}$`, unique
    across both sources, and a saved provider's slug **and issuer** are fixed once made (to point a slug at another
    issuer, delete it and make a new one): identities and synced groups name them. An environment provider whose slug a
    saved one also has wins; the saved one is listed as `shadowed` and refused sign-ins, and the start logs it. The
    issuer is https, or http on a loopback host (local development, part F's tests). Saving a provider reads its
    discovery document through the state's fetch (422 `oidc.discovery_failed`, saying why: unreachable, not JSON,
    another issuer). Its `default_groups` are checked as an organization's (that organization's, manual). Deleting one
    deletes its identities and turns its synced groups into manual ones.
12. **Discovery** per provider: a `DiscoveredKeys` kept in the state by (slug, issuer), with the state's fetch,
    `clock` and `monotonic` (so tests can move past `FETCH_EVERY`). Its `metadata()` gives `authorization_endpoint`,
    `token_endpoint`, `userinfo_endpoint` (optional), `id_token_signing_alg_values_supported` (default `["RS256"]`),
    `token_endpoint_auth_methods_supported` (default `["client_secret_basic"]`) and `code_challenge_methods_supported`;
    each endpoint must pass the issuer's URL rule. A document that lists PKCE methods without `S256` refuses the start.
13. **Fetching:** the app's `Fetch` protocol is `default_fetch`'s signature (`url, *, form=None, headers=None,
    deadline_s, limit`); `create_app(..., fetch=)` takes one, default `default_fetch` (10 s, 1 MiB).
14. **The token exchange:** `client_secret_basic` (RFC 6749 §2.3.1: id and secret form-encoded, then Basic), or
    `client_secret_post` when the provider supports only that; a provider without a secret is public (`none`, PKCE
    only). An error answer's `error` field becomes the logged reason.
15. **The ID token** (PyJWT): its `alg` must be one the document lists **and** asymmetric (`RS*`, `PS*`, `ES*`,
    `EdDSA`): never `none`, never HMAC, whatever the document lists; keys from `DiscoveredKeys.candidates(kid, alg)`
    that `fits`; `iss` the provider's issuer; `aud` holding the client id; `azp` the client id when present, and
    required with several audiences; `exp`, `iat` (not in the future) with 60 s leeway; `nonce` equal (constant time);
    `sub` 1–255 characters; `exp`, `iat`, `sub`, `aud`, `iss` and `nonce` required (PyJWT's `require`), each missing
    one refused. A signature no key matches notes the failure, so new keys are fetched. For re-authentication,
    `auth_time` is required and at most 5 minutes old (decision 22).
16. **Claims, bounded, and the email from one place:** `email` and its verification come **from the same document**:
    the ID token's when it has `email` (its `email_verified_claim` absent → unverified), else userinfo's, both. Userinfo
    (its `sub` must be the token's) is read when the token lacks the email, the name or the groups claim; when it fails,
    a missing email fails the login (`oidc.unavailable`), a missing name or groups claim doesn't (the groups then count
    as absent). `email` through part C's `check_email`; verified when the claim is `true` or `"true"`; the name: `name`,
    else `given_name` + `family_name`, else `preferred_username`, else the email's local part, cut to 100 characters
    with control characters removed; `locale` used once, at sign-up, when it's a language the app has; groups: absent
    (no claim, or not a string or a list) is not the same as empty; a list reads at most 1,000 entries, each a valid
    group name, others skipped.
17. **The login record:** a one-time code of kind `oidc_login` whose code is the `state` (128 bits, hashed), 10
    minutes; its row id made first (`codes.record(..., record_id=)`), so `data` can hold the provider's slug and
    issuer, `next`, the purpose (`sign_in`, `link`, `confirm`), the session's id hash for `link` and `confirm`, and
    `secrets` (verifier and nonce, sealed with that row id; `osa_one_time_code.data` is not in `ENCRYPTED`: it's JSON,
    and these live 10 minutes). The cookie: `__Host-os_oidc` over https, `os_oidc` over http, `HttpOnly`,
    `SameSite=Lax` (the provider's redirect is a cross-site navigation), `Path=/`, `Max-Age=600`, holding the record's
    id. A start reached at another host than `PUBLIC_URL`'s redirects to `PUBLIC_URL` first, so the cookie and the
    callback share a host (`localhost` and `127.0.0.1` differ).
18. **The callback** refuses unless: the cookie names an unused, unended `oidc_login` record; the path's slug is the
    record's provider, still with the record's issuer, enabled and not shadowed; the provider sent no `error` (its
    code, `[A-Za-z0-9._-]{1,64}`, is shown, nothing else); the `state`'s hash matches; the record is claimed by a
    conditional `UPDATE` (a replay loses). Then, with no transaction open: the exchange, the ID token, userinfo. Every
    refusal redirects to `PUBLIC_URL` + the landing path with `oidc_error=<code>` merged into its query (`/sign-in` for
    a sign-in, the record's `next` for linking and confirming) and logs the precise reason; the login cookie is
    cleared. A catch-all (any exception, `IntegrityError` from a race included) logs and lands on `oidc.failed`. Public
    codes: `oidc.failed` (state, nonce, token, signature, any claim, anything unexpected), `oidc.expired`,
    `oidc.provider_error`, `oidc.unavailable`, `oidc.not_allowed` ("ask for an invitation"), `oidc.email_unverified`,
    `oidc.link_from_settings`, `identity.taken`, `user.disabled`, `throttle.wait`.
19. **Resolving an identity** (§7.3), for a sign-in, in this order, so the answers tell nobody which emails have
    accounts:
    - a known (provider slug, issuer, `sub`) is its account (disabled: `user.disabled`); its stored email and last use
      are updated, never the account's email;
    - no email, or an unverified one → `oidc.email_unverified`, whether or not an account has it;
    - a verified email of an account: the provider must have `link_by_email` (`oidc.not_allowed` otherwise, the same
      answer as for a stranger); never an instance admin's (`oidc.link_from_settings`); never an account whose own
      email is unverified (`oidc.not_allowed`: it may be a squatter's); an account with a password or TOTP links only
      after its owner proves it (decision 20); one with neither links now;
    - a verified email of no account: a new account when the provider has `allow_sign_up`, an unaccepted invitation is
      for that email, or an organization auto-joins its domain (`oidc.not_allowed` otherwise). It has no password, its
      email is verified, and it joins: each invitation's organization through **part D's whole acceptance**
      (`check_grants` as the inviter, `forget_leftovers`, `bootstrap_owner` for an owner invitation, `accept`, `assign`
      after the commit, the invitation's codes used up; one that fails is skipped and logged); the auto-joining
      organizations (part D's `auto_join`); and the provider's `organization_id` with the provider's `default_groups`,
      else that organization's.
20. **Proving an account before linking:** the callback makes a pending link (kind `oidc_link`, 10 minutes, a fresh
    random code, only its hash stored; `data`: provider slug, issuer, `sub`, email, account, `next`), sets the
    cookie `__Host-os_link`/`os_link` to that code (the login cookie is cleared) and redirects to
    `/sign-in/link?next=…`; `POST /auth/oidc/link {password?, code?, recovery_code?}` (the app's `Origin`, as sign-in;
    counted on `account_keys`) needs the password if the account has one and a code if it has TOTP, links the identity
    (409 `identity.taken` if it was linked meanwhile), sends the "identity linked" email, and signs in with that proof.
    Ending all of an account's sessions (a reset, a password change) ends its pending links too.
21. **Linking from settings:** `POST /me/identities/{slug}` (re-authenticated; 409 `email.unverified` while the
    account's email is unverified; 409 `identity.exists` when it has one at that provider) answers `{redirect}` and sets
    the login cookie; the callback links to the record's session's user only, and only while that session is the one
    in the cookie. Every link sends the account an "identity linked" email (`identity_linked`). `GET /me/identities`;
    `DELETE /me/identities/{id}` (re-authenticated, §5.3): 409 `identity.last_way` when the account has no password and
    no other identity at an enabled provider. Identities are unique per (provider, issuer, `sub`) and per (account,
    provider, issuer).
22. **Re-authentication through a provider:** `POST /auth/confirm/oidc/{slug} {code?, recovery_code?}` (with a
    session): the user must have an identity there (409 `identity.not_linked`); with TOTP (unless the provider checks
    it) the code is checked and claimed now; answers `{redirect}`, whose authorization URL asks `prompt=login` and
    `max_age=0`. The callback requires `auth_time` within 5 minutes, the same session in the cookie and that account's
    identity, then sets `reauthenticated_at`. `POST /auth/confirm` for an account without a password answers 409
    `reauth.needs_provider` naming the providers it can use.
23. **The second factor:** a sign-in through a provider goes through `start_session` (`how` = `oidc:<slug>`; the `how`
    columns widen to 64), so an account with TOTP gets part D's pending sign-in: the callback sets its cookie and
    redirects to `/sign-in/second-factor?next=…`. A provider with `checks_second_factor` passes
    `provider_checked=True`: no code is asked, and the session's new column `second_factor_by_provider` makes
    `require_2fa` pass for that session (spec §4.4's "whether the second factor passed").
24. **Groups from the provider** (§7.4): with `sync_groups`, a `groups_claim` and an `organization_id`, a sign-in of a
    member of that organization (after any pending link is proven, never before) sets their membership of its groups
    whose `source` is `oidc:<slug>`. An absent claim changes nothing (logged): Entra ID leaves out `groups` past its
    overage limit, and a broken mapper does the same. A list cut at 1,000 adds but removes nothing. Missing groups are
    made with that source while the provider has fewer than 100 there (more are logged and skipped); a manual group of
    a claimed name is left alone (logged); leaving a group that would leave nobody holding `tenant.admin` is skipped
    and logged (part D's `keep_an_admin`, under the organization's lock). A group whose source names a provider that no
    longer exists is treated as manual (its members can be set again), without being rewritten.
25. **Throttling:** a start counts on a fixed window per address (`OPEN_SCHEDULER_THROTTLE_OIDC`, default 300 per 10
    minutes: an office behind one address signs in at 09:00); past it the start lands on
    `/sign-in?oidc_error=throttle.wait`.
26. **`--check` and errors:** `serve --check` lists the providers by slug and issuer, never a secret; no setting's
    `repr` and no `SettingsError` holds a client secret or the SMTP password.
27. **Preferences** (`osa_notification_pref`: organization, user, kind, channel, enabled; primary key the first four;
    a foreign key to `osa_membership` with `ON DELETE CASCADE`, so a removed member's preferences go) store only what a
    person changed. A kind's channels default to on, but `email.email` to the kind's `email_default`. Every channel is
    listed: `inbox`, `email.email` while SMTP is set, and other plugins' channels (`scheduler.plugins.channels`), so the
    app never switches off a plugin's channel it doesn't know. `GET /me/notifications` (in the request's organization)
    → `{channels: [name], kinds: [{kind, email_default, channels: {name: bool}}]}` (kinds from
    `scheduler.plugins.notice_kinds`); `PUT /me/notifications {settings: [{kind, channel, enabled}]}` (unknown kind or
    channel: 422). `AppHooks.notice_channels(tenant_id, user_id, kind)` answers the enabled ones (never `email.email`
    without SMTP); `AppHooks` gains `attach(state)` (it's made before the state), and reads one row set per call.
28. **The test identity provider** (`tests/oidc_provider.py`): keys made in the test (RSA 2048, P-256), a discovery
    document, a JWKS, a token endpoint that **checks the PKCE verifier against the challenge (S256)**, the code, the
    redirect URI and the client's authentication, and userinfo; answered through the app's `Fetch`. It "approves" an
    authorization URL into a callback query, and has knobs for every refusal of decision 18. Part F wraps it in an HTTP
    server for the browser. One test of the deadline and the size limit runs `default_fetch` against a real loopback
    `http.server` that hangs or answers too much.
29. **The test SMTP server** (`tests/smtp_server.py`): a `socketserver.ThreadingTCPServer` thread on `127.0.0.1:0`
    speaking `EHLO` (with or without `STARTTLS`, `SMTPUTF8`, `AUTH`), `AUTH PLAIN`/`LOGIN`, `STARTTLS` and implicit TLS
    (a certificate made in the test; the app's `tls` factory trusts its CA), `MAIL`, `RCPT`, `DATA`, `RSET`, `NOOP`,
    `QUIT`; it keeps the messages (raw and parsed), and can answer a chosen reply to a chosen command, stall, or drop.
30. **Emails this part adds:** `password_changed` (after `POST /me/password` and a reset), `identity_linked`,
    `smtp_test`, `notice` (the channel's). Invitations (queued in `api/routes_organization.py` and
    `api/routes_instance.py`) are sent in the organization's language.

## Review Focus

- A provider that is slow, down, or answers garbage mid-flow (discovery, JWKS, token endpoint, userinfo): the callback
  answers within the fetch deadline and lands on `oidc.unavailable` or `oidc.failed`, never a 500, never a hung
  worker thread. (Tasks 10, 12)
- Names, emails and subjects with non-ASCII text, line breaks, control characters or 10,000 characters, from a user or
  a provider: the email is valid (IDNA domains, RFC 2047 names, `SMTPUTF8` only when needed) and no input adds a
  header. (Tasks 4, 5)
- A groups claim that is absent, truncated, or full of junk: no member loses a group because of it. (Task 14)
- A provider re-pointed, edited, disabled, shadowed or deleted while someone is mid-login or has identities: no
  account is reached through another issuer; a passwordless account that lost its provider can still reset its
  password. (Tasks 9, 12, 13)
- An SMTP server that refuses one command, drops the connection in `DATA`, trickles bytes, or is switched off
  between queueing and sending: retried or given up as decisions 5–6 say, within the deadline, never sent twice
  after a success. (Tasks 5, 6)

---

### Task 1: Ledger, the library's two additions, Jinja2, `safe_next`

**Files:**
- Create: the ledger `.superpowers/sdd/2026-12-07-m7e-oidc-and-email/progress.md`
- Modify: `python/open-scheduler/src/open_scheduler/plugins/declarations.py` (`Delivery.tenant_id`),
  `python/open-scheduler/src/open_scheduler/service/notices.py` (fills it),
  `python/open-scheduler/src/open_scheduler/identity/tokens.py` (`_claim` → `claim_value`),
  `python/open-scheduler/src/open_scheduler/identity/__init__.py` (export), `docs/getting-started.md`,
  `python/open-scheduler-app/pyproject.toml` (Jinja2 `>=3.1.6,<4`), `uv.lock`
- Create: `python/open-scheduler-app/src/open_scheduler_app/paths.py`
- Test: the library's notice channel test and `tests/identity/test_tokens.py`; the app's `tests/test_paths.py`

**Interfaces:**
```python
# open_scheduler.plugins.Delivery gains (after notice_id):
tenant_id: str
# open_scheduler.identity
def claim_value(claims: Mapping[str, object], path: str) -> object: ...  # exact name, else a dotted path; else None
# open_scheduler_app.paths
def safe_next(value: str | None) -> str   # "/…": not "//", no backslash, no control character or space-like
                                          # character, no scheme, at most 2,000 characters; else "/"
def landing(public_url: str, path: str, **query: str) -> str   # PUBLIC_URL + path, `query` merged into its query
```

- [ ] **Step 1:** Write the ledger's first line and decisions 1–30 as `Task 1: Ruling:` lines, and the note for part F
  (decision 10's paths, `/sign-in/link`, `/sign-in/second-factor?next=`, `oidc_error`).
- [ ] **Step 2: failing tests.** A test channel's `Delivery` carries the notice's tenant; `claim_value` reads
  `{"a": {"b": ["x"]}}` at `a.b`, prefers an exact name holding a dot, answers None through a non-object;
  `safe_next` for `None`, `""`, `/`, `/a?b#c`, `//evil`, `/\\evil`, `/\t/evil`, `https://evil`, `javascript:x`,
  `/a\nb`, a 2,001 character path, `/%2F%2Fevil` (kept: it's one path); `landing` merges `oidc_error` into
  `/x?a=1#f` as `/x?a=1&oidc_error=…#f`.
- [ ] **Step 3:** run them: FAIL (no field, no export, no module).
- [ ] **Step 4:** implement; `uv add --package open-scheduler-app 'jinja2>=3.1.6,<4'`; getting-started names
  `tenant_id` and `claim_value`.
- [ ] **Step 5:** the library suite and the app suite: PASS. Ledger `Task 1: complete`.

### Task 2: Tables, the migration, codes, sealing, the organization's language

**Files:** Modify `storage/models.py`, `codes.py`, `secrets.py`, `cli.py` (`rotate-secrets`), `org_settings.py`,
`api/schemas.py`, `api/routes_organization.py`, `housekeeping.py`, `sessions.py` (ending pending links); Create
`storage/migrations/versions/osa_0003_oidc_email.py`; Test the migration test, `tests/test_codes.py`,
`tests/test_secrets.py`, `tests/test_cli.py`, `tests/api/test_organization_admin.py`, `tests/test_housekeeping.py`

**Interfaces:**
```python
class OidcProviderRow(Base):       # osa_oidc_provider
    id: uuid.UUID; slug: str (40, unique); name: str (100); issuer: str (2048); client_id: str (255)
    client_secret: str | None      # sealed: EncryptedColumn("osa_oidc_provider", "client_secret")
    scopes: list[str]              # JSON, default ["openid", "email", "profile"]
    email_verified_claim: str (255) = "email_verified"
    allow_sign_up: bool; link_by_email: bool; checks_second_factor: bool; enabled: bool
    organization_id: uuid.UUID | None  # FK osa_organization ON DELETE SET NULL
    default_groups: list[str]      # JSON, group ids as text
    groups_claim: str | None (255); sync_groups: bool; created_at; updated_at
class IdentityRow(Base):  # osa_identity; unique (provider, issuer, subject), unique (user_id, provider, issuer)
    id; user_id (FK osa_user CASCADE, index); provider: str (40); issuer: str (2048); subject: str (255)
    email: str | None; created_at; last_used_at
class NotificationPrefRow(Base):   # osa_notification_pref; PK (organization_id, user_id, kind, channel);
    organization_id; user_id       # FK (organization_id, user_id) → osa_membership ON DELETE CASCADE
    kind: str (64); channel: str (64); enabled: bool
class EmailRow(Base):              # osa_email
    id; kind: str (32); message: str  # sealed: EncryptedColumn("osa_email", "message"); created_at
# SessionRow: how widens to String(64); gains second_factor_by_provider: bool = False.
# UserRow.last_sign_in_how widens to String(64).
# codes.Kind gains "oidc_login", "oidc_link".
def record(s, kind, *, record_id: uuid.UUID, data, lifetime, clock, user_id=None) -> str   # the code
def claim_record(s, kind, record_id: uuid.UUID, code: str, *, clock) -> OneTimeCodeRow | None
    # UPDATE … SET used_at WHERE id AND kind AND code_hash AND used_at IS NULL AND ends_at > now
def claim_by_code(s, kind, code: str, *, clock) -> OneTimeCodeRow | None   # the pending link's cookie
# secrets: ENCRYPTED += osa_oidc_provider.client_secret, osa_email.message
#          SEALED_SETTINGS: list[tuple[str, str]] = [("smtp", "password")]
#          SecretBox.seal_setting(plain: bytes, key: str) -> str; open_setting(sealed: str, key: str) -> bytes
# org_settings.OrganizationSettings.language: Literal["en", "de"] | None = None
```

- [ ] **Step 1: failing tests:** the migration upgrades and downgrades on both databases; a second identity for one
  (provider, issuer, subject) and a second at one provider and issuer for one user are each an `IntegrityError`; one
  subject under two issuers of one slug is two identities; `codes.claim_record` works once, not with another code, not
  after its end; `rotate-secrets` re-seals an OIDC secret, a queued email and the SMTP password (each opens under the
  new key only) and leaves `osa_one_time_code` alone; `PATCH /organization {language: "de"}` round-trips, `"fr"` is
  422; housekeeping deletes `osa_email` rows older than 7 days; removing a member deletes their preferences; ending all
  sessions uses up pending links.
- [ ] **Step 2:** run: FAIL. **Step 3:** implement. **Step 4:** run them and the app suite: PASS. Ledger.

### Task 3: Settings: SMTP and OIDC providers from the environment, the OIDC throttle

**Files:** Modify `settings.py`, `throttle.py`, `cli.py` (`--check`); Create `mail/__init__.py`, `mail/config.py`,
`oidc/__init__.py`, `oidc/providers.py` (the model and its validation); Test `tests/test_settings.py`,
`tests/test_throttle.py`, `tests/test_providers.py`

**Interfaces:**
```python
# mail/config.py
Security = Literal["starttls", "tls", "none"]
@dataclass(frozen=True)
class SmtpConfig:
    host: str; port: int; security: Security; username: str | None
    password: str | None = field(repr=False); sender: str; source: Literal["environment", "saved"]
def smtp_from_environment(environ: Mapping[str, str]) -> SmtpConfig | None   # raises part C's SettingsError
def check_sender(value: str) -> str                    # an address, optionally with a display name
# oidc/providers.py
class ProviderIn(BaseModel):  # the API's and the environment's object; extra="forbid"; client_secret repr=False
    slug; name; issuer; client_id; client_secret: str | None; scopes; email_verified_claim; allow_sign_up
    link_by_email; checks_second_factor; enabled; organization_id: uuid.UUID | None
    default_groups: list[uuid.UUID]; groups_claim: str | None; sync_groups: bool
@dataclass(frozen=True)
class Provider:
    id: str  # the row's UUID as text, or "env:<slug>"
    slug: str; name: str; issuer: str; client_id: str; client_secret: str | None = field(repr=False)
    scopes: tuple[str, ...]; email_verified_claim: str; allow_sign_up: bool; link_by_email: bool
    checks_second_factor: bool; enabled: bool; organization_id: uuid.UUID | None
    default_groups: tuple[uuid.UUID, ...]; groups_claim: str | None; sync_groups: bool
    source: Literal["environment", "saved"]; shadowed: bool = False
def providers_from_environment(environ: Mapping[str, str]) -> tuple[Provider, ...]   # SettingsError
def issuer_problems(issuer: str) -> list[str]   # https, or http on a loopback host; no query, fragment or user info
# throttle.Throttle.oidc_start(address: str) -> None   # AppError(429, "throttle.wait", params={"seconds"})
```

- [ ] **Step 1: failing tests:** `_HOST` with `_FROM` parses (ports per security); `_PORT=0`, `_SECURITY=ssl`, `_FROM`
  missing or `"a\nb"`, `_USERNAME` without `_HOST`, a username with `none` off loopback each stop the start naming the
  variable; `_PASSWORD_FILE` is read; part C's "not yet" warnings are gone; `OIDC_PROVIDERS` parses a two-provider
  array; a duplicate slug, a bad slug, an http issuer off loopback, an issuer with a query, a non-array, non-JSON each
  stop the start; `_FILE` works; `--check` prints slugs and issuers, no secret, and neither a setting's `repr` nor any
  `SettingsError` text holds the client secret or the SMTP password; the 301st start from one address in 10 minutes
  raises 429, another address's doesn't.
- [ ] **Step 2–4:** FAIL, implement, PASS (whole app suite). Ledger.

### Task 4: Rendering every email, in both languages

**Files:** Create `mail/messages/en.json`, `mail/messages/de.json`, `mail/templates/layout.html`,
`mail/templates/layout.txt`, `mail/render.py`; Modify `outbox.py` (`Kind`, `KINDS`, `to_name`, `organization_id`),
every place that queues an email (the new fields), `pyproject.toml` (package data); Test `tests/test_mail_render.py`

**Interfaces:**
```python
# outbox.py
Kind = Literal["verify_email", "reset_password", "invitation", "change_email", "change_email_taken", "email_changed",
               "second_factor_removed", "sign_up_existing", "password_changed", "identity_linked", "smtp_test",
               "notice"]
KINDS: Final[tuple[Kind, ...]]
@dataclass(frozen=True)
class OutgoingEmail:
    kind: Kind; to: str; values: Mapping[str, str]; locale: str | None = None
    to_name: str | None = None; organization_id: uuid.UUID | None = None
# mail/render.py
@dataclass(frozen=True)
class Rendered:
    subject: str; text: str; html: str
def render(message: OutgoingEmail, *, instance_name: str, fallback_locale: str | None) -> Rendered
def build(rendered: Rendered, *, to: str, to_name: str | None, sender: str, local_hostname: str,
          headers: Mapping[str, str] = {}) -> EmailMessage
def clean_header_text(value: str, *, limit: int = 200) -> str
def envelope_address(address: str) -> tuple[str, bool]   # (IDNA domain form, needs SMTPUTF8)
```
A `notice` message's values: `title`, `lines` (joined by `\n`), `link`, `settings_link`, `organization`.

- [ ] **Step 1: failing tests:** for every kind in both languages `render` gives a subject, text and HTML holding each
  value (the link as an `href` and as text), no `{` left, no Jinja2 error; HTML escapes a name `<script>`; German
  umlauts in UTF-8; `build` with a name `"Eve\r\nBcc: x@y"` yields one `To` and no `Bcc`; a 10,000 character subject is
  cut; `user@müller.example` gives exactly `To: <user@xn--mller-kva.example>` (**RF**); an emoji display name is
  one RFC 2047 encoded word; `jürgen@example.com` needs `SMTPUTF8`; `Auto-Submitted`, `Message-ID`, `Date`
  present; a test reads the package's sources for `OutgoingEmail("…"` and checks each kind is in `KINDS`, and
  each `KINDS` entry has every text in both files.
- [ ] **Step 2–4:** FAIL, implement, PASS. Ledger.

### Task 5: The test SMTP server and sending

**Files:** Create `tests/smtp_server.py`, `mail/smtp.py`; Modify `state.py` (`tls`); Test `tests/test_smtp_server.py`,
`tests/test_smtp.py`

**Interfaces:**
```python
class SendFailed(Exception):
    permanent: bool; reply: str | None   # e.g. "550 5.1.1 refused"; never an address or the message
def send(config: SmtpConfig, message: EmailMessage, *, tls: Callable[[], ssl.SSLContext], local_hostname: str,
         smtputf8: bool = False, timeout: float = 30, deadline: float = 60) -> None
```

- [ ] **Step 1:** the test server and its own tests (`smtplib` sends through it with `STARTTLS`, implicit TLS and
  `AUTH`; it stalls and drops on request).
- [ ] **Step 2: failing tests:** `send` over `none`, `starttls`, `tls`, with and without a login; `starttls` to a server
  without it is permanent; 550 on `RCPT` permanent, 451 temporary, a drop in `DATA` temporary, a refused login
  temporary; a server answering one byte a second ends at the deadline, temporary (**RF**); a non-ASCII local part to
  a server without `SMTPUTF8` is permanent, with it delivered; `SendFailed`'s text never holds the recipient.
- [ ] **Step 3–4:** FAIL, implement, PASS. Ledger.

### Task 6: The `email` plugin, its job, the outbox, the password-changed email

**Files:** Create `mail/plugin.py`; Modify `mail/config.py` (`smtp_config`), `outbox.py` (`JobOutbox`), `state.py`
(`fetch`, `email`), `app.py` (`create_app(..., fetch=, tls=)`, the plugin wired, `AppHooks.attach`), `hooks.py`,
`api/routes_public.py` (`/status.smtp`), `api/routes_session.py` and `accounts.py` (`password_changed`),
`tests/conftest.py` and `tests/api/conftest.py` (an `smtp` fixture); Test `tests/test_mail_jobs.py`,
`tests/api/test_emails.py`

**Interfaces:**
```python
# mail/plugin.py
APP_USER: Final = User(id="open-scheduler-app", display_name="Open Scheduler")
INSTANCE_TENANT: Final = "instance"
class EmailPlugin:      # plugin name "email": job kind email.send (lane "send"), channel email.email (Task 8)
    def attach(self, state: AppState) -> None
# mail/config.py
def smtp_config(state: AppState) -> SmtpConfig | None   # environment, else saved (Task 7), else None; None while
                                                         # the email plugin is disabled
# outbox.py
class JobOutbox:        # with SMTP: seals into osa_email, queues email.send; without: logs as LoggingOutbox
    def __init__(self, state: AppState) -> None
```

- [ ] **Step 1: failing tests:** sign-up with SMTP set delivers the verification email to the test server after the
  worker runs (rendered, the link's fragment holding the code); the row is deleted; the job's payload holds only
  `email_id`; a 451 retries (`run_at` a minute later by the test clock), a 550 gives up and deletes the row; SMTP
  switched off between queueing and sending retries, and gives up only after the last attempt (**RF**); a success is
  never sent again by a retry (**RF**); the queueing write failing leaves the request's answer as it was, logged
  without the address; without SMTP the outbox logs as before; `DISABLED_PLUGINS=email` makes `/status.smtp` false and
  sends nothing; `POST /me/password` and a reset email `password_changed`; `/status` says `smtp: true`.
- [ ] **Step 2–4:** FAIL, implement, PASS (whole app suite). Ledger.

### Task 7: The instance admin's SMTP settings

**Files:** Modify `mail/config.py` (saved settings), `api/routes_instance.py`, `api/schemas.py`, `errors.py`;
Test `tests/api/test_instance_smtp.py`

Routes as decision 9; writes re-authenticated (part D's `InstanceWrite`). `SmtpIn`: `host` (1–253, no spaces or
control characters), `port` (1–65535, optional), `security`, `username` (optional), `password` (write-only,
`repr=False`; absent keeps, null removes), `from` (`check_sender`).

- [ ] **Step 1: failing tests:** GET with nothing → `source: none`; PUT then GET (no password in the answer,
  `password_set: true`); PUT without a password keeps it, with null removes it; with the environment set, GET says
  `environment` and PUT/DELETE are 409 `smtp.environment`; DELETE switches email off; the test email reaches the test
  server addressed to the calling admin; a refused test is 502 `smtp.failed` with the reply code; a stalling server
  answers 502 within the deadline (**RF**); a non-admin gets 403; a stale session 403 `reauth.required`; a host with a
  newline 422; a username with `none` to a non-loopback host 422.
- [ ] **Step 2–4:** FAIL, implement, PASS. Ledger.

### Task 8: The email channel and notification preferences

**Files:** Create `preferences.py`, `api/routes_notifications.py`; Modify `mail/plugin.py` (the channel), `hooks.py`
(`notice_channels`), `api/__init__.py`, `api/schemas.py`, `errors.py`; Test `tests/test_preferences.py`,
`tests/api/test_notifications.py`, `tests/api/test_done_when_12.py`

**Interfaces:**
```python
# preferences.py
def channels(state: AppState) -> list[str]   # "inbox", then scheduler.plugins.channels (email.email only with SMTP)
def kinds(state: AppState) -> list[tuple[str, bool]]   # (kind, email_default) from scheduler.plugins.notice_kinds
def enabled(s: Session, state: AppState, organization_id: uuid.UUID, user_id: uuid.UUID, kind: str) -> set[str]
def table(s: Session, state: AppState, organization_id: uuid.UUID, user_id: uuid.UUID) -> PreferencesOut
def store(s: Session, state: AppState, organization_id: uuid.UUID, user_id: uuid.UUID,
          settings: Sequence[PreferenceIn]) -> None   # 422 notice.unknown_kind / notice.unknown_channel
```

- [ ] **Step 1: failing tests:** defaults (inbox on; email per `email_default`); a change stored and read back; an
  unknown kind 422; `email.email` absent without SMTP; another plugin's channel listed and on by default;
  `notice_channels` follows the table; the channel skips a non-member, a disabled account, an unverified email;
  **done-when 12:** an invitation emailed to the test SMTP server is accepted through its link's code; Bob's booking
  request emails Alice (an approver, locale `de`) in German, with the booking's link and `List-Unsubscribe`; after
  Alice switches `booking.requested` email off, the next request reaches her inbox only.
- [ ] **Step 2–4:** FAIL, implement, PASS. Ledger.

### Task 9: OIDC providers: saved and from the environment, the admin's routes, discovery

**Files:** Modify `oidc/providers.py` (both sources, CRUD), Create `oidc/discovery.py`, `tests/oidc_provider.py` (its
discovery, keys and JWKS; the rest in Task 10); Modify `api/routes_instance.py`, `api/routes_public.py`
(`/status.providers`), `api/schemas.py`, `errors.py`, `start.py` (the shadowed log); Test `tests/test_providers.py`,
`tests/api/test_instance_oidc.py`

**Interfaces:**
```python
def all_providers(s: Session, state: AppState) -> list[Provider]   # environment first, then saved; shadowed marked
def usable_provider(s: Session, state: AppState, slug: str) -> Provider | None   # enabled, not shadowed
def create_provider(s, state, body: ProviderIn, *, clock) -> Provider    # 409 oidc.slug_taken
def update_provider(s, state, provider_id: uuid.UUID, body: ProviderPatchIn, *, clock) -> Provider
    # 409 oidc.from_environment; slug and issuer can't change (422 value.fixed)
def delete_provider(s, state, provider_id: uuid.UUID) -> None   # identities deleted, synced groups made manual
def check_discovery(state: AppState, issuer: str) -> None        # 422 oidc.discovery_failed with the reason
# oidc/discovery.py
@dataclass(frozen=True)
class Endpoints:
    authorization: str; token: str; userinfo: str | None
    algorithms: tuple[str, ...]; auth_methods: tuple[str, ...]; pkce_methods: tuple[str, ...] | None
def keys_for(state: AppState, provider: Provider) -> DiscoveredKeys   # cached by (slug, issuer)
def endpoints(state: AppState, provider: Provider) -> Endpoints        # OidcUnavailable / OidcRefused (Task 10)
```
Routes: `GET`, `POST /instance/oidc-providers`, `PATCH`, `DELETE /instance/oidc-providers/{id}`; each answer has
`redirect_uri` (`<PUBLIC_URL>/api/app/v1/auth/oidc/<slug>/callback`), `source`, `shadowed`, `has_client_secret`;
never the secret.

- [ ] **Step 1: failing tests:** create (discovery read through the test provider), list with the environment's first
  and read-only; PATCH can't change the slug or the issuer or touch an environment provider; a slug the environment has
  is 409; a document naming another issuer, an unreachable one, and non-JSON are each 422 with their reason; a saved
  provider whose slug the environment gains is `shadowed` and logged; DELETE removes identities and makes synced groups
  manual; `default_groups` of another organization or a synced group is 422; `/status` lists enabled, unshadowed
  providers only; `endpoints` refuses an http token endpoint for an https issuer and a document without `S256` among
  listed methods.
- [ ] **Step 2–4:** FAIL, implement, PASS. Ledger.

### Task 10: The OIDC client: the authorization URL, the exchange, the ID token, userinfo, claims

**Files:** Create `oidc/client.py`; Modify `tests/oidc_provider.py` (the token endpoint checking PKCE, userinfo, the
knobs); Test `tests/test_oidc_client.py`

**Interfaces:**
```python
class OidcRefused(Exception):
    code: str; reason: str; provider_error: str | None    # public code (decision 18); logged reason; no token
class OidcUnavailable(OidcRefused): ...                    # code "oidc.unavailable"
@dataclass(frozen=True)
class Claims:
    subject: str; email: str | None; email_verified: bool; name: str; locale: str | None
    groups: tuple[str, ...] | None   # None: absent; a list cut at 1,000 sets `groups_cut`
    groups_cut: bool; auth_time: datetime | None
def pkce() -> tuple[str, str]                                      # (verifier, S256 challenge)
def authorization_url(provider: Provider, endpoints: Endpoints, *, state: str, nonce: str, challenge: str,
                      redirect_uri: str, fresh: bool = False) -> str   # fresh: prompt=login&max_age=0
def exchange(state: AppState, provider: Provider, endpoints: Endpoints, *, code: str, verifier: str,
             redirect_uri: str) -> tuple[str, str | None]          # (id_token, access_token)
def check_id_token(token: str, provider: Provider, endpoints: Endpoints, keys: DiscoveredKeys, *, nonce: str,
                   now: datetime) -> dict[str, object]
def fetch_userinfo(state: AppState, endpoints: Endpoints, access_token: str, subject: str) -> dict[str, object]
def claims_of(provider: Provider, token_claims: dict[str, object],
              userinfo: Callable[[], Mapping[str, object]] | None) -> Claims   # userinfo read only when needed
```

- [ ] **Step 1: failing tests**, one per refusal, each asserting the code, the logged reason, and that no token is in
  the log: a wrong issuer; an audience without the client id; several audiences without `azp`; an `azp` of another
  client; an expired token; `iat` in the future; each of `exp`, `iat`, `sub`, `aud`, `iss`, `nonce` missing; `alg:
  none` and HS256 (built by hand, signed with the provider's public key PEM as the secret) **with a document that lists
  them**; a signature by an unknown key (the failure noted; after `FETCH_EVERY` on the test `monotonic`, the JWKS
  fetched again and a rotated key accepted); a wrong nonce; a `sub` of 300 characters; userinfo with another `sub`; a
  swapped PKCE verifier (the test provider's 400 `invalid_grant`); a token endpoint error; and with `default_fetch`
  against a loopback server: a token endpoint that hangs past the deadline and one that answers 2 MiB (**RF**). Happy
  paths: RS256 and ES256 tokens; email and its verification from the token, or both from userinfo, never one from each
  (a token email with userinfo's `email_verified: true` stays unverified); userinfo failing with only the name missing
  still signs in; `email_verified_claim: xms_edov`; `client_secret_basic` with a secret holding `:` and `%`,
  `client_secret_post`, a public client; `fresh` adds `prompt=login&max_age=0`; groups: absent → None, 5,000 entries →
  1,000 and `groups_cut`, invalid names skipped; a 10,000 character name cut.
- [ ] **Step 2–4:** FAIL, implement, PASS. Ledger.

### Task 11: The flow: start, callback, signing in a known identity

**Files:** Create `oidc/flow.py`, `oidc/identities.py`, `api/routes_oidc.py`; Modify `sessions.py`
(`provider_checked`), `web/identify.py` (`second_factor_by_provider` passes `require_2fa`), `api/__init__.py`,
`errors.py`; Test `tests/api/test_oidc_flow.py`

**Interfaces:**
```python
GET /api/app/v1/auth/oidc/{slug}/start?next=   -> 302 to the provider (or to PUBLIC_URL's host first); sets the cookie
GET /api/app/v1/auth/oidc/{slug}/callback?code&state | error -> 302 (decision 18)
# oidc/identities.py
def find_identity(s: Session, provider: str, issuer: str, subject: str) -> IdentityRow | None
# sessions.start_session(..., provider_checked: bool = False)
```

- [ ] **Step 1: failing tests:** an existing account with a linked identity signs in through the test provider and
  lands on `next`; the cookie's flags over http and https; a start at `127.0.0.1` when `PUBLIC_URL` is `localhost`
  redirects there first; with TOTP the callback leads to `/sign-in/second-factor?next=…` and only a code finishes; a
  provider with `checks_second_factor` signs in without one and `require_2fa: everyone` doesn't stop that session; each
  refusal of decision 18 lands on `/sign-in?oidc_error=…` with no session and the cookie cleared: a bad state, a
  replayed callback, another provider's slug, the provider's error (its code shown, HTML in it not), a missing or ended
  cookie, a record sealed under a rotated-away key (`oidc.expired`); a disabled account is `user.disabled`; two starts,
  the older callback `oidc.expired` (**RF**); the provider disabled, deleted or re-pointed mid-login refuses (**RF**);
  the token endpoint down is `oidc.unavailable` within the deadline (**RF**); an exception inside resolution lands on
  `oidc.failed` (the catch-all); the 301st start lands on `throttle.wait`.
- [ ] **Step 2–4:** FAIL, implement, PASS. Ledger.

### Task 12: Sign-up through a provider

**Files:** Modify `oidc/identities.py` (`resolve`, `create_account`), `oidc/flow.py`, `organizations.py`,
`invitations.py` (acceptance by a verified email, part D's whole sequence); Test `tests/api/test_oidc_sign_up.py`

**Interfaces:**
```python
Resolved = SignIn | NewAccount | PendingLink | Refused     # decision 19
def resolve(state: AppState, provider: Provider, claims: Claims) -> Resolved   # no transaction open
def create_account(state: AppState, provider: Provider, claims: Claims, plan: NewAccount) -> uuid.UUID
def pending_invitations(s: Session, email_key: str, *, clock: Clock) -> list[InvitationRow]
```

- [ ] **Step 1: failing tests:** **done-when 11:** Carol, invited by email, signs in through the test provider with
  that verified email: an account without a password, her invitation accepted (its emailed code no longer works), in
  the right organization with its groups and roles, signed in; an **owner invitation** accepted this way makes her the
  organization's owner; an unknown verified email without `allow_sign_up`, invitation or auto-join is
  `oidc.not_allowed`; with `allow_sign_up` it makes an account in the provider's organization with its default groups;
  an unverified email never makes an account and answers `oidc.email_unverified` whether or not an account has the
  email (the same answer, **no oracle**); an auto-joining domain joins its organization; a passwordless account whose
  provider was deleted resets its password and signs in with it (**RF**); a callback racing another for the same new
  email ends with one account and lands the loser on `oidc.failed`.
- [ ] **Step 2–4:** FAIL, implement, PASS. Ledger.

### Task 13: Linking, unlinking, re-authentication through a provider

**Files:** Modify `oidc/flow.py`, `oidc/identities.py`, `api/routes_oidc.py`, `api/routes_session.py`
(`/auth/confirm`'s 409 names providers), `api/schemas.py`, `errors.py`; Test `tests/api/test_oidc_linking.py`

Routes: `POST /auth/oidc/link`, `GET /me/identities`, `POST /me/identities/{slug}`, `DELETE /me/identities/{id}`,
`POST /auth/confirm/oidc/{slug}`.

- [ ] **Step 1: failing tests:** **done-when 11's last sentence:** a provider with `link_by_email` asserting Alice's
  verified email (Alice has a password) leads to `/sign-in/link`, not a session; `POST /auth/oidc/link` with a wrong
  password is 403 and links nothing, with hers links, emails `identity_linked` and signs in; with TOTP the code is
  needed too; an instance admin's email is `oidc.link_from_settings`; a provider without `link_by_email` is
  `oidc.not_allowed`; an account whose own email is unverified is never linked by email, and can't link from settings
  (409 `email.unverified`): **the squatter test** (Mallory signs up as Alice's address, can't link her provider, Alice
  resets the password, Mallory's provider reaches nothing); a passwordless, TOTP-less, verified account links at once;
  linking from settings needs re-authentication, links to the session's user only (another session's cookie refuses),
  refuses an identity linked elsewhere (`identity.taken`) and a second one at that provider (`identity.exists`);
  unlinking needs re-authentication, and the last way to sign in is 409 `identity.last_way`; a passwordless account
  re-authenticates through its provider (the authorization URL has `prompt=login`; an `auth_time` 10 minutes old is
  refused; with TOTP, the code first) and then may enable TOTP; `/auth/confirm` for it is 409 `reauth.needs_provider`
  naming the provider; a reset ends pending links.
- [ ] **Step 2–4:** FAIL, implement, PASS. Ledger.

### Task 14: Groups from the provider

**Files:** Create `oidc/groups.py`; Modify `oidc/flow.py`, `api/routes_organization.py` (a group of a provider that
no longer exists is manual for the guards); Test `tests/test_oidc_groups.py`

**Interfaces:**
```python
def sync_groups(state: AppState, provider: Provider, user_id: uuid.UUID, claims: Claims) -> None
def synced(group: GroupRow, providers: Collection[str]) -> bool   # its source names an existing provider
```

- [ ] **Step 1: failing tests:** a sign-in with `groups: ["Lab", "Admins"]` makes both (source `oidc:<slug>`) and puts
  the member in them; the next sign-in without `Lab` takes them out; **an absent claim changes nothing** (**RF**); a
  cut list adds but removes nothing (**RF**); a manual group of a claimed name is left alone and logged; the 101st
  group isn't made (logged); the last admin's synced group isn't left (logged); a non-member isn't synced; nothing is
  synced before a pending link is proven; `PUT …/members` on a synced group stays 409 `group.synced`, and works once
  its provider is deleted.
- [ ] **Step 2–4:** FAIL, implement, PASS. Ledger.

### Task 15: Isolation for every route, docs, the roadmap, the whole suite

**Files:** Modify `tests/api/test_isolation.py`, `docs/self-hosting.md`, `docs/roadmap.md`,
`tests/test_self_hosting_docs.py`, `python/open-scheduler-app/openapi.json` (generated)

- [ ] **Step 1:** isolation probes for every new route (the instance's need the flag; `/me/*` the caller only;
  `/me/notifications` in the request's organization: a member of A never sees or sets B's).
- [ ] **Step 2: docs, failing first** (`PART_E` phrases in the docs test): self-hosting gains "Email (SMTP)" (the
  variables, the admin's screen, what happens without it, the test email, `SMTPUTF8`), "Signing in with OIDC" (the
  redirect URI, every field, `email_verified_claim` with Entra ID's `xms_edov`, linking and its proof, then Keycloak,
  Authentik, Microsoft Entra ID and Google step by step), "Offboarding" (§7.5), and notification preferences; the
  settings table's SMTP, OIDC and `THROTTLE_OIDC` rows; the roadmap's part E line.
- [ ] **Step 3:** `just gen-client`, `just lint`, `just test`, `just test-pg` (in the background, with a log). Ledger
  `Task 15: complete`.

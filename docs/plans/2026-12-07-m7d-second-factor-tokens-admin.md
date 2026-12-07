# M7 Part D: Second Factor, API Tokens and the Admin API Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Execution method chosen by the owner:** native (implemented in one session). A sub-agent on the Fable model
> reviews this plan before it's committed. After the last task, another reviews and tests the whole batch thoroughly,
> **before anything is committed**. The findings are fixed, and only then is the batch committed to `main` and pushed.

**Goal:** Part D of M7, the second part of **Open Scheduler, the app**, on top of part C's package
`python/open-scheduler-app`. It covers:
- a second factor (TOTP and recovery codes), asked by every route that signs someone in;
- re-authentication for sensitive changes, and changing one's email;
- API tokens, read-only or not, one organization each;
- the organization admin API (settings, members, groups, invitations that give groups and roles);
- the instance admin API (the installation's settings, organizations with auto-join domains, users);
- the CLI's `admin disable-2fa`.

It covers spec §1.4 done-when 9–10, §5.3, §5.4, §6.1–§6.2's part D rows, §6.4, §6.5 (but SMTP and OIDC providers,
part E), §4.8's `admin disable-2fa`, §12's accounts-and-sessions item for what this part builds, and §13's lines for
this part. It also settles part C's deferred minors M2, M3, M10 and M14 (below). Revised after its independent review
(2026-12-07). OIDC, SMTP and notification preferences are part E; the web app part F.

**Architecture:**

- **No new layers:** part D adds services (plain functions over a SQLAlchemy `Session` and a `Clock`) and routes to
  part C's app, and extends `Identify`, `AppHooks`, `start_session` and the CLI.
- **The second factor lives in `start_session`:** given a user with TOTP, it makes a session only with a proof
  (`Checked`, the result of checking a code for that user), which it claims itself in the same write; without one it
  makes a *pending sign-in* (a one-time code, kind `second_factor`, 5 minutes), sent in its own cookie, which only
  `POST /auth/login/second-factor` accepts.
- **Check outside, claim inside:** as part C's passwords (`NewPassword`), a code is matched with no transaction open
  (the secret is opened with the secret key), then *claimed* inside the write by a conditional `UPDATE` (the TOTP step
  only when it's later than the last one used, a recovery code only when unused), so two requests racing with one
  code can't both pass. Guesses take a numbered slot first, so a cap counts every guess checked.
- **API tokens in `Identify`:** a bearer `osat_…` is looked up by its hash and judged alone (no cookie, no CSRF), in
  its organization only and while the user is a member; on the app's API it reaches two routes; a read-only one is
  refused every method but `GET`, `HEAD` and `OPTIONS` before any route.
- **One permission system:** organization admin routes ask the library `tenant.admin`; what an admin gives through
  the app (groups, invitations, default groups, renewed invitations) is checked with the library's `role.assign`, by
  its own calls: listing the assignments that name a group, and a dry-run (`write(dry_run=True)`) of each role an
  invitation would assign.
- **The last admin, counted by people:** the library gives the principals of `tenant.admin` (a new public read,
  `Scheduler.principals`); the app counts the active members they name through its own tables, under a lock of the
  organization, in the transaction that makes the change, and refuses (409 `member.last_admin`) a change that leaves
  nobody. Library steps that can't be undone (purging a removed member) run only after that write committed.

**Tech Stack:** Python 3.11+, FastAPI, Starlette, SQLAlchemy 2.1, Alembic, the standard library's `hmac` (HMAC-SHA1),
`cryptography` (AES-GCM through part C's `SecretBox`), segno (QR codes as SVG, BSD-3-Clause, new), pytest,
Hypothesis. No JS in this part.

**Spec:** `docs/specs/2026-12-06-m7-app.md`: §1.4 done-when 9–10, §4.3, §4.4 (the columns part D adds), §4.5 (email
change, reset revoking tokens), §4.7 (`challenge`, `credentials_expire_at` for tokens), §4.8 (`admin disable-2fa`),
§5.1, §5.3, §5.4, §6.1, §6.2, §6.3, §6.4, §6.5, §12 (this part's share), §13 (this part's share), §14, §15 decisions
3, 5, 7, 8, 16, 18. Also M3 §3.2–§3.4 (roles, `role.assign`, the last admin), M7 §3.6 (`purge_user`), and part C's
plan (`docs/plans/2026-12-06-m7c-accounts-and-sessions.md`) and ledger for the conventions it set.

## Global Constraints

- **A host like any other:** the app imports only the library's public modules. What it lacks goes into the library
  first, in Task 1, with a test in the library's suite.
- **Every app query names the organization** it reads, or is about the installation (users, settings). An isolation
  probe for every new route in `tests/api/test_isolation.py`'s `CHECKS` (`test_every_route_has_a_probe` fails
  otherwise).
- **Secrets are never stored as given** (§4.4): API tokens, recovery codes and pending sign-ins as SHA-256 hashes;
  TOTP secrets sealed with the secret key (`SecretBox`, listed in `secrets.ENCRYPTED` so `rotate-secrets` re-seals
  them). No secret in a log line, an exception's text, a URL's path or query, or a `repr` (request and response
  models mark them `repr=False`). The suite's `secrets` fixture records every TOTP secret, code, recovery code, token
  and link a test sees.
- **Never two writers:** SQLite has one writer, so no library write runs inside an app write or the reverse; argon2
  and TOTP checks run with no transaction open (part C's I3 rule). The `world` fixture gains a watcher (Task 4) that
  fails a test when a thread opens a write while it holds a connection, or opens one while it holds a write.
- **Same answers for unknown accounts** (§4.5, §5.5) still hold: nothing this part adds tells whether an email has an
  account to someone without the right to know.
- **Both databases:** every test runs on SQLite and PostgreSQL (`just test-pg`).
- **Problems** use the library's shape (`code`, `detail`, `errors`); every new code is in `errors.CODES`; a 422 about
  fields is `validation_failed` with the items (part C's convention).
- **Style:** ruff, pyright strict, 120 columns, docstrings as part C's; a guide phrase the docs test checks stays on
  one line.
- **No commit and no push** until the Fable review of the whole part and its fix pass (the owner's process); the plan
  itself is committed after its own review.

## Decisions made while planning (ledgered as rulings in Task 1)

1. **Scope.** This part answers §6.1's `POST /auth/login/second-factor`; §6.2's `POST /auth/confirm`, `/me/totp*`,
   `/me/recovery-codes`, `/me/tokens*` and the email in `PATCH /me`; §6.4 whole; §6.5 but `/instance/smtp*` and
   `/instance/oidc-providers*` (part E). Emails this part sends (invitations, a removed second factor, an email change)
   go to the outbox as part C's do; part E renders and sends them over SMTP. Without SMTP, admins use the link routes.
2. **The library gains one read** (Task 1): `Scheduler.principals(tenant_id, permission, *, workspace_id=None) ->
   Principals` (users, groups, everyone) of the assignments of roles holding `permission`: tenant-wide only without
   `workspace_id`, tenant-wide and that workspace's with it. It asks no hook (as `holders`), for a host's own checks.
   `holders.Assigned` is renamed `Principals` and exported from `open_scheduler.service`. Nothing else in the library
   changes: `tenant.admin`, `role.assign`, `purge_user` (as a caller and hookless), `bootstrap_owner` and dry-run
   writes are already public.
3. **TOTP is ours** (spec decision 5), in `totp.py`: HOTP (RFC 4226) and TOTP (RFC 6238) with HMAC-SHA1, 6 digits,
   30-second steps, the step before and after accepted, tested against both RFCs' vectors (the 8-digit ones through a
   `digits` argument) and with Hypothesis. Secrets are 20 random bytes (160 bits), base32 without padding in the
   `otpauth://totp/<issuer>:<email>?secret=…&issuer=…&algorithm=SHA1&digits=6&period=30` URI, whose issuer is the
   installation's name. The QR code is that URI as SVG (segno, no XML declaration, no external references), in the
   answer, never at a URL. A code may come with spaces (`123 456`); anything but 6 ASCII digits is wrong, never a 500.
4. **Recovery codes:** 10, each 16 characters of base32 (80 bits), shown once as `ABCD-EFGH-IJKL-MNOP`, compared
   without case, spaces or dashes, stored as SHA-256 hashes (`osa_recovery_code`), each used once by a conditional
   `UPDATE … WHERE used_at IS NULL`. Making new ones (`POST /me/recovery-codes`) replaces them all.
5. **Enrolling needs re-authentication, at both steps**, beyond the spec's list (§5.3 names switching off, not on): a
   stolen session could otherwise set up a second factor the owner doesn't have, and since resets go through it, lock
   the owner out. `POST /me/totp` (re-authenticated; 409 `totp.enabled` when it's on) seals a new pending secret in
   `osa_user.totp_secret` (with `totp_enabled_at` still null) and answers `{secret, uri, qr_svg}`; a second call
   replaces it. `POST /me/totp/confirm {code}` (re-authenticated too, so an abandoned pending secret is good for 10
   minutes at most; wrong codes count on `second_factor_keys`) enables it with a valid code, whose step becomes the
   last used, ends the user's other sessions and their pending sign-ins, and answers the recovery codes once.
6. **The pending sign-in** (§5.3): `start_session` returns `SecondFactorNeeded` for a user with TOTP when it's given
   no proof. The pending sign-in is a one-time code of kind `second_factor` (5 minutes; `data`: `how`,
   `organization_id`), carried in a cookie of its own: `__Host-os_pending` over https, `os_pending` over http,
   `HttpOnly`, `SameSite=Strict`, `Path=/`, `Max-Age=300`. Its answer is `{"status": "second_factor"}`, without a
   session cookie. `POST /auth/login/second-factor {code} | {recovery_code}` (exactly one; the app's `Origin` needed,
   as sign-in) reads that cookie, then:
   - takes a slot first (`codes.take_attempt`: `UPDATE … SET failures = failures + 1 WHERE … AND used_at IS NULL AND
     ends_at > now AND failures < 5`), so at most 5 guesses are ever checked, even in parallel; no slot, no cookie, or
     an ended or used code is 401 `second_factor.expired`;
   - counts the guess on `second_factor_keys` (user and address; 429 past the limits);
   - checks the code with no transaction open (403 `second_factor.invalid`);
   - in one write: uses the pending code (conditionally), and calls `start_session(…, proof=checked)`, which claims
     the proof (a user disabled or without TOTP since is 401 `second_factor.expired`); the pending cookie is cleared
     and the session's set.
   Signing in with a password doesn't end the previous session until the second factor passes.
7. **Resetting with a second factor asks for it in the same request**, rather than after the password changed:
   `ResetIn` gains `totp_code` and `recovery_code`. For an account with TOTP, a reset without either is 403
   `second_factor.required` and a wrong one 403 `second_factor.invalid`, neither using the reset code; each guess takes
   a slot of the reset code (the same `take_attempt`, 5 at most, then the code is spent) and counts on
   `second_factor_keys`. Someone with the mailbox alone can then neither change the password nor end the owner's
   sessions and tokens. The proof is claimed in the reset's write, by `start_session`. Signing up with an invitation
   and setup make new accounts, which have no second factor.
8. **Re-authentication** (§5.3): `osa_session.reauthenticated_at`, set when the session starts (signing in is a
   proof). `POST /auth/confirm {password, code?, recovery_code?}` checks the password (throttled as sign-in,
   `account_keys`) and, with TOTP, the code (403 `second_factor.required` / `second_factor.invalid`; wrong codes count
   on `second_factor_keys`), then moves it to now. A route needing it within the last 10 minutes answers 403
   `reauth.required` otherwise: `POST /me/totp`, `POST /me/totp/confirm`, `DELETE /me/totp`, `POST /me/recovery-codes`,
   `POST /me/tokens`, `PATCH /me` with an email, `POST /me/password` for a user with TOTP (for one without, the current
   password in its body is the proof), and every write under `/instance` (decision 20). A user without a password gets
   409 `reauth.needs_provider` from `/auth/confirm` (part E adds re-authentication through OIDC).
9. **Changing one's email** (§4.5, §6.2; deferred by part C): `PATCH /me {email}` (re-authenticated) checks the
   address's form (422), changes nothing yet, answers the account as it is, and does the rest after the answer (a
   background task, as `forgot-password`): it emails the new address either a code (kind `change_email`, a day,
   `data`: the address) or, when another account has it, a note. `POST /auth/verify-email` accepts that code too: the
   email changes when the address is still free (409 `email.taken` otherwise) and is verified; the user's other
   `change_email`, `verify_email` and `reset_password` codes stop; the old address gets a notice (`email_changed`).
10. **What ends with the sessions:** wherever a user's sessions are ended for safety (a password change or reset,
    disabling the user, an admin removing their second factor, enabling TOTP), their `change_email` codes and pending
    sign-ins (`second_factor` codes) stop too, so a change asked by someone who knew the old password can't finish
    after the owner took the account back (`codes.invalidate` with several kinds).
11. **API tokens** (§5.4): `osat_` + `secrets.token_urlsafe(32)` (43 characters), stored as its SHA-256 hash with a
    hint, the 8 characters after `osat_` (the spec's "first 8 characters", read past the prefix every token shares).
    - `POST /me/tokens {name, organization_id?, read_only, ends_at?}` (session, re-authenticated): the organization
      defaults to the session's and must be one of the user's; the organization's `token_max_days` caps `ends_at` and
      sets it when absent (422 `token.ends_invalid` for a past end or one past the cap); the cap applies when a token
      is made, not to tokens made before it was set; at most 100 tokens per user (409 `token.limit`). The answer holds
      the token once.
    - Revoking deletes the row; resetting the password deletes all the user's tokens; a token's row has a foreign key
      to its membership (`(organization_id, user_id)` → `osa_membership`, `ON DELETE CASCADE`), so removing a member
      deletes their tokens there, and `Identify` also refuses a token whose user isn't a member (401) or is disabled.
    - `last_used_at` is written at most once a minute.
12. **What a token reaches**, enforced in `Identify`, not route by route: the library's API, and on the app's API only
    `GET /api/app/v1/me` and `GET /api/app/v1/organization/people` (the user directory, which integrations and M9's MCP
    server need to name people); any other app route, public ones included, answers a valid token 403
    `token.session_required`. A header naming another organization is 403 `token.other_organization`; an invalid or
    refused token is 401 `token.invalid` with `WWW-Authenticate: Bearer`. A read-only token's unsafe methods are 403
    `token.read_only` before any route, on both APIs. `AppHooks.authorize` stays `decide`: the middleware is the
    enforcement (spec decision 8), and a read-only admin token may still read what admin reads ask (`workspace.admin`
    to list assignments); no core `GET` writes.
13. **Organization settings** (§6.4) in two new columns of `osa_organization`, `settings` (JSON) and
    `auto_join_domains` (JSON list): `require_2fa` (`off`, `admins`, `everyone`; default `off`), `default_groups`
    (group ids; default none), `invitation_days` (1–30; default 7), `token_max_days` (1–3650, or null for none;
    default null). An odd stored value reads as its default. `default_groups` must be manual groups of the
    organization, and setting them checks `role.assign` on their roles, since people who auto-join get them.
14. **`require_2fa`** (§5.3): `Identify` marks a caller who must set up a second factor first: the organization asks
    it of everyone, or of admins and the user is one (the people `Scheduler.principals` names; read after `Identify`'s
    own read closed), and the user has no TOTP. `Identify` refuses such a caller on the library's API with 403
    `second_factor.setup_required`; on the app's API, the dependencies of the organization's routes
    (`/organization`, `/organization/…`, not `/organizations`) refuse them the same way. `/session` says
    `second_factor_required: true`, and everything they need to set it up works. Tokens are marked the same way. Part
    E exempts sessions from providers marked `checks_second_factor`.
15. **Organization admin routes** need the library's `tenant.admin` in the caller's organization, asked through
    `scheduler.session(org, user).authorize("tenant.admin")` (the library's 403 passes through). A cookie write to
    `/api/app/v1/organization` or under `/api/app/v1/organization/` must name the organization in the header (403
    `organization.required`), as a cookie write to the library's API must (part C's decision 4): two tabs on two
    organizations never act in each other's. An id of another organization's member, group or invitation is 404, as
    an unknown one.
16. **Giving only what one holds** (§6.4, spec decision 3; `giving.py`):
    - a group's grant is every role assignment naming it, in any workspace or tenant-wide, listed through the
      library's `role_assignments.list(principal_kind="group", principal_id=…)` following the cursor to the end, each
      asked `role.assign` by the caller;
    - putting someone in a group or taking them out (`PATCH /organization/members/{id}`, `PUT …/groups/{id}/members`),
      deleting a group, and setting `default_groups` check that grant;
    - an invitation's roles are checked by a dry run of each assignment (`write(dry_run=True)` around
      `role_assignments.create`), naming a placeholder principal (`invitation-<id>`), and its groups as above: when an
      admin makes it, when an admin renews it (`/link`, which makes that admin its inviter), and as the inviter when
      it's accepted (403 `invitation.not_allowed` if the inviter can't give it any more, is disabled, or is gone);
    - synced groups (`source` isn't `manual`) can't be named by invitations or default groups, nor have members set.
    Renaming a group or changing its description gives nothing and needs only `tenant.admin`.
17. **The last admin by people** (§6.4; `admins.py`). The admin principals come from the library before the app's
    write; inside it the organization row is locked (`FOR UPDATE` on PostgreSQL; SQLite has one writer), the change
    applied and flushed, and the active members the principals name counted again; a change that leaves none where
    there was one is 409 `member.last_admin` and rolls back. Each change runs in this order, so nothing irreversible
    happens before the count:
    1. the library's check, as the caller, without effect: a dry run of `purge_user` (removing a member), of the group's
       assignments' deletion (deleting a group), or `check_groups` (changing members);
    2. the app's write, locked and counted;
    3. the library's effect, after the commit: `Scheduler.purge_user` (hookless) for a removed member, the group's
       assignments deleted as the caller for a deleted group (one the library then refuses is left naming a group
       nobody is in, with a warning in the log).
    A crash between 2 and 3 leaves assignments of someone who's no longer a member, which grant nothing (the hooks
    know only members); so that a later join can't revive them, accepting an invitation as an existing account, and
    an instance admin adding an owner, purge the user's leftovers in that organization (hookless) before the
    membership is written. The library's own API still counts assignments, not people (its `LastAdmin`): an admin
    deleting through it the last tenant-wide assignment while the group it names is empty is the residual case, which
    the docs answer with `open-scheduler roles bootstrap` and the instance admin's owner route (decision 21).
18. **Members** (§6.4): the list has email, display name, groups, second factor on or off, disabled, last sign-in and
    how, from two new user columns (`last_sign_in_at`, `last_sign_in_how`) that `start_session` sets.
    `GET /organization/people` (part C) now leaves disabled members out, as the hooks do (part C's M10). Removing a
    member needs `tenant.admin`, also to remove oneself; a leave route for members who aren't admins is part G's
    question (the spec has none). `PUT …/groups/{id}/members` with an id that isn't an active member is 422.
19. **Invitations** (§6.4): `POST /organization/invitations {email, groups, roles: [{role_id, workspace_id?}]}`
    checks decision 16, refuses a second pending invitation to the same address (409 `invitation.pending`: renew it
    with `/link`) and a member's address (409 `member.exists`), counts on the organization's `inv` key (part C's
    `invitations` limit, 100 an hour), lasts `invitation_days`, and emails the link. It answers the invitation without
    its code. `POST /organization/invitations/{id}/link` checks the grant as the caller (403 otherwise), makes the
    caller its inviter, makes a new code (the old one stops), renews its end, and answers the link.
    - **A code handed to an admin doesn't verify the email:** the code's `data` marks it `handed`, and accepting it
      joins without setting `email_verified_at`, since its holder may not own the address (§4.5: an email is verified
      by an invitation *sent to it*). Only an emailed code verifies.
    - Accepting (as a signed-in user, or by signing up with it): the grant is checked as the inviter; an existing
      account's leftovers are purged (decision 17); one app write joins, adds the groups (one deleted meanwhile is
      skipped) and marks it accepted; once that committed, the roles are assigned as the inviter through the library
      (an assignment that exists is fine). `invitation.needs_part_d` goes.
    - Owner invitations (decision 20) don't appear in these routes (404).
20. **Owner invitations** (§6.5): an instance admin gives an organization an owner who has no account yet through an
    invitation whose new `owner` column is true. Its grant check is that the inviter exists, isn't disabled and is
    still an instance admin (they're usually not a member). Accepting it runs `bootstrap_owner(org, user)` before the
    app's write (as setup does), with the user's id made beforehand for a new account (`create_user(…, user_id=…)`).
    `InvitationIn` can never set `owner`.
21. **Instance admin routes** need the instance admin flag on a session (403 `instance.admin_required`), and their
    writes a recent re-authentication (decision 8): a stolen instance admin session is otherwise every account. They
    see every organization by design: their isolation probes show that someone without the flag gets nothing.
    - `PATCH /instance {instance_name?, sign_up?: closed|open, organization_creation?}`.
    - `GET /instance/organizations?q&cursor`; `POST {name, owner: {user_id} | {email}}`; `PATCH /instance/organizations/{id}
      {name?, auto_join_domains?}`: domains are lowercase ASCII (IDNA), labels of letters, digits and hyphens, at least
      one dot, at most 50 per organization, matched exactly (no subdomains).
    - `POST /instance/organizations/{id}/owner {user_id} | {email}`: makes an existing user an owner (leftovers purged,
      `bootstrap_owner`, membership), or replaces the organization's pending owner invitation with a new one (answering
      its link): how an instance admin gives an organization its admin back.
    - `GET /instance/users?q&cursor` (q matches name or email); `PATCH /instance/users/{id} {disabled?,
      instance_admin?, email_verified?}` (disabling ends their sessions and decision 10's codes; the last active
      instance admin can't be demoted or disabled, 409 `instance.last_admin`, with the admins' rows locked);
      `POST …/{id}/reset-link` (an hour, as the CLI's; handed, so it never verifies anything); `DELETE
      …/{id}/second-factor` (TOTP and recovery codes gone, sessions ended, a notice emailed); `DELETE …/{id}`.
    - Deleting a user (GDPR, §6.5, spec decision 16): refused for the last instance admin and for an organization's
      last admin (409 `member.last_admin`, with the organization's id in `params`). The checks run first in a read,
      then again in the app's write, which locks the instance admins' rows and the user's organizations in id order,
      and deletes the user's row (its foreign keys cascade to memberships, group memberships, sessions, tokens,
      recovery codes and codes); after it, `Scheduler.purge_user` in each of their organizations. Bookings keep the id.
    - Disabling an organization's last admin is allowed: an instance admin must be able to stop a compromised account.
22. **Auto-join** (§6.5): when an account's email is verified for the first time by a `verify_email` code (which is
    only ever sent to the address the account signed up with: from sign-up, or re-sent by `/me/verify-email`), it
    joins every organization whose `auto_join_domains` holds the address's domain (lowercased, IDNA-encoded; one that
    can't be encoded matches nothing), with its `default_groups`. Changing an email, accepting an invitation, and an
    instance admin setting `email_verified` join nothing. Part E adds the first OIDC sign-in.
23. **Open sign-up limits** (part C's M14): each sign-up without an invitation counts on a fixed-window key per
    address (`su`, a new limit `THROTTLE_SIGN_UPS`, 20 an hour by default, never refunded; 429 `throttle.wait` past
    it). A fixed window, not part C's doubling, so an office behind one address isn't locked out for an hour.
24. **Part C minors settled here:** M2 (a NUL in an email, a name or `q` is 422, never a 500 on PostgreSQL: one
    `NoNul` string check in `schemas.py`, used by every text field of both parts), M3 (`/me/password`'s field errors
    name `new`), M10 (decision 18), M14 (decision 23).
25. **`admin disable-2fa --email E`** (§4.8) does what the instance admin's route does, without the email, and says
    whether there was a second factor. `rotate-secrets` re-seals TOTP secrets (they're in `ENCRYPTED`).
26. **The spec's "whether the second factor passed"** column of `osa_session` isn't added: a session exists only
    once it passed, and `how` names the provider part E exempts. A pending sign-in is not a session.

## Review Focus

1. **A session without the second factor.** Every route that signs someone in goes through `start_session`, which
   needs a claimed proof for a user with TOTP. A pending cookie is no session (it reads nothing, on either API), is
   bound to its user, dies after 5 minutes or 5 guesses (also 5 parallel ones), and is used once. A code claimed for
   step *s* refuses *s* and every step before it; two requests with one code: one wins. A stolen session can't enroll
   or confirm a second factor without the password. Expected: no path signs in without a claimed proof.
2. **Tokens' edges.** A read-only token on `POST`, `PUT`, `PATCH`, `DELETE` of both APIs (and
   `X-HTTP-Method-Override`) is 403 `token.read_only`, also on a calendar feed's creation (which asks only
   `workspace.view`); `GET`, `HEAD`, `OPTIONS` pass. A valid token with a session cookie acts as the token's user alone
   and needs no CSRF; an invalid one with a valid cookie is 401. Every app route but two refuses a token. A token's
   header naming another organization the user is a member of is refused. Ended, revoked, disabled user, membership
   row deleted, reset password: 401.
3. **Giving more than one holds.** An admin lacking a permission can't put themselves or anyone into a group whose
   roles hold it (also through its 101st assignment), can't take someone out of one, can't delete it, can't make it a
   default group, can't invite with it by group or role, can't renew someone else's invitation that gives it; an
   invitation can't be accepted once its inviter lost it. An admin's cookie write without the organization header is
   refused, never applied to the session's current organization.
4. **The last admin, at once.** Two admins removing each other (or emptying the admin group, or one removed while
   the other leaves the group) at the same moment on PostgreSQL: one wins, the other gets 409, the organization keeps
   an admin, and nobody's library roles are purged by the request that lost. Deleting the last admin's account and
   demoting the last instance admin are refused the same way.
5. **Email as the way in.** A code handed to an admin (`/link`, reset links) never verifies an address; a
   `change_email` code asked before a password reset can't finish after it; auto-join fires only on an account's
   first verification of its sign-up address; a reset link or reset never signs in past the second factor.

---

### Task 1: Ledger, the library's principals, segno

**Files:**
- Create: `.superpowers/sdd/2026-12-07-m7d-second-factor-tokens-admin/progress.md`
- Modify: `python/open-scheduler/src/open_scheduler/service/holders.py`, `python/open-scheduler/src/open_scheduler/service/__init__.py`,
  `docs/getting-started.md` (the server's building blocks: one paragraph on `principals`)
- Modify: `python/open-scheduler-app/pyproject.toml` (segno), `python/uv.lock`
- Test: the library's tests of `holders` (`python/open-scheduler/tests/service/…`), `python/open-scheduler/tests/test_docs.py`

**Interfaces:**
- Produces:

```python
# open_scheduler.service
@dataclass(frozen=True)
class Principals:                 # was holders.Assigned
    users: frozenset[str]
    groups: frozenset[str]
    everyone: bool

class Scheduler:
    def principals(self, tenant_id: str, permission: str, *, workspace_id: uuid.UUID | None = None) -> Principals:
        """Whom role assignments give `permission`: tenant-wide ones, and with `workspace_id` that workspace's too.
        Asks no hook; never the library's own ids."""
```

- [ ] **Step 1:** Ledger: its first line `# SDD ledger — plan: docs/plans/2026-12-07-m7d-second-factor-tokens-admin.md`,
  then one `Task 1: Ruling: decision N — …` line per decision above (the decision, why, and what it costs if wrong).
- [ ] **Step 2:** Tests first, in the library's suite: `principals` without a workspace names the principals of
  tenant-wide assignments only (a workspace assignment of a role holding the permission isn't counted); with one, both;
  users, groups and everyone apart; a role without the permission adds nothing; tenant isolation (another tenant's
  assignments never appear); the library's own ids never appear; `holders` unchanged (its existing tests pass).
  Run: `cd python && uv run pytest -q -p no:randomly open-scheduler/tests/service -k "principals or holders"`.
  Expected: FAIL (`principals` doesn't exist).
- [ ] **Step 3:** Implement: `holders.assigned(s, workspace_id: uuid.UUID | None, permissions)` filters tenant-wide
  only for None; rename `Assigned` to `Principals`; `Scheduler.principals` reads in `self.db.session(tenant_id)`;
  export `Principals`. Document it in `docs/getting-started.md`, and pin its phrase in `tests/test_docs.py`.
  Run: the same. Expected: PASS. Then the library's whole suite: `cd python && uv run pytest -q -p no:randomly open-scheduler/tests`.
  Expected: exit 0.
- [ ] **Step 4:** Add `"segno>=1.6"` to the app's dependencies, with a comment (QR codes as SVG for TOTP, spec §5.3,
  BSD-3-Clause); `uv lock`; check the installed licence in its metadata. Expected: BSD. Run the app's suite. Expected:
  exit 0.

### Task 2: Tables, the organization's settings, the sign-up limit

**Files:**
- Create: `src/open_scheduler_app/storage/migrations/versions/osa_0002_second_factor_tokens_admin.py`,
  `src/open_scheduler_app/org_settings.py`, `tests/test_org_settings.py`
- Modify: `src/open_scheduler_app/storage/models.py`, `src/open_scheduler_app/storage/__init__.py`,
  `src/open_scheduler_app/secrets.py` (`ENCRYPTED`), `src/open_scheduler_app/accounts.py` (`create_user(…, user_id=None)`),
  `src/open_scheduler_app/settings.py` (`ThrottleLimits.sign_ups`, `THROTTLE_SIGN_UPS`), `src/open_scheduler_app/throttle.py`
  (the `su` rule and `allow_sign_up`), `tests/test_storage.py`, `tests/test_secrets.py`, `tests/test_settings.py`,
  `tests/test_throttle.py`

(Paths from here on are under `python/open-scheduler-app/` unless they say otherwise.)

**Interfaces:**
- Produces:

```python
# storage.models
class UserRow:                    # + columns
    totp_secret: Mapped[str | None]            # sealed: EncryptedColumn("osa_user", "totp_secret")
    totp_enabled_at: Mapped[datetime | None]   # None: no second factor (a sealed secret is then a pending one)
    totp_last_step: Mapped[int | None]         # BigInteger
    last_sign_in_at: Mapped[datetime | None]
    last_sign_in_how: Mapped[str | None]       # String(32)

class RecoveryCodeRow:            # osa_recovery_code
    id: Mapped[uuid.UUID]; user_id: Mapped[uuid.UUID]   # FK osa_user, CASCADE, indexed
    code_hash: Mapped[str]; used_at: Mapped[datetime | None]
    # unique (user_id, code_hash)

class ApiTokenRow:                # osa_api_token
    id; user_id (FK osa_user CASCADE, index); organization_id (FK osa_organization CASCADE, index)
    # and (organization_id, user_id) → osa_membership, ON DELETE CASCADE
    name: Mapped[str]             # String(100)
    token_hash: Mapped[str]       # unique
    hint: Mapped[str]             # String(8)
    read_only: Mapped[bool]
    created_at; last_used_at: Mapped[datetime | None]; ends_at: Mapped[datetime | None]

class SessionRow:      reauthenticated_at: Mapped[datetime]       # added nullable, backfilled from created_at, then NOT NULL
class OneTimeCodeRow:  failures: Mapped[int]                      # server default 0
class OrganizationRow: settings: Mapped[dict[str, Any]]; auto_join_domains: Mapped[list[str]]   # defaults {} and []
class InvitationRow:   owner: Mapped[bool]                        # server default false

# org_settings.py
Require2fa = Literal["off", "admins", "everyone"]
MAX_INVITATION_DAYS: Final = 30
MAX_TOKEN_DAYS: Final = 3650

@dataclass(frozen=True)
class OrganizationSettings:
    require_2fa: Require2fa = "off"
    default_groups: tuple[uuid.UUID, ...] = ()
    invitation_days: int = 7
    token_max_days: int | None = None

def organization_settings(row: OrganizationRow) -> OrganizationSettings   # odd values read as defaults
def store_settings(row: OrganizationRow, settings: OrganizationSettings) -> None

# settings / throttle
ThrottleLimits.sign_ups: Limit = Limit(20, timedelta(hours=1))           # OPEN_SCHEDULER_THROTTLE_SIGN_UPS
def sign_up_keys(address: str | None) -> list[Key]                         # [Key("su", where)]
Throttle.allow_sign_up(address: str | None) -> bool                        # counts; False past the limit
```

- [ ] **Step 1:** Tests first: the migration upgrades a part C database with rows in it (a session gets
  `reauthenticated_at = created_at`, an organization `{}` and `[]`, a code `failures = 0`, an invitation
  `owner = false`) and downgrades back to `osa_0001` (batch mode on SQLite); the models match the migrated tables
  (part C's comparison test covers the new ones); deleting a membership deletes that organization's tokens of the user
  on both databases; `ENCRYPTED` lists `osa_user.totp_secret`, and `rotate_secrets` re-seals one; `organization_settings`
  reads defaults from `{}`, from wrong types, from out-of-range days and from group ids that aren't UUIDs, and
  `store_settings` round trips; `create_user(…, user_id=…)` uses that id; `THROTTLE_SIGN_UPS` is read like the other
  limits and `allow_sign_up` refuses the 21st in an hour from one address, not from another.
  Run: `cd python && uv run pytest -q -p no:randomly open-scheduler-app/tests/test_storage.py open-scheduler-app/tests/test_secrets.py open-scheduler-app/tests/test_org_settings.py open-scheduler-app/tests/test_settings.py open-scheduler-app/tests/test_throttle.py`.
  Expected: FAIL.
- [ ] **Step 2:** Implement. Run: the same. Expected: PASS.

### Task 3: TOTP and recovery codes

**Files:**
- Create: `src/open_scheduler_app/totp.py`, `tests/test_totp.py`

**Interfaces:**
- Produces:

```python
STEP: Final = 30
DIGITS: Final = 6
WINDOW: Final = 1
SECRET_BYTES: Final = 20
RECOVERY_CODES: Final = 10

def new_secret() -> bytes
def hotp(secret: bytes, counter: int, *, digits: int = DIGITS) -> str      # HMAC-SHA1, dynamic truncation
def step_at(when: datetime) -> int                                          # floor(unix seconds / STEP)
def code_at(secret: bytes, step: int) -> str
def matching_step(secret: bytes, code: str, *, now: datetime, after: int | None) -> int | None
    # the latest step in step_at(now) ± WINDOW, strictly later than `after`, whose code is `code` (spaces
    # removed; anything but 6 ASCII digits matches nothing); compared in constant time
def base32(secret: bytes) -> str                                            # no padding
def otpauth_uri(secret: bytes, *, account: str, issuer: str) -> str        # label and issuer percent-encoded
def qr_svg(uri: str) -> str                                                 # segno, an <svg> element alone
def new_recovery_codes() -> list[str]                                       # RECOVERY_CODES of "ABCD-EFGH-IJKL-MNOP"
def recovery_digest(code: str) -> str | None                                # None when it can't be one
```

- [ ] **Step 1:** Tests first: RFC 4226's ten HOTP values for `12345678901234567890`; RFC 6238's SHA-1 table at
  T = 59, 1111111109, 1111111111, 1234567890, 2000000000, 20000000000 (8 digits); the window (the steps before and
  after match, two away don't); `after` (a code for step *s* doesn't match with `after=s`, nor *s − 1*'s); spaces;
  `"12345"`, `"1234567"`, `"12a456"`, `"١٢٣٤٥٦"` (Arabic-Indic digits) and `""` match nothing; Hypothesis: for any
  secret and time, `code_at(secret, step_at(t))` matches at `t` with `after=None` and never with `after=step_at(t)+1`;
  the URI's parts (an email with `+` and a name with `:` encoded); the SVG is one `<svg` element with no `<script`,
  no `href` and no `xml` declaration; recovery codes: 10, distinct, 16 base32 characters, `recovery_digest` equal for
  `abcd-efgh-ijkl-mnop`, `ABCD EFGH IJKL MNOP` and `ABCDEFGHIJKLMNOP`, None for 15 or 17 characters or a `1`.
  Run: `cd python && uv run pytest -q -p no:randomly open-scheduler-app/tests/test_totp.py`. Expected: FAIL.
- [ ] **Step 2:** Implement with `hmac`, `hashlib`, `base64`, `secrets`, `urllib.parse.quote`, `segno`. Run: the same.
  Expected: PASS.

### Task 4: The second factor and the pending sign-in

**Files:**
- Create: `src/open_scheduler_app/second_factor.py`, `tests/test_second_factor.py`
- Modify: `src/open_scheduler_app/sessions.py`, `src/open_scheduler_app/codes.py` (`Kind` gains `second_factor`,
  `change_email`; `take_attempt`; `invalidate` takes several kinds), `src/open_scheduler_app/throttle.py`
  (`second_factor_keys`), `src/open_scheduler_app/errors.py`, `tests/conftest.py` or `tests/api/conftest.py` (the
  nested-writer watcher), `tests/test_sessions.py`, `tests/test_codes.py`, `tests/test_throttle.py`

**Interfaces:**
- Consumes: `totp.*` (Task 3), `UserRow`, `RecoveryCodeRow`, `OneTimeCodeRow.failures`, `SessionRow.reauthenticated_at`
  (Task 2), `SecretBox`.
- Produces:

```python
# second_factor.py
TOTP_SECRET: Final = EncryptedColumn("osa_user", "totp_secret")

@dataclass(frozen=True, repr=False)
class Enrollment:
    secret: str        # base32
    uri: str
    qr_svg: str

@dataclass(frozen=True, repr=False)
class Proof:
    code: str | None = None
    recovery_code: str | None = None

@dataclass(frozen=True, repr=False)
class Checked:         # a proof matched for one user, which `claim` (through `start_session`) uses up
    user_id: uuid.UUID
    step: int | None
    recovery_hash: str | None

def has_second_factor(user: UserRow) -> bool
def begin(s: Session, user_id: uuid.UUID, *, box: SecretBox, issuer: str) -> Enrollment   # 409 totp.enabled
def finish(database: Database, user_id: uuid.UUID, code: str, *, box: SecretBox, keep_session_id: uuid.UUID | None,
           clock: Clock) -> list[str]
    # matches outside a transaction, then in a write claims the step, enables, ends other sessions and pending
    # sign-ins (decision 10), stores the recovery codes; 400 second_factor.invalid; 409 totp.enabled
def check(database: Database, user_id: uuid.UUID, proof: Proof, *, box: SecretBox, clock: Clock) -> Checked
    # no transaction open: 403 second_factor.required without a proof, second_factor.invalid for a wrong one
def claim(s: Session, checked: Checked, *, clock: Clock) -> None
    # conditional UPDATEs (the user enabled and not disabled; the step later; the code unused):
    # 401 second_factor.expired when TOTP is off or the user disabled, 403 second_factor.invalid when used meanwhile
def disable(s: Session, user_id: uuid.UUID) -> bool        # True when there was one; secret, step and codes gone
def regenerate(s: Session, user_id: uuid.UUID) -> list[str]  # 409 totp.disabled

# sessions.py
PENDING_LIFETIME: Final = timedelta(minutes=5)
PENDING_TRIES: Final = 5

def start_session(s, user_id, *, how, organization_id, address, user_agent, settings, clock, previous=None,
                  proof: Checked | None = None) -> SessionStarted | SecondFactorNeeded
    # a user with TOTP: with a proof for this user, claimed here, the session; without, a pending code (kind
    # second_factor) and `previous` left alone. A proof for another user is a ValueError. A user without TOTP
    # given a proof: 401 second_factor.expired. Every session: reauthenticated_at = now, last_sign_in_at/how set.
def pending_cookie_name(settings: AppSettings) -> str            # "__Host-os_pending" / "os_pending"
def signed_in(response, settings, result, *, clock) -> dict[str, str]   # the pending cookie for SecondFactorNeeded
def clear_pending_cookie(response, settings) -> None

# codes.py
def take_attempt(s: Session, kind: Kind, code: str, *, clock: Clock, tries: int = 5) -> OneTimeCodeRow | None
    # one slot of a live, unused code: None when there's none left
def invalidate(s: Session, user_id: uuid.UUID, *kinds: Kind, clock: Clock) -> None

# throttle.py
def second_factor_keys(user_id: uuid.UUID, address: str | None) -> list[Key]
    # [Key("aa", f"2fa|{user_id}|{where}"), Key("a", f"2fa|{user_id}"), Key("ip", where)]
```

- [ ] **Step 1:** The nested-writer watcher first (the Global Constraints' "never two writers"): engine events on
  `state.database.engine` that note, per thread, the connections held and whether one is in a write, and record a
  violation when a thread opens a write while holding a connection, or a connection while holding a write; the
  `world` fixture asserts none after each test. Prove it with a test that nests a write in a read on purpose (it
  records one). Run part C's API suite with it. Expected: PASS (part C nests no writer); any failure is a part C bug
  to rule on and fix first.
- [ ] **Step 2:** Tests first:
  - `begin` seals a secret that only that row opens (the box's associated data), refuses a user with TOTP on, and a
    second `begin` replaces the pending secret; `finish` with a right code enables, sets `totp_last_step`, stores 10
    hashed recovery codes, ends other sessions and pending sign-ins, and answers the codes; a wrong code enables
    nothing;
  - `check` + `claim`: a code claimed for step *s* fails for *s* and *s − 1* afterwards; two threads claiming one
    checked code: exactly one passes (on PostgreSQL too); a recovery code works once, in any case or spacing; the
    other nine still work; `regenerate` replaces all ten; `disable` removes the secret, the step and the codes; a
    claim after TOTP was switched off, or the user disabled, is `second_factor.expired`;
  - `check` opens the secret with no transaction open;
  - `start_session` for a user with TOTP: without a proof, no session row, a `second_factor` code with the `how` and
    organization, the previous session kept; with a proof, the session, `reauthenticated_at` set, the user's
    `last_sign_in_at` / `how`, and the proof used; with another user's proof, `ValueError`; for a user without TOTP:
    as part C;
  - `signed_in` with `SecondFactorNeeded` sets only the pending cookie (`HttpOnly`, `SameSite=Strict`, `Path=/`,
    `Max-Age=300`, `Secure` and `__Host-` over https) and answers `{"status": "second_factor"}`;
  - `take_attempt`: five slots, then None; ten threads at once take five; an ended or used code has none;
    `invalidate` with several kinds;
  - `repr` of `Enrollment`, `Proof`, `Checked` and `SecondFactorNeeded` holds no secret or code.
  Run: `cd python && uv run pytest -q -p no:randomly open-scheduler-app/tests/test_second_factor.py open-scheduler-app/tests/test_sessions.py open-scheduler-app/tests/test_codes.py open-scheduler-app/tests/test_throttle.py`.
  Expected: FAIL.
- [ ] **Step 3:** Implement. New codes: `second_factor.required`, `second_factor.invalid`, `second_factor.expired`,
  `totp.enabled`, `totp.disabled`. Run: the same. Expected: PASS.

### Task 5: Signing in with a second factor, re-authentication, the `/me` routes

**Files:**
- Modify: `src/open_scheduler_app/api/routes_public.py`, `src/open_scheduler_app/api/routes_session.py`,
  `src/open_scheduler_app/api/schemas.py`, `src/open_scheduler_app/api/deps.py`, `src/open_scheduler_app/accounts.py`,
  `src/open_scheduler_app/web/identify.py` (`Caller.reauthenticated_at`, `Caller.how`), `src/open_scheduler_app/errors.py`
- Create: `tests/api/test_second_factor.py`, `tests/api/test_reauth.py`, `tests/api/test_email_change.py`
- Modify: `tests/api/test_public.py`, `tests/api/test_me.py`, `tests/api/test_bodies.py`, `tests/api/conftest.py`
  (`World.sign_in` follows a second factor when given one; a `totp_for(user)` helper that enrolls through the API and
  records the secret in `secrets`)

**Interfaces:**
- Consumes: Task 4.
- Produces (routes, under `/api/app/v1`):

```text
POST /auth/login                    unchanged body; may answer {"status": "second_factor"} and the pending cookie
POST /auth/login/second-factor      SecondFactorIn {code?, recovery_code?} (exactly one) → SignedInOut
POST /auth/reset-password           ResetIn {code, password, totp_code?, recovery_code?} → SignedInOut
POST /auth/confirm                  ConfirmIn {password, code?, recovery_code?} → ConfirmedOut {until}
POST /me/totp                       (re-auth) → EnrollmentOut {secret, uri, qr_svg}
POST /me/totp/confirm               (re-auth) TotpCodeIn {code} → RecoveryCodesOut {recovery_codes}
DELETE /me/totp                     (re-auth) → 204
POST /me/recovery-codes             (re-auth) → RecoveryCodesOut
PATCH /me                           MePatchIn gains email? (re-auth when given) → MeOut
POST /auth/verify-email             also takes a change_email code
GET /session                        SessionOut gains second_factor_required: bool, totp: bool
GET /me                             MeOut gains totp: bool, has_password: bool
```

```python
# deps.py
REAUTH_FOR: Final = timedelta(minutes=10)
def recently_confirmed(caller: Caller, clock: Clock) -> None    # 403 reauth.required

# accounts.py
def request_email_change(state: AppState, user_id: uuid.UUID, email: str) -> None   # the background task
def change_email(s: Session, code: str, *, clock: Clock) -> tuple[UserRow, str]   # the user and the old address
def set_password(...)    # now also deletes every API token of the user (rows, until Task 6's service exists)
```

Every secret field of these models (`code`, `totp_code`, `recovery_code`, `password`, `secret`, `uri`, `qr_svg`,
`recovery_codes`) is `repr=False`.

- [ ] **Step 1:** Tests first:
  - **done-when 9** (`test_done_when_9_the_second_factor`): Alice enables TOTP through the API; signing in with her
    password answers `second_factor` without a session cookie; her code signs her in; that code again (a new
    sign-in) is refused; a reset with only the code and a password is 403 `second_factor.required` and leaves her
    password, sessions and tokens alone; with her next code it resets and signs in;
  - Review Focus 1, every line: the pending cookie reads nothing (`GET /session`, `GET /api/v1/me`: 401) and writes
    nothing; five wrong codes spend it (then a right code is `second_factor.expired`), also five sent at once
    (threads); after 5 minutes it's ended; Bob's pending cookie with Alice's code fails; a recovery code signs in
    once; guesses past the throttle wait (429); the route needs the app's `Origin`; Alice disabled, or her TOTP
    switched off, between the password and the code: `second_factor.expired`; a reset's five wrong codes spend the
    reset code;
  - `/auth/confirm`: a wrong password is 401 `auth.invalid` and counted; with TOTP, the code is needed and wrong codes
    counted on `second_factor_keys`; it moves `reauthenticated_at`, and every route of decision 8 (those of this task)
    is 403 `reauth.required` 11 minutes after sign-in, then passes after confirming; `/me/password` without TOTP needs
    no confirm; its field errors name `new` (M3);
  - `/me/totp`: enroll, confirm (a wrong code first), recovery codes shown once, Alice's other session ended;
    `POST /me/totp` with TOTP on is 409; a confirm 11 minutes later is `reauth.required`; `DELETE /me/totp` turns it
    off; `POST /me/recovery-codes` replaces them (an old one fails);
  - email change: decision 9's every line: the answer for a taken address is the same, and comes before the work
    (`RecordingOutbox` shows the email only after the answer); the change waits for the code; a code for an address
    taken meanwhile is 409; the old address gets `email_changed`; decision 10: a code asked, then a password reset or
    change, then the code: 400 `code.invalid`;
  - a reset deletes Alice's tokens (rows inserted directly until Task 6);
  - M2: a NUL in an email, password, name or `q` of every body and query of both parts' routes is 422 (extend
    `test_bodies.py`'s table); the new models' `repr` holds no secret.
  Run: `cd python && uv run pytest -q -p no:randomly open-scheduler-app/tests/api`. Expected: FAIL.
- [ ] **Step 2:** Implement. New codes: `reauth.required`, `reauth.needs_provider`. Run: the same, then the app's
  whole suite. Expected: PASS, exit 0.

### Task 6: API tokens

**Files:**
- Create: `src/open_scheduler_app/tokens.py`, `tests/test_tokens.py`, `tests/api/test_tokens.py`
- Modify: `src/open_scheduler_app/web/identify.py`, `src/open_scheduler_app/hooks.py`, `src/open_scheduler_app/api/deps.py`,
  `src/open_scheduler_app/api/routes_session.py`, `src/open_scheduler_app/api/schemas.py`, `src/open_scheduler_app/accounts.py`
  (`set_password` through `revoke_all`), `src/open_scheduler_app/errors.py`, `tests/web/test_identify.py`, `tests/test_hooks.py`

**Interfaces:**
- Consumes: `ApiTokenRow` (Task 2), `organization_settings` (Task 2), `recently_confirmed` (Task 5).
- Produces:

```python
# tokens.py
PREFIX: Final = "osat_"
MAX_TOKENS: Final = 100
USED_EVERY: Final = timedelta(minutes=1)
TOKEN_ROUTES: Final = frozenset({("GET", "/api/app/v1/me"), ("GET", "/api/app/v1/organization/people")})

@dataclass(frozen=True, repr=False)
class NewToken:
    row: ApiTokenRow
    token: str

def create_token(s, *, user_id, organization_id, name: str, read_only: bool, ends_at: datetime | None,
                 settings: OrganizationSettings, clock: Clock) -> NewToken
def find_token(s: Session, token: str) -> ApiTokenRow | None      # by hash; None for anything not osat_…
def token_used(database: Database, row: ApiTokenRow, *, clock: Clock) -> int   # at most once a minute
def revoke(s: Session, user_id: uuid.UUID, token_id: uuid.UUID) -> None        # 404 token.not_found
def revoke_all(s: Session, user_id: uuid.UUID, *, organization_id: uuid.UUID | None = None) -> int

# web.identify.Caller gains
token_id: uuid.UUID | None = None
read_only: bool = False
token_ends_at: datetime | None = None
reauthenticated_at: datetime | None = None   # Task 5
how: str | None = None                       # Task 5
second_factor_setup: bool = False            # Task 7
```

```text
GET    /me/tokens         → TokensOut {items: [TokenOut {id, name, hint, organization_id, organization_name,
                                                          read_only, created_at, last_used_at, ends_at}]}
POST   /me/tokens         TokenIn {name, organization_id?, read_only=false, ends_at?} (re-auth)
                          → 201 TokenCreatedOut (TokenOut + token, repr=False)
DELETE /me/tokens/{id}    → 204
```

- [ ] **Step 1:** Tests first:
  - **done-when 10** (`test_done_when_10_api_tokens`): Alice makes a token and a read-only one; the first reads
    `GET /api/v1/workspaces` as Alice in her organization and creates a workspace; the read-only one reads and gets
    403 `token.read_only` on `POST`, `PUT`, `PATCH`, `DELETE`; revoking the first stops it (401); resetting her
    password stops the second;
  - Review Focus 2, every line, on both APIs, including a read-only token creating a calendar feed (the `ics`
    plugin's route): 403 `token.read_only`; `HEAD` and `OPTIONS` pass;
  - a walk over every (method, path) of the app's OpenAPI document with a valid token: only `TOKEN_ROUTES` answer
    other than 403 `token.session_required` (the public routes too);
  - ended (with `FakeClock`), a disabled user, the membership row deleted by a plain `DELETE` (the foreign key takes
    the token; and with the key's cascade turned off in a test of `Identify` alone, the membership check still
    answers 401): 401; `token.other_organization` for a header naming another of her organizations; a malformed
    bearer (`osat_`, a JWT, `Bearer` alone, a non-ASCII value) is 401, never 500;
  - `last_used_at` written at most once a minute (count the writes);
  - `token_max_days`: the default end, a later end refused, a past end refused, no cap without the setting, a token
    made before the cap keeps its end; `MAX_TOKENS`; the organization must be one of hers;
  - the token appears once, in the creation's answer; `GET /me/tokens` shows the hint, never the token; the stored
    row holds the hash only;
  - hooks: `credentials_expire_at` is the token's end, `challenge` is `Bearer`, `get_current_user` the token's user
    with their groups in its organization.
  Run: `cd python && uv run pytest -q -p no:randomly open-scheduler-app/tests/test_tokens.py open-scheduler-app/tests/api/test_tokens.py open-scheduler-app/tests/web open-scheduler-app/tests/test_hooks.py`.
  Expected: FAIL.
- [ ] **Step 2:** Implement. `Identify` reads a bearer before the cookie: a valid token (found, not ended, its user
  active and a member of its organization) sets the caller and skips the cookie, CSRF and origin checks; under
  `/api/app/` only `TOKEN_ROUTES` pass (403 `token.session_required`); read-only and unsafe → 403 `token.read_only`;
  `token_used` after the read. New codes: `token.read_only`, `token.session_required`, `token.other_organization`,
  `token.not_found`, `token.limit`, `token.ends_invalid`. Run: the same, then the app's suite. Expected: PASS, exit 0.

### Task 7: Organization admin: settings, members, groups, `require_2fa`

**Files:**
- Create: `src/open_scheduler_app/admins.py`, `src/open_scheduler_app/giving.py`,
  `src/open_scheduler_app/api/routes_organization.py`, `tests/test_admins.py`, `tests/test_giving.py`,
  `tests/api/test_organization_admin.py`
- Modify: `src/open_scheduler_app/organizations.py` (groups and members' services), `src/open_scheduler_app/web/identify.py`
  (`second_factor_setup`; the organization routes need the header for cookie writes), `src/open_scheduler_app/app.py`
  (`Identify` gets the scheduler and the paths), `src/open_scheduler_app/api/__init__.py`, `src/open_scheduler_app/api/schemas.py`,
  `src/open_scheduler_app/api/deps.py` (`OrgMember`, `OrgAdmin`), `src/open_scheduler_app/errors.py`

**Interfaces:**
- Consumes: `Scheduler.principals` (Task 1), `OrganizationSettings` (Task 2), `Caller` (Tasks 5, 6).
- Produces:

```python
# admins.py
def admin_principals(scheduler: Scheduler, organization_id: uuid.UUID) -> Principals   # no app transaction open
def admin_people(s: Session, organization_id: uuid.UUID, principals: Principals) -> set[uuid.UUID]
    # active members the principals name: users, members of named groups, everyone
def lock_organization(s: Session, organization_id: uuid.UUID) -> OrganizationRow     # 404 organization.not_found
def keep_an_admin(s: Session, organization_id: uuid.UUID, principals: Principals, before: set[uuid.UUID]) -> None
    # flushes, counts again: 409 member.last_admin when `before` had someone and nobody is left
def is_admin(scheduler: Scheduler, database: Database, organization_id: uuid.UUID, user_id: uuid.UUID) -> bool

# giving.py
def library_user(caller: Caller) -> User
def group_assignments(ss: SchedulerSession, group_id: uuid.UUID) -> list[RoleAssignmentOut]   # every page
def check_groups(ss: SchedulerSession, group_ids: Iterable[uuid.UUID]) -> None   # role.assign on each; 403
def check_roles(ss: SchedulerSession, roles: Sequence[RoleGrant], *, placeholder: str) -> None   # dry runs

@dataclass(frozen=True)
class RoleGrant:
    role_id: uuid.UUID
    workspace_id: uuid.UUID | None = None
```

```text
GET    /organization                          → OrganizationAdminOut {id, name, require_2fa, default_groups,
                                                 invitation_days, token_max_days}
PATCH  /organization                          OrganizationPatchIn (any of those) → OrganizationAdminOut
GET    /organization/members?q&cursor&limit   → MembersOut {items: [MemberOut {id, email, display_name, groups,
                                                 totp, disabled, last_sign_in_at, last_sign_in_how, joined_at}],
                                                 next_cursor}
PATCH  /organization/members/{user_id}        MemberPatchIn {groups} → MemberOut
DELETE /organization/members/{user_id}        → 204
GET    /organization/groups                   → GroupsOut {items: [GroupOut {id, name, description, source,
                                                 member_ids}]}
POST   /organization/groups                   GroupIn {name, description=""} → 201 GroupOut
PATCH  /organization/groups/{id}              GroupPatchIn {name?, description?} → GroupOut
DELETE /organization/groups/{id}              → 204
PUT    /organization/groups/{id}/members      GroupMembersIn {user_ids} → GroupOut
```

- [ ] **Step 1:** Tests first, on an organization whose library roles are made through the library's API in the
  tests' setup (an `owner`, an `admin` without `booking.view_private`, a `member`):
  - every route: a member without `tenant.admin` gets 403 (the library's code); another organization's ids are 404;
    a cookie write without the organization header is 403 `organization.required` (Review Focus 3's last line);
  - Review Focus 3, every line for groups (an admin without `booking.view_private` can't join, leave, empty or
    delete a group holding it, also when that is its 101st assignment, nor make it a default group; can rename it);
    synced groups can't have members set or be default groups; `PUT …/members` with a non-member's id is 422;
  - Review Focus 4: removing the last admin, taking them out of the only admin group, deleting that group, emptying
    it with `PUT`: 409 `member.last_admin`, nothing changed in the app or the library; with a second admin, each
    passes; on PostgreSQL (`pg`-marked, as part C's setup race), two threads removing two admins from each other at
    once, and one removing A (a direct admin) while another takes B out of the admin group: one 409, an admin left,
    and the losing request purged nobody's roles;
  - removing a member: their membership, group memberships and tokens in that organization go, their sessions'
    current organization is cleared, their library role assignments are purged after the app's write, their bookings
    stay; an admin removing themselves works unless they're the last;
  - settings: each field's validation (422 `validation_failed` items), `default_groups` of another organization's
    group 422, of a group the admin can't give 403;
  - `require_2fa`: `everyone` makes a member without TOTP get 403 `second_factor.setup_required` from
    `/api/v1/workspaces` and `/organization/people`, but not from `/session` (which says so), `/me/totp*`,
    `/auth/confirm` or `POST /organizations`; `admins` only for the admins; a token of such a member is refused the
    same way; setting up TOTP lifts it;
  - members list: fields, `q` on name and email (escaped), cursor paging, disabled members flagged;
    `GET /organization/people` leaves disabled members out (M10).
  Run: `cd python && uv run pytest -q -p no:randomly open-scheduler-app/tests/test_admins.py open-scheduler-app/tests/test_giving.py open-scheduler-app/tests/api/test_organization_admin.py`.
  Expected: FAIL. Then `just test-pg python/open-scheduler-app/tests/api/test_organization_admin.py` (background,
  long timeout). Expected: FAIL.
- [ ] **Step 2:** Implement, in decision 17's order. If `purge_user` or a group assignment's deletion can't run in a
  dry run as the decision assumes, ledger a ruling with the order used instead and its test. New codes:
  `member.not_found`, `member.last_admin`, `member.exists`, `group.not_found`, `group.synced`, `group.name_taken` (409,
  case-insensitive within the organization), `organization.not_found`, `second_factor.setup_required`. Run: the same
  on both databases. Expected: PASS.

### Task 8: Invitations that give groups and roles

**Files:**
- Modify: `src/open_scheduler_app/invitations.py`, `src/open_scheduler_app/api/routes_organization.py`,
  `src/open_scheduler_app/api/routes_public.py` (sign-up with an invitation), `src/open_scheduler_app/api/routes_session.py`
  (`/invitations/accept`), `src/open_scheduler_app/api/schemas.py`, `src/open_scheduler_app/errors.py`
- Create: `tests/api/test_invitations_admin.py`
- Modify: part C's tests of `invitations`, `tests/api/test_public.py`

**Interfaces:**
- Consumes: `giving.*`, `admins.*` (Task 7), `organization_settings` (Task 2), `create_user(…, user_id=…)` (Task 2).
- Produces:

```python
# invitations.py
@dataclass(frozen=True)
class Grants:
    invitation_id: uuid.UUID
    organization_id: uuid.UUID
    invited_by: uuid.UUID | None
    groups: tuple[uuid.UUID, ...]
    roles: tuple[RoleGrant, ...]
    owner: bool
    handed: bool                  # the code was given to an admin: accepting it verifies nothing

def create(s, *, organization_id, email, invited_by, groups=(), roles=(), owner=False, lifetime, clock)
    -> tuple[InvitationRow, str]                                   # 409 invitation.pending, member.exists
def grants(s: Session, code: str, email: str, *, clock: Clock) -> Grants
    # what accepting gives, the code unused: as part C's refusals
def check_grants(state: AppState, grants: Grants) -> None
    # as the inviter (an owner invitation: the inviter is still an active instance admin): 403 invitation.not_allowed
def accept(s: Session, code: str, user: UserRow, *, clock: Clock) -> MembershipRow
    # membership, groups that still exist, accepted; the email verified unless handed
def assign(state: AppState, grants: Grants, user_id: uuid.UUID) -> None   # after the write: roles as the inviter
def renew(s: Session, invitation_id: uuid.UUID, organization_id: uuid.UUID, *, inviter: uuid.UUID, lifetime, clock)
    -> tuple[InvitationRow, str]                                   # handed; 404 for an owner invitation
def withdraw(s: Session, invitation_id: uuid.UUID, organization_id: uuid.UUID) -> None
```

```text
GET    /organization/invitations              → InvitationsOut {items: [InvitationAdminOut {id, email, groups,
                                                 roles, invited_by, created_at, ends_at, ended}]}
POST   /organization/invitations              InvitationIn {email, groups=[], roles=[{role_id, workspace_id?}]}
                                              → 201 InvitationAdminOut
DELETE /organization/invitations/{id}         → 204
POST   /organization/invitations/{id}/link    → LinkOut {link} (repr=False)
```

- [ ] **Step 1:** Tests first:
  - making one: decision 19's checks (groups of the organization, synced groups refused, a role the admin can't give
    403, a role or workspace that doesn't exist 422 from the library's dry run, a pending one 409, a member 409, the
    `inv` limit 429); the email in `RecordingOutbox` with a fragment link; the answer has no code;
  - `/link`: the old code stops, the new one works, the end is renewed, the caller becomes the inviter; an admin who
    can't give its grant gets 403 (Review Focus 3); an owner invitation is 404;
  - Review Focus 5: a handed code's acceptance (signing up with it, or accepting signed in) joins without verifying
    the email; an emailed code's verifies it;
  - accepting, signed in and by signing up: the membership, the groups (a deleted one skipped), the role assignments
    (through the library's API: the new member holds them); the inviter lost the permission meanwhile, or was
    disabled or removed, or deleted: 403 `invitation.not_allowed`, nothing joined, the code unused; an existing
    account that was a member before has its leftover assignments purged before it joins;
  - an `owner` invitation: the new member is the library's owner of the organization, by signing up and by
    accepting; its inviter demoted from instance admin: 403;
  - accepting nests no writer (the watcher).
  Run: `cd python && uv run pytest -q -p no:randomly open-scheduler-app/tests/api/test_invitations_admin.py open-scheduler-app/tests/api/test_public.py`.
  Expected: FAIL.
- [ ] **Step 2:** Implement. Remove `invitation.needs_part_d`; new codes: `invitation.not_found`, `invitation.pending`,
  `invitation.not_allowed`. Run: the same, then the app's suite. Expected: PASS, exit 0.

### Task 9: Instance admin, auto-join, open sign-up limits

**Files:**
- Create: `src/open_scheduler_app/api/routes_instance.py`, `src/open_scheduler_app/users.py` (flags, the second factor's
  removal, deletion, the last instance admin), `tests/api/test_instance_admin.py`, `tests/test_users.py`
- Modify: `src/open_scheduler_app/instance.py` (`store_instance`), `src/open_scheduler_app/organizations.py`
  (auto-join domains, `auto_join`, `add_owner`), `src/open_scheduler_app/accounts.py` (`verify_email` says whether it
  verified the account for the first time), `src/open_scheduler_app/api/routes_public.py` (sign-up's limit, auto-join
  on verify), `src/open_scheduler_app/api/__init__.py`, `src/open_scheduler_app/api/schemas.py`,
  `src/open_scheduler_app/api/deps.py` (`InstanceAdmin`, `InstanceWrite`), `src/open_scheduler_app/errors.py`

**Interfaces:**
- Consumes: Tasks 2, 4, 7, 8.
- Produces:

```python
# users.py
def lock_instance_admins(s: Session) -> list[UserRow]
def set_flags(s, user_id, *, disabled: bool | None, instance_admin: bool | None, email_verified: bool | None,
              clock: Clock) -> UserRow             # 409 instance.last_admin; disabling ends sessions and codes
def remove_second_factor(s: Session, user_id: uuid.UUID, *, clock: Clock) -> bool   # and ends the sessions
def delete_user(state: AppState, user_id: uuid.UUID) -> None   # decision 21's order

# organizations.py
def check_domains(domains: Sequence[str]) -> list[str]          # 422 domain.invalid
def auto_join(state: AppState, user_id: uuid.UUID) -> list[uuid.UUID]   # after the verifying write
def add_owner(state: AppState, organization_id: uuid.UUID, user_id: uuid.UUID) -> None
    # leftovers purged, bootstrap_owner, membership
```

```text
GET    /instance                               → InstanceOut {instance_name, sign_up, organization_creation}
PATCH  /instance                               InstancePatchIn (any of those) → InstanceOut
GET    /instance/organizations?q&cursor        → InstanceOrganizationsOut {items: [InstanceOrganizationOut {id,
                                                  name, members, auto_join_domains, created_at}], next_cursor}
POST   /instance/organizations                 InstanceOrganizationIn {name, owner: {user_id} | {email}}
                                               → 201 InstanceOrganizationOut (+ link when invited)
PATCH  /instance/organizations/{id}            {name?, auto_join_domains?} → InstanceOrganizationOut
POST   /instance/organizations/{id}/owner      {user_id} | {email} → 200 (+ link when invited)
GET    /instance/users?q&cursor                → InstanceUsersOut {items: [InstanceUserOut {id, email, display_name,
                                                  email_verified, instance_admin, disabled, totp, organizations,
                                                  created_at, last_sign_in_at}], next_cursor}
PATCH  /instance/users/{id}                    {disabled?, instance_admin?, email_verified?} → InstanceUserOut
POST   /instance/users/{id}/reset-link         → LinkOut
DELETE /instance/users/{id}/second-factor      → 204
DELETE /instance/users/{id}                    → 204
```

- [ ] **Step 1:** Tests first:
  - every route: a member without the flag gets 403 `instance.admin_required`; a token gets 403
    `token.session_required`; every write 11 minutes after sign-in is 403 `reauth.required`; an unknown id 404
    (`user.not_found`, `organization.not_found`);
  - `/instance`: opening sign-up makes `POST /auth/sign-up` work; `organization_creation: everyone` lets a member
    create one;
  - organizations: create with an existing user (they're the owner: `bootstrap_owner`, membership), with an email
    (an owner invitation, its link in the answer, an email queued); rename; domains validated (uppercase lowered,
    `xn--` accepted, `bad_domain`, `com`, a URL, 51 domains refused); `/owner` gives an organization whose admins
    are gone an owner again, by user and by email (the old owner invitation stops);
  - users: `q`, paging, their organizations; the last instance admin can't be demoted, disabled or deleted (409),
    also two admins demoting each other at once on PostgreSQL; disabling ends sessions, `change_email` codes and
    pending sign-ins, and refuses tokens; `email_verified` sets and clears; the reset link works once, signs in
    through the second factor, and verifies nothing; removing the second factor ends sessions and queues
    `second_factor_removed`;
  - deleting a user: refused when they're an organization's last admin (params name it), with nothing purged;
    otherwise their rows are gone (memberships, groups, sessions, tokens, recovery codes, codes), their role
    assignments purged in every organization after the write, their bookings kept with the id;
  - auto-join (Review Focus 5): a sign-up at `acme.example` verified joins Acme with its default groups, also when
    the code was re-sent; an existing account verifying a changed email doesn't; an instance admin setting
    `email_verified` doesn't; an invitation's acceptance doesn't add auto-join organizations; a subdomain doesn't
    match; an address whose domain can't be IDNA-encoded matches nothing;
  - open sign-up limit: the 21st sign-up from one address in an hour is 429, from another address it passes.
  Run: `cd python && uv run pytest -q -p no:randomly open-scheduler-app/tests/api/test_instance_admin.py open-scheduler-app/tests/test_users.py`.
  Expected: FAIL.
- [ ] **Step 2:** Implement. New codes: `instance.admin_required`, `instance.last_admin`, `user.not_found`,
  `domain.invalid`. Run: the same on both databases, then the app's suite. Expected: PASS, exit 0.

### Task 10: The CLI

**Files:**
- Modify: `src/open_scheduler_app/cli.py`, `tests/test_cli.py`

**Interfaces:**
- Consumes: `users.remove_second_factor` (Task 9), `ENCRYPTED` (Task 2).
- Produces: `open-scheduler admin disable-2fa --email E` (exit 0 and "switched off" or "had none"; exit 1 for an
  unknown email, without a hint whether others exist).

- [ ] **Step 1:** Tests first: `admin disable-2fa` for a user with TOTP (off, sessions ended, recovery codes gone),
  without (says so, exit 0), an unknown email (exit 1); `app rotate-secrets` re-seals a TOTP secret sealed with the
  old key, and the user's codes still work after. Run: `cd python && uv run pytest -q -p no:randomly open-scheduler-app/tests/test_cli.py`.
  Expected: FAIL.
- [ ] **Step 2:** Implement. Run: the same. Expected: PASS.

### Task 11: Isolation for every route, docs, roadmap, the whole suite

**Files:**
- Modify: `tests/api/test_isolation.py`, `tests/api/test_openapi.py` (if its route list is explicit), `openapi.json`
  (`just gen-client`), `docs/self-hosting.md`, `tests/test_self_hosting_docs.py`, `docs/roadmap.md`

- [ ] **Step 1:** Isolation first: a probe in `CHECKS` for every new route: Alice, an admin of Acme with a token of
  hers, probes Globex with Globex's header, with Globex's member, group, invitation and token ids, and through each
  `/instance` route without the flag; the instance routes are in `NOT_SCOPED` (installation-wide, the flag needed);
  part C's `test_an_instance_admin_who_isnt_a_member_gets_nothing_of_globex` keeps its claim for the library's API
  and the app's organization routes, and lists `/instance*` as the flag's by design.
  Run: `cd python && uv run pytest -q -p no:randomly open-scheduler-app/tests/api/test_isolation.py`. Expected: FAIL
  (routes without probes) until every probe is in, then PASS.
- [ ] **Step 2:** Docs, with the docs test pinning each phrase first (FAIL, then PASS):
  - `docs/self-hosting.md`: "Second factor" (enrolling, recovery codes, what an organization's `require_2fa` does,
    `admin disable-2fa`), "API tokens" (making one, read-only, `token_max_days`, what a token reaches, revoking),
    "Administering an organization" (members, groups, invitations, handed links, giving only what one holds, the last
    admin, and the recovery when an organization lost its admins: `/instance/organizations/{id}/owner` or
    `open-scheduler roles bootstrap`), "The instance admin" (the installation's settings, organizations, auto-join
    domains, users, reset links, deleting an account and what stays), and `THROTTLE_SIGN_UPS` among the settings;
  - `docs/roadmap.md`: M7's row says parts C–D done.
- [ ] **Step 3:** `just gen-client`; `just lint` (ruff, pyright strict: 0 errors); `just test` (exit 0); `just test-pg`
  (background, long timeout; exit 0). Expected: all green. Then the ledger's task lines, and the Fable review of the
  whole part (the owner's process) before any commit.

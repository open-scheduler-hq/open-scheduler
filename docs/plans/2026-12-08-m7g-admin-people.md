# M7 Part G: Admin Screens for People Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Execution method chosen by the owner:** native (implemented in one session). A sub-agent on the Fable model
> reviews this plan before it is committed. After the last task, another reviews and tests the whole batch
> thoroughly, **before anything is committed**. The findings are fixed, and only then is the batch committed to `main`
> and pushed.

**Goal:** Part G of M7: the web app's admin screens for people (spec §10, "Part G, people"). An organization's
admins edit the organization, its members and invitations, its groups, and its roles and role assignments; instance
admins edit the instance's settings, its email (SMTP), its sign-in providers, its organizations with their auto-join
domains, and its users. Every screen calls the app's API (parts C–E) or the library's, so everything stays
scriptable; the backend needs no new route, only one field (`GroupOut.synced`, decision 8).

It covers spec §1.4 done-when 14, §10's part G table, §12's web-app items for part G and §13's lines for this part.
Workspaces and everything in them (resource types, resources, booking types, calendars, quotas, blocked periods,
webhooks, plugins' tenant panels, data) are part H.

**Architecture:**

- **Two admin areas, each a layout with a side navigation**, as the account's settings have:
  - `/o/:org/admin/…`: the organization's sections, under the organization layout, so the page's organization names
    every request (part F, decision 1). Shown to members whom the library allows `tenant.admin` there
    (`GET /api/v1/me` → `tenant_admin`).
  - `/admin/…`: the instance's sections, under the account layout. Shown to instance admins (`session.instance_admin`).
- **Thin screens.** Each section reads with `useApi` or `usePaged`, writes through the app's or the library's client,
  and shows the server's refusals by their code (core's `formatProblem`), with field errors next to their fields
  (`Form`, decision 15). The server decides what an admin may do; the screens never guess beyond hiding a section
  from someone who can't open it. Instance writes go through part F's confirmation (`useConfirm`).
- **Shared pieces** in `src/admin/`: the two layouts, a list that becomes cards when it is narrow, a checkbox group, a
  person picker over `GET /api/app/v1/organization/people?q=`, a "shown once" block for links (extracted from the
  tokens page), and the role assignment form, used by the Roles section and a group's page.
- **End-to-end tests** in Chromium against the real backend (part F's harness): done-when 14, the self-grant refusal,
  an instance flow, and every admin screen and form at 360 px and 768 px in German without overflow or CSP
  violations.

**Tech Stack:** as part F: TypeScript 5.9 (strict), React 19.3, React Router 8.5, Vite 8.4, `openapi-fetch` 0.17, Vitest
5.1 with happy-dom 21 and Testing Library, Playwright 1.65.2, Biome 2.6.9. No new dependency.

**Spec:** `docs/specs/2026-12-06-m7-app.md`: §1.4 done-when 14, §6.4, §6.5, §7.1, §7.4, §8.1, §9.2, §9.3, §10, §12,
§13, §15 decision 3; part D's and E's plans for the API (`docs/plans/2026-12-07-m7d-second-factor-tokens-admin.md`,
`docs/plans/2026-12-07-m7e-oidc-and-email.md`); part F's plan for the app's structure
(`docs/plans/2026-12-08-m7f-web-app.md`). Revised after its independent review (2026-12-08); review notes:
`private/ledgers/2026-12-08-m7g-plan-review.md`.

## Global Constraints

- **Library first** (part F): the app uses only the packages' public exports; nothing is copied from them.
- **One permission system** (spec §15 decision 3): organization admin is the library's `tenant.admin`; the app adds
  only the instance admin flag. The screens offer what the API allows and show its refusals; they enforce nothing.
- **What an admin gives must be what they may give** (spec §6.4): the server refuses a group change, an invitation,
  a new link, a role's permissions or an assignment that gives more than the admin holds (`forbidden`, 403); the screen
  shows that refusal with the line "You can only give what you hold yourself." (`app.admin.giveOnlyYours`), keeps its
  form as it was, and shows nothing as done (no optimistic update).
- **Every instance write asks for a recent confirmation** (`InstanceWrite`, `app/api/deps.py`): the server answers 403
  `reauth.required` when the session wasn't begun or confirmed in the last 10 minutes. Every instance write goes
  through part F's `useConfirm()` (`src/settings/confirm.tsx`): the confirmation dialog, then the same request again;
  a cancelled confirmation leaves the form or row as it was, without an error.
- **Secrets are write-only and links shown once:** the SMTP password and a provider's client secret are never shown
  (`password_set`, `has_client_secret`); an empty secret field means "keep it" (no key sent); the fields are
  `autoComplete="new-password"` (the SMTP username `autoComplete="off"`), so a browser never fills the admin's own
  login into them; after a save they are empty again. Invitation links, reset links and an owner's invitation link
  are shown once in `ShownOnce`, held only in the component's state, never in storage, `history.state` or the address.
- **Every screen works at 360 px, at a tablet's width and with a keyboard;** a form's fields have labels and their
  errors are tied to them; a destructive action asks first (`ConfirmButton`) and keeps the focus in place; a page's
  main heading gets focus after navigation (part F's `Page`).
- **Every user-facing string is in both message files** (spec §4.13), German formal ("Sie"), checked by part F's
  tests (key parity, placeholders, the "Sie" register).
- **Content security policy** (spec §5.6): no inline script or `<style>`; the e2e fixture fails on a violation.
- **Tests fake only what exists:** `test/fake-api.ts` refuses operations, queries and problem codes that the OpenAPI
  documents and the catalogs don't have (part F), and from Task 1 also a 422 item's code. Fake 422s use the paths the
  server sends (decision 15).
- **Style:** Biome (`js/biome.json`), TypeScript strict with `noUncheckedIndexedAccess`; Python as parts C–F.
- **No commit and no push** until the Fable review of the whole part and its fix pass.

## Decisions made while planning (ledgered as rulings in Task 1)

1. **Paths.** Spec §9.2 and §10 put the admin screens under `/admin`. Part F's decision 1 put every organization page
   under `/o/:org`, so two tabs can administer two organizations: the organization's sections are
   `/o/:org/admin/organization`, `/o/:org/admin/members`, `/o/:org/admin/groups`, `/o/:org/admin/groups/:group`,
   `/o/:org/admin/roles`, `/o/:org/admin/roles/:role`, `/o/:org/admin/assignments` (`/o/:org/admin` goes to
   `organization`); part H adds its sections beside them. The instance's are `/admin/settings`, `/admin/email`,
   `/admin/sign-in`, `/admin/organizations`, `/admin/users` (`/admin` goes to `settings`). Spec §9.2 and §10 are
   amended (Task 10); the owner is told, as this changes the spec's paths.
2. **Who sees what.** The user menu gains "Administration" (to `/o/<org>/admin`) when `GET /api/v1/me` for the
   header's organization says `tenant_admin`, and "Instance administration" (to `/admin`) for instance admins. The
   header reads `/api/v1/me` on its own (its own catch; a failure hides the link and touches nothing else). Each
   organization section declares what it needs (`needs: 'tenant.admin'`; part H adds `workspace.admin` sections); the
   layout lists only the sections the person may open and, on a direct link to one they can't, shows "Only the
   organization's administrators can open this." A section that answers `forbidden` on its first read rereads
   `/api/v1/me` (the person may have lost the role meanwhile). The instance layout shows the not-found page to anyone
   who isn't an instance admin (as the server's 403 would).
3. **Lists** (`AdminList`): a table, which turns into cards (rows as blocks, cells labelled from the column header)
   when **the list's own width** is under 600 px (a CSS container query on the list's wrapper, `container-type:
   inline-size`), not the viewport's, since the admin layout's side navigation takes 14 rem from 600 px up. A row with
   more than two actions folds them behind an "Actions" disclosure. Paged reads (members, users, organizations) use
   part F's `usePaged` with a search box (`q`, applied 300 ms after typing stops, or on Enter) and "Show more";
   `usePaged` gains `replace(row)` and `remove(key)` (Task 1), so an action changes its row without rereading the
   list (rereading would drop the pages already shown and the focus).
4. **Names** (`readAdminNames`, Task 3): members through `GET /api/app/v1/organization/members` (every page of 200,
   at most 50 pages; past that `cut` and a note), groups through `GET /api/app/v1/organization/groups`, workspaces
   through `GET /api/v1/workspaces` (every page), roles through `GET /api/v1/roles`. `principalName` and `scopeName`
   live beside it: "Everyone", a group's name or "Former group", a member's name or "Former member", "Whole
   organization", a workspace's name or "A workspace you can't see" (`GET /v1/workspaces` lists only what the admin
   may view). The person picker searches `GET /api/app/v1/organization/people?q=` (one page of 20 while typing), so
   it works in organizations of any size; it finds active members by name only (as the server does).
5. **Permissions' texts.** The core's nine permissions get a name and a sentence each in the app's message files
   (`app.permission.<name>`, `app.permission.<name>.hint`). A plugin's permission `<plugin>.<rest>` is grouped under
   its plugin and shows the plugin's text `<plugin>.permission.<rest>` (and `….hint`) when the plugin's texts (loaded
   by part F into the translator's layers) have it, else its name (part F's `keyOrText`). Plugin texts must start
   with `<plugin>.` (the library refuses others), so this is the convention the guide documents.
6. **Roles.** A role's form edits its name, description and permissions (checkboxes, core's then each plugin's);
   preset roles are tagged with their preset's translated name (`app.preset.<preset>`) and stay editable (the library
   allows it). "Add missing preset roles" calls `POST /api/v1/roles/presets` and says "The preset roles are up to
   date." (the list rereads). A role's page lists where it is assigned (`GET /api/v1/role-assignments?role_id=…`),
   with `principalName` and `scopeName`, linking to the assignments page. Refusals: `role.name_taken` at the name,
   `role.in_use` on delete, `role_assignment.last_admin` when `tenant.admin` leaves the only role giving it,
   `forbidden` for a permission the admin doesn't hold.
7. **Assignments** (`/o/:org/admin/assignments`): every assignment (`GET /api/v1/role-assignments`, every page; this
   read needs `tenant.admin`, while `workspace_id=` would need `workspace.admin` in it), filtered **on the page** by
   scope (everything, the whole organization, one workspace). "Add" opens `AssignmentForm`: the role, who (a member
   through the picker, a group, or everyone) and where (the whole organization or a workspace). Removing asks first;
   `role_assignment.last_admin` and `forbidden` show in the row.
8. **Groups.** The list shows name, description, members' count and its source ("Set here", or "From <provider>"
   for a group whose `source` is `oidc:<slug>`, by the provider's name from `GET /api/app/v1/status`'s `providers`,
   else the slug). **`GroupOut` gains `synced`** (backend, Task 1): whether a provider that exists sets its members
   (`oidc.registry.synced`); a group of a provider that's gone counts as manual on the server, and the screen can't
   know which providers exist. A synced group's name and members are read-only. Default groups and an invitation's
   groups offer only `source == "manual"` groups (the server skips the others when someone joins, so offering them
   would do nothing); the others show disabled with their source. A group's page shows its members (add through the
   picker, remove, saved with `PUT …/groups/{id}/members`), its role assignments (from `GET /api/v1/role-assignments
   ?principal_kind=group&principal_id=…`, with `AssignmentForm` fixed to the group) and rename and delete.
   **Disabled members** stay in their groups, but the server takes only active members in `user_ids`: the page tags
   them "Disabled" and says, before a save, "Disabled members leave the group when you save." (they're left out of
   the body). A 404 on the group's page says the group is gone and links back to the list.
9. **Members.** Each row: name, email, groups, second factor (on, off), last sign-in (time ago and how: `password`,
   `setup`, `invitation`, `reset`, `oidc:<slug>` as the provider's name; anything else as it is), disabled; the
   admin's own row is tagged "You". "Groups" opens a dialog of checkboxes; a **synced** group shows disabled and is
   **kept as it is in the body** (the server takes the member's whole list and refuses a change to a synced group):
   the body is the checked groups that aren't synced plus the member's synced groups, unchanged. "Remove" asks first.
   Refusals (`member.last_admin`, `forbidden`, `group.synced`) show in the dialog or the row.
10. **Invitations** (on the Members page, below the members): pending and ended invitations (ended ones tagged
    "Ended"). "Invite" opens a form: email, groups (manual ones, decision 8), roles (rows of role and where, added and
    removed). After it's made: "Invitation emailed to {email}." when `GET /api/app/v1/status` says `smtp`, else "Email
    isn't set up: copy the link and send it yourself." with the link made at once (`POST …/invitations/{id}/link`) and
    shown once. Every invitation, ended ones too, has "New link" (shown once; the old one stops; an ended one is
    renewed) and "Withdraw" (asks first). `invitation.pending`, `member.exists`, `invitation.limit` and `forbidden`
    show their texts.
11. **The organization's settings:** name, language (none, English, German), second factor (`off`, `admins`,
    `everyone`, with a note when the admin's own account has none: "You'll be asked to set up a second factor."),
    default groups (manual groups, decision 8), invitation days (1–30), token days (empty for no limit, 1–3650); only
    what changed is sent (as the profile does). After a save the session is reread (the header and switcher show the
    new name).
12. **The instance's sections** (every write through `useConfirm`, the constraint above):
    - **Settings:** name, sign-up (closed, open), who creates organizations (instance admins, everyone). A saved name
      rereads the status (the header shows it).
    - **Email:** the source (`environment`: the values read-only, with a note that the environment's settings win;
      `saved`: the form and "Remove"; `none`: the form). The password field is empty, with "A password is set; leave
      this empty to keep it." when one is. "Send a test email", whatever the source, sends to the admin's own address
      (`POST /instance/smtp/test` → "A test email went to {to}."); a refusal shows its code (`smtp.failed` and the rest
      from part E). A save or removal rereads the status (the invitation text depends on `status.smtp`).
    - **Sign-in providers:** each provider with its redirect URI (a read-only field with "Copy", for the provider's
      settings), source and state (enabled, "Replaced by the environment" when shadowed); environment providers
      read-only. "Add" and "Edit" open the form with `ProviderIn`'s fields: slug and issuer fixed on Edit (the server
      answers `value.fixed`), the client secret write-only with a "Remove the client secret" checkbox on Edit (sends
      `client_secret: null`), scopes as lines, the organization from the instance's organizations. Its cross-field
      rules are checked in the form before sending, since the server reports them without a field: syncing groups
      needs a groups claim and an organization. `default_groups` (ids of the provider organization's groups, which no
      instance route lists) is not edited here: the form shows how many are set and that the API sets them, and never
      sends the key. "Delete" asks first. `oidc.slug_taken` and `oidc.discovery_failed` show at their fields.
    - **Organizations:** searchable list (name, members, auto-join domains, created); "New organization": name and
      its owner, an existing user (searched among the instance's users) or an email (then the invitation link comes
      back and is shown once); each row: rename, auto-join domains (one per line), "Add an owner" (user or email, as
      when making one). A new organization whose owner is the admin rereads the session (it joins the switcher).
    - **Users:** searchable list (name, email, organizations, verified, instance admin, disabled, second factor, last
      sign-in); actions: disable or enable, make or remove instance admin, mark the email verified, "Reset link"
      (shown once; not for a disabled user, whom the server refuses with `user.disabled`), "Remove second factor"
      (when on; asks first), "Delete" (asks first). The admin's own row has no disable, demote or delete;
      `instance.last_admin` shows in the row, and `member.last_admin` names the organization it's about
      (`params.organization_id`, from the user's organizations).
13. **Refusals keep their place:** a refused action shows its text in its row (`role="alert"`) and leaves focus on the
    button that started it; a refused form keeps what was typed. Success messages are a `role="status"` line at the
    top of the section. `ConfirmButton` (part F) keeps focus: on "Cancel" back on the button that asked; after a
    confirmed action that removes the row, on the next row's first action, else the list's status line (Task 1).
14. **End-to-end tests** extend part F's harness (`js/e2e/tests-app`), in the `chromium` project only, with
    `test.use({ locale, viewport })` where a spec needs German or a phone (as `feeds-panel.spec.ts`). New people
    (Hank, Ivy, Judy, Ken) join `PEOPLE`; a spec that runs again after a failure (CI retries once) takes names
    suffixed with the retry (`personFor('hank', testInfo.retry)`: `hank1@x.example`, …; groups "Crew 1"), so a retry
    never meets its first run's data. `seedWorkspace` gains options (approval needed or not, an approver or none);
    part F's `bookToday` moves to `tests-app/booking.ts` with the person's name as a parameter. Specs that do many
    steps are split into tests of their own and marked `test.slow()`.
15. **Field errors** (Task 1): the server's 422 items name fields in three shapes: Pydantic's without `body`
    (`["invitation_days"]`, `["slug"]`), the library's own without `body` (`["permissions", 2]`), and the app's own with
    it (`["body", "auto_join_domains", 1]`, `["body", "roles", 0, "role_id"]`); a cross-field rule may have none
    (`[]`). `fieldErrors` takes both prefixes; `Form` puts an item at the longest leading part of its path that names
    a field it shows (`auto_join_domains.1` → `auto_join_domains`), and anything else in the summary, never dropped.
    A `TextAreaField` joins `Field` and `SelectField` (domains, scopes); `Checkboxes` shows its field's error.

## Review Focus

1. **An admin giving more than they hold** through a screen: putting themselves in a group whose roles they don't
   hold (the members' dialog and a group's page), inviting with such a group or role, a new link for such an
   invitation, a role with a permission they lack, an assignment of such a role, a default group. The server refuses
   with `forbidden`; the screen shows the refusal with "You can only give what you hold yourself.", keeps the form,
   and shows nothing as done. Vitest for each; an end-to-end test as Ivy.
2. **The last admin**: removing the last member with `tenant.admin` (Remove, the groups dialog, a group's members, a
   group's deletion), removing the last tenant-wide admin assignment, removing `tenant.admin` from the only role that
   gives it, demoting, disabling or deleting the last instance admin, deleting an organization's last admin. Each
   refusal shows its text, and the row stays as it was. Vitest per section.
3. **Synced and non-manual groups**: a synced group is read-only everywhere (its name, its members, the members'
   dialog, where it's kept in the body), and non-manual groups can't be default or invitation groups; a server
   refusal `group.synced` still shows. Vitest, including the exact `groups` body for a member in a synced group.
4. **Secrets and one-time links**: the SMTP password and a client secret never come back into a field, are not filled
   by the browser (`autocomplete`), and are left out of the body when empty; links shown once are gone after leaving
   the section and coming back, and are in neither storage, `history.state` nor the address. Vitest checks the bodies
   and the attributes; the end-to-end test checks the page's URL after a reset link.
5. **Lists that grow and names that are gone**: more than one page of members, users and organizations (search and
   "Show more"), `readAdminNames` over two pages and its cut, an assignment naming a user, group or workspace the page
   can't name, a group or role deleted in another tab (404 on its page). Vitest with two pages and missing names.
6. **An instance write after ten minutes**: each instance section's write, answered 403 `reauth.required`, opens the
   confirmation, then sends the same request again; cancelling leaves everything as it was. Vitest per section.

---

### Task 1: Ledger, routes, layouts, access, shared pieces, `GroupOut.synced`, field errors

**Files:**
- Create: `js/app-web/src/admin/layout.tsx` (`OrganizationAdminLayout`, `InstanceAdminLayout`, the sections with
  their needs), `src/admin/list.tsx` (`AdminList`, `RowActions`), `src/admin/checkboxes.tsx` (`Checkboxes`,
  `checked`), `src/admin/person-picker.tsx` (`PersonPicker`), `src/ui/shown-once.tsx` (`ShownOnce`),
  `src/admin/use-me.ts` (`useTenantAdmin`)
- Modify: `src/routing/routes.tsx` (the admin routes, each section a placeholder `Page` until its task),
  `src/shell/user-menu.tsx` (the two links), `src/shell/header.tsx` (its own `/api/v1/me` read),
  `src/settings/tokens.tsx` (uses `ShownOnce`), `src/ui/confirm-button.tsx` (focus, decision 13),
  `src/api/use-paged.ts` (`replace`, `remove`), `src/api/problems.ts` and `src/ui/form.tsx` (decision 15),
  `src/ui/field.tsx` (`TextAreaField`), `src/api/types.ts` (the admin schemas' names: `GroupOut`, `MemberOut`,
  `InvitationAdminOut`, `PersonOut`, `InstanceUserOut`, `InstanceOrganizationOut`, `OidcProviderOut`, `SmtpOut`, and
  core's `Schemas['RoleOut']`, `Schemas['RoleAssignmentOut']`, `Schemas['PrincipalOut']`, `Schemas['PermissionOut']`),
  `src/styles/app.css` (admin layout, `AdminList` and its container query, checkbox groups), `src/i18n/{en,de}.json`;
  `test/render.tsx` (`apiFor` answers `GET /api/v1/me` with `tenant_admin: false` by default), `test/fake-api.ts`
  (a 422 item's code must be known); `python/open-scheduler-app/src/open_scheduler_app/api/schemas.py` and the routes
  that answer `GroupOut` (`synced`, decision 8), `python/open-scheduler-app/openapi.json` and
  `js/app-web/src/api/app-schema.ts` (`just gen-client`)
- Test: `test/admin-shell.test.tsx`, `test/admin-pieces.test.tsx`, `test/problems.test.ts` (the three path shapes),
  `test/confirm.test.tsx` or a new `test/confirm-button.test.tsx` (focus); the tokens page's and part F's other tests
  stay green; `python/open-scheduler-app/tests/api/test_organization_admin.py` (`synced` true for an existing
  provider's group, false for a manual one and for a gone provider's; its `acme.group(source=…)` and
  `acme.provider()` helpers)

**Interfaces:**
```ts
// src/admin/use-me.ts
export function useTenantAdmin(organization: string | null): { admin: boolean | null; reread(): void }; // null: reading
// src/admin/layout.tsx
export interface AdminSection { path: string; label: string; needs: 'tenant.admin' }
export const ORGANIZATION_SECTIONS: readonly AdminSection[];
// src/admin/list.tsx
export interface Column<T> { key: string; label: string; cell(row: T): ReactNode }
export function AdminList<T>(props: { rows: readonly T[]; columns: Column<T>[]; rowKey(row: T): string;
  actions?(row: T): ReactNode; empty: string; caption: string }): JSX.Element;
export function RowActions(props: { children: ReactNode }): JSX.Element; // folds more than two behind "Actions"
// src/admin/checkboxes.tsx: a fieldset of checkboxes named `name`; disabled ones are neither changeable nor sent
export function Checkboxes(props: { name: string; legend: string; options: { value: string; label: string;
  disabled?: boolean; hint?: string }[]; defaultValues: readonly string[]; error?: string }): JSX.Element;
export function checked(data: FormData, name: string): string[];
// src/admin/person-picker.tsx: a combobox (role="combobox", a listbox of options, aria-activedescendant); arrows
// move, Enter picks without submitting the surrounding form, Escape closes; "No one found." as a status
export function PersonPicker(props: { label: string; exclude?: ReadonlySet<string>; onPick(person: PersonOut): void }):
  JSX.Element;
// src/ui/shown-once.tsx: a read-only field with Copy (clipboard, else the text selected and a hint)
export function ShownOnce(props: { label: string; value: string; note: string }): JSX.Element;
// src/api/use-paged.ts gains
replace(row: T): void; remove(key: string): void; // by `rowKey`, given to usePaged
```

- [ ] **Step 1:** ledger `.superpowers/sdd/2026-12-08-m7g-admin-people/progress.md` (first line names this plan),
  the decisions above as `Task 1: Ruling:` lines.
- [ ] **Step 2: failing tests:**
  - pytest: `GroupOut.synced` as above.
  - `admin-shell.test.tsx`: the user menu shows "Administration" linking to `/o/a/admin` when `/api/v1/me` says
    `tenant_admin`, not otherwise, and the workspaces menu still shows when `/api/v1/me` fails; "Instance
    administration" only for an instance admin; `/o/a/admin` goes to `/o/a/admin/organization`; a non-admin on
    `/o/a/admin/members` sees the "only administrators" text and no section links; `/admin/users` is the not-found
    page for a non-instance admin; the layouts' navigation lists their sections with `aria-current` on the open one.
  - `admin-pieces.test.tsx`: `AdminList` renders a table with a caption and header cells, each cell carrying its
    column's label for the card layout; `RowActions` folds three actions behind "Actions" and leaves two as they are;
    `Checkboxes` round-trips through `checked()`, a disabled option is neither changeable nor sent, and its error is
    tied to the fieldset; `PersonPicker` searches after typing stops (one request with `q`), lists the answers,
    picks by click and by keyboard (arrows, Enter) without submitting an enclosing form, closes on Escape, says "No
    one found.", leaves out `exclude`; `ShownOnce` copies, and on a refused clipboard selects the text and says so;
    `usePaged`'s `replace` and `remove` change one row and keep the pages already shown.
  - `problems.test.ts`: `fieldErrors` maps `["invitation_days"]`, `["body", "slug"]` and `["permissions", 2]`; a
    `Form` with fields `auto_join_domains` and `roles` shows `["body", "auto_join_domains", 1]` at the first and
    `["body", "roles", 0, "role_id"]` at the second, and an item about no shown field (`[]`, `["other"]`) in the
    summary.
  - `ConfirmButton`: "Cancel" returns focus to the button; a confirmed action that removes its row moves focus as
    decision 13 says.
- [ ] **Step 3:** run: FAIL.
- [ ] **Step 4:** implement; the tokens page uses `ShownOnce` (its tests unchanged); `just gen-client`.
- [ ] **Step 5:** `pnpm -C js/app-web test`, typecheck, lint; the app's organization tests on SQLite and PostgreSQL
  (`uv run pytest open-scheduler-app/tests/api/test_organization_admin.py` and `just test-pg
  open-scheduler-app/tests/api/test_organization_admin.py`); `just gen-client` again leaves no diff: PASS. Snapshot 1
  (`bash private/scripts/snapshot-m7g.sh 1`). Ledger.

### Task 2: The organization's settings

**Files:**
- Create: `js/app-web/src/admin/organization.tsx`
- Modify: `src/routing/routes.tsx`, `src/i18n/{en,de}.json`
- Test: `test/admin-organization.test.tsx`

Behaviour: decision 11. `GET`, `PATCH /api/app/v1/organization`; default groups from
`GET /api/app/v1/organization/groups`.

- [ ] **Step 1: failing tests:** the form shows the stored values; changing only the name sends `{name}`; token days
  emptied sends `token_max_days: null`; a 422 at `["invitation_days"]` shows next to its field; a 422 at
  `["body", "default_groups", 0]` shows at the groups; a `forbidden` refusal on default groups shows its text with
  "You can only give what you hold yourself." and keeps the checked boxes; a synced group and a non-manual group
  can't be checked; choosing `everyone` without a second factor of one's own shows the note; the header shows the
  new name after saving.
- [ ] **Step 2:** run: FAIL.
- [ ] **Step 3:** implement.
- [ ] **Step 4:** tests, typecheck, lint: PASS. Snapshot 2. Ledger.

### Task 3: Names, members and invitations

**Files:**
- Create: `js/app-web/src/admin/names.ts` (`readAdminNames`, `principalName`, `scopeName`),
  `src/admin/members.tsx`, `src/admin/invitations.tsx`, `src/admin/role-rows.tsx` (an invitation's roles: rows of
  role and where)
- Modify: `src/routing/routes.tsx`, `src/i18n/{en,de}.json`, `src/styles/app.css`
- Test: `test/admin-names.test.ts`, `test/admin-members.test.tsx`

**Interfaces:**
```ts
export interface AdminNames {
  member(id: string): { display_name: string; email: string; disabled: boolean } | undefined;
  group(id: string): GroupOut | undefined;
  groups: readonly GroupOut[];
  workspace(id: string): { id: string; name: string } | undefined;
  workspaces: readonly { id: string; name: string }[];
  role(id: string): RoleOut | undefined;
  roles: readonly RoleOut[];
  cut: boolean; // a list stopped at its page limit
}
export function readAdminNames(clients: ClientsState, signal: AbortSignal, want: {
  members?: boolean; groups?: boolean; workspaces?: boolean; roles?: boolean }): Promise<AdminNames>;
export function principalName(t: Translator['t'], names: AdminNames, principal: PrincipalOut): string;
export function scopeName(t: Translator['t'], names: AdminNames, workspaceId: string | null): string;
```

Behaviour: decisions 4, 9 and 10. Members through `usePaged` (`q`, 50 per page).

- [ ] **Step 1: failing tests:**
  - `admin-names.test.ts`: members over two pages; `cut` past the limit; `principalName` for everyone, a group, a
    gone group ("Former group"), a member, a gone member ("Former member"); `scopeName` for the whole organization,
    a workspace and one the admin can't see.
  - `admin-members.test.tsx`: the rows show name, email, group names, second factor, last sign-in in words (each
    `last_sign_in_how`, a provider by name, an unknown one as it is), disabled, "You"; searching sends `q`; "Show
    more" reads the next cursor; the groups dialog of a member in one synced and one manual group shows the synced
    one disabled and sends exactly `{groups: [<checked manual ids>, <the synced id>]}`; `forbidden` shows in the
    dialog with the "only what you hold" line and the row's groups stay; `member.last_admin` and `group.synced` from
    the dialog show there; "Remove" asks, sends `DELETE`, the row leaves (`remove`), focus moves on;
    `member.last_admin` and `forbidden` on Remove show in the row, which stays; invitations list pending and ended
    ones, both with "New link" and "Withdraw"; inviting sends `{email, groups, roles}` with a role in a workspace and
    one for the whole organization, offers only manual groups; with `smtp: true` it says emailed; with `smtp: false`
    it makes the link and shows it once; the link is gone after leaving the page and coming back, and is in neither
    `sessionStorage`, `localStorage` nor `history.state`; `invitation.pending`, `member.exists`, `invitation.limit`
    and `forbidden` show their texts, a 422 at `["body", "roles", 0, "role_id"]` shows at the roles; "New link" on
    an ended invitation shows a new link once; `forbidden` on "New link" shows in the row; "Withdraw" asks, then
    removes the row.
- [ ] **Step 2:** run: FAIL.
- [ ] **Step 3:** implement.
- [ ] **Step 4:** tests, typecheck, lint: PASS. Snapshot 3. Ledger.

### Task 4: Roles

**Files:**
- Create: `js/app-web/src/admin/roles.tsx` (the list and presets), `src/admin/role.tsx` (a role's page and form),
  `src/admin/permissions.ts` (`permissionGroups`, `permissionText`)
- Modify: `src/routing/routes.tsx`, `src/i18n/{en,de}.json`
- Test: `test/admin-roles.test.tsx`

Behaviour: decisions 5 and 6. `GET /api/v1/roles`, `GET /api/v1/roles/permissions`, `POST /api/v1/roles`,
`GET`, `PATCH`, `DELETE /api/v1/roles/{id}`, `POST /api/v1/roles/presets`, `GET /api/v1/role-assignments?role_id=`.

- [ ] **Step 1: failing tests:** the list shows each role with its translated preset tag and its permissions' count;
  the role form lists core's permissions with their texts, then a plugin's permission under its plugin, with the
  plugin's `<plugin>.permission.<rest>` text when the translator has it, else its name; creating sends `{name,
  description, permissions}`; saving sends only what changed; `role.name_taken` shows at the name; a 422 at
  `["permissions", 2]` shows at the permissions; `forbidden` for a permission the admin lacks shows with the "only
  what you hold" line; deleting asks and `role.in_use` shows its text; unticking `tenant.admin` on the only admin role
  shows `role_assignment.last_admin`; the role's page lists where it's assigned, by principal and scope; a role
  deleted elsewhere (404) says so with a link to the list; "Add missing preset roles" says they're up to date and
  rereads.
- [ ] **Step 2:** run: FAIL.
- [ ] **Step 3:** implement.
- [ ] **Step 4:** tests, typecheck, lint: PASS. Snapshot 4. Ledger.

### Task 5: Assignments

**Files:**
- Create: `js/app-web/src/admin/assignments.tsx`, `src/admin/assignment-form.tsx`
- Modify: `src/routing/routes.tsx`, `src/i18n/{en,de}.json`
- Test: `test/admin-assignments.test.tsx`

**Interfaces:**
```ts
export function AssignmentForm(props: {
  names: AdminNames;
  principal?: PrincipalOut;          // fixed when given (a group's page)
  workspace?: string | null;         // fixed when given (part H)
  onAssigned(assignment: RoleAssignmentOut): void;
  onCancel(): void;
}): JSX.Element;
```

Behaviour: decision 7. `GET /api/v1/role-assignments` (every page, no filter), `POST /api/v1/role-assignments`,
`DELETE /api/v1/role-assignments/{id}`.

- [ ] **Step 1: failing tests:** the list names principals and scopes (with the "Former …" and "can't see" names);
  the scope filter works on the page (no request with `workspace_id`); the form posts `{role_id, principal: {kind,
  id}, workspace_id}` for a member picked through the picker, a group, and everyone (no id); `forbidden` shows in
  the form with the "only what you hold" line and nothing is added; removing asks, and `role_assignment.last_admin`
  and `forbidden` show in the row, which stays; an assignment deleted elsewhere (404 on delete) rereads the list.
- [ ] **Step 2:** run: FAIL.
- [ ] **Step 3:** implement.
- [ ] **Step 4:** tests, typecheck, lint: PASS. Snapshot 5. Ledger.

### Task 6: Groups

**Files:**
- Create: `js/app-web/src/admin/groups.tsx` (the list and "New group"), `src/admin/group.tsx` (a group's page)
- Modify: `src/routing/routes.tsx`, `src/i18n/{en,de}.json`
- Test: `test/admin-groups.test.tsx`

Behaviour: decision 8. `GET`, `POST /api/app/v1/organization/groups`, `PATCH`, `DELETE …/groups/{id}`,
`PUT …/groups/{id}/members`; the group's assignments with `AssignmentForm` (principal fixed to the group).

- [ ] **Step 1: failing tests:** the list shows name, description, members' count, source ("Set here", "From Test
  ID"); "New group" posts and opens its page; `group.name_taken` shows at the name; the page adds a member through
  the picker and sends `PUT {user_ids}` with the old and the new; removing a member sends the rest; a disabled member
  is tagged, the note shows, and the body leaves them out; `forbidden` (giving more than one holds) shows the refusal
  with the "only what you hold" line and the members stay as they were; `member.last_admin` from the members' `PUT`
  and from deleting the group show; a synced group shows no rename, no add, no remove; deleting asks; the page lists
  the group's assignments and adds one for the group; a group deleted elsewhere (404) says so.
- [ ] **Step 2:** run: FAIL.
- [ ] **Step 3:** implement.
- [ ] **Step 4:** tests, typecheck, lint: PASS. Snapshot 6. Ledger.

### Task 7: The instance: settings and email

**Files:**
- Create: `js/app-web/src/admin/instance-settings.tsx`, `src/admin/instance-email.tsx`
- Modify: `src/routing/routes.tsx`, `src/i18n/{en,de}.json`
- Test: `test/admin-instance.test.tsx`

Behaviour: decision 12's first two items. `GET`, `PATCH /api/app/v1/instance`; `GET`, `PUT`, `DELETE
/api/app/v1/instance/smtp`, `POST /api/app/v1/instance/smtp/test`.

- [ ] **Step 1: failing tests:** the settings form sends only what changed and the header shows a new name; a
  `reauth.required` answer opens the confirmation and the same `PATCH` goes again after it; a cancelled confirmation
  leaves the form as it was; the email section with `source: environment` shows the values read-only, no form, and
  "Send a test email"; with `saved`, the form shows host, port, security, username and from, the password field
  empty with its hint, `autocomplete="new-password"` on it and `off` on the username; saving with an empty password
  sends no `password` key, with one typed sends it, and the field is empty after the save; "Remove" asks and sends
  `DELETE` (through the confirmation when asked); a save rereads the status; "Send a test email" shows "A test email
  went to alice@x.example."; a refused test shows its code's text.
- [ ] **Step 2:** run: FAIL.
- [ ] **Step 3:** implement.
- [ ] **Step 4:** tests, typecheck, lint: PASS. Snapshot 7. Ledger.

### Task 8: The instance: sign-in providers

**Files:**
- Create: `js/app-web/src/admin/instance-providers.tsx`, `src/admin/provider-form.tsx`
- Modify: `src/routing/routes.tsx`, `src/i18n/{en,de}.json`
- Test: `test/admin-providers.test.tsx`

Behaviour: decision 12's third item. `GET`, `POST /api/app/v1/instance/oidc-providers`, `PATCH`, `DELETE …/{id}`;
the organizations for `organization_id` from `GET /api/app/v1/instance/organizations` (every page).

- [ ] **Step 1: failing tests:** each provider shows name, slug, issuer, its redirect URI with "Copy", enabled, "From
  the environment" (no Edit or Delete) and "Replaced by the environment" when shadowed; "Add" posts the form's fields
  (scopes from lines; an empty client secret left out; no `default_groups` key); syncing groups without a claim or an
  organization is stopped in the form with its fields' errors, nothing sent; "Edit" has slug and issuer read-only,
  sends only what changed and never a client secret unless typed; "Remove the client secret" sends
  `client_secret: null`; the secret field is `autocomplete="new-password"` and empty after a save; `oidc.slug_taken`
  and `oidc.discovery_failed` (at `["body", "issuer"]`) show at their fields; a `reauth.required` answer opens the
  confirmation and the same request goes again; "Delete" asks.
- [ ] **Step 2:** run: FAIL.
- [ ] **Step 3:** implement.
- [ ] **Step 4:** tests, typecheck, lint: PASS. Snapshot 8. Ledger.

### Task 9: The instance: organizations and users

**Files:**
- Create: `js/app-web/src/admin/instance-organizations.tsx`, `src/admin/instance-users.tsx`,
  `src/admin/owner-fields.tsx` (an existing user, searched among the instance's users, or an email)
- Modify: `src/routing/routes.tsx`, `src/i18n/{en,de}.json`
- Test: `test/admin-instance-people.test.tsx`

Behaviour: decision 12's last two items. Organizations: `GET` (paged, `q`), `POST /api/app/v1/instance/
organizations`, `PATCH …/{id}`, `POST …/{id}/owner`. Users: `GET /api/app/v1/instance/users` (paged, `q`),
`PATCH …/{id}`, `DELETE …/{id}`, `POST …/{id}/reset-link`, `DELETE …/{id}/second-factor`.

- [ ] **Step 1: failing tests:**
  - Organizations: searching sends `q`; "Show more" reads the next cursor; "New organization" with an existing user
    sends `{name, owner: {user_id}}`, with an email `{name, owner: {email}}` and shows the returned link once; one
    owned by the admin rereads the session; auto-join domains save from lines (`{auto_join_domains: [...]}`) and a
    422 at `["body", "auto_join_domains", 1]` shows at the field; "Add an owner" by email shows the link once; a
    `reauth.required` answer opens the confirmation and the same request goes again.
  - Users: each row's flags; "Show more"; disabling sends `{disabled: true}` and the row updates from the answer
    (`replace`); the admin's own row has no disable, demote or delete; `instance.last_admin` shows in the row;
    "Reset link" shows the link once and is absent for a disabled user; "Remove second factor" shows only when `totp`
    and asks first; "Delete" asks and the row leaves; `member.last_admin` shows in the row naming the organization;
    a cancelled confirmation leaves the row as it was.
- [ ] **Step 2:** run: FAIL.
- [ ] **Step 3:** implement.
- [ ] **Step 4:** tests, typecheck, lint: PASS. Snapshot 9. Ledger.

### Task 10: End to end, docs, the whole suite

**Files:**
- Create: `js/e2e/tests-app/admin-people.spec.ts`, `js/e2e/tests-app/admin-instance.spec.ts`,
  `js/e2e/tests-app/admin-phone.spec.ts`, `js/e2e/tests-app/booking.ts` (`bookToday(page, name)`, moved from
  `organizations.spec.ts`)
- Modify: `js/e2e/tests-app/api.ts` (`PEOPLE` gains hank, ivy, judy, ken; `personFor(name, retry)`; `seedWorkspace`
  options), `js/e2e/tests-app/organizations.spec.ts` (imports `bookToday`), `docs/self-hosting.md` (the existing
  "## Administering an organization" and "## The instance admin" gain the screens: where they are, who sees them,
  what each section does, giving only what one holds, the last admin, the instance's confirmation),
  `docs/specs/2026-12-06-m7-app.md` (§9.2's `/admin/*` row and §10's paths, decision 1), `docs/roadmap.md` (part G's
  entry), `docs/getting-started.md` (a plugin permission's text, `<plugin>.permission.<rest>`, decision 5),
  `python/open-scheduler-app/tests/test_self_hosting_docs.py` (the new phrases)
- Test: the three specs; the docs test

Behaviour:
- **`admin-people.spec.ts`** (done-when 14), two tests, each `test.slow()`:
  - **Hank joins and books:** a workspace `Team admin <retry>` seeded through the API (a resource type, a resource
    for Alice, a booking type that needs no approval, no approver). Alice, on the Members page, invites Hank (the
    email arrives at the test SMTP server; Hank signs up through its link in his own context; a resource for him is
    added through the API with his user id). On the Roles page Alice clicks "Add missing preset roles"; on the Groups
    page she makes "Crew" and puts Hank in it through the picker; on the group's page she gives Crew the `member`
    preset in `Team admin`. Hank signs in, opens the workspace and books today through "New booking" (a 201).
  - **Ivy can't give herself more:** Ivy is invited (API) and given, through the API, a role "People admin" holding
    only `tenant.admin`, tenant-wide; a group "Approvers" holds the `approver` preset tenant-wide (API). Ivy opens
    Approvers' page and adds herself: the refusal's text and "You can only give what you hold yourself." show, and
    the group's members are unchanged (read back through the API).
- **`admin-instance.spec.ts`**, tests of their own: Alice, on the instance's Users page, finds Judy (invited and
  signed up through the API), makes a reset link (shown once; the page's URL holds no code), and Judy sets a new
  password through it in her own context and signs in; Alice disables Ken (invited through the API) and Ken's
  sign-in is refused; Alice makes an organization "Gamma <retry>" for an email owner and the link shows once; the
  Email section shows the environment's SMTP read-only and its test email reaches the test SMTP server.
- **`admin-phone.spec.ts`**: `test.use({ locale: 'de-DE' })`, at 360×740 and at 768×1024: it seeds a group with a
  member and a role (API), then opens every organization and instance section from the user menu's links, a group's
  page, a role's page, and the open forms (invite with two role rows, the groups dialog, the assignment form, the
  provider form, a new organization), each without a horizontal overflow (`document.documentElement.scrollWidth`
  at most the viewport's width), its heading in German, and no CSP violation or page error (the fixture).
- Docs and spec amendments as listed; the roadmap's M7 row gains "Part G done (…)".

- [ ] **Step 1:** move `bookToday`, extend `api.ts`, write the three specs; run `just e2e-app admin`: they pass;
  any failure is a finding in a screen, fixed RED→GREEN with a Vitest test first, and ledgered.
- [ ] **Step 2: failing test:** `test_self_hosting_docs.py`'s part G phrases ("/o/<organization>/admin",
  "/admin/users", "You can only give what you hold yourself", "member.last_admin", "reauth.required"): FAIL; write
  the docs: PASS.
- [ ] **Step 3:** spec, roadmap and guide amendments.
- [ ] **Step 4:** the whole suite: `just gen-client` (no change), `just lint`, `just test`, `just test-pg`,
  `just e2e-app`, `just e2e`, `just e2e-ui-only`, `just e2e-examples`, and the ignored-files check
  (`git status --ignored --porcelain js/app-web js/e2e docs python/open-scheduler-app`: only dependencies, builds and
  caches). Snapshot 10. Ledger `Task 10: complete`.

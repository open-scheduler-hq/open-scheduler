# M8 Part E: Files and a Resource's Page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Execution method chosen by the owner:** native (implemented in one session). A sub-agent on the Fable model
> reviews this plan before it is committed. After the last task, another reviews and tests the whole batch
> thoroughly, **before anything is committed**. The findings are fixed, and only then is the batch committed to `main`
> and pushed.

**Goal:** The fifth part of M8 (spec §6). Part E adds:

- **files**: a `FileStore` chosen by the host (local disk or any S3-compatible store), `POST /v1/files` and
  `GET /v1/files/{id}`, images only, told by their bytes;
- **the `image` field type** on resources, kept honest by the `files.cleanup` schedule and dropped with a warning
  when a template names a file the tenant doesn't have;
- **pictures on screen**: fetched through the API client and shown through `blob:` URLs, so they work with cookies
  and bearer tokens alike: a resource tooltip on the timeline, thumbnails in the booking form, an upload editor in the
  admin resource form;
- **a resource's page** in the app (`/o/:org/r/:resource`) and **QR codes** for it, one at a time or a sheet per
  workspace;
- done-when 7.

**Architecture:**

- **Files are the library's** (spec §14.7 amends CLAUDE.md §4.1). The engine stores bytes through a `FileStore`
  protocol and records each file in a `files` table. The host picks the store; without one, the routes and the
  `image` type answer 501 `files.unsupported`.
- **The type is told by the bytes**, by one pure module, `engine/images.py`, with no new dependency: PNG, JPEG and
  WebP signatures plus a header that parses and an end that is there. Nothing is re-encoded.
- **Uploads are raw bodies.** The files route reads the request stream itself, with its own limit (5 MiB by default,
  up to 20 MiB). The engine's general 1 MiB `BodyLimit` and its JSON-only check step aside for that one route.
- **`image` is a core field type** whose value is a file id. Only resource types may define it. Writes check that the
  file is the tenant's; `files.cleanup` removes what no resource names.
- **The client side is one cache in core**, `ImageCache`: it fetches a file with the client's authentication, hands
  out one `blob:` URL per file and revokes them when its owner goes. The elements draw with it; the app uses it on the
  resource page.
- **The resource page and the QR codes are the app's** (spec §6.2): React for the page; `segno`, already the app's
  dependency, for the codes.

**Tech Stack:**
- Python 3.13: FastAPI, SQLAlchemy 2, Alembic, Pydantic 2, pluggy, pytest with Hypothesis, on SQLite and PostgreSQL;
  ruff; pyright strict. **New:** the library's `s3` extra (`boto3`), and `moto[server]` as a test-only dependency
  (spec §6.1, §11 part E).
- TypeScript 5.9 strict: `@open-scheduler/core`, `elements` (Vitest, happy-dom), `react`; the app's web (React 19,
  Vitest); Playwright 1.65.2; Biome 2.6.9. No new dependency.

**Spec:** `docs/specs/2026-12-08-m8-templates.md`. The parts that bind this plan:
- §1.3 (part E's row), §1.4 done-when 7, §6.1, §6.2, §9, §10 (part E's rows), §11 (part E), §12, §14.7;
- `docs/specs/2026-12-02-m1-walking-skeleton.md` §5.6 (problem codes) and resource reads;
- `docs/specs/2026-12-03-m3-permissions-events.md` §7 (jobs);
- `docs/specs/2026-12-03-m4-plugins-data-out.md` (templates: apply warnings, export);
- `docs/specs/2026-12-05-m6-service-mode.md` (the body limit, the engine's settings);
- `docs/specs/2026-12-06-m7-app.md` §4.2 (`_FILE` secrets), the sign-in `next`, the content security policy.

## Global Constraints

- **Library first** (CLAUDE.md §4.1, amended by spec §14.7). Stores, routes, the field type and the cleanup are the
  library's; the app chooses the store from its settings and owns the page, the QR routes and the print sheet.
- **Deploy anywhere** (CLAUDE.md §4.6): local disk is the default; S3 is an optional extra; nothing cloud-specific is
  required. `boto3` is imported only inside `S3Files`.
- **Tenant isolation:** every file row and every stored object is the tenant's: object keys are
  `<tenant id>/<file id>`. **`POST /v1/files` and `GET /v1/files/{id}` get isolation tests** (CLAUDE.md §4.12), and so
  do the app's `qr.svg` and `qr-sheet.svg`.
- **Nothing a browser could run is served as itself.** SVG and anything that isn't PNG, JPEG or WebP by its bytes is
  refused; what's served carries `nosniff`, `Content-Security-Policy: sandbox` and `Content-Disposition: inline`.
- **No tokens in URLs** (CLAUDE.md §4.9): images reach `<img>` as `blob:` URLs made from authenticated fetches.
- **Stable error codes** (M1 spec §5.6). Every new code's message goes in core's message files, English and German
  (formal "Sie"), and in the app's where the app shows its own.
- **OpenAPI generates the client** (`just gen-client`); no hand-written duplicate types.
- **Tests on SQLite and PostgreSQL**; property tests (Hypothesis) for the byte sniffing.
- Fixtures use `.example`, `.test` or `.invalid` domains; test images are made in the tests (a few bytes built by
  code), never copied from elsewhere.
- Bryntum Community only; the timeline's resource tooltip uses Core's `Tooltip` widget, not a paid feature.

## Decisions made while planning (ledgered as rulings in Task 1)

### Storage

1. **`FileStore` protocol** (`open_scheduler.files`): `put(key: str, data: bytes, content_type: str) -> None`,
   `open(key: str) -> bytes` (raises `KeyError` when absent; the spec's name, returning bytes rather than a stream:
   files are at most 20 MiB), `delete(key: str) -> None` (absent is fine).
2. **Keys are `<sha256(tenant id)[:32]>/<file id>`.** Tenant ids are any 1–64-character string (`storage/db.py:157`,
   a JWT claim in service mode), so they never go into a path as they are. `LocalFiles(directory)` writes
   `<directory>/<key>` through a temporary file **in the same directory** and `os.replace` (a read-only root with a
   tmpfs `/tmp` would fail across filesystems), and refuses a key that isn't two hex/UUID parts (defence in depth). It
   probes at start that the directory is writable, and fails with a clear message if not.
3. **`S3Files(bucket, *, endpoint_url=None, region=None, prefix="", credentials=None)`** uses boto3's client with
   `put_object`, `get_object`, `delete_object`; `credentials` is `(access_key, secret_key)` or None for boto3's usual
   chain. For "any S3-compatible store" the client sets `request_checksum_calculation="when_required"` and
   `response_checksum_validation="when_required"`, path-style addressing when `endpoint_url` is given, and connect and
   read timeouts of 10 and 30 seconds. Tests run against `moto`'s server mode on a free local port, started once per
   session.
4. **The `files` table** (migration 0017): `tenant_id`, `id`, `content_type`, `size`, `width`, `height`, `sha256`
   (hex), `created_by`, `created_at`, indexed on (`tenant_id`, `created_at`) for the cleanup. No `updated_at`: a file
   never changes.
5. **Bytes after the row.** The upload commits the row first and then puts the bytes. A put that fails calls
   `delete(key)` (a put that timed out may still have landed) and then deletes the row, and answers 503
   `files.store_failed`. A row whose bytes never arrived (a crash between the two) answers 404 until `files.cleanup`
   removes it: no field names it, so the one-day rule of decision 15 covers it. Stores are never listed.

### Uploading and serving

6. **`POST /v1/files`**: raw body. **Authorization and the store come first**: the route checks `tenant.admin` (the
   action resource writes use) and the 501 before it reads a byte, and holds no database connection while it reads.
   The `Content-Type` must be `image/png`, `image/jpeg`, `image/webp` or `application/octet-stream` (else 415
   `files.content_type`: a form or `text/plain` post needs no preflight, so this keeps another site from uploading
   with a cookie session); it isn't trusted beyond that: the stored type is the sniffed one. Answers 201 with
   `FileOut` (`id`, `content_type`, `size`, `sha256`, `width`, `height`, `created_at`).
7. **Refusals**: not PNG/JPEG/WebP by its bytes (SVG, HTML renamed `.png`, a truncated PNG, empty, HEIC) → 422
   `files.not_an_image` (its message names the three formats); wider or taller than 8,192 px or over 40 megapixels →
   422 `files.dimensions` (a thumbnail decodes the whole picture); over the byte limit → 413 `files.too_large` with
   `{max}` and `Connection: close`; more than 200 files of the tenant that no field names and that are younger than a
   day → 429 `files.too_many` (an admin can't fill the disk 5 MiB at a time; **spec amendment**); no store → 501
   `files.unsupported`.
8. **The limit overrides, it doesn't exempt.** `BodyLimit` gains `overrides: Sequence[tuple[Callable[[Scope], bool],
   int]]`; the engine and the app give `POST` to a path that ends in `/v1/files` and holds no `/plugins/` segment the
   limit `max_file_bytes`, which replaces the general one there (spec §6.1). The route counts the stream too, for
   hosts that embed the library without `BodyLimit`, stopping at the limit plus one byte. The JSON-only check
   (`_require_json`) skips routes marked `openapi_extra={"x-raw-body": True}`; the OpenAPI document declares the body
   as `image/png | image/jpeg | image/webp | application/octet-stream` binary.
9. **Settings**: `create_app(..., files: FileStore | None = None, max_file_bytes: int = 5 MiB)`; the engine's settings
   read `OPEN_SCHEDULER_FILES` (`off` by default for the engine, **a spec amendment**: the engine has no data
   directory; `local` with `OPEN_SCHEDULER_FILES_DIR`; `s3` with
   `OPEN_SCHEDULER_S3_BUCKET`, `_ENDPOINT_URL`, `_REGION`, `_PREFIX`, and `_ACCESS_KEY_ID`/`_SECRET_ACCESS_KEY` as
   secrets with `_FILE`, else boto3's chain) and `OPEN_SCHEDULER_MAX_FILE_BYTES` (1 byte to 20 MiB). The app's
   default is `local` in `<data dir>/files` (spec §6.1). A wrong combination (s3 without a bucket, `s3` without the
   extra installed) fails at start with a clear message. **The standalone worker** (`open-scheduler worker`, the
   app's worker) reads the same settings and gets the same store; `files.cleanup` without a store does nothing.
10. **`GET /v1/files/{id}`**: any signed-in user of the tenant (resources are readable by every member, M1); another
    tenant's id or a missing one is 404 `files.not_found`. Headers as spec §6.1; ETag is `"<sha256[:32]>"`;
    `If-None-Match` answers 304; `Cache-Control: private, max-age=86400`.

### The field type

11. **`FieldType.IMAGE = "image"`**: the value is a file id (a UUID string). `field_shape_issues` gains
    `allow_images`: resource types pass True, booking types False (`field.type_not_allowed`). `multiple` and `options`
    are already refused by `validate_field_defs`. **An `image` field can't be `required`** (a picture is never a
    condition for a resource to exist, and a template's dropped picture must not break it; **spec amendment**).
    `image` has a shape of its own in `_shape`, so changing a field to or from `image` while values are held is
    `field.shape_change`.
12. **Without a store**, defining an `image` field is refused with 501 `files.unsupported` (**spec amendment**);
    existing values are kept and read as they are (a host may turn files off later; its pictures simply don't show).
13. **Write check**: `Resources.create` and `update` check each `image` value **that changed** names a file row of
    the tenant (422 `field.file_not_found` at the field's path), in one query that locks those rows
    (`SELECT … FOR UPDATE`; a no-op on SQLite, whose writes are serialized anyway). `files.cleanup` locks the rows it
    is about to delete, checks again that no field names them, deletes the bytes and then the row; so a write and a
    cleanup can't commit a dangling id between them.
14. **Templates**: on apply, an `image` value naming no file of the tenant is dropped with the warning
    `template.image_dropped` (`left_out: false`, the resource is still made); export copies values as they are
    (spec §6.1).
15. **`files.cleanup`** (library schedule, every hour, like `quotas.carry_over`, for tenants with file rows): deletes
    rows and bytes of files uploaded more than a day ago that no resource's `image` field names (bytes already gone are
    fine: `delete` of an absent key is a no-op). A file named by a field never goes, however old. The "file whose field
    value has changed" of spec §6.1 is the same case: once no field names it, the next run after its first day removes
    it.

### On screen

16. **`ImageCache`** in core: `new ImageCache(client)`, `url(fileId): Promise<string | null>` (one fetch per id,
    `parseAs: 'blob'`, a refused or missing file gives `null`), `dispose()` revokes every URL. `uploadImage(client,
    blob): Promise<FileOut>` posts the raw body with the blob's type.
17. **Field display**: elements gain `fieldText(definition, value, words)` for text, number, boolean, date, select
    (option labels), principals (names) and `fieldImage` for `image`. The tooltip, the booking form's list and the
    resource page share them.
18. **The timeline's resource tooltip** (Core `Tooltip`, `forSelector` on the tree column's cells, 500 ms hover delay,
    hidden on touch) shows the resource's name, its first `image` field's picture (at most 160 × 120 CSS px) and its
    other fields with values. A group node has no tooltip. It reads `ResourceOut.fields` from the timeline read; no
    extra request but the image.
19. **The booking form's resource list** shows a 24 px thumbnail before a resource's name when it has a picture
    (`pickerItems` takes the resource types too, to find each resource's first `image` field, and gains
    `image?: string`). A thumbnail is fetched when its row first shows (an `IntersectionObserver`), never for a
    whole catalogue at once; with files off, nothing is fetched (a 501 is remembered per cache).
20. **The admin resource form**: `buildField`'s `image` editor: a file input (PNG, JPEG, WebP), upload on pick, a
    preview, "Remove"; a refusal shows its message under the field. **The admin field-definition editor**
    (`js/app-web/src/admin/field-defs.tsx`) offers `image` for resource types only; the server's 501 explains a host
    without files.

### The app

21. **The content security policy** adds `blob:` to `img-src` (spec §6.1).
22. **The images**: the app image installs the `s3` extra (`EXTRAS=s3`); the engine image `EXTRAS=jwt,server,s3`.
23. **The resource page** `/o/:org/r/:resource` (`:org` is the organization's id: there is no slug): the resource's
    picture and fields, its handover state ("Out with {who} since {when}, due {end}", or "Overdue since {end}"), and
    for each workspace that has it and the user may view, its next 14 days of bookings as a short agenda (busy blocks
    for what the user may not see), each with "Book", which opens that workspace's new-booking dialog with the
    resource picked (`/o/:org/w/:ws?book=<resource>`). The booking page's resource names link to it.
24. **The reads it needs** (**spec amendments to §10**): `GET /v1/workspaces` gains `resource_id` (the workspaces
    whose tree includes the resource that the user may view); `GET /v1/bookings` gains `resource_id` (with `overdue`
    or a window), so the page finds an overdue loan that ended before the 14 days. The agenda reads each workspace's
    timeline for the 14 days and keeps the rows on this resource; an out-but-not-yet-due loan is in that window.
25. **QR routes** (app, `routes_qr.py`), for members of the organization, reading as the caller (a member without
    `workspace.view` on the workspace gets 404):
    - `GET /api/app/v1/qr.svg?resource=<id>`: the resource's permalink as one SVG code (404 for a resource not the
      tenant's);
    - `GET /api/app/v1/qr-sheet.svg?workspace=<id>&node=<id>`: one SVG document holding a `<symbol id="qr-<resource
      id>">` per resource of the workspace's tree (under `node` when given), each with a `<title>` of the resource's
      name, XML-escaped, in tree order, at most 500 (more → 422 `qr.too_many`, **spec amendment**). The page lays them
      out; the paper sizes are CSS.
    - Both send `Content-Security-Policy: sandbox` and `nosniff`. The page fetches them through the app's client (an
      `<img>` would send no organization header), so a user in two organizations gets the right one.
    - The URL is `<public URL>/o/<organization id>/r/<resource id>`. The app always has a public URL; when its host
      is `localhost` or a loopback address, the print page warns that the codes won't open on a phone.
26. **The print page** `/o/:org/admin/workspaces/:ws/qr` ("Print QR codes" on the workspace's admin page): a node
    picker (the whole tree by default), A4 or Letter, and a grid of codes with names. The paper size is a class on
    the sheet that picks a named `@page` rule in the bundled CSS (an inline `<style>` is blocked by `style-src
    'self'`); the app's chrome is hidden in print.
27. **Scanning without a session**: the organization's guard already sends the user to sign in with `next`; a test
    proves the page comes back after sign-in.

### Running it (plan review)

28. **Helm**: with PostgreSQL (several web replicas and a worker pod), `files` must be `s3` or a persistent claim
    shared by every pod (`files.persistence.existingClaim`); the chart fails to render otherwise, as its SQLite
    replica check does (`_helpers.tpl:42`). Compose keeps local files on its data volume. Self-hosting says that
    several instances need S3 or a shared volume, and that a reverse proxy's own body limit (nginx: 1 MiB) must allow
    the file limit.
29. **Docs and status** (spec §12): CLAUDE.md §4.1's row for files moves to the library; the README's status; the
    engine's printed settings list the file settings.

## File Structure

- Create `python/open-scheduler/src/open_scheduler/files.py`: `FileStore`, `LocalFiles`, `S3Files`.
- Create `python/open-scheduler/src/open_scheduler/engine/images.py`: `sniff_image(data: bytes) -> str | None`.
- Create `python/open-scheduler/src/open_scheduler/service/files.py`: `Files` service (upload, get, the write check),
  the cleanup job and its schedule.
- Create `python/open-scheduler/src/open_scheduler/api/routes/files.py`.
- Create migration `0017_files.py`; modify `storage/models.py` (`File`).
- Modify `engine/fields.py` (`IMAGE`), `service/context.py` (`field_shape_issues`), `service/resources.py`,
  `service/resource_types.py`, `service/booking_types.py`, `service/template_apply.py`, `service/__init__.py`,
  `api/app.py`, `api/routing.py`, `server/blocks.py`, `server/settings.py`, `server/app.py`, `schemas.py`,
  `service/workspaces.py` (`resource_id`), `api/routes/catalogue.py`, `errors.py` if a class is needed.
- Modify `python/open-scheduler/pyproject.toml` (`s3` extra), `python/pyproject.toml` (`moto[server]` in dev).
- Tests: `tests/engine/test_images.py`, `tests/test_files_stores.py`, `tests/service/test_files.py`,
  `tests/api/test_files_api.py`, `tests/service/test_image_field.py`, `tests/storage/test_upgrade_0017.py`,
  `tests/server/test_files_settings.py`.
- Create `js/core/src/files.ts` (`ImageCache`, `uploadImage`) and `js/core/test/files.test.ts`.
- Create `js/elements/src/field-display.ts`, `js/elements/src/views/resource-tooltip.ts`; modify
  `os-timeline.ts`, `form/resources.ts`, `form/os-booking-form.ts`, `form/fields.ts` (the `image` editor), styles.
- Modify `python/open-scheduler/src/open_scheduler/cli.py` (the worker's store), the app's worker,
  `api/routes/bookings.py` and `service/bookings.py` (`resource_id`); `deploy/helm/open-scheduler` (values,
  `_helpers.tpl`, the deployments).
- Modify `js/app-web/src/admin/field-defs.tsx`, `js/app-web/src/pages/booking.tsx` (links), `CLAUDE.md` §4.1,
  `README.md`.
- Modify the demo host (`examples/fastapi`): a `LocalFiles` store in its data dir, a picture on a seeded resource.
- App: `python/open-scheduler-app/src/open_scheduler_app/settings.py`, `app.py`, `web/headers.py`,
  `api/routes_qr.py`, `api/__init__.py`; `deploy/app/Dockerfile`, `deploy/engine/Dockerfile`;
  `js/app-web/src/pages/resource.tsx`, `js/app-web/src/admin/qr-sheet.tsx`, routes, i18n.
- Docs: `docs/getting-started.md` (Files and pictures), `docs/self-hosting.md` (storage settings), the spec's
  amendments, `docs/roadmap.md`.

## Review Focus

1. **A file that is two things at once** (a PNG with HTML after its end, a JPEG whose comment holds a script, a
   polyglot that is valid WebP): accepted as an image, served only with `nosniff`, `sandbox` and its sniffed type —
   never `text/html`. Pinned in Task 2's API tests.
2. **A body that lies about its size** (no `Content-Length`, a chunked body past the limit, a `Content-Length` smaller
   than the body, through a hand-made ASGI `receive`): refused at the limit plus one byte, without reading the rest into
   memory. Pinned in Task 2.
3. **Cleanup against a write in flight**: a file uploaded a minute ago and not yet on a resource is kept; a file
   named by a resource is kept even when its upload is old; a resource update that drops a picture frees it only
   after a day. Pinned in Task 3 with a fixed clock.
4. **A picture on a page that signs in with a bearer token**: the timeline tooltip shows it in the demo host's
   UI-only page with no cookie. Pinned in Task 4's e2e.
5. **A QR sheet for a big or foreign tree**: another tenant's workspace or node is 404; a node of another workspace
   is 404; more than 500 resources is 422. Pinned in Task 5.

---

### Task 1: Ledger, rulings, the byte sniffer and the stores

**Files:** `engine/images.py`, `files.py`, `tests/engine/test_images.py`, `tests/test_files_stores.py`, the two
`pyproject.toml`s.

- [ ] Write the ledger and ledger decisions 1–29 as rulings.
- [ ] Failing tests for `sniff_image(data) -> ImageInfo | None` (`content_type`, `width`, `height`):
  - a minimal PNG built in the test (signature, IHDR with a right CRC, IDAT, IEND) → `image/png` and its size; the
    same cut before IEND → None;
  - HTML bytes, an SVG (`<svg`, with and without an XML declaration and a BOM), empty bytes, the PNG signature alone,
    a HEIC header → None;
  - a minimal JPEG with an SOF0 and one with an SOF2 (progressive), markers walked to EOI → `image/jpeg`; without EOI
    → None;
  - a minimal WebP (RIFF size matching the length, `WEBP`, a `VP8 `, `VP8L` or `VP8X` chunk) → `image/webp`; a wrong
    RIFF size → None;
  - Hypothesis: random bytes never sniff unless they start with a signature, and a valid PNG with any trailing bytes
    stays `image/png` (Review Focus 1).
- [ ] Implement `sniff_image`.
- [ ] Failing tests for the stores' one contract, run on `LocalFiles` and on `S3Files` against `moto`'s server
  (skipped with a reason when `moto` isn't installed, failing when `CI` is set): put, open, delete; `open` of an absent
  key raises `KeyError`; `delete` of an absent key is fine. `LocalFiles` refuses a malformed key, writes through a
  temporary file in the target directory, and fails at start on a read-only directory. `file_key(tenant, id)`:
  Hypothesis over tenant ids (any 1–64 characters, with `..`, `/`, `\`) always gives a safe two-part key.
- [ ] Implement both, with decision 3's client settings for `S3Files`.
- [ ] Add the `s3` extra (`boto3>=1.35`) and `moto[server]>=5` to the dev group; `uv lock`.
- [ ] `uv run pytest open-scheduler/tests/engine/test_images.py open-scheduler/tests/test_files_stores.py` → pass.

### Task 2: The `files` table, the routes, the limit and the settings

**Files:** `storage/models.py`, `0017_files.py`, `service/files.py`, `api/routes/files.py`, `api/routing.py`,
`api/app.py`, `server/blocks.py`, `server/settings.py`, `server/app.py`, `cli.py`, `schemas.py`, `errors.py`, tests.

- [ ] Failing tests: the 0017 upgrade and downgrade keep data (`tests/storage/test_upgrade_0017.py`); the schema-diff
  test sees `File`.
- [ ] Failing API tests (`tests/api/test_files_api.py`):
  - an admin uploads a PNG as `application/octet-stream` → 201, `content_type: image/png`, its width and height; a
    member reads it back with decision 10's headers and the same bytes; `If-None-Match` → 304;
  - a member who isn't an admin gets 403 **without the body being read** (a `receive` that fails if called);
  - `Content-Type: text/plain` or a form type → 415 `files.content_type`;
  - an SVG, an HTML file sent as `image/png`, a truncated PNG → 422 `files.not_an_image`; a 9,000 × 10 PNG header →
    422 `files.dimensions`;
  - 5 MiB + 1 byte → 413 `files.too_large` with `Connection: close`, with `Content-Length`, chunked, and with a
    `Content-Length` smaller than the body (a hand-made `receive`; Review Focus 2); a `max_file_bytes` of 20 MiB takes
    a 6 MiB PNG; the general 1 MiB limit still refuses a 2 MiB JSON body elsewhere, and a plugin route ending in
    `/v1/files` keeps the general limit;
  - the 201st unnamed file of a day → 429 `files.too_many`;
  - a store whose `put` fails → 503 `files.store_failed`, the row gone and `delete` called;
  - without a store → 501 `files.unsupported` on both routes;
  - tenant isolation: tenant B's id is 404 for tenant A, and the two tenants' keys differ;
  - a PNG with HTML appended is served as `image/png` with `nosniff` and `sandbox` (Review Focus 1).
- [ ] Failing settings tests (`tests/server/test_files_settings.py`): `off` by default; `local` needs
  `OPEN_SCHEDULER_FILES_DIR`; `s3` needs a bucket; secrets from `_FILE`; the 20 MiB cap; the worker builds the same
  store; the printed settings list them.
- [ ] Implement: model and migration; `Files` service; the routes; `BodyLimit(overrides=…)`; the raw-body marker;
  `create_app(files=, max_file_bytes=)`; the engine's settings and the worker.
- [ ] `just gen-client`; the library's suite → pass.

### Task 3: The `image` field, its checks, templates, the cleanup and the reads by resource

**Files:** `engine/fields.py`, `service/context.py`, `service/resources.py`, `service/resource_types.py`,
`service/booking_types.py`, `service/template_apply.py`, `service/files.py`, `service/workspaces.py`,
`service/bookings.py`, `api/routes/catalogue.py`, `api/routes/bookings.py`, tests.

- [ ] Failing tests (`tests/service/test_image_field.py`):
  - a resource type defines an `image` field; a booking type can't (`field.type_not_allowed`); `required` on it is
    refused; without a store the definition is 501;
  - changing a field to or from `image` while values are held is `field.shape_change`;
  - a resource takes its tenant's file id, and refuses another tenant's or a random one (`field.file_not_found` at
    `fields.photo`) and a value that isn't a UUID (`field.invalid_type`); an update that leaves the picture as it was
    isn't checked again;
  - a template naming a missing file makes the resource with the field dropped and a `template.image_dropped`
    warning; export keeps the id.
- [ ] Failing tests for `files.cleanup` on a fixed clock (Review Focus 3): a fresh unnamed file stays; an unnamed one
  older than a day goes (bytes, then row); a named old one stays; after a resource drops its picture, the file stays
  until a day after its upload; a row whose bytes never arrived goes the same way; tenants are swept separately and
  only tenants with files are scheduled; without a store it does nothing. On PostgreSQL, a resource write naming a
  file and a cleanup of it run on two threads: either the write wins and the file stays, or the cleanup wins and the
  write is refused.
- [ ] Failing tests for `GET /v1/workspaces?resource_id=` (the workspaces whose tree has it, only those the user may
  view, another tenant's resource gives an empty page) and `GET /v1/bookings?resource_id=&overdue=true` (the
  resource's late loans only; isolation).
- [ ] Implement; `just gen-client`; the library's suite → pass.

### Task 4: TypeScript: core, elements, the demo

**Files:** `js/core/src/files.ts`, `js/core/src/index.ts`, core i18n, `js/elements/src/field-display.ts`,
`views/resource-tooltip.ts`, `os-timeline.ts`, `form/*`, styles, the demo host, e2e.

- [ ] Failing core tests: `ImageCache.url` fetches once per id with the client's headers and `parseAs: 'blob'`,
  answers `null` on 404, remembers a 501 and asks no more, `dispose()` revokes each URL once; `uploadImage` posts the
  raw blob with its type and turns a problem into `ProblemError`.
- [ ] Failing elements tests: `fieldText` for each type in English and German; the tooltip's HTML (name, picture,
  fields; none for a group); `pickerItems` carries `image` from the resource types; a thumbnail is fetched only when
  its row shows; the `image` editor uploads on pick, shows the preview, clears on "Remove" and shows a refusal's
  message.
- [ ] Implement; the messages of every new code in `en` and `de`.
- [ ] The demo host gets a `LocalFiles` store in its data directory and seeds a picture on "Microscope 1" (a small
  PNG built in code). E2e (`js/e2e/tests/pictures.spec.ts`): hovering Microscope 1 in the timeline shows its picture
  from a `blob:` URL, and in the UI-only page signed in with a bearer token too (Review Focus 4); the booking form's
  list shows its thumbnail.
- [ ] `pnpm test`, `pnpm typecheck`, `pnpm lint`, `just e2e`, `just e2e-ui-only` → pass.

### Task 5: The app: settings, running it, the resource page, QR codes, end to end, docs

**Files:** the app's settings, `app.py`, the worker, `web/headers.py`, `api/routes_qr.py`, Dockerfiles, the Helm
chart, `js/app-web/src/pages/resource.tsx`, `admin/qr-sheet.tsx`, `admin/field-defs.tsx`, `pages/booking.tsx`,
routes, the admin resource form, i18n, e2e, docs, `CLAUDE.md`, `README.md`.

- [ ] Failing app tests:
  - settings: `OPEN_SCHEDULER_FILES` local by default under the data dir, `s3` with its variables, a missing bucket's
    message; the app's worker gets the store;
  - the CSP has `blob:` in `img-src`; an upload through `/api/v1/files` with the CSRF and organization headers works
    and keeps the route's own CSP and cache headers;
  - `qr.svg` for a member equals `segno`'s SVG for the expected permalink; 404 for another tenant's resource; a
    member without `workspace.view` gets 404 from `qr-sheet.svg`;
  - `qr-sheet.svg` has one symbol per resource in tree order, `node` narrows it, another workspace's node is 404,
    more than 500 is 422, a name `</title><script>` comes out escaped (Review Focus 5); isolation tests for both.
- [ ] Failing Helm test (the chart's render tests): PostgreSQL with local files and no shared claim fails to render;
  with `s3` or `files.persistence.existingClaim` it renders, and every pod mounts the claim.
- [ ] Failing web tests: the resource page shows the picture, the fields, "Out with …" for a checked-out loan,
  "Overdue since …" for one that ended last week, each workspace's agenda with busy blocks, and "Book" links to
  `?book=`; the workspace page opens the new-booking dialog with the resource picked from `?book=`; the booking page
  links its resources; the print page lists codes, switches A4/Letter and warns about a loopback public URL; the field
  editor offers `image` for resource types only; the admin resource form uploads a picture.
- [ ] Implement; Dockerfiles; Helm; i18n `en`/`de`.
- [ ] E2e (`js/e2e/tests-app/pictures.spec.ts`, chromium and german): done-when 7. An admin adds an `image` field to
  a resource type and uploads a PNG for a resource, then sees it in the timeline's tooltip and on the resource's page.
  An SVG, an HTML file renamed `.png` and a 6 MiB file are refused with their messages. The QR sheet prints one code
  per resource. Opening a permalink signed out leads to sign-in and back.
- [ ] Docs: the guide's "Files and pictures" with a runnable Python example (`LocalFiles` in a temporary directory,
  an upload through the API client, a resource with the picture), the resource page and QR codes; self-hosting's
  storage settings, the cleanup schedule, several instances, a proxy's body limit; the spec's amendments (decisions
  1, 7, 9, 11, 12, 24, 25); CLAUDE.md §4.1's files row; the README's status; the roadmap.
- [ ] `just lint`, `just test`, `just e2e-app` → pass.

### Task 6: Whole-batch verification and review (no code of its own)

- [ ] `just lint`, `just test`, `just test-pg`, `just e2e`, `just e2e-ui-only`, `just e2e-app`; ledger the results.
- [ ] A Fable sub-agent reviews and tests the whole batch against the spec, this plan's Review Focus and the ledger's
  rulings; re-grade; one fix pass for Critical and Important, each RED→GREEN; minors deferred in the ledger.
- [ ] Commit as tony158 (`-s`), scan the push, push fast-forward to `main`.

# Releasing Open Scheduler

A tag `v<version>` releases everything from one commit, through `.github/workflows/release.yml`: the Python packages
to PyPI, the npm packages to npm, the two images and the Helm chart to GitHub's container registry (GHCR), and the
GitHub release. No token is stored anywhere: PyPI and npm trust the workflow itself (trusted publishing), and GHCR
takes the workflow's own token. Every file is signed with its build provenance. Run by hand, the workflow is a dry
run: it builds and checks everything and publishes nothing.

This page is for maintainers: the [one-time setup](#one-time-setup), [making a release](#making-a-release),
[pre-releases](#pre-releases), [the first release](#the-first-release), [verifying a release](#verifying-a-release)
and [when a job fails](#when-a-job-fails).

## What a release publishes

| Where | What |
|---|---|
| PyPI | `open-scheduler`, `open-scheduler-ai`, `open-scheduler-products` and `open-scheduler-app`, each as an sdist and a wheel, with their attestations (PEP 740) |
| npm | `@open-scheduler/core`, `@open-scheduler/elements` and `@open-scheduler/react`, with their provenance |
| GHCR | the engine's image `ghcr.io/open-scheduler-hq/open-scheduler-engine:<version>` and the app's `ghcr.io/open-scheduler-hq/open-scheduler:<version>`, both also `:latest` unless it's a pre-release, for `linux/amd64` and `linux/arm64` |
| GHCR | the Helm chart, `oci://ghcr.io/open-scheduler-hq/charts/open-scheduler` with `--version <version>` |
| GitHub | the release: its text from `CHANGELOG.md`, with `openapi.json`, the sdists, the wheels, the npm tarballs and the chart attached |

One version, two spellings: Python's (`0.2.0rc1`) on PyPI and the images' tags, npm's (`0.2.0-rc.1`) on npm and as
the chart's version. The tag may use either; `just bump-version` writes each place in its own.

## One-time setup

In this order: the npm names first, while the repository is still private (steps 1 and 2); then the repository goes
public, with CI, the environment and the tag ruleset (steps 3 to 6); then, right before the first tag, the trusted
publishers (steps 7 and 8); and after the first release, steps 9 and 10. Keep the time between going public and the
first tag short: from then on the docs name PyPI projects that nothing reserves yet.

1. **npm: the organization.** On npmjs.com, with two-factor authentication on for your account: your profile picture
   → Add Organization → name `open-scheduler` (the scope `@open-scheduler`), the free plan for public packages. If
   the name is taken, stop here: the scope is in every `package.json` and in the docs.

2. **npm: one placeholder per package.** npm has no pending publishers: a trusted publisher can only be added to a
   package that exists. So each of the three gets one version published by hand, an empty `0.0.0` that holds the
   name; the first real version comes from the workflow, with its provenance. From the repository's root:

   ```sh
   npm login --registry=https://registry.npmjs.org/
   for name in core elements react; do
     dir=$(mktemp -d)
     cp LICENSE "$dir"
     printf '# @open-scheduler/%s\n\nA placeholder that holds the name. Releases start at 0.1.0:\n%s\n' \
       "$name" "https://github.com/open-scheduler-hq/open-scheduler" > "$dir/README.md"
     cat > "$dir/package.json" <<EOF
   {
     "name": "@open-scheduler/$name",
     "version": "0.0.0",
     "description": "A placeholder that holds the name: releases start at 0.1.0",
     "license": "MIT",
     "repository": {
       "type": "git",
       "url": "git+https://github.com/open-scheduler-hq/open-scheduler.git",
       "directory": "js/$name"
     }
   }
   EOF
     (cd "$dir" && npm publish --access public --registry=https://registry.npmjs.org/)
   done
   ```

   npm asks for your second factor on each publish. `npm view @open-scheduler/core dist-tags` then shows
   `latest: '0.0.0'`; the first release that isn't a pre-release takes `latest` over. Never publish the real packages
   by hand for this: a version published from your machine carries no provenance, and its number is spent.

3. **Make the repository public.** The organization is on GitHub Free, where what the release relies on works only
   in a public repository: artifact attestations (the workflow's signing steps fail in a private one), an
   environment's required reviewers and its tag rule (step 5), and rulesets (step 6). npm's provenance needs a public
   repository on any plan ("not supported for private repositories"). Settings → General → Danger Zone → Change
   visibility.

4. **Turn CI back on.** A release checks that `ci.yml` and `postgres.yml` passed for the tagged commit. In a public
   repository GitHub's runners cost nothing. If `gh workflow list --all --repo open-scheduler-hq/open-scheduler`
   shows either as `disabled_manually`:

   ```sh
   gh workflow enable ci.yml --repo open-scheduler-hq/open-scheduler
   gh workflow enable postgres.yml --repo open-scheduler-hq/open-scheduler
   ```

5. **The `release` environment.** The four jobs that publish to a registry run in it, and PyPI's and npm's trusted
   publishers name it. Create it before the first tag: a run that names an environment that doesn't exist creates
   it, unprotected. Settings → Environments → New environment, name `release`, then:
   - **Required reviewers:** on, with yourself (and any other maintainer). Leave "Prevent self-review" off while you
     are the only reviewer, or nobody can approve your release.
   - **Allow administrators to bypass configured protection rules:** off, so that an admin's run waits for the
     approval and runs from a `v*` tag too.
   - **Deployment branches and tags:** "Selected branches and tags" → Add deployment branch or tag rule → Ref type
     Tag, name pattern `v*`.
   - No environment secrets: nothing needs one.

   The environment holds back PyPI and npm, which trust only a job in it. GHCR doesn't ask: any of the repository's
   workflows with `packages: write` could push an image or a chart. That's why the checks under
   [Verifying a release](#verifying-a-release) name the workflow and the tag.

6. **Protect the release tags.** Settings → Rules → Rulesets → New ruleset → New tag ruleset:
   - Ruleset name `Release tags`, enforcement status Active.
   - Bypass list: Add bypass → Repository admin.
   - Target tags: Add target → Include by pattern → `v*`.
   - Rules: Restrict creations, Restrict updates and Restrict deletions.

   Then only an admin can push, move or delete a `v*` tag.

7. **PyPI: a pending publisher**, right before the first tag. PyPI keeps only one pending publisher per repository,
   workflow and environment (a second, for another project, is refused as "already been registered"), and an upload
   turns only that one into a project. So the four projects come one at a time, during the first release
   ([the first release](#the-first-release) has the rounds). Before tagging, add the one for `open-scheduler`. A
   pending publisher doesn't reserve the name: if someone registers the project first, it's void. On pypi.org,
   signed in with two-factor authentication: Your account → Publishing → Add a new pending publisher → GitHub:

   | Field | Value |
   |---|---|
   | PyPI Project Name | `open-scheduler` (then, one round each, `open-scheduler-ai`, `open-scheduler-app`, `open-scheduler-products`) |
   | Owner | `open-scheduler-hq` |
   | Repository name | `open-scheduler` |
   | Workflow name | `release.yml` |
   | Environment name | `release` |

   Each upload that uses one makes the project, owned by you, with an ordinary trusted publisher of the same fields.
   Once all four projects exist, the `pypi` job uploads to all four in one run.

8. **npm: a trusted publisher per package**, also right before the first tag. On npmjs.com, for
   `@open-scheduler/core`, `@open-scheduler/elements` and `@open-scheduler/react` in turn: the package → Settings →
   Trusted Publisher → GitHub Actions:

   | Field | Value |
   |---|---|
   | Organization or user | `open-scheduler-hq` |
   | Repository | `open-scheduler` |
   | Workflow filename | `release.yml` |
   | Environment name | `release` |
   | Allowed actions | `npm publish` allowed too (`npm stage publish` always is); `npm dist-tag` left off |

   The job runs `npm publish`: a configuration made since 2026-09-03 allows only `npm stage publish` until you allow
   direct publishing. A configuration that hasn't published within 2 days expires, and an expired one can't be
   edited: if the release slips, delete it and create it again. Then, on the same page, Publishing access → "Require
   two-factor authentication and disallow tokens" → Update Package Settings. The workflow still publishes; no token
   can.

9. **GHCR: public packages**, after the first release. The workflow's first push creates three packages:
   `open-scheduler-engine`, `open-scheduler` and `charts/open-scheduler`. A package the workflow's token creates
   takes the repository's visibility, but check each: open it under github.com/orgs/open-scheduler-hq/packages. If it
   isn't Public: Package settings → Danger Zone → Change visibility → Public. Without that, `docker pull` and
   `helm install` ask for a login. If Public isn't offered, allow it first: the organization's Settings → Packages →
   Package creation → Public.

10. **npm: deprecate the placeholders**, after 0.1.0 is out. It marks only `0.0.0`. Step 2's session has most likely
    ended, so sign in again first:

    ```sh
    npm login --registry=https://registry.npmjs.org/
    for name in core elements react; do
      npm deprecate "@open-scheduler/$name@0.0.0" "A placeholder that held the name: install 0.1.0 or later" \
        --registry=https://registry.npmjs.org/
    done
    ```

## Making a release

1. **Set the version** on `main`, with everything for the release merged:

   ```sh
   just bump-version 0.1.0   # every package, the pins between them, the chart, the OpenAPI documents, the locks
   just gen-client           # should change nothing
   ```

2. **The changelog.** In `CHANGELOG.md`, `## [Unreleased]` becomes `## [0.1.0] - <today's date>`, and the links at
   the bottom get `[0.1.0]: https://github.com/open-scheduler-hq/open-scheduler/releases/tag/v0.1.0`. That section is
   the release's text: `python3 scripts/release_notes.py v0.1.0` prints it as the release will show it. Two install
   commands name the last release, which `just bump-version` leaves alone: the README's quick start
   (`git clone --branch v0.1.0`) and the `docker run` in `docs/self-hosting.md`. If the quick start says that the
   README's pictures show the next release's look, take that sentence out.

3. **Check it locally:**

   ```sh
   just lint && just test
   (cd python && uv run python ../scripts/check-release-tag.py v0.1.0)
   just dists   # builds every sdist, wheel, npm tarball and the chart into dist/, and checks them
   ```

   `just dists` runs the same checker as the workflow (`scripts/check_dists.py`): a packaging mistake found here
   costs nothing, found on PyPI or npm it costs the version.

4. **Commit and push**, signed off: `git commit -s -am "Release 0.1.0"` and `git push`. CI runs on the push. The
   PostgreSQL tests run each night, or start them for this commit by hand. Both must pass before the tag:

   ```sh
   gh workflow run postgres.yml --repo open-scheduler-hq/open-scheduler --ref main
   gh run list --repo open-scheduler-hq/open-scheduler --commit "$(git rev-parse HEAD)"
   ```

   Before the first release, a dry run on GitHub's runners is worth it too: `gh workflow run release.yml --repo
   open-scheduler-hq/open-scheduler --ref main` builds and checks everything and publishes nothing. It doesn't run
   the jobs that publish, though: that's why [the first release](#the-first-release) is a release candidate.

5. **Tag and push the tag:**

   ```sh
   git tag -a v0.1.0 -m "Open Scheduler 0.1.0"
   git push origin v0.1.0
   ```

6. **Watch and approve.** `gh run list --repo open-scheduler-hq/open-scheduler --workflow release.yml` shows the run,
   and `gh run watch <run-id> --repo open-scheduler-hq/open-scheduler` follows it. Once `build` passed, the run
   stops for your approval once: `images`, `chart`, `pypi` and `npm` wait together in the `release` environment. On
   the run's page: Review deployments → tick `release` → Approve and deploy. All four then run at once, and
   `release` follows when all four succeeded, without asking.

The jobs, in order:

| Job | After | What it does |
|---|---|---|
| `build` | | Checks that the tag is every package's version, that CI and the PostgreSQL tests passed for the commit, and that `CHANGELOG.md` has the version's section. Builds both images for both architectures, and the sdists, wheels, npm tarballs and the chart with `just dists`, which checks them (`scripts/check_dists.py`). Keeps the files as the run's artifacts: the jobs after it publish exactly these, never a build of their own. |
| `images` | `build` | Pushes both images (built again from `build`'s cache) to GHCR and attests their provenance. |
| `chart` | `build` | Pushes the chart to `oci://ghcr.io/open-scheduler-hq/charts` and attests it by its digest. |
| `pypi` | `build` | Uploads the four packages' sdists and wheels to PyPI, with their attestations. |
| `npm` | `build` | Publishes `@open-scheduler/core`, then `elements`, then `react`, with their provenance. |
| `release` | `images`, `chart`, `pypi`, `npm` | Makes the GitHub release and attaches `openapi.json` and the files, each attested. Not in the environment: it runs only when the four before it succeeded. |

`images`, `chart`, `pypi` and `npm` run in parallel. One that fails doesn't stop the others: images and the chart can
be pushed again, but a version on PyPI or npm never can, so a failure is fixed by re-running that job on its own.

7. **Afterwards**, the first change opens the next version: `just bump-version <version>.dev0`, with the last number
   raised by one, and a new `## [Unreleased]` at the top of `CHANGELOG.md` with
   `[Unreleased]: https://github.com/open-scheduler-hq/open-scheduler/compare/v0.1.0...HEAD` (the last release's tag)
   at the bottom. A new minor version also needs the built-in plugins' `OPEN_SCHEDULER_REQUIRES` ranges raised, or
   nothing starts: the script names the ones that exclude it. After the first release, also steps 9 and 10 of the
   setup.

## Pre-releases

A version with a pre-release part, such as `0.1.0-rc.1`, is released the same way: `just bump-version 0.1.0-rc.1`,
the section `## [0.1.0-rc.1] - <date>` (either spelling is found), and the tag `v0.1.0-rc.1`. Then:

- **PyPI:** `0.1.0rc1`. pip skips it unless asked: `pip install --pre open-scheduler` or
  `pip install open-scheduler==0.1.0rc1`.
- **npm:** published with `--tag next`, never as `latest`: `npm install @open-scheduler/core@next`.
- **Images:** only `:0.1.0rc1`; `:latest` stays on the last release.
- **Chart:** version `0.1.0-rc.1`; Helm skips it unless asked for it with `--version 0.1.0-rc.1` (or `--devel`).
- **GitHub:** the release is marked as a pre-release.

A pre-release spends its version on PyPI and npm, as a release does.

## The first release

The first tag is a release candidate, `v0.1.0-rc.1`, not `v0.1.0`. A dry run builds and checks every file, but it
skips `images`, `chart`, `pypi`, `npm` and `release`: they first run for real on the first tag. A mistake in them
can't be fixed for that version, since a re-run runs the tagged commit's workflow and a version on PyPI or npm is
final. With a release candidate it costs `0.1.0rc1`; 0.1.0 follows once the candidate went out cleanly. Until then
npm's `latest` stays on the placeholder.

Release it as above, as a pre-release, with setup steps 1 to 8 done and step 7's pending publisher added for
`open-scheduler` only. After your approval, `images`, `chart` and `npm` publish as usual, and `pypi` goes in rounds,
one project each: PyPI turns one pending publisher into a project per upload. The upload sends the wheels first, then
the sdists, each in the order of their file names, so it reaches the projects in this order: `open-scheduler`,
`open-scheduler-ai`, `open-scheduler-app`, `open-scheduler-products`.

1. The first run of `pypi` makes `open-scheduler` and uploads its wheel, then fails (400) at the next wheel,
   `open_scheduler_ai-0.1.0rc1-py3-none-any.whl`: that project has no publisher yet. Its log names the file and says
   "Non-user identities cannot create new projects. This was probably caused by … specifying the project name
   incorrectly". The name is right: the hint is PyPI's general one, and the fix is the next pending publisher.
2. Add the pending publisher for the project it stopped at: step 7's fields with that project's name.
3. On the run's page, "Re-run failed jobs", and approve. The re-run skips the files PyPI already has, makes that
   project and stops at the next one.
4. Repeat 2 and 3 for the other two. The fourth round uploads the last wheel and the four sdists and passes, and
   `release` follows.

Between the rounds a name stays open that nothing reserves: do them in one sitting. From then on each project has an
ordinary trusted publisher with the same fields, and every later release uploads all four in one run.

## Verifying a release

Every file is signed through Sigstore by the workflow's identity: the repository, the workflow file and the tag. Each
check below fails when the file was changed or was made anywhere else. The examples check 0.1.0. Keep
`--signer-workflow` and `--source-ref`: GHCR takes a push from any of the repository's workflows that may write
packages (setup step 5), so without them a check would also pass an image or a chart that another workflow pushed,
from a branch.

**An image**, the engine's here; the app's is `ghcr.io/open-scheduler-hq/open-scheduler`:

```sh
gh attestation verify oci://ghcr.io/open-scheduler-hq/open-scheduler-engine:0.1.0 \
  --repo open-scheduler-hq/open-scheduler \
  --signer-workflow open-scheduler-hq/open-scheduler/.github/workflows/release.yml --source-ref refs/tags/v0.1.0
```

gh reads the image's digest from GHCR, with Docker's login for it: if GHCR refuses, run `docker login ghcr.io` first.

**The chart**, as pushed (its manifest's digest) and as the file Helm pulls:

```sh
gh attestation verify oci://ghcr.io/open-scheduler-hq/charts/open-scheduler:0.1.0 \
  --repo open-scheduler-hq/open-scheduler \
  --signer-workflow open-scheduler-hq/open-scheduler/.github/workflows/release.yml --source-ref refs/tags/v0.1.0
helm pull oci://ghcr.io/open-scheduler-hq/charts/open-scheduler --version 0.1.0   # open-scheduler-0.1.0.tgz
gh attestation verify open-scheduler-0.1.0.tgz --repo open-scheduler-hq/open-scheduler \
  --signer-workflow open-scheduler-hq/open-scheduler/.github/workflows/release.yml --source-ref refs/tags/v0.1.0
```

**The release's files**, `openapi.json` included:

```sh
gh release download v0.1.0 --repo open-scheduler-hq/open-scheduler --dir release-0.1.0
for file in release-0.1.0/*; do
  gh attestation verify "$file" --repo open-scheduler-hq/open-scheduler \
    --signer-workflow open-scheduler-hq/open-scheduler/.github/workflows/release.yml --source-ref refs/tags/v0.1.0
done
```

**PyPI:** each file's attestation (PEP 740), checked against the repository:

```sh
for name in open_scheduler open_scheduler_ai open_scheduler_products open_scheduler_app; do
  for file in "$name-0.1.0-py3-none-any.whl" "$name-0.1.0.tar.gz"; do
    uvx pypi-attestations verify pypi --repository https://github.com/open-scheduler-hq/open-scheduler "pypi:$file"
  done
done
```

pypi.org shows the same on each file's page, and serves it at
`https://pypi.org/integrity/<project>/<version>/<file>/provenance`.

**npm:** install the three packages in an empty folder and check what was installed:

```sh
cd "$(mktemp -d)" && npm init -y > /dev/null
npm install --legacy-peer-deps @open-scheduler/core@0.1.0 @open-scheduler/elements@0.1.0 @open-scheduler/react@0.1.0
npm audit signatures
```

It reports verified registry signatures for every package, and verified attestations for ours (and for any
dependency that has them). `--legacy-peer-deps` leaves out Bryntum and React, which this check doesn't need. Each
package's page on npmjs.com shows its provenance too: the commit and the workflow run it was built by.

## When a job fails

Every job can be run again on its own: on the run's page, "Re-run failed jobs", or

```sh
gh run rerun <run-id> --failed --repo open-scheduler-hq/open-scheduler
```

A re-run runs the tagged commit's workflow again and uses the files the first `build` made (a run keeps its
artifacts); a job in the `release` environment waits for your approval again. "Re-run failed jobs" also runs the jobs
that were skipped because of them: `release`, which runs only when `images`, `chart`, `pypi` and `npm` all
succeeded, follows once the failed one passes.

Never "Re-run all jobs" once anything is published. It runs `build` again, and the files it makes aren't the same
bytes (the chart, for one, never is): PyPI and npm already hold a different file under that name, so `pypi` and `npm`
stop. What to do depends on the job:

- **`build` failed:** nothing was published. Fix it on `main`. The version is still free, so the tag may move: delete
  it (`git push --delete origin v0.1.0`, then `git tag -d v0.1.0`) and tag the fixed commit.
- **`images` or `chart` failed:** `pypi` and `npm` ran beside it, so the version is most likely on PyPI and npm
  already. Re-run the failed job on its own; a push of the same version replaces the tag on GHCR. Move the tag (as
  above) only if neither `pypi` nor `npm` published anything. A push refused with `permission_denied` means the
  package doesn't let the repository write to it: on the package's page, Package settings → Manage Actions access →
  add the repository `open-scheduler`, role Write.
- **`pypi` failed:** read its log first. A pending publisher that's missing or void (someone registered the name),
  or a field that doesn't match, is fixed on pypi.org; then re-run the job. On the first release that's the
  rounds of [the first release](#the-first-release). A re-run skips a file PyPI already has when it's the same file,
  stops at one that differs, and uploads the rest. PyPI never takes a file name twice, not even after deleting it:
  once a file is there, it's final.
- **`npm` failed:** the same, on npmjs.com: the trusted publisher's fields must match exactly, allow `npm publish`,
  and it must still be there (step 8; an expired one is deleted and created again). A re-run skips a package npm
  already has at the version when it's the same tarball, stops at one that differs, and publishes the rest, in
  order. A version npm took is final, even after unpublishing.
- **`release` failed:** re-run it. If it got as far as making the release, delete that release first, keeping the
  tag: `gh release delete v0.1.0 --repo open-scheduler-hq/open-scheduler --yes`, then re-run.

Once PyPI or npm has the version, never move or delete the tag: it must stay the commit those packages came from. A
fix that needs new code is a new version, such as 0.1.1. A version that's broken is yanked on PyPI (the project →
Manage → Releases → Options → Yank) and deprecated on npm (`npm deprecate @open-scheduler/core@0.1.0 "<why>"`);
neither frees its number.

"""The release workflow (`.github/workflows/release.yml`, M6 spec §4.2). On a tag `v<version>` it pushes the images and
the Helm chart to GHCR and uploads the Python packages to PyPI and the npm packages to npm, by trusted publishing, all
four at once after one approval; then it makes the GitHub release. Run by hand it's a dry run that builds and checks
everything. What it publishes is what its build job built and checked (`just dists`, `scripts/check_dists.py`),
downloaded, never built again. Which jobs may write, and in which environment: `test_deploy_pins.py`; the build job's
checks of the tag: `test_release_tag.py`."""

import json
import math
import os
import re
import subprocess
from pathlib import Path
from typing import Any

import pytest
import yaml

REPO = Path(__file__).resolve().parents[3]
WORKFLOW = REPO / ".github" / "workflows" / "release.yml"
TEXT = WORKFLOW.read_text(encoding="utf-8")
RELEASE: dict[str, Any] = yaml.safe_load(TEXT)
JOBS: dict[str, dict[str, Any]] = RELEASE["jobs"]
ON_A_TAG = "github.event_name == 'push' && github.ref_type == 'tag'"
PUBLISHING = ["images", "chart", "pypi", "npm", "release"]
# The publishing actions, at the commits their releases point to (dereferenced annotated tags).
PYPI_ACTION = "pypa/gh-action-pypi-publish@7245906fb61fa33a13554f9d5fb856fe61758086"  # v1.14.3
ATTEST = "actions/attest@1e69f48acb82d1966a394da916b4c1698aa569d6"  # v4.2.2
SETUP_HELM = "azure/setup-helm@2f5e7bc67f1f9972ab16657bb795f36d8f04de0e"  # v5.1.0
DOWNLOAD = "actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333"  # v8.0.2
UPLOAD = "actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9"  # v7.0.2


def steps(job: str) -> list[dict[str, Any]]:
    return JOBS[job]["steps"]


def using(job: str, action: str) -> list[dict[str, Any]]:
    return [step for step in steps(job) if str(step.get("uses", "")).startswith(f"{action}@")]


def scripts(job: str) -> str:
    return "\n".join(str(step.get("run", "")) for step in steps(job))


def needs(job: dict[str, Any]) -> list[str]:
    given = job.get("needs", [])
    return sorted([given] if isinstance(given, str) else given)


REGISTRIES = ["images", "chart", "pypi", "npm"]


def test_the_jobs_run_in_order() -> None:
    """The four that push to a registry wait only for the build job, so they wait for their approval together; the
    GitHub release waits for all four (and names the build job for its outputs)."""
    assert list(JOBS) == ["build", *PUBLISHING]
    assert {name: needs(job) for name, job in JOBS.items()} == {
        "build": [],
        **{name: ["build"] for name in REGISTRIES},
        "release": sorted(["build", *REGISTRIES]),
    }


def test_one_approval_releases_everything() -> None:
    """Every job that pushes to a registry runs in the environment `release` (its reviewers, and the name PyPI's and
    npm's trusted publishers trust): they start at once, and one "Review deployments" approves them together. The
    GitHub release, which follows them and pushes to no registry, isn't in it, so it asks for no second approval."""
    assert {name: JOBS[name].get("environment") for name in REGISTRIES} == dict.fromkeys(REGISTRIES, "release")
    assert "environment" not in JOBS["release"] and "environment" not in JOBS["build"]


def test_only_a_tag_push_publishes_and_a_run_by_hand_builds_and_checks_everything() -> None:
    """Started by hand, even on a tag, `github.ref_type` is `tag` too: every job that publishes asks how the run began.
    The build job runs either way and can't publish: it reads, builds and checks."""
    assert "if" not in JOBS["build"]
    assert {name: JOBS[name].get("if") for name in PUBLISHING} == dict.fromkeys(PUBLISHING, ON_A_TAG)
    assert set(JOBS["build"]["permissions"].values()) == {"read"}
    build = scripts("build")
    for word in ("publish", "helm push", "helm registry", "gh release", "docker push", "twine"):
        assert word not in build, word
    assert [step["with"]["push"] for step in using("build", "docker/build-push-action")] == [False, False]
    assert any("just dists" in str(step.get("run", "")) and "if" not in step for step in steps("build"))


def test_each_job_has_only_the_permissions_it_needs() -> None:
    """`id-token: write` only where a job signs (attestations, PyPI's, npm's provenance) or logs in with it (PyPI's and
    npm's trusted publishing)."""
    assert RELEASE["permissions"] == {}
    assert {name: job["permissions"] for name, job in JOBS.items()} == {
        "build": {"contents": "read", "actions": "read"},
        "images": {"contents": "read", "packages": "write", "id-token": "write", "attestations": "write"},
        "chart": {"packages": "write", "id-token": "write", "attestations": "write"},
        "pypi": {"contents": "read", "id-token": "write"},  # contents: scripts/check_published.py
        "npm": {"contents": "read", "id-token": "write"},
        "release": {"contents": "write", "id-token": "write", "attestations": "write"},
    }


ARTIFACTS = {"python": "dist/python/", "npm": "dist/npm/", "chart": "dist/chart/"}


def test_what_is_published_is_what_the_build_job_checked() -> None:
    build = steps("build")
    [dists] = [index for index, step in enumerate(build) if "just dists" in str(step.get("run", ""))]
    assert build[dists]["run"].strip() == 'just dists "$VERSION"'
    assert build[dists]["env"] == {"VERSION": "${{ steps.check.outputs.version }}"}
    uploads = [(index, step["with"]) for index, step in enumerate(build) if step.get("uses") == UPLOAD]
    assert {given["name"]: given["path"] for _, given in uploads} == ARTIFACTS
    assert all(index > dists and given["if-no-files-found"] == "error" for index, given in uploads)
    wanted = {"chart": ["chart"], "pypi": ["python"], "npm": ["npm"], "release": ["python", "npm", "chart"]}
    for job, names in wanted.items():
        downloads = {step["with"]["name"]: step["with"]["path"] for step in using(job, "actions/download-artifact")}
        assert downloads == {name: ARTIFACTS[name] for name in names}, job
        assert all(step["uses"] == DOWNLOAD for step in using(job, "actions/download-artifact"))
    for job in PUBLISHING:
        for word in ("uv build", "pnpm pack", "pnpm build", "helm package", "just "):
            assert word not in scripts(job), (job, word)


def test_pypi_gets_every_sdist_and_wheel_by_trusted_publishing_with_attestations() -> None:
    """One upload of the folder (the action supports one per job); its attestations (PEP 740) are on by default, and
    no password means trusted publishing. Before it, scripts/check_published.py stops the job if PyPI has a file of that
    name with another digest; one with the same digest (a re-run after a partial upload) the action skips."""
    [publish] = using("pypi", "pypa/gh-action-pypi-publish")
    [check] = [step for step in steps("pypi") if "check_published.py" in str(step.get("run", ""))]
    assert check["run"].strip() == "python3 scripts/check_published.py pypi dist/python/"
    assert steps("pypi").index(check) < steps("pypi").index(publish)
    assert using("pypi", "actions/checkout")
    assert publish["uses"] == PYPI_ACTION
    given = publish["with"]
    assert given["packages-dir"] == ARTIFACTS["python"]
    assert "password" not in given and given.get("attestations", True) is True
    assert given["skip-existing"] is True
    assert f"uses: {PYPI_ACTION} # v1.14.3" in TEXT


def tool(folder: Path, name: str, script: str) -> None:
    folder.mkdir(exist_ok=True)
    path = folder / name
    path.write_text("#!/usr/bin/env bash\n" + script)
    path.chmod(0o755)


def run_step(
    job: str, step_id: str, tmp_path: Path, expressions: dict[str, str], **fake: str
) -> subprocess.CompletedProcess[str]:
    """A step's script as GitHub runs it (`bash -e`), in `tmp_path`, with the workflow's and the step's environment
    (the values of its expressions given), the fake tools in `tmp_path/bin` first on the PATH, and `fake` for them."""
    [step] = [step for step in steps(job) if step.get("id") == step_id]
    values = {key: str(value) for key, value in RELEASE["env"].items()}
    for key, expression in step.get("env", {}).items():
        assert expression in expressions, f"give {expression} a value"
        values[key] = expressions[expression]
    (tmp_path / "step.sh").write_text(step["run"])
    return subprocess.run(
        ["bash", "-e", str(tmp_path / "step.sh")],
        cwd=tmp_path,
        env=os.environ | values | fake | {"PATH": f"{tmp_path / 'bin'}{os.pathsep}{os.environ['PATH']}"},
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )


NPM = """echo "npm $*" >> "$FAKE_LOG"
if [ "$1" = --version ]; then echo "${FAKE_NPM_VERSION:-11.21.3}"; fi
"""
# scripts/check_published.py: prints the tarballs npm doesn't have yet, or fails (another tarball under a version).
CHECK = """echo "python3 $*" >> "$FAKE_LOG"
for path in $FAKE_NEW; do echo "$path"; done
exit "${FAKE_CHECK:-0}"
"""
PRERELEASE = "${{ needs.build.outputs.prerelease }}"
PACKAGES = ("core", "elements", "react")


def publish_to_npm(
    tmp_path: Path, version: str, prerelease: str, new: tuple[str, ...] = PACKAGES, **fake: str
) -> tuple[int, str, list[str]]:
    """The npm job's publishing step on three fake tarballs of `version`, `new` the ones npm hasn't: its exit code, its
    output, and the calls of npm and of the check."""
    tool(tmp_path / "bin", "npm", NPM)
    tool(tmp_path / "bin", "python3", CHECK)
    (tmp_path / "dist" / "npm").mkdir(parents=True)
    for name in ("react", "elements", "core"):
        (tmp_path / "dist" / "npm" / f"open-scheduler-{name}-{version}.tgz").write_bytes(b"")
    log = tmp_path / "calls.log"
    paths = " ".join(f"dist/npm/open-scheduler-{name}-{version}.tgz" for name in new)
    done = run_step("npm", "publish", tmp_path, {PRERELEASE: prerelease}, FAKE_LOG=str(log), FAKE_NEW=paths, **fake)
    calls = [call for call in (log.read_text().splitlines() if log.exists() else []) if call != "npm --version"]
    return done.returncode, done.stdout + done.stderr, calls


@pytest.mark.parametrize(
    ("prerelease", "version", "tag"), [("false", "0.1.0", []), ("true", "0.2.0-rc.1", ["--tag", "next"])]
)
def test_npm_gets_core_then_elements_then_react_and_a_pre_release_is_next(
    prerelease: str, version: str, tag: list[str], tmp_path: Path
) -> None:
    """Each package needs the one before it on npm. npm 11 refuses a pre-release without a dist-tag, and `latest` must
    stay the last release. What npm has is checked first."""
    code, output, calls = publish_to_npm(tmp_path, version, prerelease)
    assert code == 0, output
    assert calls == [
        "python3 scripts/check_published.py npm dist/npm/",
        *(
            f"npm publish dist/npm/open-scheduler-{name}-{version}.tgz --access public {' '.join(tag)}".rstrip()
            for name in PACKAGES
        ),
    ]


def test_npm_skips_a_package_a_partial_run_published(tmp_path: Path) -> None:
    """A version on npm is final: a re-run of the job after it failed halfway publishes only the rest (the check found
    the first the same as this release's)."""
    code, output, calls = publish_to_npm(tmp_path, "0.1.0", "false", new=("elements", "react"))
    assert code == 0, output
    assert [call.split()[2] for call in calls if call.startswith("npm publish")] == [
        "dist/npm/open-scheduler-elements-0.1.0.tgz",
        "dist/npm/open-scheduler-react-0.1.0.tgz",
    ]
    assert "dist/npm/open-scheduler-core-0.1.0.tgz is on npm already, the same file: skipped" in output


def test_npm_publishes_nothing_when_it_has_another_tarball_of_the_version(tmp_path: Path) -> None:
    code, output, calls = publish_to_npm(tmp_path, "0.1.0", "false", FAKE_CHECK="1")
    assert code != 0, output
    assert not [call for call in calls if call.startswith("npm publish")]


@pytest.mark.parametrize("npm", ["10.9.4", "11.5.0", "11.4.9"])
def test_npm_too_old_for_trusted_publishing_stops_the_job(npm: str, tmp_path: Path) -> None:
    code, output, calls = publish_to_npm(tmp_path, "0.1.0", "false", FAKE_NPM_VERSION=npm)
    assert code != 0 and "npm 11.5.1" in output and calls == [], output


def test_npm_is_node_24s_and_trusted_publishing_needs_no_token() -> None:
    [node] = using("npm", "actions/setup-node")
    assert node["with"]["node-version"] == 24 and node["with"]["check-latest"] is True
    assert "registry-url" not in node["with"]  # setup-node's .npmrc would ask npm for a token first
    assert "secrets." not in TEXT and "NODE_AUTH_TOKEN" not in TEXT and "NPM_TOKEN" not in TEXT


HELM = """echo "helm $*" >> "$FAKE_LOG"
case "$1" in
  registry) cat > "$FAKE_LOG.password" ;;
  push) echo "Pushed: ghcr.io/open-scheduler-hq/charts/open-scheduler:0.1.0" >&2
        [ -z "${FAKE_DIGEST:-}" ] || echo "Digest: $FAKE_DIGEST" >&2 ;;
esac
"""
DIGEST = "sha256:" + "0123456789abcdef" * 4
TOKEN = "${{ github.token }}"


def test_the_chart_is_pushed_to_ghcr_and_attested_by_its_digest(tmp_path: Path) -> None:
    tool(tmp_path / "bin", "helm", HELM)
    (tmp_path / "dist" / "chart").mkdir(parents=True)
    (tmp_path / "dist" / "chart" / "open-scheduler-0.1.0.tgz").write_bytes(b"")
    output, log = tmp_path / "output", tmp_path / "helm.log"
    done = run_step(
        "chart",
        "push",
        tmp_path,
        {TOKEN: "the-token"},
        FAKE_LOG=str(log),
        FAKE_DIGEST=DIGEST,
        GITHUB_ACTOR="someone",
        GITHUB_OUTPUT=str(output),
        RUNNER_TEMP=str(tmp_path),
    )
    assert done.returncode == 0, done.stdout + done.stderr
    assert log.read_text().splitlines() == [
        "helm registry login ghcr.io --username someone --password-stdin",
        "helm push dist/chart/open-scheduler-0.1.0.tgz oci://ghcr.io/open-scheduler-hq/charts",
    ]
    assert Path(f"{log}.password").read_text() == "the-token"
    assert output.read_text() == f"digest={DIGEST}\n"
    [attest] = using("chart", "actions/attest")
    assert attest["uses"] == ATTEST
    assert attest["with"] == {
        "subject-name": "${{ env.CHART_REPOSITORY }}/open-scheduler",
        "subject-digest": "${{ steps.push.outputs.digest }}",
    }  # no push-to-registry: the attestation stays in GitHub's API
    assert RELEASE["env"]["CHART_REPOSITORY"] == "ghcr.io/open-scheduler-hq/charts"
    done = run_step(
        "chart",
        "push",
        tmp_path,
        {TOKEN: "the-token"},
        FAKE_LOG=str(log),
        GITHUB_ACTOR="someone",
        GITHUB_OUTPUT=str(tmp_path / "output-2"),
        RUNNER_TEMP=str(tmp_path),
    )
    assert done.returncode != 0 and "no digest" in done.stdout + done.stderr


def test_helm_is_the_version_the_charts_checks_run() -> None:
    """CI checks the chart with deploy/helm/check.sh's Helm; the release packs and pushes it with the same one."""
    check = (REPO / "deploy" / "helm" / "check.sh").read_text(encoding="utf-8")
    [tag] = re.findall(r"^helm_image=alpine/helm:([\d.]+)@sha256:[0-9a-f]{64}$", check, re.MULTILINE)
    helms = using("build", "azure/setup-helm") + using("chart", "azure/setup-helm")
    assert len(helms) == 2
    for step in helms:
        assert step["uses"] == SETUP_HELM
        assert step["with"] == {"version": f"v{tag}", "checksum-policy": "required"}


def test_the_release_attaches_and_attests_every_published_file() -> None:
    files = ["openapi.json", "dist/python/*", "dist/npm/*", "dist/chart/*"]
    [attest] = using("release", "actions/attest")
    assert attest["uses"] == ATTEST
    assert attest["with"]["subject-path"].split() == files
    [create] = [step for step in steps("release") if "gh release create" in str(step.get("run", ""))]
    assert create["run"].rstrip().endswith(" ".join(files))
    assert steps("release").index(attest) < steps("release").index(create)


def test_the_build_job_builds_without_a_cache_and_with_a_pinned_build_backend() -> None:
    """What goes to PyPI is built from hashed build requirements (python/build-constraints.txt), not whichever hatchling
    is newest, nor from a cache another run filled."""
    [uv] = using("build", "astral-sh/setup-uv")
    assert uv["with"]["enable-cache"] is False
    assert not [step for step in using("build", "actions/setup-node") if "cache" in step["with"]]


CONSTRAINTS = REPO / "python" / "build-constraints.txt"
PIN = re.compile(r"^([A-Za-z0-9._-]+)==([^\s;\\]+)", re.MULTILINE)


def test_the_build_constraints_pin_every_build_requirement_by_hash() -> None:
    """Each package's [build-system] requires is pinned there, each pin with its hashes (`uv build --require-hashes`
    refuses anything else), hatchling at the version the tests build with (uv.lock). After hatchling moves in uv.lock:
    the command at the file's top writes it again. `just test-lowest` rewrites its copy's uv.lock with the lowest
    versions, which nothing is built with."""
    import tomllib

    from packaging.requirements import Requirement
    from packaging.utils import canonicalize_name

    text = CONSTRAINTS.read_text(encoding="utf-8")
    pins = {str(canonicalize_name(name)): version for name, version in PIN.findall(text)}
    entries = re.split(r"\n(?=[A-Za-z0-9])", text[text.index("\n" + next(iter(PIN.findall(text)))[0]) + 1 :])
    assert pins and all("--hash=sha256:" in entry for entry in entries), entries
    for path in sorted((REPO / "python").glob("*/pyproject.toml")):
        for given in tomllib.loads(path.read_text(encoding="utf-8"))["build-system"]["requires"]:
            requirement = Requirement(given)
            name = canonicalize_name(requirement.name)
            assert name in pins and requirement.specifier.contains(pins[name]), (path.parent.name, given, pins)
    lock = tomllib.loads((REPO / "python" / "uv.lock").read_text(encoding="utf-8"))
    if lock.get("options", {}).get("resolution-mode", "highest") != "highest":
        return
    [locked] = [package["version"] for package in lock["package"] if package["name"] == "hatchling"]
    assert pins["hatchling"] == locked, "hatchling moved in uv.lock: write python/build-constraints.txt again"


def test_the_postgres_jobs_run_every_suite() -> None:
    """The suites run side by side, one job each (in a row they passed the job's time limit). Each has its steps, by
    its name, so none is a job that tests nothing; and between them they run every package's tests."""
    found = yaml.safe_load((REPO / ".github" / "workflows" / "postgres.yml").read_text(encoding="utf-8"))
    job = found["jobs"]["postgres"]
    given = [step for step in job["steps"] if "pytest" in step.get("run", "")]
    wanted = [re.fullmatch(r"matrix\.suite == '([^']+)'", step.get("if", "")) for step in given]
    assert all(wanted), [step["name"] for step in given]
    assert {match[1] for match in wanted if match} == set(job["strategy"]["matrix"]["suite"])
    assert "${{ matrix.suite }}" in job["name"]
    assert all(step["run"].startswith("uv run pytest -m postgres ") for step in given)
    run = " ".join(step["run"] for step in given)
    for tests in sorted((REPO / "python").glob("*/tests")):
        assert re.search(rf"pytest( \S+)* {tests.parent.name}/tests( |$)", run), tests.parent.name


CI_TEXT = (REPO / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")
CI: dict[str, dict[str, Any]] = yaml.safe_load(CI_TEXT)["jobs"]


def test_ci_runs_once_for_a_dependabot_branch_and_for_every_other_push() -> None:
    """Dependabot pushes to a branch of this repository and opens a pull request from it: each of them ran CI, so its
    week's updates queued twice the jobs, ahead of main's. A release still needs CI's run of a push (release.yml)."""
    ci: dict[Any, Any] = yaml.safe_load((WORKFLOW.parent / "ci.yml").read_text(encoding="utf-8"))
    on = ci[True]  # YAML 1.1 reads the word as a yes
    assert "pull_request" in on and on["pull_request"] is None
    assert on["push"] == {"branches-ignore": ["dependabot/**"], "tags": ["**"]}


def ci_runs(job: str, command: str) -> list[dict[str, Any]]:
    """The steps of CI's `job` that run `command`."""
    return [step for step in CI[job]["steps"] if command in step.get("run", "")]


@pytest.mark.parametrize("job", ["python", "lowest"])
def test_the_python_jobs_run_every_part(job: str) -> None:
    """The packages' tests run in parts, one job each (scripts/run_tests.py, which puts each file in one of them:
    test_run_tests.py). The lowest versions' jobs leave out what the committed API references decide, no more."""
    parts = CI[job]["strategy"]["matrix"]["part"]
    assert parts == list(range(1, len(parts) + 1)) and f"${{{{ matrix.part }}}} of {len(parts)}" in CI[job]["name"]
    [step] = ci_runs(job, "run_tests.py")
    assert step["working-directory"] == "python" and "if" not in step
    run = f"python ../scripts/run_tests.py --part ${{{{ matrix.part }}}}/{len(parts)} --processes 4"
    without = "--without open-scheduler/tests/test_openapi_drift.py"
    deselected = "--deselect=open-scheduler-products/tests/test_openapi.py::test_the_committed_document_is_current"
    wanted = {"python": f"uv run {run}", "lowest": f"uv run --no-sync {run} {without} -- {deselected}"}
    assert step["run"] == wanted[job]


def test_the_demo_hosts_tests_run_on_the_same_pythons() -> None:
    [step] = ci_runs("demo-host", "pytest")
    assert (step["working-directory"], step["run"]) == ("examples/fastapi", "uv run pytest")
    assert CI["demo-host"]["strategy"]["matrix"]["python"] == CI["python"]["strategy"]["matrix"]["python"]


def test_the_typescript_jobs_run_every_packages_tests() -> None:
    """The app's unit tests, most of the time, have jobs of their own, in parts: once as they are and once with late
    answers. Another job runs every other package's."""
    [others] = ci_runs("js", " test")[:1]
    left_out = re.findall(r"--filter '!([^']+)'", others["run"])
    names = {
        json.loads((REPO / "js" / path).read_text("utf-8"))["name"] for path in ("package.json", "app-web/package.json")
    }
    assert others["run"].startswith("pnpm -r --if-present --filter") and set(left_out) == names
    parts = CI["js-app"]["strategy"]["matrix"]["part"]
    assert parts == list(range(1, len(parts) + 1)) and f"${{{{ matrix.part }}}} of {len(parts)}" in CI["js-app"]["name"]
    given = ci_runs("js-app", " test")
    assert [step["run"] for step in given] == [f"pnpm -C app-web test --shard=${{{{ matrix.part }}}}/{len(parts)}"] * 2
    assert [step.get("env") for step in given] == [None, {"OS_TEST_LATE": "1"}]


def test_the_browser_jobs_run_every_part() -> None:
    """The elements' end-to-end tests: every project of their settings, in parts."""
    parts = CI["e2e"]["strategy"]["matrix"]["part"]
    assert parts == list(range(1, len(parts) + 1)) and f"${{{{ matrix.part }}}} of {len(parts)}" in CI["e2e"]["name"]
    [step] = ci_runs("e2e", "playwright test")
    assert step["run"] == f"pnpm exec playwright test --shard=${{{{ matrix.part }}}}/{len(parts)}"
    [kept] = [step for step in CI["e2e"]["steps"] if "upload-artifact@" in step.get("uses", "")]
    assert "${{ matrix.part }}" in kept["with"]["name"], "each keeps its report under a name of its own"


def test_the_apps_browser_jobs_run_every_project() -> None:
    """The app's end-to-end tests run in several jobs (in a row they passed the time limit): between them every project
    of Playwright's settings runs once, in one job or in all the parts of a few jobs, and `setup` with each, as the
    others depend on it."""
    jobs = CI["app-e2e"]["strategy"]["matrix"]["include"]
    [step] = ci_runs("app-e2e", "playwright test")
    assert step["run"] == "pnpm exec playwright test -c playwright.app.config.ts ${{ matrix.projects }}"
    shards: dict[tuple[str, ...], list[str]] = {}
    for job in jobs:
        words = job["projects"].split()
        projects = tuple(word.removeprefix("--project=") for word in words if word.startswith("--project="))
        [shard] = [word.removeprefix("--shard=") for word in words if word.startswith("--shard=")] or ["1/1"]
        assert len(words) == len(projects) + ("--shard=" in job["projects"]), job
        assert shard == "1/1" or job["browsers"].endswith(shard.replace("/", " of ")), job
        shards.setdefault(projects, []).append(shard)
    for projects, given in shards.items():
        assert given == [f"{part}/{len(given)}" for part in range(1, len(given) + 1)], projects
    config = (REPO / "js" / "e2e" / "playwright.app.config.ts").read_text(encoding="utf-8")
    projects = re.findall(r"^ +(?:\{ )?name: '([\w-]+)'", config, re.MULTILINE)
    assert sorted([*(name for names in shards for name in names), "setup"]) == sorted(projects)
    assert len({job["report"] for job in jobs}) == len(jobs), "each keeps its report under a name of its own"


def test_the_apps_browser_jobs_install_the_browsers_they_run() -> None:
    """And no other: WebKit alone brings 140 MB of Ubuntu's packages, for which a job that never starts it once waited a
    quarter of an hour."""
    engines = {"chromium": "chromium", "german": "chromium", "phone": "chromium", "firefox": "firefox"}
    engines["mobile-safari"] = engines["webkit"] = "webkit"
    [step] = ci_runs("app-e2e", "install_browsers.sh")
    assert "../../scripts/install_browsers.sh ${{ matrix.install }})" in step["run"]
    for job in CI["app-e2e"]["strategy"]["matrix"]["include"]:
        projects = re.findall(r"--project=(\S+)", job["projects"])
        used = {"chromium", *(engines[name] for name in projects)}  # `setup`: Chromium
        assert job["install"].split() == sorted(used), job


def test_ci_installs_browsers_with_the_script_that_tries_again() -> None:
    """It doesn't wait a job's whole time for a slow mirror (`test_install_browsers.py`)."""
    text = (REPO / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")
    assert "playwright install" not in text
    assert text.count("scripts/install_browsers.sh ") == 4


def test_no_more_jobs_start_at_once_than_github_runs() -> None:
    """GitHub Free runs 20 of an organization's jobs at once: with more, a long one may wait for a place. The short
    ones come after the lint, whatever it finds."""

    def count(job: dict[str, Any]) -> int:
        matrix = job.get("strategy", {}).get("matrix", {})
        return len(matrix["include"]) if "include" in matrix else math.prod(len(values) for values in matrix.values())

    assert sum(count(job) for job in CI.values() if "needs" not in job) <= 20
    for name, job in CI.items():
        if "needs" in job:
            assert (job["needs"], job["if"]) == ("lint", "${{ !cancelled() }}"), name


def test_every_build_of_the_packages_uses_the_build_constraints() -> None:
    """`just dists` (the release's build job), the images and CI's wheel checks build with the pinned backend."""
    builds = [
        ("justfile", (REPO / "justfile").read_text(encoding="utf-8")),
        ("ci.yml", (REPO / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")),
        *(
            (path.parent.name, path.read_text(encoding="utf-8"))
            for path in sorted((REPO / "deploy").glob("*/Dockerfile"))
        ),
    ]
    for name, text in builds:
        found = re.findall(r"uv build [^\n;]*", re.sub(r"\\\n\s*", " ", text))  # a shell line continued
        assert found, name
        for command in found:
            assert "--build-constraints build-constraints.txt --require-hashes" in command, (name, command)
    for ignore in sorted((REPO / "deploy").glob("*/Dockerfile.dockerignore")):
        assert "\n!python/build-constraints.txt\n" in ignore.read_text(encoding="utf-8"), ignore.parent.name


def test_the_header_says_what_a_release_publishes() -> None:
    header = " ".join(line.lstrip("# ") for line in TEXT.split("\nname:")[0].splitlines())
    for words in ("PyPI", "npm", "oci://ghcr.io/open-scheduler-hq/charts", "trusted publishing", "dry run"):
        assert words in header, words
    assert "Nothing publishes to PyPI or npm" not in header
    assert "the images are built again from the build job's cache" in header


def test_the_build_job_runs_no_build_backend_but_the_pinned_one() -> None:
    """`uv run` would install the workspace's own packages first, built by whichever hatchling is newest: the build job
    installs the tools without them, once, and `uv run` never syncs, so only `uv build` with the hashed constraints runs
    a build backend in the job that builds what is published."""
    job = yaml.safe_load(TEXT)["jobs"]["build"]
    assert job.get("env", {}).get("UV_NO_SYNC") == "1"
    runs = [step.get("run", "") for step in job["steps"]]
    sync = next(i for i, run in enumerate(runs) if "uv sync" in run)
    assert "uv sync --locked --no-install-workspace" in runs[sync]
    first_use = next(i for i, run in enumerate(runs) if "uv run" in run or re.search(r"\bjust\b", run))
    assert sync < first_use

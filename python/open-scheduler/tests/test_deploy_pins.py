"""What the images are built from and how the docs run them (security review L4, L5): every image a Dockerfile or the
release builds with pinned by digest, every action by commit, Dependabot to move the pins, and the docs' `docker run`
examples as hardened as Compose runs the app."""

import json
import re
from pathlib import Path
from typing import Any

import pytest
import yaml

REPO = Path(__file__).resolve().parents[3]
DOCKERFILES = (REPO / "deploy" / "app" / "Dockerfile", REPO / "deploy" / "engine" / "Dockerfile")
WORKFLOWS = REPO / ".github" / "workflows"
# A tag for the reader, then the digest that decides: `python:3.14-slim@sha256:…`.
PINNED = re.compile(r"(?:[a-z0-9.-]+/)*[a-z0-9._-]+:[A-Za-z0-9._-]+@sha256:[0-9a-f]{64}")
FROM = re.compile(r"^FROM\s+(?:--platform=\S+\s+)?(\S+)(?:\s+AS\s+(\S+))?\s*$", re.MULTILINE | re.IGNORECASE)


def stages(dockerfile: Path) -> list[tuple[str, str]]:
    """Each `FROM`'s image and stage name."""
    return [(found[1], found[2] or "") for found in FROM.finditer(dockerfile.read_text(encoding="utf-8"))]


def workflow(name: str) -> dict[str, Any]:
    return yaml.safe_load((WORKFLOWS / name).read_text(encoding="utf-8"))


def steps_using(document: dict[str, Any], action: str) -> list[dict[str, Any]]:
    return [
        step
        for job in document["jobs"].values()
        for step in job.get("steps", [])
        if str(step.get("uses", "")).startswith(f"{action}@")
    ]


@pytest.mark.parametrize("dockerfile", DOCKERFILES, ids=lambda path: path.parent.name)
def test_every_image_a_dockerfile_builds_from_is_pinned_by_digest(dockerfile: Path) -> None:
    """A tag can be moved to other contents; a digest can't. Literal `FROM` lines, not build arguments: Dependabot
    updates only those."""
    text = dockerfile.read_text(encoding="utf-8")
    syntax = re.match(r"# syntax=(\S+)\n", text)
    assert syntax is not None and PINNED.fullmatch(syntax[1]), syntax
    names: set[str] = set()
    found = stages(dockerfile)
    assert found
    for image, name in found:
        assert image == "scratch" or image in names or PINNED.fullmatch(image), (dockerfile.parent.name, image)
        names.add(name)


def test_both_images_build_from_the_same_python_and_uv() -> None:
    """The wheels are built in the image they run in, and the two images move together."""
    pythons = {image for path in DOCKERFILES for image, _ in stages(path) if image.startswith("python:")}
    uvs = {image for path in DOCKERFILES for image, _ in stages(path) if image.startswith("ghcr.io/astral-sh/uv:")}
    assert len(pythons) == 1 and len(uvs) == 1, (pythons, uvs)


def test_the_images_uv_is_the_one_the_workflows_set_up() -> None:
    """The workflows passed their `UV_VERSION` to the Dockerfiles; now each says its own, so they must agree."""
    [uv] = {image for path in DOCKERFILES for image, _ in stages(path) if image.startswith("ghcr.io/astral-sh/uv:")}
    tag = uv.split(":", 1)[1].split("@", 1)[0]
    for path in sorted(WORKFLOWS.glob("*.yml")):
        version = yaml.safe_load(path.read_text(encoding="utf-8")).get("env", {}).get("UV_VERSION")
        assert version in (None, tag), (path.name, version, tag)
        assert "UV_VERSION=" not in path.read_text(encoding="utf-8"), (
            f"{path.name} passes a build argument no one reads"
        )


@pytest.mark.parametrize("path", sorted(WORKFLOWS.glob("*.yml")), ids=lambda path: path.name)
def test_every_action_is_pinned_to_a_commit(path: Path) -> None:
    for line in path.read_text(encoding="utf-8").splitlines():
        if re.match(r"\s*-?\s*uses:", line):
            assert re.search(r"uses: [\w.-]+/[\w./-]+@[0-9a-f]{40} # v\S+$", line), line


def test_the_release_pins_the_emulators_and_buildkit() -> None:
    """setup-qemu-action runs `tonistiigi/binfmt:latest` and setup-buildx-action `moby/buildkit:buildx-stable-1`
    unless told otherwise: both privileged, both building what the release publishes."""
    release = workflow("release.yml")

    def value(text: object) -> str:  # `${{ env.NAME }}` is the workflow's NAME
        return re.sub(r"\$\{\{ env\.(\w+) \}\}", lambda found: str(release["env"][found[1]]), str(text))

    qemu = steps_using(release, "docker/setup-qemu-action")
    buildx = steps_using(release, "docker/setup-buildx-action")
    assert qemu and buildx
    pins: set[str] = set()
    for step in qemu:
        image = value(step.get("with", {}).get("image", ""))
        assert image.startswith("tonistiigi/binfmt:") and PINNED.fullmatch(image), step
        pins.add(image)
    for step in buildx:
        options = value(step.get("with", {}).get("driver-opts", "")).split()
        images = [option.removeprefix("image=") for option in options if option.startswith("image=")]
        assert len(images) == 1 and images[0].startswith("moby/buildkit:") and PINNED.fullmatch(images[0]), step
        pins.add(images[0])
    assert len(pins) == 2, pins  # the build job and the publish job build with the same


def test_the_jobs_that_push_to_a_registry_run_in_an_environment_the_owner_can_protect() -> None:
    """Every job that pushes to a registry (`packages: write`, or `id-token: write` for PyPI's and npm's trusted
    publishing) runs in one environment, `release`, whose settings in the repository can ask for a reviewer and accept
    only `v*` tags before it runs, and which PyPI's and npm's trusted publishers name. The one exception is the GitHub
    release (`contents: write`), which runs after them without a second approval; the tag ruleset protects its
    trigger. No other job may write."""
    jobs = workflow("release.yml")["jobs"]
    writers = [name for name, job in jobs.items() if "write" in dict(job.get("permissions", {})).values()]
    protected = [name for name, job in jobs.items() if job.get("environment") == "release"]
    assert protected and writers == [*protected, "release"], (writers, protected)
    assert all(job.get("environment") in (None, "release") for job in jobs.values())
    assert jobs["release"]["permissions"].get("packages") is None


def test_dependabot_moves_the_pins() -> None:
    config = yaml.safe_load((REPO / ".github" / "dependabot.yml").read_text(encoding="utf-8"))
    assert config["version"] == 2
    updates = {update["package-ecosystem"]: update for update in config["updates"]}
    assert set(updates) == {"github-actions", "docker", "uv", "npm"}
    assert updates["github-actions"]["directory"] == "/"
    assert sorted(updates["docker"]["directories"]) == ["/deploy/app", "/deploy/engine"]
    assert updates["uv"]["directory"] == "/python" and (REPO / "python" / "uv.lock").is_file()
    assert updates["npm"]["directory"] == "/js" and (REPO / "js" / "pnpm-lock.yaml").is_file()
    for name, update in updates.items():
        assert update["schedule"]["interval"] == "weekly", name
        assert update.get("groups"), name
        assert update["open-pull-requests-limit"] == 5, name  # CI is on and tests each


def test_an_update_leaves_what_the_packages_accept_alone() -> None:
    """A package's lowest versions are its users' business, and a raised one makes the examples' locks stale: an update
    moves the lock, and in npm's packages a requirement that doesn't allow the new version. In uv's only the lock:
    `increase-if-necessary` never reaches Dependabot's uv updater (dependabot-core #16112), which then raises every
    requirement."""
    config = yaml.safe_load((REPO / ".github" / "dependabot.yml").read_text(encoding="utf-8"))
    updates = {update["package-ecosystem"]: update for update in config["updates"]}
    strategies = {name: updates[name].get("versioning-strategy") for name in ("uv", "npm")}
    assert strategies == {"uv": "lockfile-only", "npm": "increase-if-necessary"}


def test_dependabot_leaves_the_decisions_to_us() -> None:
    """Node's types follow the Node version we run, TypeScript waits for the client's generator, whose peer range says
    which it runs on, and React moves by hand, since an update of it moves the React 18 of js/react's tests too."""
    config = yaml.safe_load((REPO / ".github" / "dependabot.yml").read_text(encoding="utf-8"))
    [npm] = [update for update in config["updates"] if update["package-ecosystem"] == "npm"]
    major, minor, patch = (f"version-update:semver-{level}" for level in ("major", "minor", "patch"))
    every = [major, minor, patch]
    assert {rule["dependency-name"]: rule["update-types"] for rule in npm.get("ignore", [])} == {
        "react": every,
        "react-dom": every,
        "@types/node": [major],
        "typescript": [major],
    }

    types = json.loads((REPO / "js" / "core" / "package.json").read_text("utf-8"))["devDependencies"]["@types/node"]
    node = re.search(r"^FROM (?:\S+ )?node:(\d+)", (REPO / "deploy" / "app" / "Dockerfile").read_text("utf-8"), re.M)
    assert node and re.fullmatch(rf"\^{node[1]}\.\d+\.\d+", types), (types, node)


def test_the_react_18_of_the_tests_is_18_in_the_lock_too() -> None:
    lock = yaml.safe_load((REPO / "js" / "pnpm-lock.yaml").read_text("utf-8"))
    react18 = lock["importers"]["react/react18"]["devDependencies"]
    assert set(react18) == {"react", "react-dom"}
    for name, entry in react18.items():
        assert entry["specifier"].startswith("18.") and entry["version"].startswith("18."), f"{name}: {entry}"
    assert react18["react-dom"]["version"].endswith(f"(react@{react18['react']['version']})"), react18


RUN = re.compile(r"^docker run (?:[^\n]*\\\n)*[^\n]*", re.MULTILINE)  # the command with its continued lines
PAGES = (
    REPO / "docs" / "self-hosting.md",
    REPO / "deploy" / "app" / "README.md",
    REPO / "deploy" / "engine" / "README.md",
)
HARDENED = ("--read-only", "--tmpfs /tmp", "--cap-drop ALL", "--security-opt no-new-privileges")


@pytest.mark.parametrize("page", PAGES, ids=lambda path: f"{path.parent.name}/{path.name}")
def test_every_server_the_docs_start_runs_hardened(page: Path) -> None:
    """As compose.yaml runs the app: a read-only root with a /tmp in memory, no capabilities, no privilege gain, and a
    port on 127.0.0.1 only, for a proxy in front."""
    servers = [
        " ".join(command.split()) for command in RUN.findall(page.read_text(encoding="utf-8")) if " -p " in command
    ]
    assert servers, page
    for command in servers:
        assert all(flag in command for flag in HARDENED), command
        assert re.search(r" -p 127\.0\.0\.1:\d+:8080 ", command), command

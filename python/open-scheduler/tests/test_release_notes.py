"""The GitHub release's text (M6 spec §4.2): `scripts/release_notes.py v<version>` prints the section of `CHANGELOG.md`
for that version, its links made absolute at the tag, and the release workflow publishes it."""

import re
import subprocess
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[3]
SCRIPT = REPO / "scripts" / "release_notes.py"
GITHUB = "https://github.com/open-scheduler-hq/open-scheduler"


def run(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run([sys.executable, str(SCRIPT), *args], capture_output=True, text=True, timeout=60, check=False)


def printed(tag: str, changelog: Path) -> str:
    """The notes for `tag`, checked for what every release's page needs."""
    done = run(tag, "--changelog", str(changelog))
    assert done.returncode == 0, done.stderr
    notes = done.stdout
    assert notes.strip() and notes == notes.strip() + "\n"
    assert not re.search(r"^## ", notes, re.MULTILINE), "one section only, without its title: the release has its own"
    assert "[Unreleased]:" not in notes and "keepachangelog.com" not in notes  # not the file's intro or links
    relative = re.findall(r"\]\((?!https?://|#|mailto:)([^)]+)\)", notes)
    assert relative == [], f"a release's page has no repository to resolve these against: {relative}"
    indented = re.findall(r"^ {2,}(?![-*+] |\d+[.)] ).*", re.sub(r"(?ms)^```.*?^```$", "", notes), re.MULTILINE)
    assert indented == [], f"each list item on one line, a list's inside it too: {indented}"
    return notes


def test_the_first_releases_notes_print_with_their_guides_at_the_tag() -> None:
    notes = printed("v0.1.0", REPO / "CHANGELOG.md")
    assert notes.startswith("The first release of Open Scheduler")
    assert "\n### Added\n" in notes
    for guide in ("docs/products/leave.md", "docs/products/equipment.md", "docs/products/planning.md"):
        assert f"]({GITHUB}/blob/v0.1.0/{guide})" in notes


def test_the_next_releases_notes_print_once_unreleased_is_renamed(tmp_path: Path) -> None:
    text = (REPO / "CHANGELOG.md").read_text("utf-8")
    section = text.partition("\n## [Unreleased]\n")[2].partition("\n## [")[0]
    if not section.strip():
        pytest.skip("the release commit renamed it, or nothing has changed since")
    renamed = text.replace("\n## [Unreleased]\n", "\n## [99.0.0] - 2099-01-15\n", 1)
    notes = printed("v99.0.0", write(tmp_path, renamed))
    assert "The first release of Open Scheduler" not in notes


def test_a_tag_without_its_section_fails_saying_to_rename_unreleased(tmp_path: Path) -> None:
    done = run("v0.3.0", "--changelog", str(write(tmp_path, CHANGELOG)))
    assert done.returncode == 1
    assert done.stdout == ""
    assert "## [0.3.0]" in done.stderr and "rename ## [Unreleased]" in done.stderr, done.stderr


def test_a_tag_without_its_section_and_no_unreleased_fails_saying_to_add_it(tmp_path: Path) -> None:
    done = run("v0.3.0", "--changelog", str(write(tmp_path, CHANGELOG.replace("## [Unreleased]\n\n- Next.\n\n", ""))))
    assert done.returncode == 1
    assert "## [0.3.0]" in done.stderr and "add it before tagging" in done.stderr, done.stderr


def write(tmp_path: Path, text: str) -> Path:
    path = tmp_path / "CHANGELOG.md"
    path.write_text(text, "utf-8")
    return path


CHANGELOG = """# Changelog

Intro of the file, with [a link](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

- Next.

## [0.2.0-rc.1] - 2027-03-01

A candidate. See [the guide](docs/guide.md#install), [the API](openapi.json) and <https://example.com>.

![The timeline](docs/images/timeline.png)

### Added

- **Two**: [self-hosting](docs/self-hosting.md), [a heading](#added), [a site](https://example.com/x).

## [0.1.0] - 2027-01-15

### Added

- One.

[Unreleased]: https://github.com/open-scheduler-hq/open-scheduler/compare/v0.2.0-rc.1...HEAD
[0.2.0-rc.1]: https://github.com/open-scheduler-hq/open-scheduler/compare/v0.1.0...v0.2.0-rc.1
[0.1.0]: https://github.com/open-scheduler-hq/open-scheduler/releases/tag/v0.1.0
"""


def test_an_item_may_hold_a_list_and_a_block_of_code_its_lines_indented(tmp_path: Path) -> None:
    """The check of every release's text took a list inside an item for wrapped lines, so the changelog had none."""
    changelog = """## [0.1.0]

- One, with parts of
  its own:
  - the first,
    wrapped;
  1. another.

```sh
docker compose up -d \\
  --build
```
"""
    notes = printed("v0.1.0", write(tmp_path, changelog))
    assert "- One, with parts of its own:\n  - the first, wrapped;\n  1. another.\n" in notes


@pytest.mark.parametrize("tag", ["v0.2.0-rc.1", "v0.2.0rc1"])
def test_one_section_its_links_at_the_tag_and_both_spellings_of_a_version(tmp_path: Path, tag: str) -> None:
    """Files link to their page at the tag, pictures to the file itself; anchors and addresses stay."""
    done = run(tag, "--changelog", str(write(tmp_path, CHANGELOG)))
    assert done.returncode == 0, done.stderr
    at = f"{GITHUB}/blob/{tag}"
    assert done.stdout == (
        f"A candidate. See [the guide]({at}/docs/guide.md#install), [the API]({at}/openapi.json) and"
        " <https://example.com>.\n"
        "\n"
        f"![The timeline]({GITHUB}/raw/{tag}/docs/images/timeline.png)\n"
        "\n"
        "### Added\n"
        "\n"
        f"- **Two**: [self-hosting]({at}/docs/self-hosting.md), [a heading](#added), [a site](https://example.com/x).\n"
    )


def test_wrapped_lines_are_joined_since_github_keeps_a_releases_line_breaks(tmp_path: Path) -> None:
    """The changelog is wrapped at 120 columns; GitHub shows each line break of a release's text, so a paragraph's and
    a list item's lines become one. Lists, tables, code and quotes keep theirs."""
    changelog = """## [0.1.0]

A paragraph
over two lines.

- An item
  over two lines,
  three.
  - A nested item
    wrapped.
- Another.

| a | b |
|---|---|
| 1 | 2 |

```sh
docker compose up -d
  --build
```

> A quote
> wrapped.

Line with a hard break\\
next.
"""
    done = run("v0.1.0", "--changelog", str(write(tmp_path, changelog)))
    assert done.returncode == 0, done.stderr
    assert done.stdout == (
        "A paragraph over two lines.\n"
        "\n"
        "- An item over two lines, three.\n"
        "  - A nested item wrapped.\n"
        "- Another.\n"
        "\n"
        "| a | b |\n"
        "|---|---|\n"
        "| 1 | 2 |\n"
        "\n"
        "```sh\n"
        "docker compose up -d\n"
        "  --build\n"
        "```\n"
        "\n"
        "> A quote\n"
        "> wrapped.\n"
        "\n"
        "Line with a hard break\\\n"
        "next.\n"
    )


def test_the_last_section_leaves_out_the_links_below_it(tmp_path: Path) -> None:
    done = run("v0.1.0", "--changelog", str(write(tmp_path, CHANGELOG)))
    assert done.returncode == 0, done.stderr
    assert done.stdout == "### Added\n\n- One.\n"


def test_an_empty_section_fails(tmp_path: Path) -> None:
    done = run("v0.1.0", "--changelog", str(write(tmp_path, "# Changelog\n\n## [0.1.0] - 2027-01-15\n\n## [0.0.9]\n")))
    assert done.returncode == 1 and "empty" in done.stderr, done.stderr


@pytest.mark.parametrize("tag", ["0.1.0", "version-0.1.0", "v", ""])
def test_a_tag_that_isnt_v_and_a_version_fails(tag: str, tmp_path: Path) -> None:
    done = run(tag, "--changelog", str(write(tmp_path, CHANGELOG)))
    assert done.returncode == 1
    assert "v<version>" in done.stderr, done.stderr


def test_the_release_publishes_the_changelogs_section_and_checks_it_before_pushing() -> None:
    """The release's body is the changelog's section, not GitHub's list of commits; the build job asks for it first, so
    a tag without its section fails before any image is pushed."""
    workflow = (REPO / ".github" / "workflows" / "release.yml").read_text("utf-8")
    build = workflow[workflow.index("\n  build:\n") : workflow.index("\n  images:\n")]
    release = workflow[workflow.index("\n  release:\n") :]
    assert "--generate-notes" not in workflow
    assert 'python3 scripts/release_notes.py "$TAG" > /dev/null' in build
    assert build.index("scripts/release_notes.py") < build.index("just dists")
    assert build.index("scripts/release_notes.py") < build.index("Build the engine's image")
    assert 'python3 scripts/release_notes.py "$TAG" > "$RUNNER_TEMP/notes.md"' in release
    assert '--notes-file "$RUNNER_TEMP/notes.md"' in release

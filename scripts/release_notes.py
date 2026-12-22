"""Prints a release's text, its section of CHANGELOG.md, for the GitHub release (M6 spec §4.2).

Before tagging, `## [Unreleased]` becomes `## [<version>] - <date>`; the release workflow then publishes what follows
that heading, up to the next one, as the release's text. A release's page has no repository around it, so relative
links are made absolute at the tag: a file's to its page, a picture's to the file. GitHub shows each line break of a
release's text, so the wrapped lines of a paragraph or a list item are joined. Either spelling of a version finds its
section (`v1.2.0-rc.1` finds `## [1.2.0rc1]` too).

    python3 scripts/release_notes.py v0.1.0                        # the section ## [0.1.0]
    python3 scripts/release_notes.py v0.1.0 --changelog other.md   # of another file

It needs only the standard library, so the workflow runs it without installing anything. It exits 1, saying why on
stderr, when the tag isn't v<version> or the section is missing or empty.
"""

import argparse
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
REPOSITORY = "https://github.com/open-scheduler-hq/open-scheduler"

HEADING = re.compile(r"^## \[(?P<version>[^\]]+)\](?:[ \t].*)?$")
FENCE = re.compile(r"^\s*(```|~~~)")
# A line that starts a block: a list item, a heading, a table row or a quote.
BLOCK = re.compile(r"^\s*(?:[-*+]\s|\d+[.)]\s|#{1,6}\s|\||>)")
# A line that nothing continues: a heading, a table row or a quote.
BLOCK_ALONE = re.compile(r"^\s*(?:#{1,6}\s|\||>)")
# A link reference definition, `[name]: target`, as the file's last lines carry them.
DEFINITION = re.compile(r"^ {0,3}\[[^\]]+\]:[ \t]*(?P<target>\S+)")
# An inline link or picture: `[text](target "title")`, the text holding at most one level of brackets.
INLINE = re.compile(
    r"(?P<bang>!?)\[(?P<text>(?:[^\[\]]|\[[^\[\]]*\])*)\]\((?P<target>[^)\s]+)(?P<title>\s+\"[^\"]*\")?\)"
)
HTML = re.compile(r'\b(?P<attribute>href|src)="(?P<target>[^"]+)"')
ABSOLUTE = re.compile(r"^(?:[a-zA-Z][a-zA-Z0-9+.-]*:|#|//)")

VERSION = re.compile(
    r"(?P<release>\d+(?:\.\d+)*)"
    r"(?:[-_.]?(?P<pre>alpha|a|beta|b|preview|pre|rc|c)[-_.]?(?P<pre_n>\d+)?)?"
    r"(?:[-_.]?(?P<post>post|rev|r)[-_.]?(?P<post_n>\d+)?)?"
    r"(?:[-_.]?(?P<dev>dev)[-_.]?(?P<dev_n>\d+)?)?",
    re.IGNORECASE,
)
PRE = {"a": "a", "alpha": "a", "b": "b", "beta": "b", "c": "rc", "rc": "rc", "pre": "rc", "preview": "rc"}


def canonical(text: str) -> str | None:
    """`text` as PEP 440 normalizes it, trailing zeros aside (`1.2.0-rc.1` and `1.2rc1` are `1.2rc1`), or None."""
    match = VERSION.fullmatch(text.strip())
    if match is None:
        return None
    release = [int(part) for part in match["release"].split(".")]
    while len(release) > 1 and release[-1] == 0:
        release.pop()
    found = ".".join(str(part) for part in release)
    if match["pre"]:
        found += f"{PRE[match['pre'].lower()]}{int(match['pre_n'] or 0)}"
    if match["post"]:
        found += f".post{int(match['post_n'] or 0)}"
    if match["dev"]:
        found += f".dev{int(match['dev_n'] or 0)}"
    return found


def absolute(target: str, at: str, picture: bool) -> str:
    """A repository path's address at the tag `at`: a picture's file, else its page. Addresses and anchors stay."""
    if ABSOLUTE.match(target):
        return target
    path = target.removeprefix("./").lstrip("/")
    return f"{REPOSITORY}/{'raw' if picture else 'blob'}/{at}/{path}"


def linked_at(line: str, at: str) -> str:
    """`line` with its relative links made absolute at the tag `at`."""
    definition = DEFINITION.match(line)
    if definition:
        start, end = definition.span("target")
        return line[:start] + absolute(definition["target"], at, False) + line[end:]

    def inline(match: re.Match[str]) -> str:
        target = absolute(match["target"], at, bool(match["bang"]))
        return f"{match['bang']}[{match['text']}]({target}{match['title'] or ''})"

    def html(match: re.Match[str]) -> str:
        return f'{match["attribute"]}="{absolute(match["target"], at, match["attribute"] == "src")}"'

    return HTML.sub(html, INLINE.sub(inline, line))


def with_absolute_links(lines: list[str], at: str) -> list[str]:
    """The lines with their relative links made absolute at the tag `at`, outside fenced code."""
    out: list[str] = []
    fenced: str | None = None
    for line in lines:
        fence = FENCE.match(line)
        if fence and (fenced is None or line.lstrip().startswith(fenced)):
            fenced = fence.group(1) if fenced is None else None
        elif fenced is None:
            line = linked_at(line, at)
        out.append(line)
    return out


def starts_block(line: str) -> bool:
    """Whether `line` starts a block of its own (a list item, a heading, a table row, a quote, a fence), so it never
    continues the line above."""
    return bool(BLOCK.match(line)) or bool(FENCE.match(line))


def unwrapped(lines: list[str]) -> list[str]:
    """The lines with each paragraph and list item on one line, outside fenced code: GitHub shows every line break of
    a release's text, and the changelog is wrapped at 120 columns. A line ending in a hard break (`\\` or two spaces)
    keeps it."""
    out: list[str] = []
    fenced: str | None = None
    for line in lines:
        fence = FENCE.match(line)
        if fence and (fenced is None or line.lstrip().startswith(fenced)):
            fenced = fence.group(1) if fenced is None else None
            out.append(line)
            continue
        joins = (
            fenced is None
            and bool(line.strip())
            and bool(out)
            and bool(out[-1].strip())
            and not starts_block(line)
            and not BLOCK_ALONE.match(out[-1])
            and not FENCE.match(out[-1])
            and not out[-1].endswith(("\\", "  "))
        )
        if joins:
            out[-1] = f"{out[-1].rstrip()} {line.strip()}"
        else:
            out.append(line)
    return out


def section(text: str, version: str) -> tuple[list[str] | None, list[str]]:
    """The lines under the heading of `version` up to the next heading of a version, or None; and every version's
    heading, as written."""
    wanted = canonical(version)
    found: list[str] | None = None
    headings: list[str] = []
    for line in text.splitlines():
        heading = HEADING.match(line)
        if heading:
            headings.append(heading["version"])
            if found is not None:
                break
            if canonical(heading["version"]) == wanted:
                found = []
            continue
        if found is not None:
            found.append(line)
    return found, headings


def notes(text: str, tag: str) -> str:
    """The release text for `tag`, v<version>; ValueError says why there's none."""
    version = tag[1:] if tag.startswith("v") else ""
    if canonical(version) is None:
        raise ValueError(f"the tag must be v<version>, such as v0.1.0, not {tag!r}")
    lines, headings = section(text, version)
    if lines is None:
        hint = "rename ## [Unreleased] to it before tagging" if "Unreleased" in headings else "add it before tagging"
        raise ValueError(f"CHANGELOG.md has no section ## [{version}]: {hint}")
    while lines and (not lines[-1].strip() or DEFINITION.match(lines[-1])):
        lines.pop()  # the file's link definitions, below its last section
    while lines and not lines[0].strip():
        lines.pop(0)
    if not lines:
        raise ValueError(f"CHANGELOG.md's section ## [{version}] is empty")
    return "\n".join(with_absolute_links(unwrapped(lines), tag)) + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=(__doc__ or "").split("\n\n")[0])
    parser.add_argument("tag", help="the release's tag, v<version>")
    parser.add_argument("--changelog", type=Path, default=ROOT / "CHANGELOG.md", help="default: the repository's")
    args = parser.parse_args(argv)
    try:
        sys.stdout.write(notes(args.changelog.read_text("utf-8"), args.tag))
    except ValueError as problem:
        print(problem, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

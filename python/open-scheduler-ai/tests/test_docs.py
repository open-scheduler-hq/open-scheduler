"""`docs/ai.md` against the code (part A plan, Task 7): its sections, every variable the plugin reads, and the limits'
codes."""

from pathlib import Path

from open_scheduler_ai.environment import _NAMES, PREFIX  # pyright: ignore[reportPrivateUsage]
from open_scheduler_ai.settings import DEFAULT_CEILING, DEFAULT_THROTTLE

PAGE = Path(__file__).resolve().parents[3] / "docs" / "ai.md"


def test_the_page_has_its_sections() -> None:
    text = PAGE.read_text(encoding="utf-8")
    for heading in ("## Turning it on", "## Providers", "## What is sent and kept", "## Limits and counts"):
        assert f"\n{heading}\n" in text, heading


def test_every_variable_the_plugin_reads_is_on_the_page() -> None:
    text = PAGE.read_text(encoding="utf-8")
    missing = [f"{PREFIX}{name}" for name in sorted(_NAMES) if f"`{PREFIX}{name}`" not in text]
    assert missing == []


def test_the_limits_are_the_codes() -> None:
    text = PAGE.read_text(encoding="utf-8")
    assert f"{DEFAULT_CEILING:,}" in text
    assert f"{DEFAULT_THROTTLE['booking']} booking requests" in text
    assert f"{DEFAULT_THROTTLE['setup']} setups" in text
    for code in ("`ai.throttled`", "`ai.ceiling`", "`ai.no_secret_key`", "`ai.provider_missing`"):
        assert code in text, code


def test_the_page_says_what_never_leaves_and_what_is_never_kept() -> None:
    text = PAGE.read_text(encoding="utf-8")
    for words in (
        "never the text",  # the log line
        "`OPEN_SCHEDULER_AI_PRIVATE_NETWORKS`",
        "`HTTPS_PROXY`",
        "private booking types",
        "`rotate-secrets`",
    ):
        assert words in text, words


def test_the_page_says_how_setup_works_and_what_it_needs() -> None:
    """M9 part B, Task 7: the flow, a local model's context window, minutes a turn, what's kept and for how long, the
    output tokens a model must allow, where a failed turn's provider message goes, and `just ai-smoke`."""
    from open_scheduler_ai.setup.prompt import MAX_OUTPUT_TOKENS

    text = " ".join(PAGE.read_text(encoding="utf-8").split())
    assert "\n## AI workspace setup\n" in PAGE.read_text(encoding="utf-8")
    for words in (
        "Describe it",
        "64,000 tokens",
        "minutes",
        f"{MAX_OUTPUT_TOKENS:,} output tokens",
        "provider's own message",
        "an hour after it ends",
        "a day",
        "`just ai-smoke setup`",
        "`ai.setup_failed`",
        "at most twice",
    ):
        assert words in text, words
    assert "follow in the next parts" not in text  # the status line moved on


def test_the_page_says_how_booking_from_a_sentence_works() -> None:
    """M9 part C, Task 7: the field, the route, what is sent (and what isn't), the person's own resource, amounts,
    the question, the check, the limits and `just ai-smoke booking`."""
    from open_scheduler_ai.booking.context import MAX_RESOURCES
    from open_scheduler_ai.booking.prompt import MAX_OUTPUT_TOKENS

    assert "\n## Booking from a sentence\n" in PAGE.read_text(encoding="utf-8")
    text = " ".join(PAGE.read_text(encoding="utf-8").split())
    for words in (
        "Describe a booking",
        "`POST /v1/plugins/ai/bookings/propose`",
        f"at most {MAX_RESOURCES}",
        "private types",
        "own resource",
        "no amount",
        "`ai.booking_unclear`",
        "2,000 characters",
        f"{MAX_OUTPUT_TOKENS:,} output tokens",
        "nothing is saved",
        "`just ai-smoke booking`",
    ):
        assert words in text, words


def test_the_page_says_how_to_connect_an_assistant() -> None:
    """M9 spec §5.5; part D plan, Task 8: the switch, the token kinds, the bearer header, a `curl` test, that OAuth
    clients can't connect yet, what the assistant sees and who receives it, the tools and the proposals."""
    from open_scheduler_ai.mcp.routes import PER_MINUTE
    from open_scheduler_ai.mcp.tools import TOOLS
    from open_scheduler_ai.proposals import KEPT

    raw = PAGE.read_text(encoding="utf-8")
    assert "\n## Connecting an assistant (MCP)\n" in raw
    section = raw[raw.index("## Connecting an assistant (MCP)") :]
    section = " ".join(section[: section.index("\n## ", 3)].split())
    for words in (
        "Let members connect their assistants (MCP server)",
        "read-only token",
        "Authorization: Bearer",
        "curl",
        "OAuth",
        "can't connect yet",
        "private",
        "**Private fields** stay out too",
        "assistant's provider",
        f"{PER_MINUTE} tool calls a minute",
        f"{KEPT.days} days",
        "`ai.mcp_off`",
        "`ai.mcp_bearer_only`",
        "`ai.mcp_read_only`",
        "/api/v1/plugins/ai/mcp",
    ):
        assert words in section, words
    for tool in TOOLS:
        assert f"`{tool.name}`" in section, tool.name

"""The request a setup turn sends (M9 spec §3.2; M9 part B plan, decisions 6–8): the instructions, the format guide
and the example as the system text; the description, and for a repair only the last turn, as messages."""

import json
from collections.abc import Mapping, Sequence
from typing import Any, Final

from open_scheduler.plugins.manager import Plugins

from ..providers import Completion, Message
from .guide import SETUP, format_guide

__all__ = ["MAX_ERRORS", "MAX_OUTPUT_TOKENS", "setup_request"]

MAX_OUTPUT_TOKENS: Final = 32_000
"""What a turn lets the model write: a template of the packs' size, with room (spec §3.2)."""

MAX_ERRORS: Final = 50
"""The most errors a repair sends back."""

History = Sequence[tuple[Mapping[str, Any] | None, Sequence[Mapping[str, Any]]]]

_NOT_JSON: Final = "Your last answer wasn't one JSON object."
_ASK_AGAIN: Final = "Answer with the whole corrected document as one JSON object `{template, summary}`."


def _system(plugins: Plugins) -> str:
    instructions = (SETUP / "instructions.md").read_text()
    example = (SETUP / "example.json").read_text().strip()
    return f"{instructions}\n{format_guide(plugins)}\n# Example\n\n```json\n{example}\n```\n"


def _description(description: str, locale: str, samples: bool) -> str:
    bookings = (
        "Add a few sample `bookings`." if samples else "Add no `bookings`: the person asked for no sample bookings."
    )
    return (
        f"Write the names and the summary in the language `{locale}`. {bookings}\n\n"
        f"The description:\n\n<description>\n{description}\n</description>"
    )


def _errors(errors: Sequence[Mapping[str, Any]]) -> str:
    shown = [
        {"code": e.get("code"), "path": e.get("path", []), "params": e.get("params", {})} for e in errors[:MAX_ERRORS]
    ]
    more = f" ({len(errors) - MAX_ERRORS} more not shown.)" if len(errors) > MAX_ERRORS else ""
    return f"Applying it found these errors:{more}\n\n{json.dumps(shown, ensure_ascii=False)}\n\n{_ASK_AGAIN}"


def setup_request(
    description: str, locale: str, samples: bool, history: History, *, plugins: Plugins, deadline: float
) -> Completion:
    """A turn's request: the description; after a turn that failed its checks, only the last answer and its errors
    (`history`: each earlier answer, None when it wasn't JSON, with the errors it got). The model is asked for one
    JSON object without a schema (an object's keys can't all be described as one), streamed."""
    first = _description(description, locale, samples)
    messages: list[Message] = [Message("user", first)]
    if history:
        answer, errors = history[-1]
        if answer is None:
            messages = [Message("user", f"{first}\n\n{_NOT_JSON} {_ASK_AGAIN}")]
        else:
            compact = json.dumps(answer, ensure_ascii=False, separators=(",", ":"))
            messages += [Message("assistant", compact), Message("user", _errors(errors))]
    return Completion(
        system=_system(plugins),
        messages=messages,
        schema=None,
        effort="high",
        max_output_tokens=MAX_OUTPUT_TOKENS,
        deadline=deadline,
        stream=True,
    )

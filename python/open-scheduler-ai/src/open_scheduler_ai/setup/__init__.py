"""The AI workspace setup (M9 spec §3): a description becomes a template, written by the model, checked by applying it
as a dry run, and repaired with the errors."""

from .guide import SETUP, format_guide
from .prompt import setup_request

__all__ = ["SETUP", "format_guide", "setup_request"]

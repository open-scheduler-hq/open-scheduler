"""The tokens a feature's calls used, as its answers show them (setup's turns, a booking's proposal)."""

from pydantic import BaseModel

__all__ = ["TokenUsage"]


class TokenUsage(BaseModel):
    input_tokens: int
    output_tokens: int

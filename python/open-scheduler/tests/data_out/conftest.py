"""The API tests' fixtures (`client`: Alice in tenant "acme"; `hooks`), for the data-out plugins' routes."""

from ..api.conftest import HeaderHooks, client, hooks

__all__ = ["HeaderHooks", "client", "hooks"]

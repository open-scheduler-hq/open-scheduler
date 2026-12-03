"""The contract a host implements: who is calling, for which tenant, and what they may do (spec §4.7)."""

from dataclasses import dataclass
from typing import Protocol, runtime_checkable

from pydantic import BaseModel, ConfigDict, Field
from starlette.requests import Request

__all__ = ["ACTIONS", "AllowAll", "AuthCheck", "Hooks", "User"]

ACTIONS = (
    "tenant.admin",
    "workspace.view",
    "workspace.admin",
    "booking.create",
    "booking.update",
    "booking.delete",
    "booking.approve",
    "booking.cancel",
)


class User(BaseModel):
    model_config = ConfigDict(frozen=True)

    id: str = Field(min_length=1, max_length=255)
    display_name: str = ""


@dataclass(frozen=True, slots=True)
class AuthCheck:
    """One permission question. Later milestones add fields; hosts should read only what they need.

    `target` is the API output model of the record (WorkspaceOut, BookingOut, …), a `BookingDraft` for a booking as
    it would be saved, or None for tenant-wide actions.
    """

    tenant_id: str
    user: User
    action: str
    target: object | None


@runtime_checkable
class Hooks(Protocol):
    def get_tenant_id(self, request: Request) -> str: ...

    def get_current_user(self, request: Request) -> User | None: ...

    def authorize(self, check: AuthCheck) -> bool: ...


class AllowAll:
    """Used when no hooks are given (scripts and tests): every check passes. The API needs real hooks."""

    def get_tenant_id(self, request: Request) -> str:
        raise RuntimeError("no hooks configured: pass hooks to create_app()")

    def get_current_user(self, request: Request) -> User | None:
        raise RuntimeError("no hooks configured: pass hooks to create_app()")

    def authorize(self, check: AuthCheck) -> bool:
        return True

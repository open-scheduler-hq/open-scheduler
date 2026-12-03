"""The contract a host implements: who is calling, for which tenant, and what they may do (spec §4.7, M3 spec §3)."""

import uuid
from dataclasses import dataclass
from typing import Protocol, runtime_checkable

from pydantic import BaseModel, ConfigDict, Field
from starlette.requests import Request

__all__ = ["ACTIONS", "AllowAll", "AuthCheck", "BookingFacts", "Hooks", "User"]

ACTIONS = (
    "tenant.admin",
    "workspace.view",
    "workspace.admin",
    "workspace.book",
    "booking.create",
    "booking.update",
    "booking.delete",
    "booking.approve",
    "booking.cancel",
    "booking.override",
    "role.write",
    "role.assign",
)


class User(BaseModel):
    """The calling user. `groups`: the groups the host puts them in, which role assignments can name (M3 spec §3.2)."""

    model_config = ConfigDict(frozen=True)

    id: str = Field(min_length=1, max_length=255)
    display_name: str = ""
    groups: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class BookingFacts:
    """What the user is to a booking, as stored or as it would be saved (M3 spec §2.3). `own`: it's for them, and none
    of its resources is another user. `involved`: they created it, it's for them, or one of its resources is them.
    `private`: whether its details are hidden from those who can't see them (M3 part B; False until then)."""

    own: bool
    involved: bool
    private: bool = False


@dataclass(frozen=True, slots=True)
class AuthCheck:
    """One permission question. Later milestones add fields; hosts should read only what they need.

    `target` is the API output model of the record (WorkspaceOut, BookingOut, …), a `BookingDraft` for a booking as
    it would be saved, or None for tenant-wide actions. `workspace_id`: the workspace the check is about (a
    workspace's id, a booking's or a draft's workspace), None for tenant-wide ones. `booking`: the booking's facts,
    on every `booking.*` action. `permissions`: the user's permissions in that workspace from their role assignments
    (tenant-wide ones only when `workspace_id` is None), computed for each operation (M3 spec §3).
    """

    tenant_id: str
    user: User
    action: str
    target: object | None
    workspace_id: uuid.UUID | None = None
    booking: BookingFacts | None = None
    permissions: frozenset[str] = frozenset()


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

"""The app API's bodies and answers (M7 spec §6)."""

import uuid
from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

from open_scheduler.schemas import TimeZoneName

__all__ = [
    "AcceptedOut",
    "CheckEmailOut",
    "CodeIn",
    "CreateOrganizationIn",
    "EmailIn",
    "InvitationOut",
    "LoginIn",
    "MeOut",
    "MePatchIn",
    "OrganizationOut",
    "PasswordChangeIn",
    "PeopleOut",
    "PersonOut",
    "ProviderOut",
    "ResetIn",
    "SessionItemOut",
    "SessionOut",
    "SessionsOut",
    "SetupIn",
    "SignUpIn",
    "SignedInOut",
    "StatusOut",
    "SwitchOrganizationIn",
    "UserOut",
    "VerifiedOut",
]

Email = Annotated[str, Field(min_length=1, max_length=320)]
# A password's rules (10 to 256 characters after NFKC) are the service's. Passwords and codes stay out of a body's
# `repr`, so an error report or a debug log printing a route's locals shows none of them (decision 6).
Password = Annotated[str, Field(min_length=1, max_length=1024, repr=False)]
Code = Annotated[str, Field(min_length=1, max_length=200, repr=False)]
DisplayName = Annotated[str, Field(max_length=200)]  # 1 to 100 after trimming, checked by the service
Locale = Annotated[str, Field(max_length=35, pattern=r"^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$")]  # BCP 47


class _In(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class _Out(BaseModel):
    model_config = ConfigDict(frozen=True)


# --- without a session ------------------------------------------------------------------------------------------------


class ProviderOut(_Out):
    slug: str
    name: str


class StatusOut(_Out):
    """`GET /v1/status`: what the sign-in screen needs, without a session."""

    setup_required: bool
    instance_name: str
    sign_up: bool
    providers: list[ProviderOut]  # OIDC providers (part E)
    smtp: bool  # whether emails go out (part E): without, the web app says to ask an admin for links
    locales: list[str]


class SetupIn(_In):
    """`POST /v1/setup`: the setup code, the instance admin's name, email and password, the first organization."""

    code: Code
    name: DisplayName
    email: Email
    password: Password
    organization: DisplayName


class LoginIn(_In):
    email: Email
    password: Password


class SignedInOut(_Out):
    """Signed in (the cookie is set, `csrf_token` goes with every write), or, with a second factor, asked for it
    (part D)."""

    status: Literal["signed_in", "second_factor"]
    csrf_token: str | None = None


class SignUpIn(_In):
    email: Email
    password: Password
    name: DisplayName
    invitation: Code | None = Field(default=None, repr=False)


class CheckEmailOut(_Out):
    status: Literal["check_email"] = "check_email"


class CodeIn(_In):
    code: Code


class VerifiedOut(_Out):
    status: Literal["verified"] = "verified"


class EmailIn(_In):
    email: Email


class ResetIn(_In):
    code: Code
    password: Password


class InvitationOut(_Out):
    organization_name: str
    email: str
    invited_by: str | None  # the inviting member's display name


# --- with a session ---------------------------------------------------------------------------------------------------


class UserOut(_Out):
    id: uuid.UUID
    email: str
    display_name: str
    locale: str | None
    time_zone: str | None
    email_verified: bool


class OrganizationOut(_Out):
    id: uuid.UUID
    name: str


class SessionOut(_Out):
    """`GET /v1/session`: the user, their organizations (oldest membership first), the current one, the CSRF token for
    every write, whether they are an instance admin, and whether their organization asks them for a second factor
    (part D)."""

    user: UserOut
    organizations: list[OrganizationOut]
    current_organization: uuid.UUID | None
    csrf_token: str
    instance_admin: bool
    second_factor_required: bool


class SwitchOrganizationIn(_In):
    organization_id: uuid.UUID


class AcceptedOut(_Out):
    organization_id: uuid.UUID


class MeOut(UserOut):
    created_at: datetime


class MePatchIn(_In):
    """What a user changes of their account; a field left out stays, `locale` and `time_zone` null clear. A new email
    needs re-authentication (part D)."""

    display_name: DisplayName | None = None
    locale: Locale | None = None
    time_zone: TimeZoneName | None = None


class PasswordChangeIn(_In):
    current: Password
    new: Password


class SessionItemOut(_Out):
    id: uuid.UUID
    how: str
    address: str
    user_agent: str
    created_at: datetime
    last_seen_at: datetime
    current: bool


class SessionsOut(_Out):
    items: list[SessionItemOut]


class CreateOrganizationIn(_In):
    name: DisplayName


class PersonOut(_Out):
    id: uuid.UUID
    display_name: str


class PeopleOut(_Out):
    items: list[PersonOut]
    next_cursor: str | None

"""The app API's bodies and answers (M7 spec §6)."""

import uuid
from datetime import datetime
from typing import Annotated, Literal

from pydantic import AfterValidator, AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints, model_validator

from open_scheduler.schemas import TimeZoneName

__all__ = [
    "AcceptedOut",
    "CheckEmailOut",
    "CodeIn",
    "ConfirmIn",
    "ConfirmedOut",
    "CreateOrganizationIn",
    "EmailIn",
    "EnrollmentOut",
    "InvitationOut",
    "LoginIn",
    "MeOut",
    "MePatchIn",
    "OrganizationOut",
    "PasswordChangeIn",
    "PeopleOut",
    "PersonOut",
    "ProviderOut",
    "QueryText",
    "RecoveryCodesOut",
    "ResetIn",
    "SecondFactorIn",
    "SessionItemOut",
    "SessionOut",
    "SessionsOut",
    "SetupIn",
    "SignUpIn",
    "SignedInOut",
    "StatusOut",
    "SwitchOrganizationIn",
    "TokenCreatedOut",
    "TokenIn",
    "TokenOut",
    "TokensOut",
    "TotpCodeIn",
    "UserOut",
    "VerifiedOut",
]


def no_nul(value: str) -> str:
    """No text a request carries holds a NUL: PostgreSQL refuses one in a string, which would be a 500 (part C's M2,
    part D plan, decision 24)."""
    if "\x00" in value:
        raise ValueError("a NUL character")
    return value


NoNul = AfterValidator(no_nul)
Email = Annotated[str, StringConstraints(min_length=1, max_length=320), NoNul]
# A password's rules (10 to 256 characters after NFKC) are the service's. Passwords and codes stay out of a body's
# `repr`, so an error report or a debug log printing a route's locals shows none of them (decision 6): `repr=False`
# goes on the field itself (`Secret` / `optional_secret`), since pydantic ignores it on one member of a union.
_PasswordText = Annotated[str, StringConstraints(min_length=1, max_length=1024), NoNul]
_CodeText = Annotated[str, StringConstraints(min_length=1, max_length=200), NoNul]
Password = Annotated[_PasswordText, Field(repr=False)]
Code = Annotated[_CodeText, Field(repr=False)]
OptionalCode = Annotated[_CodeText | None, Field(repr=False)]
DisplayName = Annotated[str, StringConstraints(max_length=200), NoNul]  # 1 to 100 after trimming, by the service
Locale = Annotated[str, StringConstraints(max_length=35, pattern=r"^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$")]  # BCP 47
Zone = Annotated[TimeZoneName, NoNul]
QueryText = Annotated[str, StringConstraints(max_length=100), NoNul]  # a query's text: `q`, `cursor`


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
    invitation: OptionalCode = None


class CheckEmailOut(_Out):
    status: Literal["check_email"] = "check_email"


class CodeIn(_In):
    code: Code


class VerifiedOut(_Out):
    status: Literal["verified"] = "verified"


class EmailIn(_In):
    email: Email


class ResetIn(_In):
    """A reset code and the new password; for an account with a second factor, its code or a recovery code in the
    same request (part D plan, decision 7)."""

    code: Code
    password: Password
    totp_code: OptionalCode = None
    recovery_code: OptionalCode = None


class SecondFactorIn(_In):
    """`POST /v1/auth/login/second-factor`: the code the authenticator app shows, or a recovery code; exactly one."""

    code: OptionalCode = None
    recovery_code: OptionalCode = None

    @model_validator(mode="after")
    def _exactly_one(self) -> "SecondFactorIn":
        if (self.code is None) == (self.recovery_code is None):
            raise ValueError("give `code` or `recovery_code`, one of them")
        return self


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
    every write, whether they are an instance admin, whether they have a second factor, and whether their
    organization asks them to set one up first (part D)."""

    user: UserOut
    organizations: list[OrganizationOut]
    current_organization: uuid.UUID | None
    csrf_token: str
    instance_admin: bool
    totp: bool
    second_factor_required: bool


class SwitchOrganizationIn(_In):
    organization_id: uuid.UUID


class AcceptedOut(_Out):
    organization_id: uuid.UUID


class MeOut(UserOut):
    created_at: datetime
    totp: bool  # a second factor is on
    has_password: bool  # without one, the account signs in through a provider (part E)


class MePatchIn(_In):
    """What a user changes of their account; a field left out stays, `locale` and `time_zone` null clear. A new email
    needs re-authentication, and changes only with the code sent to it (part D plan, decision 9)."""

    display_name: DisplayName | None = None
    locale: Locale | None = None
    time_zone: Zone | None = None
    email: Email | None = None


class PasswordChangeIn(_In):
    current: Password
    new: Password


class ConfirmIn(_In):
    """`POST /v1/auth/confirm`: the password again, and with a second factor its code or a recovery code."""

    password: Password
    code: OptionalCode = None
    recovery_code: OptionalCode = None


class ConfirmedOut(_Out):
    until: datetime  # the routes that need a recent proof take this session's until then


class EnrollmentOut(_Out):
    """A pending second factor, shown once: its secret, its `otpauth://` URI and that as a QR code (an `<svg>`)."""

    secret: str = Field(repr=False)
    uri: str = Field(repr=False)
    qr_svg: str = Field(repr=False)


class TotpCodeIn(_In):
    code: Code


class RecoveryCodesOut(_Out):
    """Ten recovery codes, shown once; each works once."""

    recovery_codes: list[str] = Field(repr=False)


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


# --- API tokens (part D plan, decision 11) ---------------------------------------------------------------------------


class TokenIn(_In):
    """`POST /v1/me/tokens`: a name, the organization (the session's when left out), read-only or not, and when it
    ends (none, or the organization's `token_max_days`, when left out)."""

    name: DisplayName
    organization_id: uuid.UUID | None = None
    read_only: bool = False
    ends_at: AwareDatetime | None = None


class TokenOut(_Out):
    id: uuid.UUID
    name: str
    hint: str  # the 8 characters after `osat_`
    organization_id: uuid.UUID
    organization_name: str
    read_only: bool
    created_at: datetime
    last_used_at: datetime | None
    ends_at: datetime | None


class TokenCreatedOut(TokenOut):
    """A token just made: the token itself, shown this once."""

    token: str = Field(repr=False)


class TokensOut(_Out):
    items: list[TokenOut]

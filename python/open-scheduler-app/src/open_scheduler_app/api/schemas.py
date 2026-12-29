"""The app API's bodies and answers (M7 spec §6)."""

import uuid
from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import (
    AfterValidator,
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    SecretStr,
    StrictBool,
    StrictInt,
    StringConstraints,
    model_validator,
)

from open_scheduler.schemas import ProductPageOut, TimeZoneName

from ..mail.config import Security

__all__ = [
    "AcceptedOut",
    "CheckEmailOut",
    "CodeIn",
    "ConfirmIn",
    "ConfirmedOut",
    "CreateOrganizationIn",
    "CursorText",
    "EmailIn",
    "EnrollmentOut",
    "GroupIn",
    "GroupMembersIn",
    "GroupOut",
    "GroupPatchIn",
    "GroupsOut",
    "InstanceOrganizationCreatedOut",
    "InstanceOrganizationIn",
    "InstanceOrganizationOut",
    "InstanceOrganizationPatchIn",
    "InstanceOrganizationsOut",
    "InstanceOut",
    "InstancePatchIn",
    "InstanceUserOut",
    "InstanceUserPatchIn",
    "InstanceUsersOut",
    "InvitationAdminOut",
    "InvitationIn",
    "InvitationOut",
    "InvitationsOut",
    "KindPreferencesOut",
    "LinkOut",
    "LoginIn",
    "MeOut",
    "MePatchIn",
    "MemberOut",
    "MemberPatchIn",
    "MembersOut",
    "NoticeName",
    "OidcProviderOut",
    "OidcProvidersOut",
    "OrganizationAdminOut",
    "OrganizationDeleteIn",
    "OrganizationOut",
    "OrganizationPatchIn",
    "OwnerIn",
    "OwnerOut",
    "PasswordChangeIn",
    "PeopleOut",
    "PersonOut",
    "PreferenceIn",
    "PreferencesIn",
    "PreferencesOut",
    "ProductAddIn",
    "ProductPatchIn",
    "ProductStateOut",
    "ProviderOut",
    "QueryText",
    "RecoveryCodesOut",
    "ResetIn",
    "RoleGrantIn",
    "RoleGrantOut",
    "SecondFactorIn",
    "SessionItemOut",
    "SessionOut",
    "SessionsOut",
    "SetupIn",
    "SignUpIn",
    "SignedInOut",
    "SmtpIn",
    "SmtpOut",
    "SmtpTestOut",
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
    """No text a request carries holds a NUL: PostgreSQL refuses one in a string, which would be a 500 (part C's M2)."""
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
QueryText = Annotated[str, StringConstraints(max_length=100), NoNul]  # a query's text: `q`
CursorText = Annotated[str, StringConstraints(max_length=1000), NoNul]  # `cursor`: some hold a name of 100 letters
Description = Annotated[str, StringConstraints(max_length=500), NoNul]
Require2fa = Literal["off", "admins", "everyone"]
Language = Literal["en", "de"]  # the languages of the app's emails
CountryCode = Annotated[str, Field(min_length=2, max_length=2), NoNul]  # as the holiday library lists them: `DE`
RegionCode = Annotated[str, Field(min_length=1, max_length=10), NoNul]  # one of the country's: `BY`
ZoneText = Annotated[str, Field(min_length=1, max_length=64), NoNul]  # an IANA time zone: `Europe/Berlin`


class _In(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class _Out(BaseModel):
    model_config = ConfigDict(frozen=True)


# --- without a session ------------------------------------------------------------------------------------------------


class ProviderOut(_Out):
    slug: str
    name: str


class OidcProviderOut(_Out):
    """An identity provider as the instance admin sees it: never its client secret, only whether it has one."""

    id: str  # a saved one's UUID, or `env:<slug>` for the environment's
    slug: str
    name: str
    issuer: str
    client_id: str
    has_client_secret: bool
    scopes: list[str]
    email_verified_claim: str
    allow_sign_up: bool
    link_by_email: bool
    checks_second_factor: bool
    enabled: bool
    organization_id: uuid.UUID | None
    default_groups: list[uuid.UUID]
    groups_claim: str | None
    sync_groups: bool
    email_domains: list[str]  # the only domains whose addresses it's trusted for (IDNA 2008, lowercase); none: any
    source: Literal["environment", "saved"]
    shadowed: bool  # a saved one whose slug the environment's has: listed, never used
    redirect_uri: str  # to give the provider: <PUBLIC_URL>/api/app/v1/auth/oidc/<slug>/callback


class OidcProvidersOut(_Out):
    items: list[OidcProviderOut]


class StatusOut(_Out):
    """`GET /v1/status`: what the sign-in screen needs, without a session."""

    setup_required: bool
    instance_name: str
    sign_up: bool
    providers: list[ProviderOut]  # OIDC providers (part E)
    smtp: bool  # whether emails go out (part E): without, the web app says to ask an admin for links
    locales: list[str]


class SetupIn(_In):
    """`POST /v1/setup`: the setup code, the instance admin's name, email and password, the first organization and,
    optionally, its basics (M10 spec §8.1): country and region (public holidays), time zone, its emails' language."""

    code: Code
    name: DisplayName
    email: Email
    password: Password
    organization: DisplayName
    country: CountryCode | None = None
    region: RegionCode | None = None
    time_zone: ZoneText | None = None
    language: Language | None = None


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


class MemberLookupIn(_In):
    """A colleague's exact email, in the body so it reaches no access log."""

    email: Email


class MemberLookupOut(_Out):
    """The enabled member of the organization with that email."""

    id: uuid.UUID
    name: str


class ResetIn(_In):
    """A reset code and the new password; for an account with a second factor, its code or a recovery code in the
    same request."""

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
    every write, whether they are an instance admin, whether they have a second factor, whether their organization
    asks them to set one up first (part D), and whether they may create an organization (part F)."""

    user: UserOut
    organizations: list[OrganizationOut]
    current_organization: uuid.UUID | None
    csrf_token: str
    instance_admin: bool
    totp: bool
    second_factor_required: bool
    may_create_organization: bool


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
    needs re-authentication, and changes only with the code sent to it."""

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


NextPath = Annotated[str, StringConstraints(max_length=2000), NoNul]  # checked by `paths.safe_next`


class LinkIn(_In):
    """`POST /v1/auth/oidc/link`: the account's password, when it has one, and its second factor's code or a
    recovery code, when it has one."""

    password: Annotated[_PasswordText | None, Field(repr=False)] = None
    code: OptionalCode = None
    recovery_code: OptionalCode = None


class LinkStartIn(_In):
    """`POST /v1/me/identities/{slug}`: where to come back to (a path of the app; `/settings/sign-in` by default)."""

    next: NextPath | None = None


class ConfirmAtProviderIn(_In):
    """`POST /v1/auth/confirm/oidc/{slug}`: with a second factor, its code or a recovery code first (unless the
    provider checks one itself); where to come back to (a path of the app; `/` by default)."""

    code: OptionalCode = None
    recovery_code: OptionalCode = None
    next: NextPath | None = None


class RedirectOut(_Out):
    """Where to send the browser: the provider's sign-in page (the login's cookie is set)."""

    redirect: str


class IdentityOut(_Out):
    id: uuid.UUID
    provider: str  # its slug
    name: str  # the provider's name, or its slug when it's gone
    email: str | None  # the provider's, as last seen
    created_at: datetime
    last_used_at: datetime


class IdentitiesOut(_Out):
    items: list[IdentityOut]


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


class OrganizationDeleteIn(_In):
    """The organization's name, typed to confirm the delete (M10 spec §3.14)."""

    name: DisplayName


class PersonOut(_Out):
    id: uuid.UUID
    display_name: str


class PeopleOut(_Out):
    items: list[PersonOut]
    next_cursor: str | None


# --- API tokens -------------------------------------------------------------------------------------------------------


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


# --- the organization's admin -----------------------------------------------------------------------------------------


class OrganizationAdminOut(_Out):
    """`GET /v1/organization`: the organization's name and settings."""

    id: uuid.UUID
    name: str
    require_2fa: Require2fa
    default_groups: list[uuid.UUID]  # the groups people who join by an email domain get (part D's auto-join)
    invitation_days: int  # how long an invitation lasts
    token_max_days: int | None  # the longest an API token may last; None: no limit
    language: Language | None  # its emails' language for people who chose none; None: English
    country: str | None  # the basics (M10 spec §8.1): the public holidays' country and region, the time zone
    region: str | None
    time_zone: str | None


class OrganizationPatchIn(_In):
    """Any of the organization's settings; a field left out stays, `token_max_days` null clears the limit and
    `language` null leaves emails in English for people who chose no language. The basics: `country`, `region` (one
    of the country's; a new country without one drops a region it doesn't have) and `time_zone`, each null to clear;
    no country, no region."""

    name: DisplayName | None = None
    require_2fa: Require2fa | None = None
    default_groups: list[uuid.UUID] | None = Field(default=None, max_length=100)
    invitation_days: Annotated[StrictInt, Field(ge=1, le=30)] | None = None
    token_max_days: Annotated[StrictInt, Field(ge=1, le=3650)] | None = None
    language: Language | None = None
    country: CountryCode | None = None
    region: RegionCode | None = None
    time_zone: ZoneText | None = None


class MemberOut(_Out):
    id: uuid.UUID
    email: str
    display_name: str
    groups: list[uuid.UUID]
    totp: bool
    disabled: bool
    last_sign_in_at: datetime | None
    last_sign_in_how: str | None
    joined_at: datetime


class MembersOut(_Out):
    items: list[MemberOut]
    next_cursor: str | None


class MemberPatchIn(_In):
    """The member's groups, all of them: those left out are left."""

    groups: list[uuid.UUID] = Field(max_length=200)


class GroupOut(_Out):
    id: uuid.UUID
    name: str
    description: str
    source: str  # `manual`, or the identity provider that syncs it (`oidc:<slug>`)
    synced: bool  # whether a provider that exists sets its members: its name and members can't be changed here
    member_ids: list[uuid.UUID]


class GroupsOut(_Out):
    items: list[GroupOut]


class GroupIn(_In):
    name: DisplayName
    description: Description = ""


class GroupPatchIn(_In):
    name: DisplayName | None = None
    description: Description | None = None


class GroupMembersIn(_In):
    """A group's members, all of them: active members of the organization, each once."""

    user_ids: list[uuid.UUID] = Field(max_length=10000)


class RoleGrantIn(_In):
    """A role an invitation gives: tenant-wide, or in one workspace."""

    role_id: uuid.UUID
    workspace_id: uuid.UUID | None = None


class RoleGrantOut(_Out):
    role_id: uuid.UUID
    workspace_id: uuid.UUID | None


class InvitationIn(_In):
    """An invitation to the organization: the groups (manual ones of the organization) the person joins, and the
    roles they're assigned, each once; the admin must be able to give every one."""

    email: Email
    groups: list[uuid.UUID] = Field(default_factory=list[uuid.UUID], max_length=100)
    roles: list[RoleGrantIn] = Field(default_factory=list[RoleGrantIn], max_length=50)


class InvitationAdminOut(_Out):
    """An invitation, as the organization's admins see it: never its code."""

    id: uuid.UUID
    email: str
    groups: list[uuid.UUID]
    roles: list[RoleGrantOut]
    invited_by: uuid.UUID | None  # the member who sent or last renewed it; null once their account is gone
    created_at: datetime
    ends_at: datetime
    ended: bool
    from_people: bool  # sent from People: it gives the products' default roles, not its own (M10 spec §4.2)


class InvitationsOut(_Out):
    items: list[InvitationAdminOut]


class PeopleInvitationsIn(_In):
    """Invite the persons, by their Email, from People (M10 spec §4.2): each once, at most 100."""

    person_ids: list[uuid.UUID] = Field(min_length=1, max_length=100)

    @model_validator(mode="after")
    def _each_once(self) -> "PeopleInvitationsIn":
        if len(set(self.person_ids)) != len(self.person_ids):
            raise ValueError("name each person once")
        return self


class InvitedPerson(_Out):
    person_id: uuid.UUID
    invitation_id: uuid.UUID


SkipReason = Literal["no_email", "email_invalid", "linked", "invited", "not_found", "limit"]


class SkippedPerson(_Out):
    """A person who wasn't invited, and why: `no_email`, `email_invalid` (their Email isn't an address), `linked`
    (they have an account here), `invited` (their address is a member's, or has an invitation here already),
    `not_found` (no such person in People, or a former one), `limit` (the organization's invitations an hour)."""

    person_id: uuid.UUID
    reason: SkipReason


class PeopleInvitationsOut(_Out):
    invited: list[InvitedPerson]
    skipped: list[SkippedPerson]


class PeopleInvitationOut(_Out):
    """A pending invitation sent from People, as who may invite people sees it: the person it went to, not the address,
    which is a private field (M10 spec §4.1). `gone`: the person isn't in People any more (removed, or former staff)."""

    id: uuid.UUID
    person_id: uuid.UUID
    created_at: datetime
    expires_at: datetime
    gone: bool


class PeopleInvitationPage(_Out):
    items: list[PeopleInvitationOut]


class LinkOut(_Out):
    """An invitation's new link, for an admin to pass on: the code is in its fragment."""

    link: str = Field(repr=False)


# --- the instance admin's ---------------------------------------------------------------------------------------------

SignUpMode = Literal["closed", "open"]
CreationMode = Literal["instance_admins", "everyone"]
Domain = Annotated[str, StringConstraints(max_length=253), NoNul]


class InstanceOut(_Out):
    instance_name: str
    sign_up: SignUpMode
    organization_creation: CreationMode  # who may create organizations: instance admins, or every signed-in user


class InstancePatchIn(_In):
    instance_name: DisplayName | None = None
    sign_up: SignUpMode | None = None
    organization_creation: CreationMode | None = None


class SmtpIn(_In):
    """An instance admin's SMTP settings. `port` left out follows `security` (587, 465, 25);
    `password` is write-only: left out, the saved one stays (with a username); null, there's none."""

    model_config = ConfigDict(extra="forbid", frozen=True, hide_input_in_errors=True)

    host: Annotated[str, StringConstraints(max_length=253), NoNul]
    port: StrictInt | None = None
    security: Security = "starttls"
    username: Annotated[str, StringConstraints(max_length=255), NoNul] | None = None
    password: _PasswordText | None = Field(default=None, repr=False)
    sender: Annotated[str, StringConstraints(max_length=400), NoNul] = Field(alias="from")


class SmtpOut(_Out):
    """The SMTP settings in use: the environment's, the saved ones, or none; never the password."""

    source: Literal["environment", "saved", "none"]
    host: str | None
    port: int | None
    security: Security | None
    username: str | None
    password_set: bool
    sender: str | None = Field(serialization_alias="from")


class SmtpTestOut(_Out):
    to: str  # the calling admin's address, which the test email went to


# --- the instance's AI (M9 spec §2.4, §2.9) ---------------------------------------------------------------------------

# Any installed provider (M9 spec §2.1: the AI plugin's built-in three, or one another package adds); the plugin's
# settings check it against those installed.
AiProvider = Annotated[str, Field(min_length=1, max_length=32, pattern=r"^[a-z0-9_]+$")]
AiFeature = Literal["setup", "booking", "mcp"]
AiShare = Literal["all", "none"]
AiUrl = Annotated[str, StringConstraints(max_length=500), NoNul]
AiLimit = Annotated[StrictInt, Field(ge=1, le=1_000_000_000_000)]


class InstanceAiOut(_Out):
    """The instance's AI settings as they apply: the environment's values win, field by field, and are named in
    `from_environment`. The key is never shown: `key_set`, and its last four characters when it has 20 or more."""

    provider: AiProvider | None
    model: str | None
    base_url: str | None
    key_set: bool
    key_hint: str | None
    allowed_base_urls: list[str]  # the compatible base URLs organizations may choose
    features: list[AiFeature]
    share: AiShare  # whether organizations may use the instance's key, as it applies now
    share_choice: AiShare | None  # the saved choice; null follows who may create organizations
    ceiling: int  # tokens a day, per organization
    throttle_booking: int  # booking requests per person in 10 minutes
    throttle_setup: int  # setups (and tests) per person in 10 minutes
    fallback: bool
    private_networks: bool  # the operator's `OPEN_SCHEDULER_AI_PRIVATE_NETWORKS`, read-only
    from_environment: list[str]
    providers: list[AiProvider]  # the providers this server has


class InstanceAiIn(_In):
    """The instance's AI settings. `key` is write-only: left out, the saved one stays while the provider stays;
    `remove_key` removes it. `share` left out keeps the saved choice; null gives it up for the default, which follows
    who may create organizations. What the environment sets still wins when read."""

    model_config = ConfigDict(extra="forbid", frozen=True, hide_input_in_errors=True)

    provider: AiProvider | None = None
    model: Annotated[str, StringConstraints(min_length=1, max_length=200), NoNul] | None = None
    base_url: AiUrl | None = None
    key: Annotated[SecretStr, Field(min_length=1, max_length=500)] | None = None
    remove_key: StrictBool = False
    allowed_base_urls: Annotated[list[AiUrl], Field(max_length=50)] = []
    features: list[AiFeature] = ["setup", "booking", "mcp"]
    share: AiShare | None = None
    ceiling: AiLimit | None = None
    throttle_booking: Annotated[StrictInt, Field(ge=1, le=10_000)] | None = None
    throttle_setup: Annotated[StrictInt, Field(ge=1, le=10_000)] | None = None
    fallback: StrictBool = False


class AiTestOut(_Out):
    ok: bool
    model: str  # the model that answered
    latency_ms: int


class InstanceAiUseOut(_Out):
    """One organization's use of one feature in one month; `organization_id` null for the instance's own tests."""

    organization_id: uuid.UUID | None
    organization_name: str | None  # null too for an organization since deleted
    month: str  # YYYY-MM
    feature: str
    requests: int
    input_tokens: int
    output_tokens: int
    errors: int


class InstanceAiUsageOut(_Out):
    items: list[InstanceAiUseOut]


class AiModelsOut(_Out):
    models: list[str]


NoticeName = Annotated[str, StringConstraints(min_length=1, max_length=64), NoNul]


class PreferenceIn(_In):
    kind: NoticeName  # a kind of notice, such as booking.requested
    channel: NoticeName  # inbox, email.email, or another plugin's channel
    enabled: StrictBool


class PreferencesIn(_In):
    settings: Annotated[list[PreferenceIn], Field(max_length=1000)]


class KindPreferencesOut(_Out):
    kind: str
    email_default: bool  # whether it's emailed unless the member says otherwise
    channels: dict[str, bool]  # by channel, whether the member gets it through it


class PreferencesOut(_Out):
    channels: list[str]  # every channel, in order: inbox, then the plugins' (email.email only while SMTP is set)
    kinds: list[KindPreferencesOut]


class OwnerIn(_In):
    """An organization's owner: an account, or an address an owner invitation goes to; exactly one."""

    user_id: uuid.UUID | None = None
    email: Email | None = None

    @model_validator(mode="after")
    def _exactly_one(self) -> "OwnerIn":
        if (self.user_id is None) == (self.email is None):
            raise ValueError("give `user_id` or `email`, one of them")
        return self


class OwnerOut(_Out):
    """When an owner invitation was made: its link, for the instance admin to pass on (it's emailed too)."""

    link: str | None = Field(default=None, repr=False)


class InstanceOrganizationIn(_In):
    name: DisplayName
    owner: OwnerIn


class InstanceOrganizationOut(_Out):
    id: uuid.UUID
    name: str
    members: int
    auto_join_domains: list[str]
    created_at: datetime


class InstanceOrganizationCreatedOut(InstanceOrganizationOut):
    link: str | None = Field(default=None, repr=False)  # when its owner was invited: as `OwnerOut`


class InstanceOrganizationsOut(_Out):
    items: list[InstanceOrganizationOut]
    next_cursor: str | None


class InstanceOrganizationPatchIn(_In):
    name: DisplayName | None = None
    # Verified addresses at these domains join when they sign up: exactly these, no subdomains (decision 22).
    auto_join_domains: list[Domain] | None = Field(default=None, max_length=50)


class InstanceUserOut(_Out):
    id: uuid.UUID
    email: str
    display_name: str
    email_verified: bool
    instance_admin: bool
    disabled: bool
    totp: bool
    organizations: list[OrganizationOut]
    created_at: datetime
    last_sign_in_at: datetime | None


class InstanceUsersOut(_Out):
    items: list[InstanceUserOut]
    next_cursor: str | None


class InstanceUserPatchIn(_In):
    disabled: StrictBool | None = None
    instance_admin: StrictBool | None = None
    email_verified: StrictBool | None = None


# --- products (M10 spec §2.3) -----------------------------------------------------------------------------------------


class ProductStateOut(_Out):
    """A product the installation offers, and the organization's: `name` and `description` are message keys of
    `plugin`'s messages (the library's `/plugins/messages` gives them); `added`, whether the organization added it;
    `enabled`, whether its pages show (null until added); `workspace_id`, its workspace while it has one."""

    id: str
    plugin: str
    name: str
    description: str
    pages: list[ProductPageOut]
    home: str | None
    added: bool
    enabled: bool | None
    workspace_id: uuid.UUID | None


class ProductAddIn(_In):
    """The wizard's `answers`, by question key. The product's template also takes the organization's basics
    (`country`, `region`, `time_zone`), which answers of the same key replace."""

    answers: dict[str, Any] = Field(default_factory=dict[str, Any])


class SampleOrganizationIn(_In):
    """`POST /sample-organization`: the language its name is in ("Sample company", "Beispielfirma")."""

    language: Language


class SampleOrganizationOut(_Out):
    """`GET /sample-organization`: `id` only for its members; `admins`, by name, only for someone who may create
    organizations and isn't its member, to ask them to join; `may_create`; `offered`: whether any product is;
    `incomplete`, for its members: it has no owner or lacks an offered product, and `POST` again finishes it."""

    id: uuid.UUID | None
    member: bool
    admins: list[str]
    may_create: bool
    offered: bool
    incomplete: bool


class ProductPatchIn(_In):
    enabled: bool

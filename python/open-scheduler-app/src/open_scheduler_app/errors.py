"""The app's problems: each a status and a code from `CODES`, answered in the library's problem shape (M7 spec §6)."""

from collections.abc import Mapping, Sequence
from typing import Any, Final

__all__ = ["CODES", "AppError", "StartError"]

# Every code the app answers with, and its English detail (the web app translates by code).
CODES: Final[Mapping[str, str]] = {
    "ai.off": "The AI plugin isn't installed or is switched off on this server.",
    "app.not_ready": "The app isn't ready: its database needs `open-scheduler app migrate`.",
    "auth.invalid": "The email or password is wrong.",
    "auth.required": "Sign in first.",
    "code.invalid": "This link or code isn't valid any more: ask for a new one.",
    "csrf.failed": "The request lacks this session's CSRF token: reload the page and try again.",
    "cursor.invalid": "The cursor isn't one this list gave.",
    "domain.invalid": "This isn't a domain name, like example.com.",
    "country.unknown": "There's no such country, or this server knows no public holidays for it.",
    "email.invalid": "This isn't an email address.",
    "email.taken": "An account with this email exists.",
    "email.unverified": "Verify your email address first.",
    "email.verified": "This email is verified already.",
    "group.name_taken": "The organization has a group of this name already.",
    "group.not_found": "There's no such group in this organization.",
    "group.synced": "This group comes from an identity provider: its members are set there.",
    "identity.exists": "Your account signs in through this provider already: remove that first.",
    "identity.last_way": "That's your last way to sign in: set a password or add another provider first.",
    "identity.not_found": "There's no such sign-in on your account.",
    "identity.not_linked": "Your account doesn't sign in through this provider.",
    "identity.taken": "This sign-in at the provider belongs to another account here.",
    "instance.admin_required": "Only an instance admin can do this.",
    "instance.last_admin": "That would leave the installation without an instance admin.",
    "invitation.email_mismatch": "This invitation is for another email address: sign in with that one.",
    "invitation.invalid": "This invitation isn't valid any more: ask for a new one.",
    "invitation.limit": "This organization sent too many invitations: wait a little, then try again.",
    "invitation.not_allowed": "Whoever sent this invitation can't give what it gives any more.",
    "invitation.not_found": "There's no such invitation.",
    "invitation.pending": "This address has an invitation already: renew it instead.",
    "invitation.used": "This invitation was accepted already.",
    "member.exists": "This person is a member of the organization already.",
    "member.last_admin": "That would leave the organization without an admin.",
    "member.not_found": "There's no such member of this organization.",
    "name.invalid": "A name has 1 to 100 characters, without control characters.",
    "notice.unknown_channel": "There's no such way of getting notices here.",
    "notice.unknown_kind": "There's no such kind of notice.",
    "organization.creation_refused": "Only an instance admin can create organizations here.",
    "organization.delete_refused": "Only an instance admin or the organization's owner can delete it.",
    "organization.none": "You aren't a member of any organization yet: ask for an invitation.",
    "people.unavailable": "People isn't available on this server: its products plugin is switched off.",
    "oidc.email_unverified": "The identity provider didn't confirm your email address, so it can't sign you in here.",
    "oidc.expired": "The sign-in took too long, or was started again: start it once more.",
    "oidc.failed": "The sign-in with the identity provider failed: try again, or ask an admin.",
    "oidc.discovery_failed": "The provider's discovery document can't be used: the reason says why.",
    "oidc.from_environment": "This provider comes from OPEN_SCHEDULER_OIDC_PROVIDERS: change it there.",
    "oidc.link_from_settings": "Sign in with your password first, then add this sign-in in your account's settings.",
    "oidc.not_allowed": "There's no account for you here: ask an admin for an invitation.",
    "oidc.not_found": "There's no such identity provider.",
    "oidc.provider_error": "The identity provider refused the sign-in.",
    "oidc.slug_taken": "Another identity provider has this slug.",
    "oidc.unavailable": "The identity provider can't be reached now: try again later, or sign in another way.",
    "organization.name_mismatch": "Type the organization's name exactly to delete it.",
    "organization.not_found": "There's no such organization.",
    "organization.not_member": "You aren't a member of this organization.",
    "organization.only": "This is the installation's only organization: it can't be deleted.",
    "organization.required": "Name the organization in the X-Open-Scheduler-Organization header.",
    "origin.mismatch": "This request comes from another site.",
    "password.is_email": "The password may not be your email address.",
    "password.too_long": "A password has at most 256 characters.",
    "password.too_short": "A password has at least 10 characters.",
    "password.wrong": "The current password is wrong.",
    "product.not_added": "This organization hasn't added this product yet.",
    "product.not_found": "This installation doesn't offer such a product.",
    "qr.not_found": "There's no such resource, workspace or part of its tree here.",
    "qr.too_many": "A sheet holds at most {max} codes: print a part of the tree at a time.",
    "reauth.needs_provider": "This account signs in through a provider: confirm it's you there.",
    "reauth.required": "Confirm it's you first: give your password again.",
    "region.unknown": "There's no such region in this country.",
    "sample.exists": "The sample organization is there already: ask its admins to add you.",
    "sample.no_products": "This installation offers no products, so there's no sample data to try.",
    "second_factor.expired": "This sign-in waited too long or changed meanwhile: sign in again.",
    "second_factor.invalid": "This code is wrong, or it was used already.",
    "second_factor.required": "Give the code your authenticator app shows, or one of your recovery codes.",
    "second_factor.setup_required": "Your organization asks you to set up a second factor first.",
    "session.not_found": "There is no such session.",
    "setup.code_invalid": "The setup code is wrong.",
    "setup.done": "Open Scheduler is set up already.",
    "sign_up.closed": "Sign-up is closed: ask for an invitation.",
    "smtp.environment": "The environment sets this installation's SMTP server: change it there.",
    "smtp.failed": "The SMTP server didn't take the email: see its reply, then check the settings.",
    "smtp.from_invalid": "An address, optionally with a name, such as Scheduler <scheduler@example.com>.",
    "smtp.host_invalid": "A host name or address, such as smtp.example.com, without a scheme, a port or spaces.",
    "smtp.in_clear": (
        "With security none, the username and password would cross the network in clear: use starttls or tls, or a "
        "relay on this machine."
    ),
    "smtp.off": "No SMTP server is set, so the installation sends no email.",
    "smtp.password_invalid": "A password has 1 to 1024 characters, and needs a username.",
    "smtp.port_invalid": "A port from 1 to 65535.",
    "smtp.security_invalid": "Security is starttls, tls or none.",
    "smtp.username_invalid": "A username has 1 to 255 characters, without control characters.",
    "throttle.wait": "Too many tries: wait a little, then try again.",
    "token.ends_invalid": "A token ends in the future, and no later than the organization allows.",
    "token.invalid": "This API token isn't valid.",
    "token.limit": "You have as many API tokens as one may have: revoke one first.",
    "token.not_found": "There's no such API token of yours.",
    "token.other_organization": "This API token acts in its own organization only.",
    "token.read_only": "This API token is read-only.",
    "token.session_required": "This needs a signed-in session, not an API token.",
    "totp.disabled": "No second factor is set up.",
    "totp.enabled": "A second factor is set up already: switch it off first to set up another.",
    "user.disabled": "This account is disabled.",
    "user.not_found": "There's no such account.",
    "validation_failed": "The request isn't valid.",
    "value.duplicate": "This list names something twice.",
    "value.fixed": "This can't change once made.",
    "value.required": "This field can't be null.",
    "verification.sign_in_required": "Sign in to this account, then open the link again.",
    "zone.unknown": "This isn't a time zone this server knows, such as Europe/Berlin.",
}


class StartError(Exception):
    """What keeps the app from starting, whatever the request: a secret key that doesn't fit (`SecretError`), a
    store for pictures that can't be used. The message says what to change and never holds a secret."""


class AppError(Exception):
    """A problem the app answers with: `status`, `code` (one of `CODES`), the detail (`CODES`' unless given),
    `params`, and for a 422 the `errors` items (`{"code", "path", "params"}`) the library's problems carry."""

    def __init__(
        self,
        status: int,
        code: str,
        *,
        detail: str | None = None,
        params: Mapping[str, Any] | None = None,
        errors: Sequence[Mapping[str, Any]] = (),
        headers: Mapping[str, str] | None = None,
    ) -> None:
        if code not in CODES:
            raise ValueError(f"{code!r} isn't one of the app's problem codes")
        self.status = status
        self.code = code
        self.detail = detail or CODES[code]
        self.params = dict(params or {})
        self.errors = [dict(item) for item in errors]
        self.headers = dict(headers or {})
        super().__init__(f"{status} {code}: {self.detail}")


def error_item(code: str, path: Sequence[str | int], **params: Any) -> dict[str, Any]:
    """One item of a 422 `validation_failed`'s `errors`: `code` (one of CODES) at `path` in the request."""
    if code not in CODES:
        raise ValueError(f"{code!r} isn't one of the app's problem codes")
    return {"code": code, "path": list(path), "params": params}


def field_error(code: str, field: str, **params: Any) -> AppError:
    """A 422 about one field of the body."""
    return AppError(422, code, params=params, errors=[{"code": code, "path": ["body", field], "params": params}])

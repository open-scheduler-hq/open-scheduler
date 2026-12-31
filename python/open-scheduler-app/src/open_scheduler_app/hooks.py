"""`AppHooks` (M7 spec §4.7): the library's hooks for the app. A request's tenant and user
are the caller `Identify` found, so they ask nothing of the database; the lookups the library makes without a
request (notices, feeds, names) read the app's tables, one organization at a time."""

import uuid
from collections import defaultdict
from collections.abc import Collection, Iterable, Mapping, Sequence
from datetime import datetime
from typing import TYPE_CHECKING, Final

from sqlalchemy import or_, select
from starlette.requests import Request

from open_scheduler.hooks import AuthCheck, Credential, FoundPrincipal, User, VisitorEmail
from open_scheduler.permissions import decide
from open_scheduler.storage import Database, by_name, lowercase

from .accounts import check_email, email_key
from .domains import same_domain
from .errors import AppError
from .org_settings import organization_settings
from .outbox import OutgoingEmail
from .storage import GroupMemberRow, GroupRow, MembershipRow, OrganizationRow, ProductRow, UserRow, reading
from .throttle import address_key
from .web import caller_of

if TYPE_CHECKING:
    from .state import AppState

__all__ = ["INSTANCE_TENANT", "AppHooks"]

INSTANCE_TENANT: Final = "instance"
"""The tenant of requests without an organization (decision 4): the library answers them 401, as it asks for the
user first; the installation's own work (part D) runs in it."""


def _uuid(value: str) -> uuid.UUID | None:
    try:
        return uuid.UUID(value)
    except ValueError:
        return None


def _organization(tenant_id: str) -> uuid.UUID | None:
    return None if tenant_id == INSTANCE_TENANT else _uuid(tenant_id)


class AppHooks:
    """Hooks, UserLookup, UserBatchLookup, UserDirectory, Challenge, CredentialsExpiry, NotificationPreferences,
    PrincipalSearch, TenantLocale, VerifiedMemberLookup, MemberEmailCheck and VisitorHost, for the app's accounts.
    `attach` gives it the app's state, which is made after it."""

    def __init__(self, database: Database) -> None:
        self._database = database
        self._state: AppState | None = None

    def attach(self, state: "AppState") -> None:
        self._state = state

    # --- the request's ----------------------------------------------------------------------------------------------

    def get_tenant_id(self, request: Request) -> str:
        found = caller_of(request).organization_id
        return str(found) if found is not None else INSTANCE_TENANT

    def get_current_user(self, request: Request) -> User | None:
        caller = caller_of(request)
        if caller.user_id is None or caller.organization_id is None:
            return None
        return User(id=str(caller.user_id), display_name=caller.display_name, groups=caller.groups)

    def authorize(self, check: AuthCheck) -> bool:
        return decide(check)

    def challenge(self, request: Request) -> str | None:
        return "Bearer" if request.headers.get("authorization", "")[:7].lower() == "bearer " else None

    def credentials_expire_at(self, request: Request) -> datetime | None:
        caller = caller_of(request)
        return caller.token_ends_at if caller.token_id is not None else caller.session_ends_at

    def request_credential(self, request: Request) -> Credential:
        """`bearer` for an API token, with its read-only flag; `cookie` for a session."""
        caller = caller_of(request)
        if caller.token_id is not None:
            return Credential("bearer", read_only=caller.read_only)
        if caller.session_id is not None:
            return Credential("cookie")
        return Credential("other")

    # --- lookups ------------------------------------------------------------------------------------------------------

    def tenant_locale(self, tenant_id: str) -> str | None:
        """The organization's language, for the texts the library writes into its data, such as a carry-over grant's
        note; None (the engine's) when it chose none."""
        organization = _organization(tenant_id)
        if organization is None:
            return None
        with reading(self._database) as s:
            row = s.get(OrganizationRow, organization)
            return organization_settings(row).language if row is not None else None

    def get_user(self, tenant_id: str, user_id: str) -> User | None:
        return self.get_users(tenant_id, [user_id]).get(user_id)

    def get_users(self, tenant_id: str, user_ids: Collection[str]) -> Mapping[str, User]:
        """The members among `user_ids`, with their groups in the organization; disabled users are nobody."""
        organization = _organization(tenant_id)
        wanted = {found: given for given in user_ids if (found := _uuid(given)) is not None}
        if organization is None or not wanted:
            return {}
        with reading(self._database) as s:
            people = s.execute(
                select(UserRow.id, UserRow.display_name)
                .join(MembershipRow, MembershipRow.user_id == UserRow.id)
                .where(
                    MembershipRow.organization_id == organization,
                    UserRow.id.in_(wanted),
                    UserRow.disabled_at.is_(None),
                )
            ).all()
            if not people:
                return {}
            groups: defaultdict[uuid.UUID, list[str]] = defaultdict(list)
            for user_id, group_id in s.execute(
                select(GroupMemberRow.user_id, GroupMemberRow.group_id)
                .join(GroupRow, GroupRow.id == GroupMemberRow.group_id)
                .where(GroupRow.organization_id == organization, GroupMemberRow.user_id.in_([p[0] for p in people]))
                .order_by(GroupMemberRow.group_id)
            ):
                groups[user_id].append(str(group_id))
        return {
            wanted[user_id]: User(id=wanted[user_id], display_name=name, groups=tuple(groups[user_id]))
            for user_id, name in people
        }

    def verified_member_by_email(self, tenant_id: str, email: str) -> str | None:
        """The organization's enabled member whose email is `email` (compared as accounts are, and at the very same
        domain under IDNA 2008: the key casefolds, so `straße.de` and `strasse.de` share one) and verified, for
        People's linking (M10 spec §4.2); None otherwise, also for what can't be an email. An unverified email never
        answers: anyone could register with a colleague's address."""
        found = self._member_at(tenant_id, email)
        return str(found[0]) if found is not None and found[1] else None

    def member_has_email(self, tenant_id: str, user_id: str, email: str) -> bool:
        """Whether `email` is the enabled member's, compared as above, verified or not: for what People tells its
        managers, never for linking."""
        found = self._member_at(tenant_id, email)
        return found is not None and str(found[0]) == user_id

    def _member_at(self, tenant_id: str, email: str) -> tuple[uuid.UUID, bool] | None:
        """The organization's enabled member at this address, and whether it's verified."""
        organization = _organization(tenant_id)
        if organization is None:
            return None
        try:
            address = check_email(email)
        except AppError:
            return None
        with reading(self._database) as s:
            found = s.execute(
                select(UserRow.id, UserRow.email, UserRow.email_verified_at)
                .join(MembershipRow, MembershipRow.user_id == UserRow.id)
                .where(
                    MembershipRow.organization_id == organization,
                    UserRow.email_key == email_key(address),
                    UserRow.disabled_at.is_(None),
                )
            ).first()
        if found is None or not same_domain(found.email, address):
            return None
        return found.id, found.email_verified_at is not None

    def group_members(self, tenant_id: str, group: str) -> Iterable[str]:
        organization, group_id = _organization(tenant_id), _uuid(group)
        if organization is None or group_id is None:
            return []
        with reading(self._database) as s:
            found = s.scalars(
                select(GroupMemberRow.user_id)
                .join(GroupRow, GroupRow.id == GroupMemberRow.group_id)
                .join(MembershipRow, MembershipRow.user_id == GroupMemberRow.user_id)
                .join(UserRow, UserRow.id == GroupMemberRow.user_id)
                .where(
                    GroupRow.id == group_id,
                    GroupRow.organization_id == organization,
                    MembershipRow.organization_id == organization,
                    UserRow.disabled_at.is_(None),
                )
            )
            return [str(user_id) for user_id in found]

    def all_users(self, tenant_id: str) -> Iterable[str]:
        organization = _organization(tenant_id)
        if organization is None:
            return []
        with reading(self._database) as s:
            found = s.scalars(
                select(MembershipRow.user_id)
                .join(UserRow, UserRow.id == MembershipRow.user_id)
                .where(MembershipRow.organization_id == organization, UserRow.disabled_at.is_(None))
            )
            return [str(user_id) for user_id in found]

    # --- people and groups for `principals` fields (M8 spec §2.1) -----------------------------------------------------

    def search_principals(
        self, tenant_id: str, query: str, kinds: Collection[str], limit: int
    ) -> Sequence[FoundPrincipal]:
        """The organization's enabled members whose name holds `query` (any case) or whose email is exactly it, and its
        groups whose name holds it; users first, by name. Never by part of an email, and an answer carries no email."""
        organization = _organization(tenant_id)
        text = query.strip()
        if organization is None or not text or limit < 1:
            return []
        found: list[FoundPrincipal] = []
        with reading(self._database) as s:
            lower = lowercase(s)  # every letter's case on both databases
            name = by_name(s)
            if "user" in kinds:
                people = s.execute(
                    select(UserRow.id, UserRow.display_name)
                    .join(MembershipRow, MembershipRow.user_id == UserRow.id)
                    .where(
                        MembershipRow.organization_id == organization,
                        UserRow.disabled_at.is_(None),
                        or_(
                            lower(UserRow.display_name).contains(text.lower(), autoescape=True),
                            UserRow.email_key == email_key(text),
                        ),
                    )
                    .order_by(name(UserRow.display_name), UserRow.id)
                    .limit(limit)
                )
                found += [FoundPrincipal("user", str(id), name) for id, name in people]
            if "group" in kinds and len(found) < limit:
                groups = s.execute(
                    select(GroupRow.id, GroupRow.name)
                    .where(
                        GroupRow.organization_id == organization,
                        lower(GroupRow.name).contains(text.lower(), autoescape=True),
                    )
                    .order_by(name(GroupRow.name), GroupRow.id)
                    .limit(limit - len(found))
                )
                found += [FoundPrincipal("group", str(id), name) for id, name in groups]
        return found

    def get_groups(self, tenant_id: str, ids: Collection[str]) -> Mapping[str, str]:
        """The names of the organization's groups among `ids`; others are left out."""
        organization = _organization(tenant_id)
        wanted = {found: given for given in ids if (found := _uuid(given)) is not None}
        if organization is None or not wanted:
            return {}
        with reading(self._database) as s:
            rows = s.execute(
                select(GroupRow.id, GroupRow.name).where(
                    GroupRow.organization_id == organization, GroupRow.id.in_(wanted)
                )
            )
            return {wanted[id]: name for id, name in rows}

    # --- notification preferences -------------------------------------------------------------------------------------

    def notice_channels(self, tenant_id: str, user_id: str, kind: str) -> Collection[str] | None:
        """The channels the member wants `kind` through, from their preferences; None (every
        channel) outside an organization or before the app is attached."""
        from .preferences import enabled  # preferences read the SMTP settings, which read the storage

        state = self._state
        organization, user = _organization(tenant_id), _uuid(user_id)
        if state is None or organization is None or user is None:
            return None
        with reading(self._database) as s:
            return enabled(s, state, organization, user, kind)

    # --- visitors without an account (M10 spec §6.5) ------------------------------------------------------------------

    def visitor_organization(self, tenant_id: str) -> str | None:
        organization = _organization(tenant_id)
        if organization is None:
            return None
        with reading(self._database) as s:
            return s.scalars(select(OrganizationRow.name).where(OrganizationRow.id == organization)).first()

    def visitors_welcome(self, tenant_id: str, product: str) -> bool:
        """While the organization has the product and hasn't switched it off."""
        organization = _organization(tenant_id)
        if organization is None:
            return False
        has = ProductRow.organization_id == organization, ProductRow.product_id == product, ProductRow.enabled
        with reading(self._database) as s:
            return s.scalars(select(ProductRow.product_id).where(*has)).first() is not None

    def visitor_address(self, request: Request) -> str:
        """The address the sign-in limits go by, which only a trusted proxy may name, under the app's key."""
        return self._attached().box.keyed_hash(f"visitor|{address_key(caller_of(request).address)}")

    def visitor_url(self, path: str) -> str:
        return f"{self._attached().settings.public_url}/{path}"

    def visitor_email_ready(self) -> bool:
        from .mail.config import smtp_config  # it reads the storage, as `notice_channels`' preferences do

        return self._state is not None and smtp_config(self._state) is not None

    def email_visitor(self, tenant_id: str, email: VisitorEmail) -> None:
        """Through the app's outbox, sealed until it's sent. It doesn't count towards the address's own emails (the
        `mail` limit), or a stranger could use up somebody's password resets. A plugin's job hands it over, which runs
        again when the database is busy."""
        values = {"title": email.title, "lines": "\n".join(email.lines)}
        if email.url is not None:
            values |= {"action": email.action or email.url, "link": email.url}
        organization = _organization(tenant_id)
        self._attached().outbox.send(
            OutgoingEmail("visitor", email.to, values, email.locale, organization_id=organization, about=email.about),
            tried_again=True,
        )

    def withdraw_visitor_emails(self, tenant_id: str, about: Collection[str]) -> None:
        self._attached().outbox.withdraw("visitor", about, organization_id=_organization(tenant_id))

    def _attached(self) -> "AppState":
        if self._state is None:
            raise RuntimeError("the hooks aren't attached to an app")
        return self._state

"""The sample organization (M10 spec §8.3): "Try it with sample data" makes one organization per installation, named
"Sample company" in the maker's language, with every offered product and its sample data, so the real organization
stays clean. Its id is kept in the setting `sample_organization`; deleting it clears that, so another can be made.

Making it: one write makes the organization, its maker its member, and the setting (a second maker finds it there);
then the maker gets the tenant's owner role; then each product is activated with its samples, one failing leaving the
others. Its members learn whether it's `incomplete` (no owner, or an offered product not added), and asked again by
its admin, it adds what's missing: the owner role, when the tenant has no owner and the asker is its only member, and
the products it lacks."""

import logging
import uuid
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, Final, cast

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from open_scheduler.errors import Forbidden, ProductActive
from open_scheduler.hooks import User

from . import products
from .errors import AppError
from .instance import instance
from .org_settings import Language, OrganizationSettings, organization_settings, store_settings
from .organizations import create_organization, member
from .people import try_set_up_people
from .state import AppState
from .storage import MembershipRow, OrganizationRow, ProductRow, SessionRow, SettingRow, UserRow, reading, writing

__all__ = ["KEY", "NAMES", "Made", "SampleState", "clear_sample", "make_sample", "sample_id", "sample_state"]

_log = logging.getLogger("open_scheduler_app.samples")

KEY: Final = "sample_organization"
NAMES: Final[dict[Language, str]] = {"en": "Sample company", "de": "Beispielfirma"}


@dataclass(frozen=True)
class Made:
    id: uuid.UUID
    created: bool  # False: it was there, and what it lacked was added


@dataclass(frozen=True)
class SampleState:
    """What a person learns of the sample organization: its id only as its member; its admins' names only when they
    may make one (they'd ask them to join, not make a second); whether they may; whether any product is offered; and,
    as its member, whether it's incomplete (no owner, or an offered product it lacks): asking again finishes it."""

    id: uuid.UUID | None
    member: bool
    admins: list[str]
    may_create: bool
    offered: bool
    incomplete: bool = False


def sample_id(s: Session) -> uuid.UUID | None:
    """The sample organization's id: None when there's none, or the setting names one that's gone."""
    row = s.get(SettingRow, KEY)
    value: object = row.value if row is not None else None
    found = cast("dict[str, Any]", value).get("organization_id") if isinstance(value, dict) else None
    try:
        organization = uuid.UUID(found) if isinstance(found, str) else None
    except ValueError:
        return None
    return organization if organization is not None and s.get(OrganizationRow, organization) is not None else None


def clear_sample(s: Session, organization_id: uuid.UUID) -> None:
    """In the write deleting `organization_id`: when it's the sample, the setting goes with it."""
    row = s.get(SettingRow, KEY)
    value: object = row.value if row is not None else None
    named = cast("dict[str, Any]", value).get("organization_id") if isinstance(value, dict) else None
    if row is not None and named == str(organization_id):
        s.delete(row)


def _may_create(s: Session, user: UserRow) -> bool:
    return user.instance_admin or instance(s).organization_creation == "everyone"


def _user(s: Session, user_id: uuid.UUID) -> UserRow:
    found = s.get(UserRow, user_id)
    if found is None:  # removed while the request ran
        raise AppError(401, "auth.required")
    return found


def sample_state(state: AppState, user_id: uuid.UUID) -> SampleState:
    """What `user_id` learns of the sample organization (`SampleState`)."""
    catalog = products.offered(state)
    offered = bool(catalog)
    with reading(state.database) as s:
        user = _user(s, user_id)
        may_create = _may_create(s, user)
        found = sample_id(s)
        is_member = found is not None and member(s, found, user_id) is not None
        member_ids = _member_ids(s, found) if found is not None and may_create and not is_member else set[uuid.UUID]()
        lacking = _lacking(s, found, catalog) if found is not None and is_member else set[str]()
    if is_member:
        assert found is not None
        incomplete = bool(lacking) or not state.scheduler.owner_ids(str(found))
        return SampleState(
            id=found, member=True, admins=[], may_create=may_create, offered=offered, incomplete=incomplete
        )
    if found is None or not may_create:
        return SampleState(id=None, member=False, admins=[], may_create=may_create, offered=offered)
    owners = {uuid.UUID(owner) for owner in state.scheduler.owner_ids(str(found))} & member_ids
    with reading(state.database) as s:
        names = sorted(user.display_name for user in s.scalars(select(UserRow).where(UserRow.id.in_(owners))))
    return SampleState(id=None, member=False, admins=names, may_create=may_create, offered=offered)


def _lacking(s: Session, organization_id: uuid.UUID, offered: Mapping[str, object]) -> set[str]:
    """The offered products the organization has no row of."""
    rows = set(s.scalars(select(ProductRow.product_id).where(ProductRow.organization_id == organization_id)))
    return set(offered) - rows


def _member_ids(s: Session, organization_id: uuid.UUID) -> set[uuid.UUID]:
    return set(s.scalars(select(MembershipRow.user_id).where(MembershipRow.organization_id == organization_id)))


def make_sample(
    state: AppState,
    user_id: uuid.UUID,
    current: uuid.UUID | None,
    session_id: uuid.UUID | None,
    language: Language,
) -> Made:
    """Make the sample organization as `user_id`, its basics those of `current` (their organization now; none
    without), and switch the session `session_id` to it; or, when there is one and they're its member, add what it
    lacks. 403 `organization.creation_refused` for someone who may not create organizations; 409 `sample.no_products`
    when no product is offered; 409 `sample.exists` when someone else's is there; the library's 403 for a member who
    isn't its admin."""
    offered = products.offered(state)
    with reading(state.database) as s:
        user = _user(s, user_id)
        if not _may_create(s, user):
            raise AppError(403, "organization.creation_refused")
        found = sample_id(s)
        is_member = found is not None and member(s, found, user_id) is not None
        row = s.get(OrganizationRow, current) if current is not None else None
        basics = organization_settings(row) if row is not None else OrganizationSettings()
    if not offered:
        raise AppError(409, "sample.no_products")
    if found is not None:
        if not is_member:
            raise AppError(409, "sample.exists")
        _complete(state, user, found, session_id)
        return Made(id=found, created=False)
    made = uuid.uuid4()
    try:
        with writing(state.database) as s:
            setting = s.scalar(select(SettingRow).where(SettingRow.key == KEY).with_for_update())
            if sample_id(s) is not None:
                raise AppError(409, "sample.exists")
            organization = create_organization(
                s, organization_id=made, name=NAMES[language], owner=user, clock=state.clock
            )
            store_settings(
                organization,
                OrganizationSettings(
                    language=language, country=basics.country, region=basics.region, time_zone=basics.time_zone
                ),
            )
            if setting is None:
                s.add(SettingRow(key=KEY, value={"organization_id": str(made)}))
            else:
                setting.value = {"organization_id": str(made)}
            s.flush()
    except IntegrityError:  # PostgreSQL: another maker's setting row came first
        raise AppError(409, "sample.exists") from None
    _complete(state, user, made, session_id)
    return Made(id=made, created=True)


def _complete(state: AppState, user: UserRow, organization: uuid.UUID, session_id: uuid.UUID | None) -> None:
    """The owner role when the tenant has none and `user` is its only member; every offered product it lacks, with its
    samples (one the library has already, after a crash between the two writes, gets only its row); the session
    switched to it."""
    tenant = str(organization)
    if not state.scheduler.owner_ids(tenant):
        with reading(state.database) as s:
            only = _member_ids(s, organization) == {user.id}
        if only:
            state.scheduler.bootstrap_owner(tenant, str(user.id))
    with reading(state.database) as s:
        row = s.get(OrganizationRow, organization)
        parameters = organization_settings(row).basics() if row is not None else {}
    as_user = User(id=str(user.id), display_name=user.display_name)  # no groups: theirs are another organization's
    try_set_up_people(state.scheduler, state.database, organization, as_user)  # before the products' setups (§8.3)
    with reading(state.database) as s:
        lacking = _lacking(s, organization, products.offered(state))
    for product_id in sorted(lacking):
        try:
            with state.scheduler.session(tenant, as_user) as ss:
                ss.products.activate(product_id, {}, parameters=parameters, samples=True)
        except ProductActive:
            pass  # the library has it: only its row was lost
        except Forbidden:
            raise
        except Exception:
            _log.exception("the sample organization: adding the product %r failed; the others go on", product_id)
            continue
        with writing(state.database) as s:
            products.keep_row(s, organization, product_id, user.id, state.clock.now())
    if session_id is not None:
        with writing(state.database) as s:
            session = s.get(SessionRow, session_id)
            if session is not None and session.user_id == user.id:
                session.organization_id = organization

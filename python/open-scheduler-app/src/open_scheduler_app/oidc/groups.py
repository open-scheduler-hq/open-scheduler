"""Groups from the provider (M7 spec §7.4; part E plan, decision 24).

With `sync_groups`, a `groups_claim` and an `organization_id`, a sign-in of a member of that organization sets their
membership of its groups whose source is `oidc:<slug>`, by the claim's names (compared without case, as group names
are). An absent claim changes nothing (Entra ID leaves `groups` out past its overage limit; a broken mapper does the
same). A list cut at 1,000 adds but removes nothing. A missing group is made with that source while the provider has
fewer than 100 there; a manual group of a claimed name is left alone; leaving a group that would leave the
organization without anybody holding `tenant.admin` is skipped. Each of these is logged.

A group whose source names a provider that no longer exists counts as manual (`synced`), without being rewritten."""

import logging
import uuid
from typing import TYPE_CHECKING, Final

from sqlalchemy import delete, select

from ..accounts import check_name
from ..admins import admin_people, admin_principals, lock_organization
from ..errors import AppError
from ..organizations import member
from ..storage import GroupMemberRow, GroupRow, writing
from .client import Claims
from .providers import Provider
from .registry import group_source, provider_slugs, synced

if TYPE_CHECKING:
    from ..state import AppState

__all__ = ["MAX_SYNCED_GROUPS", "provider_slugs", "sync_groups", "synced"]

_log = logging.getLogger(__name__)
MAX_SYNCED_GROUPS: Final = 100  # the groups one provider makes in one organization


def _name(name: str) -> str | None:
    try:
        return check_name(name)
    except AppError:
        return None


def sync_groups(state: "AppState", provider: Provider, user_id: uuid.UUID, claims: Claims) -> None:
    """Set the user's membership of the provider's groups in its organization from the claim (decision 24). Call it
    after the sign-in's write, with none open: it reads the organization's admins from the library first. The groups
    are a side effect of the sign-in, which has begun its session: a failure here is logged, never raised (review
    M2)."""
    try:
        _sync(state, provider, user_id, claims)
    except Exception:
        _log.exception("the groups from %r couldn't be set for %s", provider.slug, user_id)


def _sync(state: "AppState", provider: Provider, user_id: uuid.UUID, claims: Claims) -> None:
    if not provider.sync_groups or provider.groups_claim is None or provider.organization_id is None:
        return
    if claims.groups is None:
        _log.info(
            "the groups claim %r is absent at %r: the groups are left as they are", provider.groups_claim, provider.slug
        )
        return
    organization_id = provider.organization_id
    source = group_source(provider.slug)
    principals = admin_principals(state.scheduler, organization_id)
    with writing(state.database) as s:
        try:
            lock_organization(s, organization_id)
        except AppError:
            _log.warning("the organization of %r is gone: no groups are synced", provider.slug)
            return
        if member(s, organization_id, user_id) is None:
            return
        before = admin_people(s, organization_id, principals)
        rows = list(s.scalars(select(GroupRow).where(GroupRow.organization_id == organization_id)))
        by_name = {row.name.lower(): row for row in rows}
        made = sum(1 for row in rows if row.source == source)
        wanted: dict[uuid.UUID, GroupRow] = {}
        partial = claims.groups_cut  # the list may lack some of the member's groups: add, never remove
        for given in claims.groups:
            name = _name(given)
            if name is None:
                partial = True
                continue
            row = by_name.get(name.lower())
            if row is None:
                if made >= MAX_SYNCED_GROUPS:
                    _log.warning(
                        "%r has %d groups in its organization already: %r isn't made", provider.slug, made, name
                    )
                    continue
                row = GroupRow(
                    id=uuid.uuid4(),
                    organization_id=organization_id,
                    name=name,
                    source=source,
                    created_at=state.clock.now(),
                )
                s.add(row)
                by_name[name.lower()] = row
                made += 1
            elif row.source != source:
                _log.info(
                    "the group %r isn't %r's (it's %s): its members are left alone", row.name, provider.slug, row.source
                )
                continue
            wanted[row.id] = row
        s.flush()
        current = set(
            s.scalars(
                select(GroupMemberRow.group_id)
                .join(GroupRow, GroupRow.id == GroupMemberRow.group_id)
                .where(
                    GroupMemberRow.user_id == user_id,
                    GroupRow.organization_id == organization_id,
                    GroupRow.source == source,
                )
            )
        )
        for group_id in wanted.keys() - current:
            s.add(GroupMemberRow(group_id=group_id, user_id=user_id))
        if partial:
            _log.info(
                "the groups claim at %r was cut or held names that can't be groups: groups are joined, none left",
                provider.slug,
            )
            return
        for group_id in current - wanted.keys():
            s.execute(
                delete(GroupMemberRow).where(GroupMemberRow.group_id == group_id, GroupMemberRow.user_id == user_id)
            )
            s.flush()
            if before and not admin_people(s, organization_id, principals):
                s.add(GroupMemberRow(group_id=group_id, user_id=user_id))
                s.flush()
                _log.warning("leaving the group %s would leave the organization without an admin: skipped", group_id)

"""Resource operations (spec §2.2, §2.3). Resources belong to the tenant; workspaces place them in their trees."""

import uuid
from collections.abc import Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Final

from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import InstrumentedAttribute

from ..engine.fields import FieldDef, Issue, canonical_refs, kept_values, validate_values, visible_values
from ..errors import InUse, NotFound, UserIdTaken
from ..hooks import Write
from ..i18n import text
from ..ids import uuid7
from ..schemas import ResourceIn, ResourceOut, ResourcePage, ResourcePatch
from ..storage.db import lowercase
from ..storage.models import (
    BookingResource,
    BookingSeriesResource,
    Calendar,
    Quota,
    QuotaAllowance,
    QuotaGrant,
    Resource,
    ResourceType,
    WorkspaceNode,
)
from ..storage.tenant import OSSession
from . import events
from .batches import in_batches
from .carry_over import note_locale
from .context import (
    Context,
    check_filters,
    ensure_external_id_free,
    ensure_external_ids_free,
    field_defs,
    get_or_404,
    lookup_shared,
    paginate,
    raise_issues,
    shared_ids,
)
from .convert import calendar_out, resource_out, resource_type_out
from .files import canonical_pictures, picture_issues
from .names import name_principals, resources_principal_keys
from .nodes import record_moves, tree_outs
from .notice_views import forget_names
from .references import new_unique_issues, reference_issues, type_for_values, unique_issues
from .visibility import Visibility
from .write_targets import changed_keys

__all__ = ["MAX_LISTED_IDS", "Resources", "remove_node_keep_children"]

_BATCH = 500  # ids per IN list
MAX_LISTED_IDS: Final = 100  # the list's `id` filter


Issues = list[Issue]  # `Resources.list` hides the builtin in the class


@dataclass(frozen=True)
class _Kind:
    row: ResourceType
    defs: list[FieldDef]


@dataclass(frozen=True)
class _New:
    """A resource being made: its row, its type, all its values, and those sent."""

    row: Resource
    kind: _Kind
    values: dict[str, object]
    sent: Mapping[str, object]


News = list[_New]


@dataclass
class _Change:
    """A resource being changed: what it was, its type's fields then and now, whether it is or was a person, whether
    the writer may not see its last day, and the values it gets."""

    row: Resource
    before: ResourceOut
    stored_defs: list[FieldDef]
    defs: list[FieldDef]
    people: bool
    hidden_day: bool
    values: dict[str, Any]


Changes = list[_Change]


def _held(s: OSSession, type_id: uuid.UUID, kinds: dict[uuid.UUID, _Kind], issues: list[Issue]) -> _Kind | None:
    """The resource type a write checks values against (`type_for_values`), read and held once in the write: `kinds`,
    by id."""
    if type_id not in kinds and (row := type_for_values(s, type_id, ("resource_type_id",), issues)) is not None:
        kinds[type_id] = _Kind(row, field_defs(row.field_defs))
    return kinds.get(type_id)


def _like_escape(text: str) -> str:
    return text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _siblings(s: OSSession, node: WorkspaceNode) -> list[WorkspaceNode]:
    parent = WorkspaceNode.parent_id.is_(None) if node.parent_id is None else WorkspaceNode.parent_id == node.parent_id
    statement = select(WorkspaceNode).where(
        WorkspaceNode.workspace_id == node.workspace_id, parent, WorkspaceNode.id != node.id
    )
    return list(s.scalars(statement.order_by(WorkspaceNode.position)))


def _ensure_user_free(s: OSSession, user_id: str | None, own_id: uuid.UUID | None = None) -> None:
    """A user is at most one resource (M3 spec §2.1)."""
    if user_id is None:
        return
    statement = select(Resource.id).where(Resource.user_id == user_id)
    if own_id is not None:
        statement = statement.where(Resource.id != own_id)
    if s.scalar(statement.limit(1)) is not None:
        raise UserIdTaken("another resource already is this user", params={"user_id": user_id})


def _flush(s: OSSession, user_id: str | None) -> None:
    """Flush, turning a race for the same user that the unique index caught into the same 409 as the check."""
    try:
        s.flush()
    except IntegrityError as error:
        if user_id is not None and "user_id" in str(error.orig):
            raise UserIdTaken("another resource already is this user", params={"user_id": user_id}) from error
        raise


def remove_node_keep_children(s: OSSession, node: WorkspaceNode) -> None:
    """Delete one node; its children move up to its parent, at its position (spec §2.2)."""
    children = list(
        s.scalars(select(WorkspaceNode).where(WorkspaceNode.parent_id == node.id).order_by(WorkspaceNode.position))
    )
    shift = len(children) - 1
    for sibling in _siblings(s, node):
        if sibling.position > node.position:
            sibling.position += shift
    for index, child in enumerate(children):
        child.parent_id = node.parent_id
        child.position = node.position + index
    s.flush()
    s.delete(node)
    s.flush()


class Resources:
    def __init__(self, ctx: Context) -> None:
        self._ctx = ctx

    def list(
        self,
        *,
        limit: int = 100,
        cursor: str | None = None,
        resource_type_id: uuid.UUID | None = None,
        external_id: str | None = None,
        q: str | None = None,
        user_id: str | None = None,
        ids: Collection[uuid.UUID] | None = None,
        include: Collection[str] = (),
    ) -> ResourcePage:
        """`user_id`: the resource that is this user, if any (M3 spec §2.1). `ids`: only these (1–100), in the list's
        order; one that doesn't exist is left out. `include=["users"]` adds the names of the users and groups the
        page's `principals` fields name, as the reader sees those fields (M8 spec §2.1)."""
        check_filters(external_id=external_id, q=q, user_id=user_id)
        if ids is not None and not 1 <= len(ids) <= MAX_LISTED_IDS:
            raise_issues([Issue("value.invalid", ("id",), {"reason": "count", "max": MAX_LISTED_IDS})])
        with self._ctx.read() as s:
            base = select(Resource)
            if ids is not None:
                base = base.where(Resource.id.in_(set(ids)))
            if resource_type_id is not None:
                base = base.where(Resource.resource_type_id == resource_type_id)
            if external_id is not None:
                base = base.where(Resource.external_id == external_id)
            if user_id is not None:
                base = base.where(Resource.user_id == user_id)
            if q:
                lower = lowercase(s)  # any case on both databases
                base = base.where(lower(Resource.name).like(f"%{_like_escape(q.lower())}%", escape="\\"))
            visibility = Visibility(self._ctx, s)
            page = paginate(s, base, Resource, limit=limit, cursor=cursor, convert=lambda r: _shown(visibility, r))
            type_ids = {r.resource_type_id for r in page.items}
            kinds = [resource_type_out(t) for t in s.scalars(select(ResourceType).where(ResourceType.id.in_(type_ids)))]
        result = ResourcePage(items=page.items, next_cursor=page.next_cursor)
        if "users" not in include:
            return result
        # named after the read has given its connection back, as the timeline names people
        users, groups = name_principals(
            self._ctx.hooks, self._ctx.tenant_id, resources_principal_keys(page.items, kinds)
        )
        return result.model_copy(update={"users": users, "groups": groups})

    def get(self, id: uuid.UUID) -> ResourceOut:
        """Private fields show only to users allowed `resource.view_private` (M3 spec §4.1)."""
        with self._ctx.read() as s:
            return _shown(Visibility(self._ctx, s), get_or_404(s, Resource, id))

    def get_many(self, ids: Iterable[uuid.UUID]) -> dict[uuid.UUID, ResourceOut]:
        """The resources among `ids`, each as `get` gives it, read together; one that doesn't exist is left out."""
        return {r.id: r for r in self._among(Resource.id, set(ids))}

    def of_users(self, user_ids: Iterable[str]) -> dict[str, ResourceOut]:
        """By user id, the resource that is that user (M3 spec §2.1), read together; a user without one is left out."""
        known = {id for id in user_ids if "\x00" not in id}  # no user has one, and PostgreSQL can't take it
        return {r.user_id: r for r in self._among(Resource.user_id, known) if r.user_id is not None}

    def of_external_ids(self, external_ids: Iterable[str]) -> dict[str, ResourceOut]:
        """By external id, the resources among `external_ids`, each as `get` gives it, read together (a plugin's
        import, M10 spec §3.13); one that doesn't exist is left out."""
        known = {id for id in external_ids if "\x00" not in id}  # none has one, and PostgreSQL can't take it
        return {r.external_id: r for r in self._among(Resource.external_id, known) if r.external_id is not None}

    def _among(self, column: InstrumentedAttribute[Any], values: Collection[object]) -> Sequence[ResourceOut]:
        wanted = list(values)
        found: list[ResourceOut] = []  # pyright: ignore[reportInvalidTypeForm]
        with self._ctx.read() as s:
            visibility = Visibility(self._ctx, s)
            for first in range(0, len(wanted), _BATCH):
                batch = select(Resource).where(column.in_(wanted[first : first + _BATCH]))
                found += [_shown(visibility, r) for r in s.scalars(batch)]
        return found

    def create(self, data: ResourceIn) -> ResourceOut:
        return self.create_many([data])[0]

    def create_many(self, items: Sequence[ResourceIn]) -> Sequence[ResourceOut]:
        """Create them all in one write, each checked as `create` checks one, with a few queries however many there
        are. The first that can't be made raises, and none is made; two of them that share a user, an external id or a
        unique value are refused too."""
        with self._ctx.write() as s:
            kinds: dict[uuid.UUID, _Kind] = {}
            checked: News = []
            for data in items:
                target = Write(op="create", record=None, body=data, changes=frozenset(data.model_fields_set))
                self._ctx.authorize("resource.write", target)  # M10 spec §3.1
                checked.append(self._checked(s, data, kinds))
            ensure_external_ids_free(s, Resource, [data.external_id for data in items])
            for new in checked:
                _ensure_user_free(s, new.row.user_id)
                s.add(new.row)
                if new.row.user_id is not None:
                    _flush(s, new.row.user_id)
            s.flush()
            visibility = Visibility(self._ctx, s)
            outs = [resource_out(new.row, new.kind.defs) for new in checked]
            for new, out in zip(checked, outs, strict=True):
                private = [d.key for d in new.kind.defs if d.private and d.key in new.sent]
                if private and not visibility.resource_fields(out, private):
                    # Private values the writer couldn't read back (M3 spec §4.3, M10 spec §3.2): nothing is kept.
                    raise_issues([Issue("field.private", ("fields", key)) for key in private])
            # after the private check, so a writer who may not set a private unique field learns nothing from it
            for kind in kinds.values():
                values = {new.row.id: new.values for new in checked if new.kind is kind}
                raise_issues(new_unique_issues(s, self._ctx.db, kind.row.id, kind.defs, values))
            for new, out in zip(checked, outs, strict=True):
                facts = resource_event_facts(new.kind.defs, people=new.kind.row.people)
                events.created(s, "resource", out, workspace_id=None, facts=facts)
            return [visibility.redacted_resource(out, new.kind.defs) for new, out in zip(checked, outs, strict=True)]

    def _checked(self, s: OSSession, data: ResourceIn, kinds: dict[uuid.UUID, "_Kind"]) -> "_New":
        """The new resource, its values checked and in the spelling they're stored in. `kinds`: as `_write`'s."""
        problems: Issues = []
        kind = _held(s, data.resource_type_id, kinds, problems)
        if data.calendar_id is not None:
            lookup_shared(s, Calendar, data.calendar_id, ("calendar_id",), problems)
        raise_issues(problems)
        assert kind is not None
        defs, types = kind.defs, self._ctx.plugins.field_types
        values, issues = kept_values(defs, types, {}, data.fields)  # M4 spec §7
        raise_issues([*issues, *validate_values(defs, values, types, read=s)])
        values = canonical_refs(defs, canonical_pictures(defs, values))  # stored as one spelling
        raise_issues(picture_issues(s, defs, {}, values))  # M8 spec §6.1
        raise_issues(reference_issues(s, defs, {}, values))  # M10 spec §3.4
        row = Resource(
            id=uuid7(),
            resource_type_id=kind.row.id,
            name=data.name,
            capacity=kind.row.default_capacity if data.capacity is None else data.capacity,
            fields=visible_values(defs, values),
            calendar_id=data.calendar_id,
            user_id=data.user_id,
            active_until=data.active_until,
            description=data.description,
            meta=data.metadata,
            external_id=data.external_id,
        )
        return _New(row, kind, values, data.fields)

    def take_import_turn(self, type_ids: Collection[uuid.UUID]) -> None:
        """Inside a write, before anything it depends on is read: imports of these resource types take turns until the
        write ends (`Database.lock_imports`)."""
        with self._ctx.write() as s:
            self._ctx.db.lock_imports(s, type_ids)

    def hold_for_import(
        self,
        ids: Collection[uuid.UUID],
        *,
        type_ids: Collection[uuid.UUID],
        unique_type_ids: Collection[uuid.UUID] = (),
        workspace_id: uuid.UUID | None = None,
    ) -> set[uuid.UUID]:
        """Inside a write that changes many resources one after another: hold them all from here to its end, so that it
        never holds one that another write waits for while it waits for one of that write's. `ids`: those it changes;
        `type_ids`: the types whose values it writes; `unique_type_ids`: those of them it writes unique values of;
        `workspace_id`: the workspace it places resources in. In the order every write takes these locks: the
        workspace, the types, their unique values, the resources by id. Returns the types deleted meanwhile."""
        with self._ctx.write() as s:
            db = self._ctx.db
            db.lock_workspaces(s, [] if workspace_id is None else [workspace_id])
            gone = {id for id in sorted(set(type_ids)) if type_for_values(s, id, (), []) is None}
            for id in sorted(set(unique_type_ids)):
                db.lock_unique(s, id)
            db.lock_resources(s, ids, key_share=True)
            return gone

    def update(self, id: uuid.UUID, patch: ResourcePatch) -> ResourceOut:
        return self.update_many({id: patch})[id]

    def update_many(self, patches: Mapping[uuid.UUID, ResourcePatch]) -> dict[uuid.UUID, ResourceOut]:
        """Change them all in one write, each as `update` changes one and in the order given, and written together. The
        first that can't be changed raises, and none is."""
        with self._ctx.write() as s:
            rows: dict[uuid.UUID, Resource] = {}
            for some in in_batches(patches):
                rows |= {row.id: row for row in s.scalars(select(Resource).where(Resource.id.in_(some)))}
            visibility = Visibility(self._ctx, s)
            planned: Changes = []
            for id, patch in patches.items():
                if id not in rows:
                    raise NotFound(f"Resource {id} not found")
                planned.append(self._planned(visibility, rows[id], patch))
            named = [id for change in planned if (id := change.values.get("calendar_id")) is not None]
            calendars = shared_ids(s, Calendar, named)
            kinds: dict[uuid.UUID, _Kind] = {}
            for change in planned:
                self._write(s, visibility, change, calendars, kinds)
            s.flush()
            for change in planned:
                out = resource_out(change.row, change.defs)
                facts = resource_event_facts(change.stored_defs, change.defs, people=change.people)
                events.updated(s, "resource", change.before, out, workspace_id=None, facts=facts)
            return {
                change.row.id: visibility.redacted_resource(resource_out(change.row, change.defs), change.defs)
                for change in planned
            }

    def _planned(self, visibility: Visibility, resource: Resource, patch: ResourcePatch) -> "_Change":
        """What the patch changes, once the writer may."""
        stored_defs = field_defs(resource.resource_type.field_defs)
        before = resource_out(resource, stored_defs)
        seen = visibility.redacted_resource(before, stored_defs)  # what the writer may see (M10 spec §3.1)
        changes: dict[str, Any] = patch.changes()
        # A person's last day they may not see reads as null: sent back so, it's no change (M10 spec §4.1).
        hidden_day = not visibility.sees_last_day(before)
        if hidden_day and "active_until" in changes and changes["active_until"] is None:
            del changes["active_until"]
        target = Write(op="update", record=seen, body=patch, changes=changed_keys(changes, seen))
        self._ctx.authorize("resource.write", target)
        if changes.get("user_id") is not None and changes["user_id"] != resource.user_id:
            # A row's user is involved in the bookings on it, private ones too (M3 spec §2.3, §4.1): linking it
            # shows them that user, which publishes private data (§4.8). Asked tenant-wide, with the resource as
            # it would be linked.
            self._ctx.authorize("workspace.view_private", before.model_copy(update={"user_id": changes["user_id"]}))
        return _Change(resource, before, stored_defs, stored_defs, resource.resource_type.people, hidden_day, changes)

    def _write(
        self,
        s: OSSession,
        visibility: Visibility,
        change: "_Change",
        calendars: Collection[uuid.UUID],
        kinds: dict[uuid.UUID, "_Kind"],
    ) -> None:
        """Check the change and make it on the row; it's flushed with the others, or before a query that may read it.
        `calendars`: those of the calendars the changes name that are there; `kinds`: the types read and held so far, by
        id."""
        resource, changes, stored_defs = change.row, change.values, change.stored_defs
        issues: Issues = []
        calendar_id: uuid.UUID | None = changes.get("calendar_id")
        if calendar_id is not None and calendar_id not in calendars:
            issues.append(Issue("reference.not_found", ("calendar_id",), {"id": str(calendar_id)}))
        resource_type = resource.resource_type
        type_changed = "resource_type_id" in changes and changes["resource_type_id"] != resource.resource_type_id
        if type_changed or "fields" in changes:  # the values are checked against the type, held (M10 spec §3.4)
            type_id = changes["resource_type_id"] if type_changed else resource.resource_type_id
            kind = _held(s, type_id, kinds, issues)
            raise_issues(issues)
            assert kind is not None
            resource_type, change.defs = kind.row, kind.defs
        raise_issues(issues)
        if change.hidden_day and (
            changes.get("active_until") is not None or (type_changed and not resource_type.people)
        ):
            # Setting it, or moving the row to a type whose rows aren't people, which shows it: refused whether a
            # date is stored or not, as a private field is (M3 spec §4.3), so the answer tells nothing.
            raise_issues([Issue("field.private", ("active_until",))])
        defs = change.defs
        if "fields" in changes or type_changed:
            written, private_issues = visibility.written_resource_fields(
                change.before, resource.fields, stored_defs, defs, changes.get("fields")
            )
            raise_issues(private_issues)  # M3 spec §4.3, M10 spec §3.2
            sent = written if written is not None else visible_values(defs, resource.fields)
            types = self._ctx.plugins.field_types
            values, issues = kept_values(defs, types, resource.fields, sent)  # M4 spec §7
            raise_issues([*issues, *validate_values(defs, values, types, read=s)])
            values = canonical_refs(defs, canonical_pictures(defs, values))  # stored as one spelling
            raise_issues(picture_issues(s, defs, resource.fields, values))  # only the pictures that changed
            # only the references that changed; on a move, all of them (another type's field may name the key)
            raise_issues(reference_issues(s, defs, {} if type_changed else resource.fields, values))
            raise_issues(
                unique_issues(
                    s,
                    self._ctx.db,
                    resource_type.id,
                    defs,
                    values,
                    own_id=resource.id,
                    before=resource.fields,
                    moved=type_changed,
                )
            )
            changes["fields"] = visible_values(defs, values)
        if "external_id" in changes:
            ensure_external_id_free(s, Resource, changes["external_id"], resource.id)
        if "user_id" in changes:
            _ensure_user_free(s, changes["user_id"], resource.id)
        for name, value in changes.items():
            setattr(resource, "meta" if name == "metadata" else name, value)
        change.people = change.people or resource_type.people
        if type_changed or "user_id" in changes:
            _flush(s, changes.get("user_id"))
        if type_changed:
            s.expire(resource, ["resource_type"])

    def delete(self, id: uuid.UUID) -> None:
        with self._ctx.write() as s:
            resource = get_or_404(s, Resource, id)
            stored_defs = field_defs(resource.resource_type.field_defs)
            people = resource.resource_type.people
            seen = Visibility(self._ctx, s).redacted_resource(resource_out(resource, stored_defs), stored_defs)
            self._ctx.authorize("resource.write", Write(op="delete", record=seen))  # M10 spec §3.1
            # The trees it's in, then the resource (the lock order of tree writes). A tree that got the resource
            # between the first read and the resource's lock is locked as well; after that no tree can get it.
            nodes = select(WorkspaceNode).where(WorkspaceNode.resource_id == id)
            trees = self._ctx.db.lock_workspaces(s, [n.workspace_id for n in s.scalars(nodes)])
            self._ctx.db.lock_resources(s, [id])
            if s.scalar(select(BookingResource.id).where(BookingResource.resource_id == id).limit(1)) is not None:
                raise InUse("bookings still use this resource", code="resource.in_use")
            series = select(BookingSeriesResource.id).where(BookingSeriesResource.resource_id == id)
            if s.scalar(series.limit(1)) is not None:
                raise InUse("a series still uses this resource", code="resource.in_use")
            later = [n.workspace_id for n in s.scalars(nodes) if n.workspace_id not in trees]
            self._ctx.db.lock_workspaces(s, later)
            s.refresh(resource)
            before = resource_out(resource, stored_defs)
            held = list(s.scalars(nodes.execution_options(populate_existing=True)))
            outs = {workspace_id: tree_outs(s, workspace_id) for workspace_id in sorted({n.workspace_id for n in held})}
            for node in held:
                remove_node_keep_children(s, node)
            # Its grants and allowances in per-resource quotas (M2 spec §6.3); with no bookings left, it has no usage.
            per_resource = select(Quota.id).where(Quota.per == "resource")
            for model in (QuotaGrant, QuotaAllowance):
                s.execute(
                    delete(model)
                    .where(model.subject == str(id), model.quota_id.in_(per_resource))
                    .execution_options(synchronize_session=False)
                )
            s.delete(resource)
            # Its nodes, grants and allowances go with it; the children its nodes held move up (M3 spec §5.2).
            events.deleted(
                s, "resource", before, workspace_id=None, facts=resource_event_facts(stored_defs, people=people)
            )
            for workspace_id, tree in outs.items():
                record_moves(s, workspace_id, tree, skip={n.id for n in held})

    def anonymize(self, id: uuid.UUID) -> ResourceOut:
        """Keep the row and its bookings, and clear what identifies it (M10 spec §3.11): the name becomes "Former
        member" and a six-digit number in the tenant's language; its fields, `user_id`, description, metadata and
        external id are cleared. What its quotas count by stays, so its balances don't change: the date fields a
        pro-rating quota reads, and its calendar, which takes the new name when only it uses it. The notices that named
        it lose their own values (`forget_names`). The events it records name what changed without the values before;
        earlier events and bookings' `booked_for` keep what they hold."""
        with self._ctx.write() as s:
            resource = get_or_404(s, Resource, id)
            defs = field_defs(resource.resource_type.field_defs)
            visibility = Visibility(self._ctx, s)
            seen = visibility.redacted_resource(resource_out(resource, defs), defs)
            self._ctx.authorize("resource.write", Write(op="anonymize", record=seen, changes=ANONYMIZED))
            # Calendars before resources, as a calendar's rename locks them.
            self._ctx.db.lock_calendars(s)
            self._ctx.db.lock_resources(s, [id])
            s.refresh(resource)
            before = resource_out(resource, defs)
            locale = note_locale(self._ctx.hooks, self._ctx.tenant_id, self._ctx.locale)
            name = text("resource.anonymized_name", locale, number=f"{id.int % 1_000_000:06d}")
            kept = _pro_rate_keys(s)
            resource.name = name
            resource.fields = {key: value for key, value in resource.fields.items() if key in kept}
            resource.user_id, resource.description, resource.meta, resource.external_id = None, None, {}, None
            s.flush()
            if resource.calendar_id is not None:
                _rename_if_own(s, resource.calendar_id, id, name)
            forget_names(s, id)  # the notices that named it say "someone" (M7 spec §2.5, amended 2026-12-22)
            out = resource_out(resource, defs)
            facts = resource_event_facts(defs, people=resource.resource_type.people)
            events.updated(s, "resource", before, out, workspace_id=None, facts=facts, forget_before=True)
            return visibility.redacted_resource(out, defs)


ANONYMIZED = frozenset({"name", "fields", "user_id", "description", "metadata", "external_id"})


def _pro_rate_keys(s: OSSession) -> set[str]:
    """The date fields the tenant's pro-rating quotas read (M8 spec §4.3): an anonymized resource keeps them."""
    keys: set[str] = set()
    for rule in s.scalars(select(Quota.pro_rate).where(Quota.pro_rate.is_not(None))):
        for name in ("start_field", "end_field"):
            value = (rule or {}).get(name)
            if isinstance(value, str):
                keys.add(value)
    return keys


def _rename_if_own(s: OSSession, calendar_id: uuid.UUID, resource_id: uuid.UUID, name: str) -> None:
    """Give an anonymized resource's calendar its new name when nothing else uses it (no other resource, no resource
    type, no calendar under it): its old name may name someone. Under the calendars' lock."""
    for statement in (
        select(Resource.id).where(Resource.calendar_id == calendar_id, Resource.id != resource_id),
        select(ResourceType.id).where(ResourceType.calendar_id == calendar_id),
        select(Calendar.id).where(Calendar.parent_id == calendar_id),
    ):
        if s.scalar(statement.limit(1)) is not None:
            return
    row = s.get(Calendar, calendar_id, populate_existing=True)
    if row is None or row.name == name:
        return
    before = calendar_out(row)
    row.name = name
    s.flush()
    events.updated(s, "calendar", before, calendar_out(row), workspace_id=None, forget_before=True)


def _shown(visibility: Visibility, resource: Resource) -> ResourceOut:
    """The resource as the user may see it: without private fields' values unless they may see them."""
    defs = field_defs(resource.resource_type.field_defs)
    return visibility.redacted_resource(resource_out(resource, defs), defs)


def resource_event_facts(*defs: Sequence[FieldDef], people: bool = False) -> dict[str, Any]:
    """What reading the log must hide of a resource event (M3 spec §5.1): the keys of its type's private fields, of
    the types before and after a change of type; and, with `people` (its type holds people, before or after), its
    `active_until`, a person's last day."""
    facts: dict[str, Any] = {"private_keys": sorted({d.key for group in defs for d in group if d.private})}
    if people:
        facts["people"] = True
    return facts

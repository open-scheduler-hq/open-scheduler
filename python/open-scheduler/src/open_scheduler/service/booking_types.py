"""Booking type operations (spec §2.2, M2 spec §4.1-4.2). Changes need `workspace.admin` on the type's workspace."""

import contextlib
import copy as deep
import uuid
from collections.abc import Collection, Mapping, Sequence
from functools import partial
from typing import Any, cast

import sqlalchemy as sa
from pydantic import ValidationError
from sqlalchemy import or_, select

from ..engine import BookingStatus
from ..engine.approval import ApprovalStage, stages_of
from ..engine.durations import Duration, not_longer, parse_duration
from ..engine.fields import FieldType, Issue, model_issues, validate_field_defs
from ..engine.localtime import MINUTES_PER_DAY
from ..engine.rules import (
    AllowedUsersRule,
    ConcurrentRule,
    DurationRule,
    Granularity,
    NoticeRule,
    OnViolation,
    OverlapRule,
    PluginRule,
    Rule,
    Scope,
    TypeRules,
    WorkingTimeRule,
)
from ..errors import InUse
from ..hooks import Write
from ..permissions import RoleModel
from ..plugins.declarations import RuleKind
from ..schemas import (
    AllowedUsersRuleIn,
    ApprovalStageIn,
    BookingTypeCopyIn,
    BookingTypeIn,
    BookingTypeOut,
    BookingTypePatch,
    ConcurrentRuleIn,
    DurationRuleIn,
    FieldApprovers,
    FieldScope,
    NoticeRuleIn,
    OverlapRuleIn,
    Page,
    PluginRuleIn,
    QuotaOut,
    RuleIn,
)
from ..storage.models import Booking, BookingSeries, BookingType, Quota, Resource, ResourceType, Workspace
from ..storage.tenant import OSSession
from . import events
from .booking_status import series_stages
from .context import (
    Context,
    check_filters,
    dump_field_defs,
    ensure_external_id_free,
    field_defs,
    field_shape_issues,
    get_or_404,
    lookup,
    paginate,
    raise_issues,
)
from .convert import booking_out, booking_type_out, quota_out, series_out, workspace_out
from .event_facts import of_booking, of_series, pair
from .visibility import Visibility
from .write_targets import changed_keys

__all__ = ["BookingTypes", "type_rules"]


class BookingTypes:
    def __init__(self, ctx: Context) -> None:
        self._ctx = ctx

    def list(
        self,
        workspace_id: uuid.UUID,
        *,
        limit: int = 100,
        cursor: str | None = None,
        external_id: str | None = None,
    ) -> Page[BookingTypeOut]:
        check_filters(external_id=external_id)
        with self._ctx.read() as s:
            workspace = get_or_404(s, Workspace, workspace_id)
            self._ctx.authorize("workspace.view", workspace_out(workspace))
            base = select(BookingType).where(BookingType.workspace_id == workspace_id)
            if external_id is not None:
                base = base.where(BookingType.external_id == external_id)
            return paginate(s, base, BookingType, limit=limit, cursor=cursor, convert=booking_type_out)

    def get(self, id: uuid.UUID) -> BookingTypeOut:
        with self._ctx.read() as s:
            booking_type = get_or_404(s, BookingType, id)
            workspace = get_or_404(s, Workspace, booking_type.workspace_id)
            self._ctx.authorize("workspace.view", workspace_out(workspace))
            return booking_type_out(booking_type)

    def create(self, data: BookingTypeIn) -> BookingTypeOut:
        with self._ctx.write() as s:
            issues: list[Issue] = []
            workspace = lookup(s, Workspace, data.workspace_id, ("workspace_id",), issues)
            raise_issues(issues)
            assert workspace is not None
            target = Write(
                op="create", record=None, body=data, changes=frozenset(data.model_fields_set), workspace_id=workspace.id
            )
            self._ctx.authorize("booking_type.write", target)  # M10 spec §3.1
            raise_issues(
                [
                    *validate_field_defs(data.field_defs, self._ctx.plugins.field_types),
                    *field_shape_issues((), data.field_defs, holds_values=lambda _: False, allow_principals=False),
                    *_step_issues(data.minute_step),
                    *_rule_issues(s, workspace.id, data.rules, self._ctx.plugins.rule_kinds),
                    *_stage_issues(s, data.approval_stages, self._ctx.plugins.role_model),
                    *_prototype_issues(s, workspace.id, data.kind, data.prototype, None),
                    *_resource_type_issues(s, data.resource_type_ids),
                ]
            )
            ensure_external_id_free(s, BookingType, data.external_id)
            booking_type = BookingType(
                workspace_id=workspace.id,
                name=data.name,
                color=data.color,
                field_defs=dump_field_defs(data.field_defs),
                blocks=data.blocks.value,
                default_amount=data.default_amount,
                on_conflict=data.on_conflict.value,
                granularity=data.granularity,
                minute_step=data.minute_step,
                rules=_dump_rules(data.rules, self._ctx.plugins.rule_kinds),
                approval=data.approval,
                approval_stages=_dump_stages(data.approval_stages),
                privacy=data.privacy,
                private_label=data.private_label,
                handover=data.handover,
                tentative=data.tentative,
                category=data.category,
                archived=data.archived,
                kind=data.kind,
                prototype=data.prototype,
                resource_type_ids=[str(id) for id in dict.fromkeys(data.resource_type_ids)],
                description=data.description,
                meta=data.metadata,
                external_id=data.external_id,
            )
            s.add(booking_type)
            s.flush()
            out = booking_type_out(booking_type)
            events.created(s, "booking_type", out, workspace_id=workspace.id)
            return out

    def update(self, id: uuid.UUID, patch: BookingTypePatch) -> BookingTypeOut:
        with self._ctx.write() as s:
            booking_type = get_or_404(s, BookingType, id)
            workspace = get_or_404(s, Workspace, booking_type.workspace_id)
            before = booking_type_out(booking_type)
            target = Write(
                op="update",
                record=before,
                body=patch,
                changes=changed_keys(patch.changes(), before),
                workspace_id=workspace.id,
            )
            self._ctx.authorize("booking_type.write", target)  # M10 spec §3.1
            if _publishes(s, booking_type, patch):
                self._ctx.authorize("workspace.view_private", workspace_out(workspace))
            stages_before = stages_of(booking_type.approval_stages, booking_type.approval)
            changes = patch.changes()
            issues: list[Issue] = []
            if "field_defs" in changes and patch.field_defs is not None:
                stored = field_defs(booking_type.field_defs)
                issues.extend(validate_field_defs(patch.field_defs, self._ctx.plugins.field_types, stored))
                held = partial(_holds_values, s, booking_type.id)
                issues.extend(field_shape_issues(stored, patch.field_defs, holds_values=held, allow_principals=False))
                changes["field_defs"] = dump_field_defs(patch.field_defs)
            if patch.minute_step is not None:
                issues.extend(_step_issues(patch.minute_step))
            if patch.rules is not None:
                kinds = self._ctx.plugins.rule_kinds
                issues.extend(_rule_issues(s, booking_type.workspace_id, patch.rules, kinds, booking_type.rules))
                changes["rules"] = _dump_rules(patch.rules, kinds)
            if patch.approval_stages is not None:
                model = self._ctx.plugins.role_model
                issues.extend(_stage_issues(s, patch.approval_stages, model, booking_type.approval_stages))
                changes["approval_stages"] = _dump_stages(patch.approval_stages)
            if patch.resource_type_ids is not None:
                stored_ids = {uuid.UUID(id) for id in booking_type.resource_type_ids or ()}
                issues.extend(_resource_type_issues(s, patch.resource_type_ids, stored_ids))
                changes["resource_type_ids"] = [str(id) for id in dict.fromkeys(patch.resource_type_ids)]
            if changes.keys() & {"kind", "prototype"}:
                if changes.get("prototype") is True and not booking_type.prototype:
                    # Booking writes hold the type FOR KEY SHARE from when they read it, so this waits for those
                    # under way and then sees their bookings; later ones see the prototype (M10 spec §3.6).
                    self._ctx.db.lock_booking_type(s, booking_type.id)
                kind = changes.get("kind", booking_type.kind)
                prototype = changes.get("prototype", booking_type.prototype)
                issues.extend(_prototype_issues(s, booking_type.workspace_id, kind, prototype, booking_type))
            raise_issues(issues)
            if "external_id" in changes:
                ensure_external_id_free(s, BookingType, changes["external_id"], booking_type.id)
            for name, value in changes.items():
                if name in ("blocks", "on_conflict"):
                    value = value.value
                setattr(booking_type, "meta" if name == "metadata" else name, value)
            s.flush()
            out = booking_type_out(booking_type)
            events.updated(s, "booking_type", before, out, workspace_id=booking_type.workspace_id)
            if changes.keys() & {"approval", "approval_stages"}:
                self._restage(s, booking_type, stages_before)
            return out

    def _restage(self, s: OSSession, booking_type: BookingType, stages_before: Sequence[ApprovalStage]) -> None:
        """Move the type's requests whose stage is gone to its first stage: each locked
        by id and read again, with a new version and a `booking.updated` event; those whose stage stays don't move.
        Each series with an occurrence moved gets a new version and a `series.updated` event too, its stage as it was
        under the type's stages before the change (`stages_before`), so that its approvers hear of it once, not once
        per occurrence (`series.requested`)."""
        keys = [stage.key for stage in stages_of(booking_type.approval_stages, booking_type.approval)]
        requested = Booking.status == BookingStatus.REQUESTED.value
        gone = or_(Booking.approval_stage.is_(None), Booking.approval_stage.not_in(keys))
        query = select(Booking.id, Booking.series_id).where(Booking.booking_type_id == booking_type.id, requested, gone)
        found = list(s.execute(query).all())
        if not found:
            return
        series_ids = sorted({series_id for _, series_id in found if series_id is not None})
        for series_id in series_ids:  # the lock order: a series, then bookings
            self._ctx.db.lock_series(s, series_id)
        ids = sorted(id for id, _ in found)
        self._ctx.db.lock_bookings(s, ids)
        now = self._ctx.now()
        fresh_series = select(BookingSeries).where(BookingSeries.id.in_(series_ids))
        all_series = list(s.scalars(fresh_series.execution_options(populate_existing=True)))
        was = series_stages(s, series_ids, now, stages_before)
        defs = field_defs(booking_type.field_defs)
        series_before = {x.id: series_out(x, defs, stage=was[x.id]) for x in all_series}
        moved: set[uuid.UUID] = set()
        fresh = select(Booking).where(Booking.id.in_(ids)).execution_options(populate_existing=True)
        for booking in sorted(s.scalars(fresh), key=lambda b: b.id):
            if booking.status != BookingStatus.REQUESTED.value or booking.approval_stage in keys:
                continue  # it changed before the lock
            before = booking_out(booking)
            booking.approval_stage = keys[0]
            booking.version += 1
            s.flush()
            known = of_booking(s, booking)
            events.updated(
                s, "booking", before, booking_out(booking), workspace_id=booking.workspace_id, facts=pair(known, known)
            )
            if booking.series_id is not None:
                moved.add(booking.series_id)
        stages_after = series_stages(s, sorted(moved), now)
        for series in sorted((x for x in all_series if x.id in moved), key=lambda x: x.id):
            series.version += 1
            s.flush()
            known = of_series(s, series)
            after = series_out(series, defs, stage=stages_after[series.id])
            events.updated(
                s, "series", series_before[series.id], after, workspace_id=series.workspace_id, facts=pair(known, known)
            )

    def copy(self, id: uuid.UUID, data: BookingTypeCopyIn) -> BookingTypeOut:
        """A new booking type with every property of the original but those `data` gives, and `prototype` false
        (M10 spec §3.6). Its quotas aren't copied."""
        with self._ctx.write() as s:
            original = get_or_404(s, BookingType, id)
            get_or_404(s, Workspace, original.workspace_id)
            given = data.model_fields_set
            target = Write(
                op="copy",
                record=booking_type_out(original),
                body=data,
                changes=frozenset(given),
                workspace_id=original.workspace_id,
            )
            self._ctx.authorize("booking_type.write", target)  # M10 spec §3.1, §3.6
            if data.field_defs is not None:
                raise_issues(
                    [
                        *validate_field_defs(data.field_defs, self._ctx.plugins.field_types),
                        *field_shape_issues((), data.field_defs, holds_values=lambda _: False, allow_principals=False),
                    ]
                )
            ensure_external_id_free(s, BookingType, data.external_id)
            kept = {
                c.key: deep.deepcopy(getattr(original, c.key))
                for c in sa.inspect(BookingType).column_attrs
                if c.key not in _NOT_COPIED
            }
            booking_type = BookingType(**kept, prototype=False, external_id=data.external_id)
            booking_type.name = data.name
            for name in ("color", "archived", "tentative"):
                if getattr(data, name) is not None:
                    setattr(booking_type, name, getattr(data, name))
            if "category" in given:
                booking_type.category = data.category
            if "default_amount" in given:
                booking_type.default_amount = data.default_amount
            if data.field_defs is not None:
                booking_type.field_defs = dump_field_defs(data.field_defs)
            s.add(booking_type)
            s.flush()
            out = booking_type_out(booking_type)
            events.created(s, "booking_type", out, workspace_id=booking_type.workspace_id)
            return out

    def delete(self, id: uuid.UUID) -> None:
        with self._ctx.write() as s:
            booking_type = get_or_404(s, BookingType, id)
            workspace = get_or_404(s, Workspace, booking_type.workspace_id)
            target = Write(op="delete", record=booking_type_out(booking_type), workspace_id=workspace.id)
            self._ctx.authorize("booking_type.write", target)  # M10 spec §3.1
            if _publishes_quotas(Visibility(self._ctx, s), s, booking_type):
                self._ctx.authorize("workspace.view_private", workspace_out(workspace))
            self._ctx.db.lock_booking_type(s, id)  # bookings being made of it end first, and are found then
            if s.scalar(select(Booking.id).where(Booking.booking_type_id == id).limit(1)) is not None:
                raise InUse("bookings still use this booking type", code="booking_type.in_use")
            if s.scalar(select(BookingSeries.id).where(BookingSeries.booking_type_id == id).limit(1)) is not None:
                raise InUse("a series still uses this booking type", code="booking_type.in_use")
            self._forget_days(s, booking_type)
            events.deleted(s, "booking_type", booking_type_out(booking_type), workspace_id=booking_type.workspace_id)
            s.delete(booking_type)

    def _forget_days(self, s: OSSession, booking_type: BookingType) -> None:
        """Take the days on which quotas count the type, or once did, out of them (`Quota.counted_days`): it has no
        bookings any more, and going back to a version that knows no such days is refused while a quota has some."""
        key, here = str(booking_type.id), select(Quota).where(Quota.workspace_id == booking_type.workspace_id)
        dated = [quota.id for quota in s.scalars(here) if key in quota.counted_days]
        self._ctx.db.lock_quotas(s, dated)
        locked = here.where(Quota.id.in_(dated)).order_by(Quota.id).execution_options(populate_existing=True)
        for quota in s.scalars(locked).all():
            before = quota_out(quota)
            quota.counted_days = {id: days for id, days in quota.counted_days.items() if id != key}
            s.flush()
            events.updated(s, "quota", before, quota_out(quota), workspace_id=quota.workspace_id)


def _publishes(s: OSSession, booking_type: BookingType, patch: BookingTypePatch) -> bool:
    """Whether the change shows private data to more users (M3 spec §4.8): making the type public; making a field
    public or removing a private one, since adding it back as public would show the stored values; or adding a public
    field under a key that the type's bookings or series still hold values for, from a field removed before."""
    if patch.privacy == "public" and booking_type.privacy == "private":
        return True
    if patch.field_defs is None:
        return False
    stored = field_defs(booking_type.field_defs)
    new = {d.key: d for d in patch.field_defs}
    if any(d.private and (d.key not in new or not new[d.key].private) for d in stored):
        return True
    defined = {d.key for d in stored}
    added = [d.key for d in patch.field_defs if not d.private and d.key not in defined]
    return bool(added) and _holds_values(s, booking_type.id, added)


def _publishes_quotas(visibility: Visibility, s: OSSession, booking_type: BookingType) -> bool:
    """Whether deleting the type leaves a quota with days on which it was the only private type counted, now or once:
    every subject's numbers of them would show (M3 spec §4.5), as if the type were made public (§4.8)."""
    if booking_type.privacy != "private":
        return False
    quotas = s.scalars(select(Quota).where(Quota.workspace_id == booking_type.workspace_id))
    counting = [quota_out(quota) for quota in quotas if str(booking_type.id) in quota.counted_type_ids]
    return any(visibility.publishes_quota(quota, _without(quota, booking_type.id)) for quota in counting)


def _without(quota: QuotaOut, type_id: uuid.UUID) -> QuotaOut:
    """The quota as if it had never counted the type."""
    return quota.model_copy(
        update={
            "booking_type_ids": [id for id in quota.booking_type_ids if id != type_id],
            "counted_days": [days for days in quota.counted_days if days.booking_type_id != type_id],
        }
    )


def _holds_values(s: OSSession, type_id: uuid.UUID, keys: Sequence[str]) -> bool:
    """Whether a booking or a series of the type holds a value under one of `keys`."""
    for model in (Booking, BookingSeries):
        held = or_(*(model.fields[key].as_string().is_not(None) for key in keys))
        if s.scalar(select(model.id).where(model.booking_type_id == type_id, held).limit(1)) is not None:
            return True
    return False


# --- rules ----------------------------------------------------------------------------------------------------------


def type_rules(booking_type: BookingType) -> TypeRules:
    """A stored type's granularity, step and rules, as the engine checks them. Kinds it doesn't know are skipped."""
    rules = [rule for item in booking_type.rules if (rule := _rule(item)) is not None]
    return TypeRules(Granularity(booking_type.granularity), booking_type.minute_step, tuple(rules))


def _rule(item: Mapping[str, Any]) -> Rule | None:
    on_violation = OnViolation(item.get("on_violation", "reject"))
    limit = frozenset(str(id) for id in item.get("resource_ids") or ())  # M10 spec §3.7
    match item.get("kind"):
        case "duration":
            return DurationRule(_duration(item.get("min")), _duration(item.get("max")), on_violation, limit)
        case "notice":
            return NoticeRule(_duration(item.get("min")), _duration(item.get("max")), on_violation, limit)
        case "working_time":
            return WorkingTimeRule(Scope(item.get("scope", "entire")), on_violation, limit)
        case "overlap":
            return OverlapRule(frozenset(str(id) for id in item.get("booking_type_ids") or ()), on_violation, limit)
        case "concurrent":
            scope: object = item.get("scope", "group")
            by_field = cast(Mapping[str, object], scope) if isinstance(scope, dict) else None
            field = None if by_field is None else str(by_field.get("field"))
            counted = frozenset(str(id) for id in item.get("booking_type_ids") or ())
            where = "field" if by_field is not None else str(cast(str, scope))
            return ConcurrentRule(int(item.get("max", 0)), where, field, counted, on_violation, limit)
        case "allowed_users":
            return AllowedUsersRule(
                str(item.get("field", "")), str(item.get("if_empty", "anyone")), on_violation, limit
            )
        case "plugin":
            return PluginRule(str(item.get("name", "")), item.get("params") or {}, on_violation, limit)
        case _:
            return None


def _duration(text: str | None) -> Duration | None:
    return None if text is None else parse_duration(text)


def _dump_rules(rules: Sequence[RuleIn], kinds: Mapping[str, RuleKind]) -> list[dict[str, Any]]:
    return [_dump_rule(rule, kinds) for rule in rules]


def _stored_rule(rule: RuleIn) -> dict[str, Any]:
    """The rule as JSON, as stored: `resource_ids` only when it limits the rule (M10 spec §3.7), so a type without
    limits stores its rules as before and compares equal to them."""
    item = rule.model_dump(mode="json")
    if not item.get("resource_ids"):
        item.pop("resource_ids", None)
    return item


def _dump_rule(rule: RuleIn, kinds: Mapping[str, RuleKind]) -> dict[str, Any]:
    """The rule as stored: a plugin rule's params as its kind's model gives them (M4 spec §8). Without the kind, or with
    params it now refuses, the rule was sent back as stored (`_rule_issues`) and stays as it is."""
    item = _stored_rule(rule)
    kind = kinds.get(rule.name) if isinstance(rule, PluginRuleIn) else None
    if kind is not None:
        with contextlib.suppress(ValidationError):
            item["params"] = _model_params(kind, item["params"])
    return item


def _model_params(kind: RuleKind, params: dict[str, Any]) -> dict[str, Any]:
    """`params` as the kind's model gives them, by alias, if the model takes that form back; else as sent, which it
    took. A model with a computed field, or aliases it doesn't dump by, may not take its own dump, and params it
    refuses would make the rule `rule.unavailable` on every booking."""
    given = kind.params.model_validate(params).model_dump(mode="json", by_alias=True)
    try:
        kind.params.model_validate(given)
    except ValidationError:
        return params
    return given


def _step_issues(minute_step: int) -> list[Issue]:
    if MINUTES_PER_DAY % minute_step:
        return [Issue("value.invalid", ("minute_step",), {"reason": "not_a_divisor"})]
    return []


def _rule_issues(
    s: OSSession,
    workspace_id: uuid.UUID,
    rules: Sequence[RuleIn],
    kinds: Mapping[str, RuleKind],
    stored: Sequence[Mapping[str, Any]] = (),
) -> list[Issue]:
    """Durations and notices need `min` or `max`, `min` not longer than `max`; overlap types are of this workspace;
    plugin rules are of an active kind, with params its model takes (M4 spec §8). A plugin rule, or a `concurrent`
    rule's field scope, sent back as stored passes as it is, so a type whose plugin or field is gone can still be
    edited."""
    issues: list[Issue] = []
    named = {id for rule in rules if isinstance(rule, OverlapRuleIn | ConcurrentRuleIn) for id in rule.booking_type_ids}
    found: set[uuid.UUID] = set()
    if named:
        found.update(
            s.scalars(select(BookingType.id).where(BookingType.workspace_id == workspace_id, BookingType.id.in_(named)))
        )
    for index, rule in enumerate(rules):
        if isinstance(rule, DurationRuleIn | NoticeRuleIn):
            if rule.min is None and rule.max is None:
                issues.append(Issue("value.invalid", ("rules", index), {"reason": "min_or_max_required"}))
            elif (
                rule.min is not None
                and rule.max is not None
                and not not_longer(parse_duration(rule.min), parse_duration(rule.max))
            ):
                issues.append(Issue("value.invalid", ("rules", index, "max"), {"reason": "shorter_than_min"}))
        elif isinstance(rule, OverlapRuleIn | ConcurrentRuleIn):
            scope = rule.scope if isinstance(rule, ConcurrentRuleIn) else None
            sent_back = _stored_rule(rule) in stored
            if isinstance(scope, FieldScope) and not sent_back and not _scope_field_exists(s, scope.field):
                path = ("rules", index, "scope", "field")
                issues.append(Issue("value.invalid", path, {"reason": "scope_field_type"}))
            issues.extend(
                Issue("reference.not_found", ("rules", index, "booking_type_ids", position), {"id": str(id)})
                for position, id in enumerate(rule.booking_type_ids)
                if id not in found
            )
        elif isinstance(rule, AllowedUsersRuleIn):
            if _stored_rule(rule) not in stored and not _principals_field_exists(s, rule.field):
                path = ("rules", index, "field")
                issues.append(Issue("value.invalid", path, {"reason": "not_a_principals_field"}))
        elif isinstance(rule, PluginRuleIn) and _stored_rule(rule) not in stored:
            issues.extend(_plugin_rule_issues(rule, index, kinds))
    return [*issues, *_limit_issues(s, rules, stored)]


def _limit_issues(s: OSSession, rules: Sequence[RuleIn], stored: Sequence[Mapping[str, Any]]) -> list[Issue]:
    """Rules limited to resources (M10 spec §3.7): each named resource the tenant has, unless a stored rule already
    named it (one deleted since still saves); no two limited rules of a kind (a plugin's: of a name) sharing a
    resource, reported at the later one."""
    issues: list[Issue] = []
    known = {str(id) for item in stored for id in item.get("resource_ids") or ()}
    named = {id for rule in rules for id in rule.resource_ids if str(id) not in known}
    found = set(s.scalars(select(Resource.id).where(Resource.id.in_(named)))) if named else set[uuid.UUID]()
    for index, rule in enumerate(rules):
        issues.extend(
            Issue("reference.not_found", ("rules", index, "resource_ids", position), {"id": str(id)})
            for position, id in enumerate(rule.resource_ids)
            if id in named and id not in found
        )
    seen: dict[tuple[str, uuid.UUID], int] = {}
    for index, rule in enumerate(rules):
        kind = f"plugin:{rule.name}" if isinstance(rule, PluginRuleIn) else rule.kind
        earlier = next((seen[(kind, id)] for id in rule.resource_ids if (kind, id) in seen), None)
        if earlier is not None:
            params = {"reason": "overlapping_resources", "rule": earlier}
            issues.append(Issue("value.invalid", ("rules", index, "resource_ids"), params))
        for id in rule.resource_ids:
            seen.setdefault((kind, id), index)
    return issues


def _dump_stages(stages: Sequence[ApprovalStageIn]) -> list[dict[str, Any]]:
    return [stage.model_dump(mode="json") for stage in stages]


def _stage_issues(
    s: OSSession, stages: Sequence[ApprovalStageIn], model: RoleModel, stored: Sequence[Mapping[str, Any]] = ()
) -> list[Issue]:
    """Each key once; a permission stage names a permission of the role model (the core's or an active plugin's); a
    field stage, a `principals` field of some resource type (M8 spec §3.2). A stage sent back as stored passes as it
    is, so a type whose plugin or field is gone can still be edited."""
    issues: list[Issue] = []
    seen: set[str] = set()
    known = frozenset(model.permissions)
    for index, stage in enumerate(stages):
        if stage.key in seen:
            issues.append(Issue("value.invalid", ("approval_stages", index, "key"), {"reason": "duplicate"}))
        seen.add(stage.key)
        if stage.model_dump(mode="json") in stored:
            continue
        path = ("approval_stages", index, "approvers")
        if isinstance(stage.approvers, FieldApprovers):
            if not _approver_field_exists(s, stage.approvers.field):
                issues.append(Issue("value.invalid", (*path, "field"), {"reason": "stage_field_type"}))
        elif stage.approvers.permission not in known:
            issues.append(Issue("value.invalid", (*path, "permission"), {"reason": "unknown_permission"}))
    return issues


def _resource_type_issues(s: OSSession, ids: Sequence[uuid.UUID], stored: Collection[uuid.UUID] = ()) -> list[Issue]:
    """`reference.not_found` at `resource_type_ids.<i>` for each listed resource type the tenant doesn't have (M10 spec
    §3.6). Ids the type already lists aren't checked again, so a type deleted since doesn't stop other changes."""
    wanted = {index: id for index, id in enumerate(ids) if id not in stored}
    if not wanted:
        return []
    found = set(s.scalars(select(ResourceType.id).where(ResourceType.id.in_(set(wanted.values())))))
    return [
        Issue("reference.not_found", ("resource_type_ids", index), {"id": str(id)})
        for index, id in wanted.items()
        if id not in found
    ]


def _approver_field_exists(s: OSSession, key: str) -> bool:
    """Whether some resource type of the tenant has a `principals` or a `resource` field `key`: what a field stage may
    name (M8 spec §3.2, M10 spec §3.5)."""
    wanted = (FieldType.PRINCIPALS, FieldType.RESOURCE)
    for kind in s.scalars(select(ResourceType)):
        if any(d.key == key and d.type in wanted for d in field_defs(kind.field_defs)):
            return True
    return False


def _principals_field_exists(s: OSSession, key: str) -> bool:
    """Whether some resource type of the tenant has a `principals` field `key`: what an `allowed_users` rule may
    name."""
    for kind in s.scalars(select(ResourceType)):
        if any(d.key == key and d.type == FieldType.PRINCIPALS for d in field_defs(kind.field_defs)):
            return True
    return False


def _scope_field_exists(s: OSSession, key: str) -> bool:
    """Whether some resource type of the tenant has a `select` or `text` field `key`: what a `concurrent` rule's field
    scope may name (M8 spec §2.4)."""
    for kind in s.scalars(select(ResourceType)):
        if any(d.key == key and d.type in (FieldType.SELECT, FieldType.TEXT) for d in field_defs(kind.field_defs)):
            return True
    return False


def _plugin_rule_issues(rule: PluginRuleIn, index: int, kinds: Mapping[str, RuleKind]) -> list[Issue]:
    kind = kinds.get(rule.name)
    if kind is None:
        return [Issue("rule.unknown_kind", ("rules", index, "name"), {"name": rule.name})]
    found = model_issues(kind.params, rule.params, ("rules", index, "params"))
    # As stored, the rule must still be one: the model's params as JSON of at most 4 KiB, read back by every response.
    return found or model_issues(PluginRuleIn, _dump_rule(rule, kinds), ("rules", index))


def _prototype_issues(
    s: OSSession, workspace_id: uuid.UUID, kind: str, prototype: bool, own: BookingType | None
) -> list[Issue]:
    """A prototype (M10 spec §3.6) has a kind, is the only one of its kind in the workspace, and has no bookings or
    series; a type a prototype quota counts stays one."""
    issues: list[Issue] = []
    at = ("prototype",)
    if prototype and not kind:
        issues.append(Issue("value.invalid", at, {"reason": "prototype_kind"}))
    if prototype and kind:
        others = select(BookingType.id).where(
            BookingType.workspace_id == workspace_id, BookingType.kind == kind, BookingType.prototype.is_(True)
        )
        if own is not None:
            others = others.where(BookingType.id != own.id)
        if s.scalar(others.limit(1)) is not None:
            issues.append(Issue("value.invalid", at, {"reason": "prototype_taken"}))
    if own is not None and prototype and not own.prototype:
        for model in (Booking, BookingSeries):
            if s.scalar(select(model.id).where(model.booking_type_id == own.id).limit(1)) is not None:
                issues.append(Issue("value.invalid", at, {"reason": "prototype_in_use"}))
                break
    if own is not None and own.prototype and not prototype:
        counting = s.scalars(select(Quota).where(Quota.workspace_id == workspace_id, Quota.prototype.is_(True)))
        if any(str(own.id) in q.booking_type_ids for q in counting):
            issues.append(Issue("value.invalid", at, {"reason": "prototype_quota"}))
    return issues


_NOT_COPIED = frozenset({"id", "tenant_id", "external_id", "prototype", "created_at", "updated_at"})
"""A copy's own columns (M10 spec §3.6); it takes every other from the original."""

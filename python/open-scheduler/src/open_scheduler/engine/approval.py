"""Approval in stages (M8 spec §3.1, §3.2): a booking type's stages, where a request is among them, and the users and
groups a `principals` field names. Plain functions; the service asks them."""

import uuid
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Final, cast

__all__ = [
    "IMPLICIT_STAGE",
    "ApprovalStage",
    "field_principals",
    "named",
    "next_stage",
    "referenced_ids",
    "stage_at",
    "stages_of",
]


@dataclass(frozen=True, slots=True)
class ApprovalStage:
    """One stage: its `key` and `label`, and who approves it: the holders of `permission`, or the principals of the
    `principals` field `field` on the booking's resources. Exactly one of the two is set."""

    key: str
    label: str | None
    permission: str | None
    field: str | None


IMPLICIT_STAGE: Final = ApprovalStage("approval", None, "booking.approve", None)
"""The one stage of a type without stages: M2's approval, by `booking.approve`'s holders."""


def stages_of(raw: Sequence[Mapping[str, Any]], approval: str) -> tuple[ApprovalStage, ...]:
    """A type's stages, as stored, in order: the implicit one when it has none. Stages are kept whatever the type's
    `approval` is, and count only while it's `required`."""
    if approval != "required" or not raw:
        return (IMPLICIT_STAGE,)
    stages: list[ApprovalStage] = []
    for item in raw:
        approvers = cast(Mapping[str, Any], item.get("approvers") or {})
        stages.append(
            ApprovalStage(item["key"], item.get("label"), approvers.get("permission"), approvers.get("field"))
        )
    return tuple(stages)


def stage_at(stages: Sequence[ApprovalStage], key: str | None) -> tuple[int, ApprovalStage]:
    """The stage a request waits at, with its index: the one of `key`, or the first when the key is gone or None."""
    for index, stage in enumerate(stages):
        if stage.key == key:
            return index, stage
    return 0, stages[0]


def next_stage(stages: Sequence[ApprovalStage], key: str | None) -> ApprovalStage | None:
    """The stage after the one at `key` (as `stage_at` finds it), or None after the last."""
    index, _ = stage_at(stages, key)
    return stages[index + 1] if index + 1 < len(stages) else None


def _reserved(id: str) -> bool:
    """The library's own user ids, as `hooks.reserved_user_id` says (the engine imports nothing outside itself)."""
    return id == "open-scheduler" or id.startswith(("open-scheduler:", "plugin:"))


def field_principals(values: Iterable[object]) -> tuple[frozenset[str], frozenset[str]]:
    """The user ids and the group ids a `principals` field holds over several resources: their values, as stored.
    Values of a wrong shape, entries that aren't principals and the library's own user ids are left out."""
    users: set[str] = set()
    groups: set[str] = set()
    for value in values:
        if not isinstance(value, list):
            continue
        for entry in cast(list[object], value):
            if not isinstance(entry, dict):
                continue
            item = cast(dict[str, object], entry)
            kind, id = item.get("kind"), item.get("id")
            if not isinstance(id, str) or not id or set(item) != {"kind", "id"}:
                continue
            if kind == "user" and not _reserved(id):
                users.add(id)
            elif kind == "group":
                groups.add(id)
    return frozenset(users), frozenset(groups)


def approver_fields(fields: Mapping[str, object] | None, field_defs: object) -> dict[str, object]:
    """A resource's fields as a field stage reads them (M10 spec §3.5): a single value counts as a reference only under
    a `resource` field of the resource's own type (`field_defs`, as stored), so a text that happens to hold a row's id
    names no one. Lists (principals) stay as they are."""
    defs = cast(list[object], field_defs) if isinstance(field_defs, list) else []
    keys = {
        cast(dict[str, object], d).get("key")
        for d in defs
        if isinstance(d, dict) and cast(dict[str, object], d).get("type") == "resource"
    }
    return {k: v for k, v in (fields or {}).items() if not isinstance(v, str) or k in keys}


def referenced_ids(values: Iterable[object]) -> frozenset[uuid.UUID]:
    """The resources a field stage's field references on several resources (M10 spec §3.5): its values that are a
    resource's id, as a `resource` field holds them. Lists (principals) and anything else are left out; their
    users approve in their stead."""
    found: set[uuid.UUID] = set()
    for value in values:
        if isinstance(value, str):
            try:
                found.add(uuid.UUID(value))
            except ValueError:
                continue
    return frozenset(found)


def named(users: frozenset[str], groups: frozenset[str], user_id: str, user_groups: Iterable[str]) -> bool:
    """Whether the user is among the principals: by id, or through one of their groups."""
    return user_id in users or any(group in groups for group in user_groups)

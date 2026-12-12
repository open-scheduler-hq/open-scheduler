"""The rule kinds that read the workspace (M8 spec §2.3–§2.5), checked by the built-in rules check through
`BookingCheck.read`. `concurrent`: at most `max` resources of a scope busy at once; its findings name no booking and no
person: only the limit, the first moment over it and the scope's name, when the reader may see it. `allowed_users`:
the booking's user must be named in a `principals` field of each of its resources that has it."""

from collections.abc import Mapping, Sequence

from ..engine.concurrency import first_excess
from ..engine.fields import FieldDef, FieldType
from ..engine.intervals import Interval
from ..engine.rules import (
    AllowedUsersRule,
    ConcurrentRule,
    OnViolation,
    Violation,
    added_time,
    allowed_users_refusal,
    unavailable_rule,
)
from ..engine.types import BookingSpec
from .read import ReadNode, WorkspaceRead
from .spec import BookingCheck

__all__ = ["allowed_users_violations", "concurrent_violations"]


def _subtree(nodes: Sequence[ReadNode], parent: str | None) -> set[str]:
    """The resources under `parent` at any depth; at the top level (None), only the top-level resources."""
    if parent is None:
        return {n.resource_id for n in nodes if n.parent_id is None and n.resource_id is not None}
    children: dict[str | None, list[ReadNode]] = {}
    for node in nodes:
        children.setdefault(node.parent_id, []).append(node)
    found: set[str] = set()
    stack = [parent]
    while stack:
        for child in children.get(stack.pop(), ()):
            if child.resource_id is not None:
                found.add(child.resource_id)
            stack.append(child.id)
    return found


def _values(value: object) -> list[str]:
    """A scope field's value as the values it shares: a text or one option, or each option of a multiple select; a
    value of a wrong shape or an empty one shares nothing."""
    if isinstance(value, str):
        return [value] if value else []
    if isinstance(value, list):
        return [v for v in value if isinstance(v, str) and v]  # pyright: ignore[reportUnknownVariableType]
    return []


def _label(definition: FieldDef, value: str) -> str | None:
    if definition.private:
        return None
    if definition.type == FieldType.SELECT:
        return next((o.label for o in definition.options or () if o.value == value), value)
    return value


def _node_name(read: WorkspaceRead, node: ReadNode) -> str | None:
    """A group's name: its label, or for a resource node holding others (a lab with its instruments) the resource's
    name."""
    if node.resource_id is None:
        return node.label
    parent = read.resources([node.resource_id]).get(node.resource_id)
    return None if parent is None else parent.name


Scope = tuple[set[str], str | None]  # the resources of a scope, and its name (None: unnamed)


def _scopes(read: WorkspaceRead, rule: ConcurrentRule, resource: str) -> list[Scope]:
    """The scopes the rule checks `resource` in: one, or for a multiple select one per value; none when the resource
    has no value of the scope's field. A resource outside the tree is a scope of its own."""
    nodes = read.nodes()
    placed = {n.resource_id: n for n in nodes if n.resource_id is not None}
    node = placed.get(resource)
    if node is None:
        return [({resource}, None)]
    if rule.scope == "workspace":
        return [(set(placed), None)]
    if rule.scope == "group":
        parent = next((n for n in nodes if n.id == node.parent_id), None)
        return [(_subtree(nodes, node.parent_id), None if parent is None else _node_name(read, parent))]
    key = rule.field or ""
    resources = read.resources(list(placed))
    kinds = read.resource_types()
    own = resources.get(resource)
    if own is None:
        return []
    definition = next((d for d in kinds[own.resource_type_id].field_defs if d.key == key), None)
    if definition is None or definition.type not in (FieldType.SELECT, FieldType.TEXT):
        return []
    scopes: list[Scope] = []
    for value in _values(own.fields.get(key)):
        members = {
            r.id
            for r in resources.values()
            if any(d.key == key for d in kinds[r.resource_type_id].field_defs) and value in _values(r.fields.get(key))
        }
        scopes.append((members, _label(definition, value)))
    return scopes


def _window(added: Mapping[str, list[Interval]]) -> Interval | None:
    spans = [interval for intervals in added.values() for interval in intervals]
    if not spans:
        return None
    return min(start for start, _ in spans), max(end for _, end in spans)


def concurrent_violations(check: BookingCheck, index: int, rule: ConcurrentRule) -> list[Violation]:
    """The candidate's resources that the change makes exceed the limit in one of their scopes, one finding each, at
    `("resources", position)`. Only the workspace's active bookings of the counted types count (the candidate's stored
    version left out), and the candidate always counts, on each of its resources in the scope."""
    read = check.read
    candidate, stored = check.candidate, check.stored
    if read is None:
        return unavailable_rule(rule, candidate, stored)
    added = {r: spans for r, spans in added_time(candidate, stored).items() if spans}
    window = _window(added)
    if window is None:
        return []
    counted = sorted(rule.booking_type_ids or {candidate.booking_type_id})
    reject = rule.on_violation is OnViolation.REJECT
    whole: list[Interval] = [(candidate.start, candidate.end)]
    mine = {a.resource_id for a in candidate.allocations}
    found: list[Violation] = []
    busy_cache: dict[frozenset[str], Mapping[str, list[Interval]]] = {}
    for position, allocation in enumerate(candidate.allocations):
        resource = allocation.resource_id
        if resource not in added:
            continue
        for members, name in _scopes(read, rule, resource):
            key = frozenset(members)
            if key not in busy_cache:
                busy_cache[key] = _busy(read, window, members, counted, candidate.id)
            others = busy_cache[key]
            on = {r: whole for r in mine & members}
            at = first_excess(others, on, resource, added[resource], rule.max)
            if at is not None:
                params: dict[str, object] = {"max": rule.max, "at": at, "scope": name}
                found.append(Violation("booking.concurrent_limit", reject, params, ("resources", position), True))
                break
    return found


def _busy(
    read: WorkspaceRead, window: Interval, members: set[str], counted: list[str], candidate: str
) -> dict[str, list[Interval]]:
    """Each member's time under the counted active bookings of the workspace in `window`, the candidate left out."""
    busy: dict[str, list[Interval]] = {}
    bookings = read.bookings(window[0], window[1], resource_ids=sorted(members), booking_type_ids=counted)
    for booking in bookings:
        if booking.id == candidate:
            continue
        for allocation in booking.allocations:
            if allocation.resource_id in members:
                busy.setdefault(allocation.resource_id, []).append((booking.start, booking.end))
    return busy


def _who(booking: BookingSpec) -> str | None:
    return booking.booked_for or booking.created_by


def allowed_users_violations(check: BookingCheck, index: int, rule: AllowedUsersRule) -> list[Violation]:
    """Each resource of the booking that the rule refuses its user, at `("resources", position)` with its id (M8 spec
    §2.5). Only on a create, or an update that changes the resources, the type or the user (M3 spec §2.2)."""
    read = check.read
    candidate, stored = check.candidate, check.stored
    if read is None:
        return unavailable_rule(rule, candidate, stored)
    if stored is not None and (
        stored.booking_type_id == candidate.booking_type_id
        and _who(stored) == _who(candidate)
        and {a.resource_id for a in stored.allocations} == {a.resource_id for a in candidate.allocations}
    ):
        return []
    user = _who(candidate)
    groups = read.user_groups(user) if user is not None else ()
    resources = read.resources([a.resource_id for a in candidate.allocations])
    kinds = read.resource_types()
    reject = rule.on_violation is OnViolation.REJECT
    found: list[Violation] = []
    for position, allocation in enumerate(candidate.allocations):
        resource = resources.get(allocation.resource_id)
        kind = None if resource is None else kinds.get(resource.resource_type_id)
        if resource is None or kind is None:
            continue
        refused = allowed_users_refusal(rule, kind.field_defs, resource.fields, user or "", groups)
        if refused:
            params = {"resource_id": allocation.resource_id}
            found.append(Violation("booking.not_allowed_user", reject, params, ("resources", position), True))
    return found

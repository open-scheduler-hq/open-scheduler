"""Workspace tree operations (spec §2.2): dense sibling positions, moves without cycles, subtree deletes, and trees at
most 20 levels deep (a root is level 1), so the walks up and down a tree stay short.

Every write to a tree first locks its workspace's row, then reads what it changes: writes to one tree take turns, so
positions stay dense and a resource is added once, on PostgreSQL too.
"""

import uuid
from collections.abc import Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Final

from sqlalchemy import ColumnElement, Integer, delete, func, literal_column, select
from sqlalchemy.orm import aliased
from sqlalchemy.orm.util import identity_key

from ..engine.fields import Issue
from ..errors import InUse, NotFound, ValidationFailed
from ..hooks import Write
from ..schemas import NodeIn, NodeOut, NodePatch
from ..storage.models import Booking, BookingResource, Resource, Workspace, WorkspaceNode
from ..storage.tenant import OSSession
from . import events
from .batches import in_batches
from .context import Context, get_or_404, lookup, raise_issues
from .convert import node_out, workspace_out
from .write_targets import changed_keys

__all__ = ["MAX_DEPTH", "Nodes", "record_moves", "tree_outs"]

MAX_DEPTH: Final = 20


def _under(parent_id: uuid.UUID | None) -> ColumnElement[bool]:
    return WorkspaceNode.parent_id.is_(None) if parent_id is None else WorkspaceNode.parent_id == parent_id


def _children(s: OSSession, workspace_id: uuid.UUID, parent_id: uuid.UUID | None) -> list[WorkspaceNode]:
    statement = select(WorkspaceNode).where(WorkspaceNode.workspace_id == workspace_id, _under(parent_id))
    return list(s.scalars(statement.order_by(WorkspaceNode.position, WorkspaceNode.id)))


def _check_parent(
    s: OSSession, workspace_id: uuid.UUID, parent_id: uuid.UUID | None, issues: list[Issue]
) -> WorkspaceNode | None:
    if parent_id is None:
        return None
    parent = lookup(s, WorkspaceNode, parent_id, ("parent_id",), issues)
    if parent is not None and parent.workspace_id != workspace_id:
        issues.append(Issue("node.parent_other_workspace", ("parent_id",)))
    return parent


def _depth(s: OSSession, node: WorkspaceNode) -> int:
    """How deep the node is (a root: 1), counting up to one level past `MAX_DEPTH`: up the ancestors the session holds
    (those an import just made), then the rest in one query."""
    depth, current = 1, node.parent_id
    while current is not None and depth <= MAX_DEPTH:
        held = s.identity_map.get(identity_key(WorkspaceNode, current))
        if not isinstance(held, WorkspaceNode):
            return depth + _levels(s, current)
        depth, current = depth + 1, held.parent_id
    return depth


def _levels(s: OSSession, node_id: uuid.UUID) -> int:
    """How deep the node is (a root: 1), in one query, counting up to one level past `MAX_DEPTH`."""
    up = (
        select(WorkspaceNode.id, WorkspaceNode.parent_id, literal_column("1", Integer).label("level"))
        .where(WorkspaceNode.id == node_id)
        .cte("up", recursive=True)
    )
    parent = aliased(WorkspaceNode)
    up = up.union_all(
        select(parent.id, parent.parent_id, up.c.level + 1).where(parent.id == up.c.parent_id, up.c.level <= MAX_DEPTH)
    )
    return s.scalar(select(func.max(up.c.level))) or 1


def _too_deep() -> ValidationFailed:
    return ValidationFailed([Issue("node.too_deep", ("parent_id",), {"max": MAX_DEPTH})])


@dataclass
class _Parent:
    """Where new nodes go: how deep it is (the root: 0), how many children it has, and what's wrong with it."""

    depth: int
    children: int
    issues: list[Issue]

    @classmethod
    def read(cls, s: OSSession, workspace_id: uuid.UUID, id: uuid.UUID | None) -> "_Parent":
        issues: list[Issue] = []
        node = _check_parent(s, workspace_id, id, issues)
        if issues:
            return cls(0, 0, issues)
        count = select(func.count()).where(WorkspaceNode.workspace_id == workspace_id, _under(id))
        return cls(0 if node is None else _depth(s, node), s.scalar(count) or 0, issues)


def _insert_at(siblings: list[WorkspaceNode], position: int | None) -> int:
    """Make room among `siblings` (the node itself excluded) and return the dense position to use."""
    target = len(siblings) if position is None else min(position, len(siblings))
    for sibling in siblings:
        if sibling.position >= target:
            sibling.position += 1
    return target


def _close_gap(siblings: list[WorkspaceNode], removed_position: int, count: int = 1) -> None:
    for sibling in siblings:
        if sibling.position > removed_position:
            sibling.position -= count


class Nodes:
    def __init__(self, ctx: Context) -> None:
        self._ctx = ctx

    def hold(self, workspace_ids: Collection[uuid.UUID]) -> None:
        """Inside a write that changes these workspaces' trees later on, after it locked something else (a quota, a
        resource, a type's unique values): hold the trees from here to its end. Every write takes a workspace before
        those, so without this it could wait for a tree while the tree's holder waits for it."""
        with self._ctx.write() as s:
            self._ctx.db.lock_workspaces(s, list(workspace_ids))  # one deleted meanwhile is the change's own error

    def _lock_tree(self, s: OSSession, workspace_id: uuid.UUID) -> None:
        if workspace_id not in self._ctx.db.lock_workspaces(s, [workspace_id]):
            raise NotFound(f"Workspace {workspace_id} not found")

    def _lock_tree_and_reread(self, s: OSSession, node: WorkspaceNode) -> WorkspaceNode:
        """Lock the node's tree, then read the node again: a write that went first may have moved it."""
        self._lock_tree(s, node.workspace_id)
        s.expire(node)
        fresh = s.get(WorkspaceNode, node.id, populate_existing=True)
        if fresh is None:
            raise NotFound(f"WorkspaceNode {node.id} not found")
        return fresh

    def list(self, workspace_id: uuid.UUID) -> list[NodeOut]:
        """The whole tree as a flat list; `parent_id` and `position` give the shape."""
        with self._ctx.read() as s:
            workspace = get_or_404(s, Workspace, workspace_id)
            self._ctx.authorize("workspace.view", workspace_out(workspace))
            statement = select(WorkspaceNode).where(WorkspaceNode.workspace_id == workspace_id)
            return [node_out(n) for n in s.scalars(statement.order_by(WorkspaceNode.position, WorkspaceNode.id))]

    def create(self, workspace_id: uuid.UUID, data: NodeIn) -> NodeOut:
        """`position`: its place among its siblings, those from there on move one down; None: after the last."""
        with self._ctx.write() as s:
            [node] = self._add(s, workspace_id, [data])
            if data.position is None:
                out = node_out(node)
                events.created(s, "node", out, workspace_id=workspace_id)
                return out
            siblings = [n for n in _children(s, workspace_id, data.parent_id) if n.id != node.id]
            before = {sibling.id: node_out(sibling) for sibling in siblings}
            node.position = _insert_at(siblings, data.position)
            s.flush()
            out = node_out(node)
            events.created(s, "node", out, workspace_id=workspace_id)
            for sibling in siblings:
                events.updated(s, "node", before[sibling.id], node_out(sibling), workspace_id=workspace_id)
            return out

    def create_many(self, workspace_id: uuid.UUID, items: Sequence[NodeIn]) -> Sequence[NodeOut]:
        """Append them all in one write, each after the last of its parent's children and in the order given: checked
        as `create` checks one, with a few queries however many there are. The first that can't be made raises, and
        none is made. `ValueError` for one that names a `position`."""
        if any(data.position is not None for data in items):
            raise ValueError("create_many() appends: a node with a position is create()'s")
        with self._ctx.write() as s:
            outs = [node_out(node) for node in self._add(s, workspace_id, items)]
            for out in outs:
                events.created(s, "node", out, workspace_id=workspace_id)
            return outs

    def _add(self, s: OSSession, workspace_id: uuid.UUID, items: Sequence[NodeIn]) -> Sequence[WorkspaceNode]:
        """The new nodes, checked and saved, each after the last of its parent's children. It reads none of the tree's
        other nodes but the parents, so a tree of a thousand doesn't read a thousand for each one it adds."""
        workspace = get_or_404(s, Workspace, workspace_id)
        for data in items:
            changes = frozenset(data.model_fields_set)
            target = Write(op="create", record=None, body=data, changes=changes, workspace_id=workspace.id)
            self._ctx.authorize("node.write", target)  # M10 spec §3.1
        self._lock_tree(s, workspace_id)
        there, placed = set[uuid.UUID](), set[uuid.UUID]()
        for ids in in_batches(data.resource_id for data in items if data.resource_id is not None):
            there.update(s.scalars(select(Resource.id).where(Resource.id.in_(ids))))
            taken = select(WorkspaceNode.resource_id).where(
                WorkspaceNode.workspace_id == workspace_id, WorkspaceNode.resource_id.in_(ids)
            )
            placed.update(id for id in s.scalars(taken) if id is not None)
        parents: dict[uuid.UUID | None, _Parent] = {}
        nodes: list[WorkspaceNode] = []
        for data in items:
            if (data.resource_id is None) == (data.label is None):
                raise ValidationFailed([Issue("node.invalid_kind", (), {"reason": "resource_id_or_label"})])
            issues: list[Issue] = []
            if data.resource_id is not None and data.resource_id not in there:
                issues.append(Issue("reference.not_found", ("resource_id",), {"id": str(data.resource_id)}))
            if data.parent_id not in parents:
                parents[data.parent_id] = _Parent.read(s, workspace_id, data.parent_id)
            parent = parents[data.parent_id]
            raise_issues([*issues, *parent.issues])
            if parent.depth >= MAX_DEPTH:
                raise _too_deep()
            if data.resource_id is not None:
                if data.resource_id in placed:
                    raise ValidationFailed([Issue("node.duplicate_resource", ("resource_id",))])
                placed.add(data.resource_id)
            nodes.append(
                WorkspaceNode(
                    workspace_id=workspace_id,
                    parent_id=data.parent_id,
                    resource_id=data.resource_id,
                    label=data.label,
                    position=parent.children,
                )
            )
            parent.children += 1
        s.add_all(nodes)
        s.flush()
        return nodes

    def update(self, node_id: uuid.UUID, patch: NodePatch) -> NodeOut:
        with self._ctx.write() as s:
            node = get_or_404(s, WorkspaceNode, node_id)
            workspace = get_or_404(s, Workspace, node.workspace_id)
            stored = node_out(node)
            changes: dict[str, Any] = patch.changes()
            target = Write(
                op="update", record=stored, body=patch, changes=changed_keys(changes, stored), workspace_id=workspace.id
            )
            self._ctx.authorize("node.write", target)  # M10 spec §3.1
            node = self._lock_tree_and_reread(s, node)
            tree = tree_outs(s, node.workspace_id)
            issues: list[Issue] = []
            new_parent_id: uuid.UUID | None = changes.get("parent_id", node.parent_id)
            if "parent_id" in changes:
                _check_parent(s, node.workspace_id, new_parent_id, issues)
            raise_issues(issues)
            if "label" in changes and node.resource_id is not None:
                raise ValidationFailed([Issue("node.invalid_kind", ("label",), {"reason": "resource_node"})])
            if "parent_id" in changes and self._would_cycle(s, node, new_parent_id):
                raise ValidationFailed([Issue("node.cycle", ("parent_id",))])
            if (
                "parent_id" in changes
                and _depth_in(tree, new_parent_id) + _height(_by_parent(tree), node.id) > MAX_DEPTH
            ):
                raise _too_deep()
            if "label" in changes:
                node.label = changes["label"]
            if "parent_id" in changes or "position" in changes:
                self._move(s, node, new_parent_id, changes.get("position"))
            s.flush()
            out = node_out(node)
            events.updated(s, "node", tree[node.id], out, workspace_id=node.workspace_id)
            record_moves(s, node.workspace_id, tree, skip={node.id})
            return out

    def move_many(
        self, workspace_id: uuid.UUID, parents: Mapping[uuid.UUID, uuid.UUID | None]
    ) -> dict[uuid.UUID, NodeOut]:
        """Move each of these nodes of the tree under its new parent (None: to the root), after the last of its
        children, in one write and in the order given: checked as `update` checks one, and the tree read once. Every
        node of the tree that ends up elsewhere makes one event, however many moves shifted it. The first that can't
        be moved raises, and none is."""
        with self._ctx.write() as s:
            get_or_404(s, Workspace, workspace_id)
            self._lock_tree(s, workspace_id)
            statement = select(WorkspaceNode).where(WorkspaceNode.workspace_id == workspace_id)
            ordered = statement.order_by(WorkspaceNode.position, WorkspaceNode.id)
            nodes = {n.id: n for n in s.scalars(ordered.execution_options(populate_existing=True))}
            tree = {id: node_out(node) for id, node in nodes.items()}
            children: dict[uuid.UUID | None, dict[uuid.UUID, WorkspaceNode]] = {}
            for node in nodes.values():
                children.setdefault(node.parent_id, {})[node.id] = node
            shown = dict(tree)  # as the moves so far leave it: only the parents are kept right
            for id, parent_id in parents.items():
                node = nodes.get(id)
                if node is None:
                    raise NotFound(f"WorkspaceNode {id} not found")
                patch = NodePatch(parent_id=parent_id)
                changed = changed_keys(patch.changes(), tree[id])
                target = Write(op="update", record=tree[id], body=patch, changes=changed, workspace_id=workspace_id)
                self._ctx.authorize("node.write", target)  # M10 spec §3.1
                if parent_id is not None and parent_id not in nodes:
                    issues: list[Issue] = []
                    _check_parent(s, workspace_id, parent_id, issues)
                    raise_issues(issues)
                if _within(shown, parent_id, id):
                    raise ValidationFailed([Issue("node.cycle", ("parent_id",))])
                if _depth_in(shown, parent_id) + _height(children, id) > MAX_DEPTH:
                    raise _too_deep()
                if parent_id == node.parent_id:
                    continue  # nothing to move
                del children[node.parent_id][id]
                children.setdefault(parent_id, {})[id] = node
                node.parent_id = parent_id
                shown[id] = shown[id].model_copy(update={"parent_id": parent_id})
            for parent_id in {tree[id].parent_id for id in parents} | set(parents.values()):
                for position, node in enumerate(children.get(parent_id, {}).values()):
                    if node.position != position:
                        node.position = position
            s.flush()
            for id in parents:
                events.updated(s, "node", tree[id], node_out(nodes[id]), workspace_id=workspace_id)
            for id, node in nodes.items():
                if id not in parents:
                    events.updated(s, "node", tree[id], node_out(node), workspace_id=workspace_id)
            return {id: node_out(nodes[id]) for id in parents}

    @staticmethod
    def _would_cycle(s: OSSession, node: WorkspaceNode, new_parent_id: uuid.UUID | None) -> bool:
        current = new_parent_id
        while current is not None:
            if current == node.id:
                return True
            current = s.scalar(select(WorkspaceNode.parent_id).where(WorkspaceNode.id == current))
        return False

    @staticmethod
    def _move(s: OSSession, node: WorkspaceNode, parent_id: uuid.UUID | None, position: int | None) -> None:
        old_siblings = [n for n in _children(s, node.workspace_id, node.parent_id) if n.id != node.id]
        _close_gap(old_siblings, node.position)
        if parent_id == node.parent_id and position is None:
            position = node.position  # nothing to move
        new_siblings = [n for n in _children(s, node.workspace_id, parent_id) if n.id != node.id]
        node.position = _insert_at(new_siblings, position)
        node.parent_id = parent_id

    def delete(self, node_id: uuid.UUID) -> None:
        """Delete a node and its subtree; the resources themselves stay (spec §2.2)."""
        with self._ctx.write() as s:
            node = get_or_404(s, WorkspaceNode, node_id)
            workspace = get_or_404(s, Workspace, node.workspace_id)
            target = Write(op="delete", record=node_out(node), workspace_id=workspace.id)
            self._ctx.authorize("node.write", target)  # M10 spec §3.1
            node = self._lock_tree_and_reread(s, node)
            tree = tree_outs(s, node.workspace_id)
            subtree = [node]
            frontier = [node.id]
            while frontier:
                children = list(s.scalars(select(WorkspaceNode).where(WorkspaceNode.parent_id.in_(frontier))))
                subtree.extend(children)
                frontier = [c.id for c in children]
            resource_ids = [n.resource_id for n in subtree if n.resource_id is not None]
            if resource_ids:
                self._ctx.db.lock_resources(s, resource_ids)
                used = (
                    select(BookingResource.id)
                    .join(Booking, Booking.id == BookingResource.booking_id)
                    .where(Booking.workspace_id == node.workspace_id, BookingResource.resource_id.in_(resource_ids))
                )
                if s.scalar(used.limit(1)) is not None:
                    raise InUse("a resource in this subtree has bookings in this workspace", code="node.in_use")
            siblings = [n for n in _children(s, node.workspace_id, node.parent_id) if n.id != node.id]
            _close_gap(siblings, node.position)
            ids = [n.id for n in subtree]
            s.flush()
            for item in subtree:
                s.expunge(item)
            s.execute(
                delete(WorkspaceNode).where(WorkspaceNode.id.in_(ids)).execution_options(synchronize_session=False)
            )
            # Its subtree goes with it: only its own `deleted`, and `updated` for the siblings it shifted (§5.2).
            events.deleted(s, "node", tree[node.id], workspace_id=node.workspace_id)
            record_moves(s, node.workspace_id, tree, skip=set(ids))


def _depth_in(tree: dict[uuid.UUID, NodeOut], node_id: uuid.UUID | None) -> int:
    """How deep the node is in the tree read (a root: 1; none: 0)."""
    depth, current = 0, node_id
    while current is not None and current in tree and depth <= MAX_DEPTH:
        depth += 1
        current = tree[current].parent_id
    return depth


def _within(tree: Mapping[uuid.UUID, NodeOut], node_id: uuid.UUID | None, root: uuid.UUID) -> bool:
    """Whether the node is `root` or below it in the tree read."""
    current = node_id
    while current is not None and current in tree:
        if current == root:
            return True
        current = tree[current].parent_id
    return False


def _by_parent(tree: Mapping[uuid.UUID, NodeOut]) -> dict[uuid.UUID | None, list[uuid.UUID]]:
    children: dict[uuid.UUID | None, list[uuid.UUID]] = {}
    for node in tree.values():
        children.setdefault(node.parent_id, []).append(node.id)
    return children


def _height(children: Mapping[uuid.UUID | None, Iterable[uuid.UUID]], node_id: uuid.UUID) -> int:
    """How many levels the node's subtree has, itself included; `children`: the tree's nodes, by their parents."""
    height, level = 0, [node_id]
    while level and height <= MAX_DEPTH:
        height += 1
        level = [child for parent in level for child in children.get(parent, [])]
    return height


def tree_outs(s: OSSession, workspace_id: uuid.UUID) -> dict[uuid.UUID, NodeOut]:
    """Every node of the workspace's tree as the API shows it, by id: what a write's events compare against."""
    nodes = s.scalars(
        select(WorkspaceNode).where(WorkspaceNode.workspace_id == workspace_id).order_by(WorkspaceNode.id)
    )
    return {node.id: node_out(node) for node in nodes}


def record_moves(
    s: OSSession, workspace_id: uuid.UUID, before: dict[uuid.UUID, NodeOut], *, skip: set[uuid.UUID]
) -> None:
    """`node.updated` for every other node of the tree that the write moved: the siblings it shifted, the children it
    lifted (M3 spec §5.2: one changed record makes one event)."""
    for id, out in tree_outs(s, workspace_id).items():
        if id not in skip and id in before:
            events.updated(s, "node", before[id], out, workspace_id=workspace_id)

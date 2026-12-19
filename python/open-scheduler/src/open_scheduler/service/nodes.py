"""Workspace tree operations (spec §2.2): dense sibling positions, moves without cycles, subtree deletes.

Every write to a tree first locks its workspace's row, then reads what it changes: writes to one tree take turns, so
positions stay dense and a resource is added once, on PostgreSQL too.
"""

import uuid
from typing import Any

from sqlalchemy import ColumnElement, delete, func, select

from ..engine.fields import Issue
from ..errors import InUse, NotFound, ValidationFailed
from ..hooks import Write
from ..schemas import NodeIn, NodeOut, NodePatch
from ..storage.models import Booking, BookingResource, Resource, Workspace, WorkspaceNode
from ..storage.tenant import OSSession
from . import events
from .context import Context, get_or_404, lookup, raise_issues
from .convert import node_out, workspace_out
from .write_targets import changed_keys

__all__ = ["Nodes", "record_moves", "tree_outs"]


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
        with self._ctx.write() as s:
            workspace = get_or_404(s, Workspace, workspace_id)
            target = Write(
                op="create", record=None, body=data, changes=frozenset(data.model_fields_set), workspace_id=workspace.id
            )
            self._ctx.authorize("node.write", target)  # M10 spec §3.1
            self._lock_tree(s, workspace_id)
            if (data.resource_id is None) == (data.label is None):
                raise ValidationFailed([Issue("node.invalid_kind", (), {"reason": "resource_id_or_label"})])
            issues: list[Issue] = []
            if data.resource_id is not None:
                lookup(s, Resource, data.resource_id, ("resource_id",), issues)
            _check_parent(s, workspace_id, data.parent_id, issues)
            raise_issues(issues)
            if data.resource_id is not None:
                taken = select(WorkspaceNode.id).where(
                    WorkspaceNode.workspace_id == workspace_id, WorkspaceNode.resource_id == data.resource_id
                )
                if s.scalar(taken.limit(1)) is not None:
                    raise ValidationFailed([Issue("node.duplicate_resource", ("resource_id",))])
            # Only its siblings at or after its position move, so only they are read; appended, it moves none, and
            # a template's tree of a thousand nodes reads no other node for each one it adds.
            siblings: list[WorkspaceNode] = []
            before: dict[uuid.UUID, NodeOut] = {}
            if data.position is None:
                count = select(func.count()).where(WorkspaceNode.workspace_id == workspace_id, _under(data.parent_id))
                position = s.scalar(count) or 0
            else:
                siblings = _children(s, workspace_id, data.parent_id)
                before = {sibling.id: node_out(sibling) for sibling in siblings}
                position = _insert_at(siblings, data.position)
            node = WorkspaceNode(
                workspace_id=workspace_id,
                parent_id=data.parent_id,
                resource_id=data.resource_id,
                label=data.label,
                position=position,
            )
            s.add(node)
            s.flush()
            out = node_out(node)
            events.created(s, "node", out, workspace_id=workspace_id)
            for sibling in siblings:
                events.updated(s, "node", before[sibling.id], node_out(sibling), workspace_id=workspace_id)
            return out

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
            if "label" in changes:
                node.label = changes["label"]
            if "parent_id" in changes or "position" in changes:
                self._move(s, node, new_parent_id, changes.get("position"))
            s.flush()
            out = node_out(node)
            events.updated(s, "node", tree[node.id], out, workspace_id=node.workspace_id)
            record_moves(s, node.workspace_id, tree, skip={node.id})
            return out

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

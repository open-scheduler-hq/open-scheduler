"""The groups of Equipment's tree (M10 spec §6.3): sites and what is under them. A group goes only when it is empty, so
removing one never takes items out of the tree with it, as the core's node delete would."""

import uuid

from open_scheduler.errors import NotFound, SchedulerError
from open_scheduler.service import SchedulerSession

__all__ = ["GroupNotEmpty", "delete_group"]


class GroupNotEmpty(SchedulerError):
    """A group with entries under it stays; `entries` counts every one, at any depth."""

    status = 409
    default_code = "products.group_not_empty"


def delete_group(session: SchedulerSession, workspace_id: uuid.UUID, node_id: uuid.UUID) -> None:
    """Delete the group `node_id` of Equipment's tree as the caller, in the write that is running; 404 for an item's
    node, another workspace's or none, 409 `products.group_not_empty` while anything is under it."""
    nodes = session.nodes.list(workspace_id)
    if not any(node.id == node_id and node.resource_id is None for node in nodes):
        raise NotFound("Equipment's tree has no such group")
    below: set[uuid.UUID] = set()
    frontier = {node_id}
    while frontier:
        frontier = {node.id for node in nodes if node.parent_id in frontier} - below
        below |= frontier
    if below:
        raise GroupNotEmpty("the group still has entries under it", params={"entries": len(below)})
    session.nodes.delete(node_id)

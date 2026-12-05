"""A workspace's tree in order: depth first, each level in position order (spec §5.2)."""

import uuid
from collections.abc import Sequence

from ..schemas import NodeOut

__all__ = ["tree_order"]


def tree_order(nodes: Sequence[NodeOut]) -> list[tuple[NodeOut, list[NodeOut]]]:
    """The tree's resource nodes depth first, each level in position order, each with its ancestors from the root."""
    children: dict[uuid.UUID | None, list[NodeOut]] = {}
    for node in sorted(nodes, key=lambda n: (n.position, str(n.id))):
        children.setdefault(node.parent_id, []).append(node)
    found: list[tuple[NodeOut, list[NodeOut]]] = []
    stack: list[tuple[NodeOut, list[NodeOut]]] = [(root, []) for root in reversed(children.get(None, []))]
    seen: set[uuid.UUID] = set()
    while stack:
        node, ancestors = stack.pop()
        if node.id in seen:
            continue
        seen.add(node.id)
        if node.resource_id is not None:
            found.append((node, ancestors))
        stack.extend((child, [*ancestors, node]) for child in reversed(children.get(node.id, [])))
    return found

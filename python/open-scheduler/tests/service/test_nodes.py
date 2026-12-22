"""Workspace trees: dense positions, moves, cycles and the other tree rules (spec §2.2)."""

import uuid

import pytest
from sqlalchemy import event

from open_scheduler.errors import InUse, NotFound, ValidationFailed
from open_scheduler.ids import uuid7
from open_scheduler.schemas import NodeIn, NodeOut, NodePatch
from open_scheduler.service import SchedulerSession
from open_scheduler.storage.models import WorkspaceNode

from .build import at, book, booking_type, issue_codes, place, problems, resource, workspace


def layout(s: SchedulerSession, workspace_id: uuid.UUID) -> dict[uuid.UUID | None, list[uuid.UUID]]:
    """parent id → child ids in position order; also checks that positions are dense."""
    children: dict[uuid.UUID | None, list[NodeOut]] = {}
    for node in s.nodes.list(workspace_id):
        children.setdefault(node.parent_id, []).append(node)
    result: dict[uuid.UUID | None, list[uuid.UUID]] = {}
    for parent, nodes in children.items():
        nodes.sort(key=lambda n: n.position)
        assert [n.position for n in nodes] == list(range(len(nodes))), "positions must be dense"
        result[parent] = [n.id for n in nodes]
    return result


def test_insert_positions_are_dense(s: SchedulerSession) -> None:
    ws = workspace(s)
    a = place(s, ws, "A")
    b = place(s, ws, "B")
    first = place(s, ws, "First", position=0)
    middle = place(s, ws, "Middle", position=2)
    last = place(s, ws, "Last", position=99)
    assert layout(s, ws.id)[None] == [first.id, a.id, middle.id, b.id, last.id]


def test_nodes_hold_resources_or_labels(s: SchedulerSession) -> None:
    ws = workspace(s)
    scope = resource(s, "Microscope")
    node = place(s, ws, scope)
    assert (node.resource_id, node.label, node.workspace_id) == (scope.id, None, ws.id)
    group = place(s, ws, "Group")
    assert (group.resource_id, group.label) == (None, "Group")


@pytest.mark.parametrize("both", [True, False])
def test_node_needs_exactly_one_of_resource_and_label(s: SchedulerSession, both: bool) -> None:
    ws = workspace(s)
    scope = resource(s, "Microscope")
    node = NodeIn(resource_id=scope.id, label="x") if both else NodeIn()
    with pytest.raises(ValidationFailed) as error:
        s.nodes.create(ws.id, node)
    assert issue_codes(error.value) == [("node.invalid_kind", ())]


def test_resource_node_cannot_get_a_label(s: SchedulerSession) -> None:
    ws = workspace(s)
    node = place(s, ws, resource(s, "Microscope"))
    with pytest.raises(ValidationFailed) as error:
        s.nodes.update(node.id, NodePatch(label="x"))
    assert issue_codes(error.value) == [("node.invalid_kind", ("label",))]


def test_group_can_be_renamed(s: SchedulerSession) -> None:
    ws = workspace(s)
    group = place(s, ws, "Group")
    assert s.nodes.update(group.id, NodePatch(label="Renamed")).label == "Renamed"


def test_resource_at_most_once_per_workspace(s: SchedulerSession) -> None:
    ws = workspace(s)
    scope = resource(s, "Microscope")
    place(s, ws, scope)
    with pytest.raises(ValidationFailed) as error:
        place(s, ws, scope)
    assert issue_codes(error.value) == [("node.duplicate_resource", ("resource_id",))]
    place(s, workspace(s, "Other"), scope)  # a different workspace tree is fine


def test_references(s: SchedulerSession) -> None:
    ws = workspace(s)
    with pytest.raises(ValidationFailed) as error:
        s.nodes.create(ws.id, NodeIn(resource_id=uuid7()))
    assert issue_codes(error.value) == [("reference.not_found", ("resource_id",))]
    with pytest.raises(ValidationFailed) as error:
        s.nodes.create(ws.id, NodeIn(label="x", parent_id=uuid7()))
    assert issue_codes(error.value) == [("reference.not_found", ("parent_id",))]
    with pytest.raises(NotFound):
        s.nodes.create(uuid7(), NodeIn(label="x"))


def test_parent_must_be_in_the_same_workspace(s: SchedulerSession) -> None:
    ws = workspace(s)
    foreign = place(s, workspace(s, "Other"), "Foreign group")
    with pytest.raises(ValidationFailed) as error:
        place(s, ws, "Child", parent=foreign)
    assert issue_codes(error.value) == [("node.parent_other_workspace", ("parent_id",))]
    node = place(s, ws, "Node")
    with pytest.raises(ValidationFailed):
        s.nodes.update(node.id, NodePatch(parent_id=foreign.id))


def test_moves_keep_positions_dense(s: SchedulerSession) -> None:
    ws = workspace(s)
    a, b, c = (place(s, ws, name) for name in "ABC")
    group = place(s, ws, "G")
    s.nodes.update(c.id, NodePatch(position=0))
    assert layout(s, ws.id)[None] == [c.id, a.id, b.id, group.id]
    s.nodes.update(c.id, NodePatch(position=99))
    assert layout(s, ws.id)[None] == [a.id, b.id, group.id, c.id]
    s.nodes.update(a.id, NodePatch(parent_id=group.id))
    s.nodes.update(b.id, NodePatch(parent_id=group.id, position=0))
    tree = layout(s, ws.id)
    assert tree[None] == [group.id, c.id]
    assert tree[group.id] == [b.id, a.id]
    s.nodes.update(a.id, NodePatch(parent_id=None, position=1))
    tree = layout(s, ws.id)
    assert tree[None] == [group.id, a.id, c.id] and tree[group.id] == [b.id]


def test_moves_that_create_a_cycle_are_refused(s: SchedulerSession) -> None:
    ws = workspace(s)
    top = place(s, ws, "Top")
    middle = place(s, ws, "Middle", parent=top)
    bottom = place(s, ws, "Bottom", parent=middle)
    for target in (top, bottom):
        with pytest.raises(ValidationFailed) as error:
            s.nodes.update(top.id, NodePatch(parent_id=target.id))
        assert issue_codes(error.value) == [("node.cycle", ("parent_id",))]


def test_delete_removes_the_subtree_and_closes_the_gap(s: SchedulerSession) -> None:
    ws = workspace(s)
    scope = resource(s, "Microscope")
    a = place(s, ws, "A")
    b = place(s, ws, "B")
    place(s, ws, scope, parent=b)
    c = place(s, ws, "C")
    s.nodes.delete(b.id)
    assert layout(s, ws.id) == {None: [a.id, c.id]}
    assert s.resources.get(scope.id).name == "Microscope"
    with pytest.raises(NotFound):
        s.nodes.delete(b.id)


def test_delete_is_refused_while_a_resource_in_the_subtree_has_bookings_here(s: SchedulerSession) -> None:
    ws = workspace(s)
    other = workspace(s, "Other")
    scope = resource(s, "Microscope")
    group = place(s, ws, "Group")
    place(s, ws, scope, parent=group)
    place(s, other, scope)
    book(s, booking_type(s, other), at(9), at(10), scope)
    s.nodes.delete(group.id)  # the booking is in another workspace
    place(s, ws, scope)
    booking = book(s, booking_type(s, ws), at(11), at(12), scope)
    node = next(n for n in s.nodes.list(ws.id) if n.resource_id == scope.id)
    with pytest.raises(InUse) as error:
        s.nodes.delete(node.id)
    assert error.value.code == "node.in_use"
    s.bookings.delete(booking.id)
    s.nodes.delete(node.id)


def test_adding_a_node_reads_its_siblings_at_most_not_the_whole_tree(s: SchedulerSession) -> None:
    """Deferred finding 107: a template's tree of 1,000 nodes took 32 s to apply, holding the write, since each node
    added read the whole tree twice. Appended (no position), it reads no other node; placed among its siblings, only
    them."""
    ws = workspace(s)
    group = place(s, ws, "Group")
    for index in range(20):
        place(s, ws, f"Root {index}")
    for index in range(20):
        place(s, ws, f"Child {index}", parent=group)
    loaded: list[object] = []

    def listener(node: object, _: object) -> None:
        loaded.append(node)

    event.listen(WorkspaceNode, "load", listener)
    try:
        place(s, ws, "Last child", parent=group)
        appended = len(loaded)
        loaded.clear()
        cursor = s.events.list().last_seq
        first = place(s, ws, "First child", parent=group, position=0)
        placed = len(loaded)
    finally:
        event.remove(WorkspaceNode, "load", listener)
    assert appended <= 1  # the parent
    assert placed <= 1 + 21  # the parent and its children
    assert layout(s, ws.id)[group.id][0] == first.id
    shifted = [e for e in s.events.list(after=cursor).items if e.type == "node.updated"]
    assert len(shifted) == 21  # the children it moved down, each once


def test_a_tree_is_at_most_20_levels_deep(s: SchedulerSession) -> None:
    """A node's depth counts itself and its parents (a root is 1). An add or a move that would put a node deeper than
    20 levels is refused, so a tree's walks (moves, deletes, an import's paths) stay short."""
    ws = workspace(s)
    chain = [place(s, ws, "1")]
    for level in range(2, 21):
        chain.append(place(s, ws, str(level), parent=chain[-1]))
    with pytest.raises(ValidationFailed) as error:
        place(s, ws, "21", parent=chain[-1])
    assert problems(error.value) == [("node.too_deep", ("parent_id",), {"max": 20})]
    room = resource(s, "Room")
    with pytest.raises(ValidationFailed):
        place(s, ws, room, parent=chain[-1])
    place(s, ws, room, parent=chain[-2])  # the 20th level
    # moving a group of two levels: under the 18th it ends at 20, under the 19th it would end at 21
    pair = place(s, ws, "Pair")
    place(s, ws, "Inner", parent=pair)
    s.nodes.update(pair.id, NodePatch(parent_id=chain[17].id))
    with pytest.raises(ValidationFailed) as error:
        s.nodes.update(pair.id, NodePatch(parent_id=chain[18].id))
    assert problems(error.value) == [("node.too_deep", ("parent_id",), {"max": 20})]

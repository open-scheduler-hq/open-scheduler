"""Resources active until a date (M10 spec §3.15): the timeline of a window that starts after the date leaves the
resource out, unless it has a booking there or the reader asks for inactive ones; everything else is unchanged.

`at(hour, day)` counts from 2026-12-14 00:00 UTC; the workspace books in UTC."""

import datetime as dt

from open_scheduler.schemas import ResourceIn, ResourcePatch
from open_scheduler.service import SchedulerSession

from .build import at, book, booking_type, place, resource, workspace

LAST_DAY = dt.date(2026, 12, 15)  # active through Tuesday


def test_the_date_is_stored_and_the_resource_still_listed(s: SchedulerSession) -> None:
    lathe = resource(s, "Lathe", active_until=LAST_DAY)
    assert s.resources.get(lathe.id).active_until == LAST_DAY
    assert lathe.id in [r.id for r in s.resources.list().items]
    cleared = s.resources.update(lathe.id, ResourcePatch(active_until=None))
    assert cleared.active_until is None
    assert s.resources.create(ResourceIn(resource_type_id=lathe.resource_type_id, name="Drill")).active_until is None


def test_a_window_after_the_date_leaves_the_resource_out(s: SchedulerSession) -> None:
    ws = workspace(s)
    lathe, drill = resource(s, "Lathe", active_until=LAST_DAY), resource(s, "Drill")
    place(s, ws, lathe)
    place(s, ws, drill)

    def shown(start: dt.datetime, include_inactive: bool = False) -> list[str]:
        end = start + dt.timedelta(days=1)
        timeline = s.timeline(ws.id, start=start, end=end, include_inactive=include_inactive)
        return sorted(r.name for r in timeline.resources)

    assert shown(at(0, 1)) == ["Drill", "Lathe"]  # Tuesday: its last day
    assert shown(at(0, 2)) == ["Drill"]
    assert shown(at(0, 2), include_inactive=True) == ["Drill", "Lathe"]
    nodes = s.timeline(ws.id, start=at(0, 2), end=at(0, 3)).nodes
    assert [n.resource_id for n in nodes] == [drill.id]


def test_a_booking_in_the_window_keeps_it_and_it_can_still_be_booked(s: SchedulerSession) -> None:
    ws = workspace(s)
    lathe = resource(s, "Lathe", active_until=LAST_DAY)
    place(s, ws, lathe)
    kind = booking_type(s, ws)
    book(s, kind, at(9, 3), at(10, 3), lathe)  # Thursday, after the date: bookings are unchanged
    assert [r.name for r in s.timeline(ws.id, start=at(0, 3), end=at(0, 4)).resources] == ["Lathe"]
    assert s.timeline(ws.id, start=at(0, 5), end=at(0, 6)).resources == []


def test_a_retired_nodes_children_move_up_to_its_parent(s: SchedulerSession) -> None:
    ws = workspace(s)
    hall = place(s, ws, "Hall")
    lathe = resource(s, "Lathe", active_until=LAST_DAY)
    lathe_node = place(s, ws, lathe, parent=hall)
    spares = place(s, ws, "Spares", parent=lathe_node)
    drill = resource(s, "Drill")
    place(s, ws, drill, parent=spares)
    nodes = {n.id: n for n in s.timeline(ws.id, start=at(0, 2), end=at(0, 3)).nodes}
    assert lathe_node.id not in nodes
    assert nodes[spares.id].parent_id == hall.id
    assert nodes[spares.id].position == spares.position

"""A plan's dates, slack and reasons, by example (M12 spec §3)."""

import re
import uuid
from collections.abc import Mapping
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from open_scheduler.engine.network import (
    AncestorLink,
    Circle,
    Direction,
    GroupLink,
    Held,
    LinkType,
    NetLink,
    NetTask,
    Schedule,
    solve,
)

_LINK = re.compile(r"(?P<source>\w+)>(?P<target>\w+)(?: (?P<type>fs|ss|ff|sf)?(?P<lag>[+-]\d+)?)?")


def key(name: str) -> uuid.UUID:
    """The id of a task ("A") or a link ("A>B"). Names of one length sort as their ids do."""
    return uuid.UUID(int=int.from_bytes(name.encode()))


def name_of(id: uuid.UUID) -> str:
    return id.int.to_bytes(16).lstrip(b"\0").decode()


def net(text: str) -> tuple[list[NetTask], list[NetLink]]:
    """Tasks and links from a short text: `A 5` is a task of 5, `G` a group, `A>B ss-2` a link (`fs` unless it says).
    After a task come `in=G`, `bound=4`, `fixed=4`, `started=4`, `finished=4` (where it stands) and `off`."""
    tasks: list[NetTask] = []
    links: list[NetLink] = []
    for part in filter(None, (piece.strip() for piece in text.split(";"))):
        if found := _LINK.fullmatch(part):
            source, target = found["source"], found["target"]
            types: dict[str, LinkType] = {"fs": "fs", "ss": "ss", "ff": "ff", "sf": "sf"}
            type = types[found["type"] or "fs"]
            links.append(NetLink(key(f"{source}>{target}"), key(source), key(target), type, int(found["lag"] or 0)))
            continue
        name, *words = part.split()
        task = NetTask(key(name), None, 0)
        for word in words:
            what, _, value = word.partition("=")
            match what:
                case "in":
                    task = replace(task, parent=key(value))
                case "bound":
                    task = replace(task, bound=int(value))
                case "fixed" | "started" | "finished":
                    task = replace(task, pin=what, start=int(value))
                case "off":
                    task = replace(task, off=True)
                case _:
                    task = replace(task, duration=int(what))
        tasks.append(task)
    return tasks, links


def run(text: str, direction: Direction = "forward", anchor: int = 0) -> Schedule:
    tasks, links = net(text)
    return solve(tasks, links, direction=direction, anchor=anchor)


def spans(result: Schedule) -> dict[str, tuple[int, int]]:
    return {name_of(id): (placed.start, placed.end) for id, placed in result.tasks.items()}


def slacks(result: Schedule) -> dict[str, int | None]:
    return {name_of(id): placed.slack for id, placed in result.tasks.items()}


def critical(result: Schedule) -> set[str]:
    return {name_of(id) for id, placed in result.tasks.items() if placed.critical}


def held(result: Schedule) -> dict[str, str | None]:
    """What holds each task: a word, the link's name, or None for a group."""

    def said(by: Held | None) -> str | None:
        return None if by is None else by.by if by.link is None else name_of(by.link)

    return {name_of(id): said(placed.held) for id, placed in result.tasks.items()}


def broken(result: Schedule) -> set[str]:
    return {name_of(id) for id in result.broken}


def same_but_for_links(one: Schedule, other: Schedule) -> bool:
    """Equal dates and slack; a group's one link and its leaves' many have different ids."""

    def dates(result: Schedule) -> Mapping[uuid.UUID, tuple[int, int, int | None, bool]]:
        return {id: (p.start, p.end, p.slack, p.critical) for id, p in result.tasks.items()}

    return dates(one) == dates(other) and bool(one.broken) == bool(other.broken)


# --- units -----------------------------------------------------------------------------------------------------------


def test_five_days_from_friday_end_on_tuesday():
    friday = date(2027, 3, 5).toordinal()
    placed = run("A 5", anchor=friday).tasks[key("A")]
    assert date.fromordinal(placed.start) == date(2027, 3, 5)
    assert date.fromordinal(placed.end - 1) == date(2027, 3, 9)


def test_four_hours_across_the_change_to_summer_time_are_four_real_hours():
    berlin = ZoneInfo("Europe/Berlin")
    began = datetime(2027, 3, 28, 0, 0, tzinfo=berlin)
    epoch = datetime(1970, 1, 1, tzinfo=UTC)
    placed = run("A 240", anchor=int((began - epoch).total_seconds()) // 60).tasks[key("A")]
    assert placed.end - placed.start == 240
    end = (epoch + timedelta(minutes=placed.end)).astimezone(berlin)
    assert end.replace(tzinfo=None) == datetime(2027, 3, 28, 5, 0)  # the clock skipped an hour


# --- links -----------------------------------------------------------------------------------------------------------


@pytest.mark.parametrize(("type", "start"), [("fs", 7), ("ss", 2), ("ff", 4), ("sf", 0)])
def test_each_link_type_with_a_lag_of_two(type: str, start: int):
    result = run(f"A 5; B 3; A>B {type}+2")
    assert spans(result) == {"A": (0, 5), "B": (start, start + 3)}  # sf: 0+2-3 is before the plan's start


@pytest.mark.parametrize(("type", "start"), [("fs", 15), ("ss", 10), ("ff", 12), ("sf", 7)])
def test_each_link_type_where_the_plan_does_not_hold(type: str, start: int):
    result = run(f"A 5 bound=10; B 3; A>B {type}")
    assert spans(result)["B"] == (start, start + 3)
    assert held(result)["B"] == "A>B"


@pytest.mark.parametrize(("type", "start"), [("fs", 13), ("ss", 18), ("ff", 23), ("sf", 25)])
def test_each_link_type_backwards_with_a_lag_of_two(type: str, start: int):
    """B stands from 20 to 30. fs: 20-2-5; ss: 20-2; ff: 30-2-5; sf: 30-2 would end after the plan, which holds it."""
    result = run(f"A 5; B 10; A>B {type}+2", "backward", 30)
    assert spans(result) == {"A": (start, start + 5), "B": (20, 30)}


def test_a_negative_lag_overlaps():
    assert spans(run("A 5; B 3; A>B -2"))["B"] == (3, 6)


def test_the_plan_holds_what_a_lag_pulls_before_its_start():
    result = run("A 5; B 3; A>B -9")
    assert spans(result)["B"] == (0, 3)
    assert held(result)["B"] == "plan"


def test_the_plan_holds_what_a_lag_pulls_after_its_end_backwards():
    result = run("A 5; B 3; A>B -9", "backward", 20)
    assert spans(result) == {"A": (15, 20), "B": (17, 20)}
    assert held(result)["A"] == "plan"


def test_a_task_waits_for_the_latest_of_its_links():
    result = run("A 5; B 7; C 1; A>C; B>C")
    assert spans(result)["C"] == (7, 8)
    assert held(result)["C"] == "B>C"


def test_a_milestone_stands_where_its_work_ends_and_what_follows_starts_there():
    result = run("A 5; M 0; B 2; A>M; M>B")
    assert spans(result) == {"A": (0, 5), "M": (5, 5), "B": (5, 7)}


def test_links_between_the_same_two_tasks_all_hold():
    first, second = uuid.UUID(int=1), uuid.UUID(int=2)
    tasks, _ = net("A 5; B 3")
    links = [NetLink(first, key("A"), key("B"), "ss", 1), NetLink(second, key("A"), key("B"), "ff", 4)]
    placed = solve(tasks, links, direction="forward", anchor=0).tasks[key("B")]
    assert (placed.start, placed.held) == (6, Held("link", second))


# --- what holds a task -----------------------------------------------------------------------------------------------


def test_own_date():
    result = run("A 5 bound=4; B 5 bound=-3")
    assert spans(result) == {"A": (4, 9), "B": (0, 5)}
    assert held(result) == {"A": "own_date", "B": "plan"}


def test_own_date_backwards_is_the_latest_end():
    result = run("A 5 bound=14; B 5 bound=40", "backward", 20)
    assert spans(result) == {"A": (9, 14), "B": (15, 20)}
    assert held(result) == {"A": "own_date", "B": "plan"}


def test_on_a_tie_a_link_is_named_first_and_the_lowest_id_of_them():
    assert held(run("A 5; B 5; C 1 bound=5; A>C; B>C", anchor=0))["C"] == "A>C"
    assert held(run("A 0; C 1 bound=0; A>C"))["C"] == "A>C"
    assert held(run("A 1 bound=0"))["A"] == "own_date"


def test_on_a_tie_a_groups_link_counts_as_the_leafs_own():
    text = "A 5; B 5; G; C 1 in=G;"
    assert held(run(f"{text} A>G; B>C"))["C"] == "A>G"
    assert held(run(f"{text} B>G; A>C"))["C"] == "A>C"
    assert held(run(f"{text} B>G; A>C")) == {"A": "plan", "B": "plan", "C": "A>C", "G": None}


def test_pinned_tasks_are_held_by_their_pin():
    result = run("A 2 fixed=4; B 2 started=5; C 2 finished=6")
    assert held(result) == {"A": "fixed", "B": "started", "C": "finished"}


# --- groups ----------------------------------------------------------------------------------------------------------


def test_a_groups_dates_are_its_childrens():
    result = run("G; A 5 in=G bound=3; H in=G; B 2 in=H bound=20")
    assert spans(result) == {"A": (3, 8), "B": (20, 22), "G": (3, 22), "H": (20, 22)}


@pytest.mark.parametrize("direction", ["forward", "backward"])
@pytest.mark.parametrize("lag", ["", "+3", "-2"])
def test_a_link_of_a_group_is_the_link_of_each_leaf(direction: Direction, lag: str):
    tasks = "G; A 5 in=G; H in=G; B 2 in=H bound=9; C 1 in=H; K; D 4 in=K; E 2 in=K started=1; X 3; Y 6;"
    grouped = run(f"{tasks} X>G ss{lag}; G>K {lag or '+0'}; K>Y ff{lag}", direction, 10)
    leaves = [f"X>{a} ss{lag}; {a}>D {lag or '+0'}; {a}>E {lag or '+0'}" for a in "ABC"]
    leaves += [f"D>Y ff{lag}; E>Y ff{lag}"]
    assert same_but_for_links(grouped, run(f"{tasks} {'; '.join(leaves)}", direction, 10))


def test_a_link_out_of_a_group_leaves_from_its_last_end_and_one_into_it_moves_every_leaf():
    result = run("G; A 5 in=G; B 2 in=G bound=6; K; C 1 in=K; L in=K; D 2 in=L; M 0; G>K +1; K>M")
    assert spans(result) == {
        "G": (0, 8),
        "A": (0, 5),
        "B": (6, 8),
        "K": (9, 11),
        "C": (9, 10),
        "L": (9, 11),
        "D": (9, 11),
        "M": (11, 11),
    }


def test_a_finished_leaf_of_a_group_still_ends_it():
    result = run("G; A 5 in=G finished=10; B 2 in=G; C 1; G>C")
    assert spans(result)["C"] == (15, 16)


def test_a_group_of_unscheduled_tasks_has_no_dates():
    result = run("G; A 5 in=G off; H in=G; B 1 in=H off")
    assert (dict(result.tasks), result.broken, result.start, result.finish) == ({}, frozenset(), None, None)


def test_nothing_at_all():
    assert run("") == Schedule({}, frozenset(), None, None)


def test_links_of_a_task_that_is_off_are_ignored():
    result = run("A 5; B 3 off; C 1; G; D 2 in=G off; A>B; B>C; A>G; G>C")
    assert spans(result) == {"A": (0, 5), "C": (0, 1)}
    assert slacks(result) == {"A": 0, "C": 4}
    assert broken(result) == set()


def test_a_leaf_that_is_off_is_left_out_of_its_group():
    result = run("G; A 5 in=G; B 50 in=G off; C 1; G>C")
    assert spans(result) == {"A": (0, 5), "G": (0, 5), "C": (5, 6)}


def test_everything_below_a_group_that_is_off_is_off_too():
    result = run("G off; H in=G; A 5 in=H; B 2; C 1; H>B; A>C")
    assert spans(result) == {"B": (0, 2), "C": (0, 1)}


# --- fixed, started, finished ----------------------------------------------------------------------------------------


@pytest.mark.parametrize("pin", ["fixed", "started"])
def test_a_pinned_task_breaks_its_link_and_stays(pin: str):
    result = run(f"A 5; B 3 {pin}=2; C 1; A>B; B>C")
    assert spans(result) == {"A": (0, 5), "B": (2, 5), "C": (5, 6)}
    assert broken(result) == {"A>B"}
    assert slacks(result) == {"A": -3, "B": 0, "C": 0}
    assert critical(result) == {"A", "B", "C"}


def test_a_pinned_task_bounds_what_comes_before_it_by_where_it_stands():
    result = run("A 5; B 3 fixed=8; C 20; A>B")
    assert slacks(result) == {"A": 3, "B": 9, "C": 0}  # B itself has what the plan's finish leaves it
    assert broken(result) == set()


def test_a_pinned_task_stands_before_the_plans_start_too():
    result = run("A 5 started=-4; B 1; A>B -3")
    assert spans(result) == {"A": (-4, 1), "B": (0, 1)}
    assert (result.start, result.finish) == (-4, 1)


def test_a_finished_task_has_no_slack_and_bounds_nobody():
    result = run("A 5; B 3 finished=2; C 9; A>B")
    assert slacks(result) == {"A": 4, "B": None, "C": 0}
    assert critical(result) == {"C"}
    assert broken(result) == {"A>B"}


def test_a_finished_task_that_ends_last_is_the_finish_that_slack_counts_from():
    assert slacks(run("A 5; B 3; P 2 finished=30; A>B")) == {"A": 24, "B": 24, "P": None}


def test_a_groups_link_is_broken_by_one_pinned_leaf():
    result = run("A 5; G; B 2 in=G fixed=3; C 2 in=G; A>G")
    assert broken(result) == {"A>G"}
    assert spans(result)["C"] == (5, 7)
    assert slacks(result) == {"A": -2, "B": 2, "C": 0, "G": 0}


def test_a_pinned_task_breaks_its_outgoing_link_backwards():
    result = run("A 5 fixed=12; B 3; A>B", "backward", 18)
    assert spans(result) == {"A": (12, 17), "B": (15, 18)}
    assert broken(result) == {"A>B"}
    assert slacks(result) == {"A": 0, "B": -2}


def test_a_finished_task_bounds_nobody_backwards():
    result = run("P 5 finished=12; B 3; P>B", "backward", 18)
    assert spans(result) == {"P": (12, 17), "B": (15, 18)}
    assert broken(result) == {"P>B"}
    assert slacks(result) == {"P": None, "B": 3}


# --- slack and the critical path -------------------------------------------------------------------------------------


def test_slack_and_critical_path_of_the_textbook_network():
    result = run("A 3; B 4; C 2; D 5; E 1; F 2; G 3; A>B; A>C; B>D; C>E; C>F; D>G; E>G; F>G")
    assert spans(result) == {
        "A": (0, 3),
        "B": (3, 7),
        "C": (3, 5),
        "D": (7, 12),
        "E": (5, 6),
        "F": (5, 7),
        "G": (12, 15),
    }
    assert slacks(result) == {"A": 0, "B": 0, "C": 5, "D": 0, "E": 6, "F": 5, "G": 0}
    assert critical(result) == {"A", "B", "D", "G"}
    assert (result.start, result.finish) == (0, 15)


def test_a_groups_slack_is_the_least_of_its_leaves():
    result = run("X 20; G; A 5 in=G; H in=G; B 8 in=H; C 1 in=H finished=0; K; D 1 in=K finished=0")
    assert slacks(result) == {"X": 0, "A": 15, "B": 12, "C": None, "H": 12, "G": 12, "D": None, "K": None}
    assert critical(result) == {"X"}


@pytest.mark.parametrize(("type", "slack"), [("fs", 3), ("ss", 8), ("ff", 6), ("sf", 11)])
def test_slack_through_each_link_type(type: str, slack: int):
    """B stands from 10 to 13. fs: 10-2-5; ss: 10-2; ff: 13-2-5; sf: 13-2."""
    assert slacks(run(f"X 40; A 5; B 3 fixed=10; A>B {type}+2")) == {"X": 0, "A": slack, "B": 27}


def test_slack_through_a_negative_lag():
    """B's latest start is 17, so A may end at 19."""
    assert slacks(run("X 20; A 5; B 3; A>B -2")) == {"X": 0, "A": 14, "B": 14}


def test_a_milestone_can_be_critical():
    result = run("A 5; B 2; M 0; A>M; B>M")
    assert slacks(result) == {"A": 0, "B": 3, "M": 0}
    assert critical(result) == {"A", "M"}


def test_slack_counts_to_a_link_that_is_broken_already():
    """X stands at 10 by its own date, 6 later than P lets it. A has 2 before it asks X for more than P allows, though a
    slip by 3 changes nothing else: X is later still."""
    tasks = "X 1 bound=10; P 1 fixed=5; A>X; X>P"
    result = run(f"A 2; {tasks}")
    assert slacks(result) == {"A": 2, "X": -6, "P": 5}
    slipped = run(f"A 2 bound=3; {tasks}")
    assert spans(slipped) == {**spans(result), "A": (3, 5)}
    assert broken(slipped) == broken(result) == {"X>P"}


def test_slack_goes_through_a_groups_links():
    """A's latest end is the latest start of the group's tightest leaf, C."""
    result = run("X 20; A 5; G; B 2 in=G; C 8 in=G; D 3; A>G; G>D")
    assert slacks(result) == {"X": 0, "A": 4, "B": 10, "C": 4, "G": 4, "D": 4}


def test_backwards_from_an_end_date():
    result = run("A 3; B 4; C 2; D 1; A>B; A>C; B>D; C>D", "backward", 20)
    assert spans(result) == {"A": (12, 15), "B": (15, 19), "C": (17, 19), "D": (19, 20)}
    assert slacks(result) == {"A": 0, "B": 0, "C": 2, "D": 0}  # how far a task can move earlier
    assert held(result) == {"A": "A>B", "B": "B>D", "C": "C>D", "D": "plan"}
    assert (result.start, result.finish) == (12, 20)


# --- what is refused -------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("direction", ["forward", "backward"])
def test_a_circle_is_named_in_the_links_order(direction: Direction):
    with pytest.raises(Circle) as raised:
        run("A 1; B 1; C 1; D 1; E 1; D>A; A>C; C>B; B>A; B>E", direction)
    assert [name_of(id) for id in raised.value.ids] == ["A", "C", "B"]


def test_a_circle_through_a_group_names_its_tasks():
    with pytest.raises(Circle) as raised:
        run("A 1; G; H in=G; B 1 in=H; C 1 in=G; D 1; A>G; B>D; D>A")
    assert [name_of(id) for id in raised.value.ids] == ["A", "B", "D"]


def test_two_leaves_of_linked_groups_close_a_circle():
    with pytest.raises(Circle) as raised:
        run("G; A 1 in=G; B 1 in=G; K; C 1 in=K; D 1 in=K; G>K; D>B")
    assert {name_of(id) for id in raised.value.ids} == {"B", "D"}


def test_a_link_to_itself_is_a_circle():
    with pytest.raises(Circle) as raised:
        run("A 1; A>A")
    assert raised.value.ids == (key("A"),)


def test_a_circle_through_a_pinned_task_is_one_too():
    with pytest.raises(Circle):
        run("A 1 fixed=0; B 1; A>B; B>A")


def test_a_task_that_is_off_closes_no_circle():
    assert spans(run("A 1; B 1 off; G; C 1 in=G off; A>B; B>A; A>G; G>A")) == {"A": (0, 1)}


@pytest.mark.parametrize("link", ["G>A ss", "G>A sf", "A>G ff", "A>G sf", "G>K ss", "G>K ff"])
def test_a_group_cant_have_every_type_of_link(link: str):
    with pytest.raises(GroupLink) as raised:
        run(f"A 1; G; B 1 in=G; K; C 1 in=K; {link}")
    assert raised.value.link == key(link.split()[0])


@pytest.mark.parametrize("link", ["G>A", "A>G", "G>H", "H>G", "H>A"])
def test_a_link_with_an_ancestor_is_refused(link: str):
    with pytest.raises(AncestorLink) as raised:
        run(f"G; H in=G; A 1 in=H; {link}")
    assert raised.value.link == key(link)


def test_of_several_wrong_links_the_lowest_is_named():
    with pytest.raises(GroupLink) as raised:
        run("A 1; G; B 1 in=G; C 1; G>C ss; G>A ss")
    assert raised.value.link == key("G>A")


@pytest.mark.parametrize(
    ("text", "says"),
    [
        ("A 1 in=G", "parent"),
        ("A 1; B 1 in=C; C 1 in=B", "circle of parents"),
        ("A 1 in=A", "circle of parents"),
        ("A 1; A 2", "twice"),
        ("A 1; B 1; A>B; A>B ss", "twice"),
        ("A 1; A>B", "isn't there"),
        ("A 1; B>A", "isn't there"),
        ("A -1", "negative"),
        ("G fixed=2; A 1 in=G", "group"),
        ("G bound=2; A 1 in=G", "group"),
    ],
)
def test_input_that_cant_be_a_plan_is_a_programming_error(text: str, says: str):
    with pytest.raises(ValueError, match=says):
        run(text)


def test_a_pinned_task_needs_its_start():
    with pytest.raises(ValueError, match="start"):
        solve([NetTask(key("A"), None, 3, pin="started")], [], direction="forward", anchor=0)
    off = NetTask(key("A"), None, 3, pin="started", off=True)  # unscheduled with some progress: it stands nowhere
    assert not solve([off], [], direction="forward", anchor=0).tasks


def test_a_tree_deeper_than_pythons_stack():
    tasks = [NetTask(uuid.UUID(int=n), uuid.UUID(int=n - 1) if n > 1 else None, 2) for n in range(1, 3001)]
    result = solve(tasks, [], direction="forward", anchor=0)
    assert len(result.tasks) == 3000
    assert {(placed.start, placed.end) for placed in result.tasks.values()} == {(0, 2)}

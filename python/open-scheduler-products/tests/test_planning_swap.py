"""Swap in a person (M10 spec §7.1): an open role's allocations, all or those in a period, move to a person in one
write, as the planner, with the checks of a move; split at the period's edges, series whole or left, nothing moved on
a refusal or a dry run (Review Focus 1 and 2)."""

import threading
import uuid
from collections.abc import Callable, Iterator
from datetime import UTC, date, datetime, timedelta
from types import SimpleNamespace
from typing import Any

import pytest
from sqlalchemy import update
from sqlalchemy.orm import Session

from open_scheduler.engine.localtime import at, zone
from open_scheduler.schemas import QuotaPatch
from open_scheduler.service import SchedulerSession
from open_scheduler.storage import Database
from open_scheduler.storage.models import Booking, BookingSeries, Resource
from open_scheduler_products.planning import swap
from open_scheduler_products.planning.swap import _Swap  # pyright: ignore[reportPrivateUsage]

from .leave_helpers import activate_leave, types_of
from .people_helpers import Place, place_at
from .planning_helpers import API, Plan, activate_planning
from .test_planning_capacity_concurrency import meanwhile

NOW = datetime(2027, 3, 10, 8, tzinfo=UTC)  # a Wednesday
BERLIN = zone("Europe/Berlin")


def day(text: str) -> str:
    """A day of the plan (Berlin) as the UTC time its midnight is."""
    return at(date.fromisoformat(text), 0, BERLIN).isoformat().replace("+00:00", "Z")


@pytest.fixture
def place(db: Database) -> Iterator[Place]:
    with place_at(db, NOW) as made:
        yield made


@pytest.fixture
def plan(place: Place) -> Plan:
    return activate_planning(place)


class Team:
    """A plan with a project, an open role, Anna (linked to `u-anna`) and Ben."""

    def __init__(self, plan: Plan) -> None:
        self.plan = plan
        self.project = plan.project("Apollo")
        self.role = plan.role("Developer")
        self.anna = plan.person("Anna", account="u-anna")
        self.ben = plan.person("Ben")

    def allocate(self, resource: str, first: str, last: str, *, amount: float = 4, **more: Any) -> str:
        body = {
            "booking_type_id": more.pop("project", self.project),
            "resources": [{"resource_id": resource, "amount": amount}],
            "start": day(first),
            "end": day(last),
            **more,
        }
        return str(self.plan.call("POST", "/bookings", body, status=201, user="pia")["id"])

    def swap(
        self,
        person: str | None = None,
        period: tuple[str | None, str | None] = (None, None),
        *,
        role: str | None = None,
        dry_run: bool = False,
        status: int = 200,
        user: str = "pia",
    ) -> Any:
        """Swap `person` (Anna) in for `role` (the Developer), in `period` (from, to), each side sent if given."""
        body: dict[str, Any] = {"person_id": person or self.anna, "dry_run": dry_run}
        body |= {key: value for key, value in zip(("from", "to"), period, strict=True) if value is not None}
        path = f"{API}/roles/{role or self.role}/swap"
        return self.plan.call("POST", path, body, status=status, user=user)

    def booking(self, id: str) -> Any:
        return self.plan.call("GET", f"/bookings/{id}", status=200)

    def held(self, id: str) -> tuple[list[str], str, str]:
        found = self.booking(id)
        return [r["resource_id"] for r in found["resources"]], found["start"], found["end"]

    def of(self, resource: str) -> list[Any]:
        """The resource's bookings in the plan, by start."""
        params = {
            "workspace_id": self.plan.workspace,
            "resource_id": resource,
            "from": day("2027-01-01"),
            "to": day("2027-12-31"),
        }
        found = self.plan.call("GET", "/bookings", status=200, params=params)["items"]
        return sorted(found, key=lambda b: (b["start"], b["id"]))


@pytest.fixture
def team(plan: Plan) -> Team:
    return Team(plan)


def _spans(bookings: list[Any]) -> list[tuple[str, str]]:
    return [(b["start"], b["end"]) for b in bookings]


# --- decision 8 ------------------------------------------------------------------------------------------------------


def test_an_allocation_inside_the_period_moves_with_its_amount(team: Team) -> None:
    inside = team.allocate(team.role, "2027-05-03", "2027-05-08", amount=6)
    outside = team.allocate(team.role, "2027-06-07", "2027-06-12")
    answer = team.swap(period=("2027-05-01", "2027-06-01"))
    assert (answer["moved"], answer["split"], answer["left"]) == ([inside], [], [])
    moved = team.booking(inside)
    assert moved["resources"] == [{"resource_id": team.anna, "amount": 6}]
    assert moved["booked_for"] == "u-anna"  # as a new allocation of hers would be
    assert team.held(outside)[0] == [team.role]


def test_without_a_period_every_allocation_ahead_moves(team: Team) -> None:
    first = team.allocate(team.role, "2027-04-05", "2027-04-10")
    second = team.allocate(team.role, "2027-09-06", "2027-09-11")
    answer = team.swap()
    assert sorted(answer["moved"]) == sorted([first, second])
    assert team.of(team.role) == []


def test_without_from_the_period_starts_today(team: Team) -> None:
    """As the web sends it: what ended before today stays with the role, untouched and unlisted, and one running
    today is split there."""
    ended = team.allocate(team.role, "2027-02-01", "2027-02-06")
    running = team.allocate(team.role, "2027-03-08", "2027-03-13")  # today is Wednesday March 10th
    ahead = team.allocate(team.role, "2027-04-05", "2027-04-10")
    answer = team.swap()
    assert (answer["moved"], answer["left"]) == ([ahead], [])
    ((split),) = answer["split"]
    assert split["booking_id"] == running and len(split["new_ids"]) == 1
    assert team.held(ended) == ([team.role], day("2027-02-01"), day("2027-02-06"))
    assert team.held(running) == ([team.role], day("2027-03-08"), day("2027-03-10"))
    assert team.held(split["new_ids"][0]) == ([team.anna], day("2027-03-10"), day("2027-03-13"))


def test_a_period_open_at_its_end_splits_at_its_start(team: Team) -> None:
    early = team.allocate(team.role, "2027-04-26", "2027-05-08")
    late = team.allocate(team.role, "2027-09-06", "2027-09-11")
    answer = team.swap(period=("2027-05-03", None))
    assert (answer["moved"], answer["left"]) == ([late], [])
    ((split),) = answer["split"]
    assert split["booking_id"] == early and len(split["new_ids"]) == 1
    assert team.held(early) == ([team.role], day("2027-04-26"), day("2027-05-03"))
    assert team.held(split["new_ids"][0]) == ([team.anna], day("2027-05-03"), day("2027-05-08"))
    assert team.held(late)[0] == [team.anna]


def test_a_period_with_only_to_starts_today_and_splits_at_both(team: Team) -> None:
    across = team.allocate(team.role, "2027-03-08", "2027-06-05", amount=3)  # from before today to after `to`
    inside = team.allocate(team.role, "2027-04-05", "2027-04-10")
    after = team.allocate(team.role, "2027-06-07", "2027-06-12")
    answer = team.swap(period=(None, "2027-05-31"))
    assert (answer["moved"], answer["left"]) == ([inside], [])
    ((split),) = answer["split"]
    mine, rest = split["new_ids"]
    assert split["booking_id"] == across
    assert team.held(across) == ([team.role], day("2027-03-08"), day("2027-03-10"))
    assert team.held(mine) == ([team.anna], day("2027-03-10"), day("2027-05-31"))
    assert team.held(rest) == ([team.role], day("2027-05-31"), day("2027-06-05"))
    assert team.booking(mine)["resources"][0]["amount"] == 3
    assert team.held(after)[0] == [team.role]


def test_only_to_ending_by_today_is_refused(team: Team) -> None:
    refused = team.swap(status=422, period=(None, "2027-03-10"))  # the period would start and end today
    assert refused["errors"][0]["path"] == ["to"]


def test_one_crossing_both_edges_is_split_there(team: Team) -> None:
    long = team.allocate(team.role, "2027-04-26", "2027-05-22", amount=5, tentative=True, description="Kick-off")
    answer = team.swap(period=("2027-05-03", "2027-05-15"))
    assert answer["moved"] == [] and answer["left"] == []
    ((split),) = answer["split"]
    assert split["booking_id"] == long and len(split["new_ids"]) == 2
    mine, after = split["new_ids"]
    assert team.held(long) == ([team.role], day("2027-04-26"), day("2027-05-03"))
    assert team.held(after) == ([team.role], day("2027-05-15"), day("2027-05-22"))
    assert team.held(mine) == ([team.anna], day("2027-05-03"), day("2027-05-15"))
    for id in (mine, after):
        copy = team.booking(id)
        assert (copy["booking_type_id"], copy["tentative"], copy["description"]) == (team.project, True, "Kick-off")
        assert copy["resources"][0]["amount"] == 5
    assert team.booking(mine)["booked_for"] == "u-anna"


def test_one_crossing_one_edge_keeps_the_part_outside(team: Team) -> None:
    early = team.allocate(team.role, "2027-04-26", "2027-05-08")
    late = team.allocate(team.role, "2027-05-24", "2027-06-05")
    answer = team.swap(period=("2027-05-03", "2027-05-31"))
    assert [s["booking_id"] for s in answer["split"]] == sorted([early, late])
    assert all(len(s["new_ids"]) == 1 for s in answer["split"])
    assert _spans(team.of(team.role)) == [
        (day("2027-04-26"), day("2027-05-03")),
        (day("2027-05-31"), day("2027-06-05")),
    ]
    assert _spans(team.of(team.anna)) == [
        (day("2027-05-03"), day("2027-05-08")),
        (day("2027-05-24"), day("2027-05-31")),
    ]


def _series(team: Team, first: str, count: int, resource: str | None = None, *, project: str | None = None) -> Any:
    body = {
        "booking_type_id": project or team.project,
        "resources": [{"resource_id": resource or team.role, "amount": 4}],
        "start": day(first),
        "end": day(str(date.fromisoformat(first) + timedelta(days=1))),
        "rule": f"FREQ=WEEKLY;COUNT={count}",
    }
    return team.plan.call("POST", "/series", body, status=201, user="pia")


def test_a_series_inside_the_period_moves_whole(team: Team) -> None:
    made = _series(team, "2027-05-03", 3)
    occurrences = sorted(b["id"] for b in made["bookings"])
    answer = team.swap(period=("2027-05-01", "2027-06-01"))
    assert sorted(answer["moved"]) == occurrences and answer["left"] == []
    series = team.plan.call("GET", f"/series/{made['id']}", status=200)
    assert [r["resource_id"] for r in series["resources"]] == [team.anna]
    assert all(team.held(id)[0] == [team.anna] for id in occurrences)


def test_a_series_reaching_outside_the_period_is_left(team: Team) -> None:
    made = _series(team, "2027-05-24", 3)  # May 24, May 31, June 7
    answer = team.swap(period=("2027-05-01", "2027-06-01"))
    inside = sorted(b["id"] for b in made["bookings"] if b["start"] < day("2027-06-01"))
    assert answer["moved"] == []
    assert sorted(entry["booking_id"] for entry in answer["left"]) == inside
    assert {entry["reason"] for entry in answer["left"]} == {"series_outside"}
    assert all(team.held(b["id"])[0] == [team.role] for b in made["bookings"])


def test_a_series_moves_its_occurrences_ahead_and_lists_the_started(team: Team) -> None:
    made = _series(team, "2027-03-08", 4)  # the first one has started (it's March 10th)
    started, *ahead = sorted(made["bookings"], key=lambda b: b["start"])
    answer = team.swap(period=("2027-03-01", "2027-04-01"))
    assert sorted(answer["moved"]) == sorted(b["id"] for b in ahead)
    assert answer["left"] == [{"booking_id": started["id"], "reason": "started"}]
    assert team.held(started["id"])[0] == [team.role]


def test_occurrences_changed_on_their_own_move_alone(team: Team) -> None:
    made = _series(team, "2027-05-03", 3)
    first, second, third = sorted(made["bookings"], key=lambda b: b["start"])
    team.plan.call("PATCH", f"/bookings/{second['id']}", {"resources": [{"resource_id": team.ben}]}, status=200)
    answer = team.swap()  # a series' change would give Ben's occurrence to Anna too
    assert sorted(answer["moved"]) == sorted([first["id"], third["id"]])
    assert team.held(second["id"])[0] == [team.ben]
    series = team.plan.call("GET", f"/series/{made['id']}", status=200)
    assert [r["resource_id"] for r in series["resources"]] == [team.role]


def test_an_allocation_the_person_is_on_already_is_left(team: Team) -> None:
    body = {
        "booking_type_id": team.project,
        "resources": [{"resource_id": team.role, "amount": 2}, {"resource_id": team.anna, "amount": 2}],
        "start": day("2027-05-03"),
        "end": day("2027-05-08"),
    }
    both = team.plan.call("POST", "/bookings", body, status=201, user="pia")["id"]
    answer = team.swap()
    assert answer["left"] == [{"booking_id": both, "reason": "already_on"}]
    assert sorted(team.held(both)[0]) == sorted([team.role, team.anna])


def test_only_allocations_to_the_plans_projects_move(team: Team) -> None:
    body = {"workspace_id": team.plan.workspace, "name": "Training", "color": "#336699", "blocks": "shared"}
    training = team.plan.call("POST", "/booking-types", body, status=201)["id"]  # a type of Advanced, not a project
    other = team.allocate(team.role, "2027-05-03", "2027-05-08", project=training)
    zeus = team.allocate(team.role, "2027-05-10", "2027-05-15", project=team.plan.project("Zeus"))
    answer = team.swap()
    assert answer["moved"] == [zeus]
    assert team.held(other)[0] == [team.role]


def test_a_refusal_moves_nothing(team: Team) -> None:
    inside = team.allocate(team.role, "2027-05-03", "2027-05-08")
    crossing = team.allocate(team.role, "2027-05-24", "2027-06-12")
    rules = {"rules": [{"kind": "duration", "min": "P10D"}]}  # set after: the parts made anew are shorter
    team.plan.call("PATCH", f"/booking-types/{team.project}", rules, status=200)
    refused = team.swap(status=422, period=("2027-05-01", "2027-06-01"))
    assert [e["code"] for e in refused["errors"]] == ["booking.too_short"]
    assert team.held(inside)[0] == [team.role]
    assert team.held(crossing) == ([team.role], day("2027-05-24"), day("2027-06-12"))
    assert team.of(team.anna) == []


def test_an_archived_projects_allocations_stay_with_the_role(team: Team) -> None:
    """Never a refusal: what a whole move, a split and a series' move would do to an archived project's allocations
    is left undone, each listed; the other projects' allocations move."""
    zeus = team.plan.project("Zeus")
    whole = team.allocate(team.role, "2027-05-03", "2027-05-08", project=zeus)
    crossing = team.allocate(team.role, "2027-05-24", "2027-06-12", project=zeus)
    made = _series(team, "2027-05-10", 2, project=zeus)
    apollo = team.allocate(team.role, "2027-05-17", "2027-05-22")
    team.plan.call("PATCH", f"/booking-types/{zeus}", {"archived": True}, status=200)
    answer = team.swap(period=("2027-05-01", "2027-06-01"))
    occurrences = [b["id"] for b in made["bookings"]]
    assert (answer["moved"], answer["split"]) == ([apollo], [])
    assert sorted(answer["left"], key=lambda entry: entry["booking_id"]) == [
        {"booking_id": id, "reason": "archived"} for id in sorted([whole, crossing, *occurrences])
    ]
    assert team.held(whole) == ([team.role], day("2027-05-03"), day("2027-05-08"))
    assert team.held(crossing) == ([team.role], day("2027-05-24"), day("2027-06-12"))
    assert all(team.held(id)[0] == [team.role] for id in occurrences)
    assert [b["id"] for b in team.of(team.anna)] == [apollo]


def _told(team: Team, user: str = "u-anna") -> list[tuple[str, str]]:
    """What `user` was told, once the due jobs ran: each notice's subject and title, sorted."""
    team.plan.place.run_jobs()
    found = team.plan.call("GET", "/notices", status=200, user=user, params={"limit": 100})["items"]
    return sorted((n["subject_id"], n["title"]) for n in found)


def _last_seq(team: Team) -> int:
    return int(team.plan.call("GET", "/events", status=200)["last_seq"])


def test_a_dry_run_answers_and_changes_nothing(team: Team) -> None:
    inside = team.allocate(team.role, "2027-05-03", "2027-05-08")
    crossing = team.allocate(team.role, "2027-05-24", "2027-06-12")
    before = [team.booking(id) for id in (inside, crossing)]
    assert _told(team) == []
    seq = _last_seq(team)
    answer = team.swap(dry_run=True, period=("2027-05-01", "2027-06-01"))
    assert answer["moved"] == [inside] and [s["booking_id"] for s in answer["split"]] == [crossing]
    assert [team.booking(id) for id in (inside, crossing)] == before
    assert team.of(team.anna) == []
    assert team.plan.call("GET", "/events", status=200, params={"after": seq})["items"] == []  # no event written
    assert _told(team) == []  # so no notice either


def test_the_person_hears_of_the_allocations_they_now_hold(team: Team) -> None:
    """The core's notice per allocation the person took over (decision 12): moved whole, the part inside a split, and a
    series moved whole once; Planning's words. The role is nobody's, and the planner is the actor."""
    whole = team.allocate(team.role, "2027-05-03", "2027-05-08")
    crossing = team.allocate(team.role, "2027-05-24", "2027-06-12")
    made = _series(team, "2027-05-10", 2)
    assert _told(team) == []
    seq = _last_seq(team)
    answer = team.swap(period=("2027-05-01", "2027-06-01"))
    ((split),) = answer["split"]
    assert team.plan.call("GET", "/events", status=200, params={"after": seq})["items"]  # a real swap writes events
    assert _told(team) == sorted(
        [
            (whole, "Anna’s allocation on Apollo changed"),
            (split["new_ids"][0], "You’re planned on Apollo"),
            (made["id"], "Anna’s repeating allocation on Apollo changed"),
        ]
    )
    assert crossing == split["booking_id"]
    assert _told(team, "u-ben") == []


def test_who_made_an_allocation_reads_whose_it_is(team: Team) -> None:
    """An allocation's changes and removal reach its people (who made it, whom it's for, the person), so a planner
    reads them of another planner's change too: none says "your", each names whose allocation it is. Read after the
    allocations are gone, the changes still say what they said."""
    team.plan.enlist("paul", "planner")
    one = team.allocate(team.anna, "2027-05-03", "2027-05-08")
    made = _series(team, "2027-05-10", 2, team.anna)
    team.plan.call("PATCH", f"/bookings/{one}", {"end": day("2027-05-07")}, status=200, user="paul")
    now = team.plan.call("PATCH", f"/series/{made['id']}", {"rule": "FREQ=WEEKLY;COUNT=3"}, status=200, user="paul")
    team.plan.call("DELETE", f"/bookings/{one}", status=204, user="paul")
    team.plan.call("DELETE", f"/series/{now['id']}", status=204, user="paul")
    assert sorted(title for _, title in _told(team, "pia")) == [
        "Anna’s allocation on Apollo changed",
        "Anna’s allocation on Apollo was removed",
        "Anna’s repeating allocation on Apollo changed",
        "Anna’s repeating allocation on Apollo was removed",
    ]


@pytest.mark.parametrize("what", ["move", "split", "series"])
def test_a_change_meanwhile_refuses_the_swap(team: Team, monkeypatch: pytest.MonkeyPatch, what: str) -> None:
    """Each write passes the version the swap read: a row changed between the read and its write (its version bumped
    in the swap's own transaction, as another write would have) refuses the whole swap, and nothing moves."""
    other = team.allocate(team.role, "2027-05-10", "2027-05-15")
    model: type[Booking] | type[BookingSeries]
    if what == "series":
        changed, model = _series(team, "2027-05-17", 2)["id"], BookingSeries
    else:
        first, last = ("2027-05-03", "2027-05-08") if what == "move" else ("2027-05-24", "2027-06-12")
        changed, model = team.allocate(team.role, first, last), Booking
    before = team.of(team.role)
    read = _Swap._lock_and_read  # pyright: ignore[reportPrivateUsage]

    def then_changed(swap: _Swap) -> list[Booking]:
        found = read(swap)
        bump = update(model).where(model.id == uuid.UUID(changed)).values(version=model.version + 1)
        swap.s.execute(bump.execution_options(synchronize_session=False))  # the rows the swap read keep their version
        return found

    monkeypatch.setattr(_Swap, "_lock_and_read", then_changed)
    refused = team.swap(status=409, period=("2027-05-01", "2027-06-01"))
    assert refused["code"] == "products.swap_stale"
    monkeypatch.undo()
    assert team.of(team.role) == before and team.of(team.anna) == []
    assert team.held(other)[0] == [team.role]


# --- refused ---------------------------------------------------------------------------------------------------------


def test_a_role_of_no_plan_or_anything_else_is_404(team: Team) -> None:
    for other in (team.anna, str(uuid.uuid4())):
        assert team.swap(role=other, status=404)["code"] == "products.not_a_role"
    kind = team.plan.call("GET", f"/resources/{team.role}", status=200)["resource_type_id"]
    loose = team.plan.call("POST", "/resources", {"resource_type_id": kind, "name": "Elsewhere"}, status=201)["id"]
    assert team.swap(role=loose, status=404)["code"] == "products.not_a_role"  # not in the plan's tree


def test_a_person_must_be_a_current_person_of_the_plan(team: Team) -> None:
    for other in (team.role, str(uuid.uuid4())):
        refused = team.swap(other, status=422)
        assert [(e["code"], e["path"]) for e in refused["errors"]] == [("products.not_a_person", ["person_id"])]
    team.plan.call("PATCH", f"/resources/{team.ben}", {"active_until": "2027-03-01"}, status=200)
    assert team.swap(team.ben, status=422)["errors"][0]["code"] == "products.not_a_person"


def test_a_team_member_may_not_swap(team: Team) -> None:
    team.allocate(team.role, "2027-05-03", "2027-05-08")
    team.swap(user="max", status=403)


def test_a_period_ending_before_it_starts_is_refused(team: Team) -> None:
    refused = team.swap(status=422, period=("2027-05-03", "2027-05-03"))
    assert refused["errors"][0]["path"] == ["to"]


# --- Review Focus 2: a holiday and the person's approved leave -------------------------------------------------------


def test_a_split_in_a_week_with_a_holiday_and_leave_warns_the_person_is_away(team: Team, place: Place) -> None:
    leave = str(activate_leave(place).workspace.id)
    vacation = types_of(place, leave)["Vacation"]["id"]
    body = {
        "booking_type_id": vacation,
        "resources": [{"resource_id": team.anna}],
        "start": day("2027-05-04"),
        "end": day("2027-05-06"),
        "status": "confirmed",
    }
    place.call("POST", "/bookings", body, status=201)  # approved: Tuesday and Wednesday
    long = team.allocate(team.role, "2027-04-19", "2027-05-29")  # Ascension Day is Thursday May 6th
    answer = team.swap(period=("2027-05-03", "2027-05-08"))
    ((split),) = answer["split"]
    mine, after = split["new_ids"]
    assert _spans(team.of(team.anna)) == [(day("2027-05-03"), day("2027-05-08"))]
    assert team.held(mine)[0] == [team.anna]
    assert _spans(team.of(team.role)) == [
        (day("2027-04-19"), day("2027-05-03")),
        (day("2027-05-08"), day("2027-05-29")),
    ]
    assert split["booking_id"] == long and team.held(after)[0] == [team.role]
    away = [w for w in answer["warnings"] if w["params"].get("resource_id") == team.anna]
    assert away and {w["code"] for w in away} <= {"booking.conflict", "booking.over_capacity"}


# --- Review Focus 1: two planners swap the same role at once ----------------------------------------------------------


def test_a_second_swap_finds_nothing_left(team: Team) -> None:
    first = team.allocate(team.role, "2027-05-03", "2027-05-08")
    assert team.swap()["moved"] == [first]
    assert team.swap(team.ben) == {"moved": [], "split": [], "left": [], "warnings": []}
    assert team.held(first)[0] == [team.anna]


def _at_once(*work: Callable[[], Any]) -> list[Any]:
    barrier = threading.Barrier(len(work))
    outcomes: list[Any] = []

    def run(job: Callable[[], Any]) -> None:
        barrier.wait()
        try:
            outcomes.append(job())
        except Exception as error:  # an outcome like any other
            outcomes.append(error)

    threads = [threading.Thread(target=run, args=(job,)) for job in work]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    return outcomes


def test_two_swaps_at_once_move_each_allocation_once(team: Team, db: Database) -> None:
    if db.dialect_name != "postgresql":
        pytest.skip("PostgreSQL only: SQLite runs one write at a time")
    team.plan.enlist("paul", "planner")
    ids = {team.allocate(team.role, f"2027-05-{d:02}", f"2027-05-{d + 1:02}") for d in (3, 4, 5, 10, 11)}
    crossing = team.allocate(team.role, "2027-05-24", "2027-06-12")

    def swapping(user: str, person: str) -> Callable[[], Any]:
        return lambda: (person, team.swap(person, user=user, period=("2027-05-01", "2027-06-01")))

    outcomes = _at_once(swapping("pia", team.anna), swapping("paul", team.ben))
    assert not any(isinstance(o, Exception) for o in outcomes), outcomes
    winners = [(person, answer) for person, answer in outcomes if answer["moved"]]
    assert len(winners) == 1, outcomes
    (person, won), (other, lost) = winners[0], next(o for o in outcomes if o[0] != winners[0][0])
    assert sorted(won["moved"]) == sorted(ids) and [s["booking_id"] for s in won["split"]] == [crossing]
    assert lost == {"moved": [], "split": [], "left": [], "warnings": []}
    assert len(team.of(person)) == len(ids) + 1  # each moved once, and the part inside the split one
    assert team.of(other) == []
    assert _spans(team.of(team.role)) == [(day("2027-06-01"), day("2027-06-12"))]
    assert team.held(crossing)[0] == [team.role]


def test_a_swap_and_a_change_of_what_a_quota_counts_at_once_both_go_through(
    team: Team, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Such a change under Advanced holds the counting, then the quota's row. So does the swap, as a booking does."""
    if db.dialect_name != "postgresql":
        pytest.skip("PostgreSQL only: SQLite runs one write at a time")
    plan, role = team.plan, uuid.UUID(team.role)
    allocation = team.allocate(team.role, "2027-05-03", "2027-05-08")
    body = {"workspace_id": plan.workspace, "name": "Hours", "unit": "hours", "per": "resource", "period": "month"}
    limit = plan.call("POST", "/quotas", {**body, "booking_type_ids": [team.project], "allowance": 900}, status=201)
    counted = [uuid.UUID(team.project), uuid.UUID(plan.project("Gemini"))]
    lock = swap._lock  # pyright: ignore[reportPrivateUsage]

    def has_quotas(_: Session) -> None: ...

    gate = SimpleNamespace(has_quotas=has_quotas)  # where `meanwhile` stops the swap

    def locking(s: Session, column: Any, ids: Any, *, key_share: bool) -> None:
        if column is Resource.id:
            gate.has_quotas(s)
        lock(s, column, ids, key_share=key_share)

    def swapping(session: SchedulerSession) -> Any:
        return swap.swap_in(session, role, swap.SwapIn(person_id=uuid.UUID(team.anna)))

    def counting(session: SchedulerSession) -> Any:
        return session.quotas.update(uuid.UUID(limit["id"]), QuotaPatch(booking_type_ids=counted))

    monkeypatch.setattr(swap, "_lock", locking)
    outcomes = meanwhile(plan.place, monkeypatch, gate, swapping, counting, at="has_quotas")
    assert outcomes["waited"] and not any(isinstance(o, Exception) for o in outcomes.values()), outcomes
    assert [str(id) for id in outcomes["people"].moved] == [allocation]
    assert set(outcomes["other"].booking_type_ids) == set(counted)

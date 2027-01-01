"""The sample organization's Gantt plans (M10 spec §8.3, M12 spec §9): a website relaunch that runs forward and is
under way, and a trade fair planned back from its last day. Made as a person would make them, with dates relative to
the day they're made. No one but the maker has an account there yet, so the maker is their only member."""

import copy
import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Any, Final

from open_scheduler.service import SchedulerSession

from .access import gantt_context
from .answers import TaskOut
from .changes import ChangeOut, change_tasks
from .ops import ChangeIn
from .plans import PlanIn, make_plan

__all__ = ["GANTT_SAMPLES_TEMPLATE", "make_sample_plans", "samples_template", "wants_samples"]

GANTT_SAMPLES_TEMPLATE: Final = "products.gantt_samples"
_MARK: Final = "samples"


def samples_template(document: dict[str, Any]) -> dict[str, Any]:
    """The product's template, its workspace marked: a product's `setup` isn't told whether samples were asked for."""
    made = copy.deepcopy(document)
    made["workspace"]["metadata"] = {_MARK: True}
    return made


def wants_samples(metadata: dict[str, Any]) -> bool:
    return metadata.get(_MARK) is True


@dataclass(frozen=True)
class _Task:
    key: str
    en: str
    de: str
    days: int = 0  # 0: a milestone
    parent: str | None = None
    group: bool = False
    at_start: bool = False  # a milestone at the start of its day
    unscheduled: bool = False


# (source, target, type, lag in days)
_Link = tuple[str, str, str, int]

_WEBSITE: Final = (
    _Task("concept", "Concept", "Konzept", group=True),
    _Task("kickoff", "Kick-off", "Startschuss", parent="concept", at_start=True),
    _Task("analyse", "Review the current site", "Bestehende Website prüfen", 3, "concept"),
    _Task("interviews", "Interview users", "Nutzer befragen", 4, "concept"),
    _Task("structure", "Plan the site structure", "Seitenstruktur planen", 3, "concept"),
    _Task("concept_ok", "Concept approved", "Konzept freigegeben", parent="concept"),
    _Task("design", "Design", "Gestaltung", group=True),
    _Task("wireframes", "Wireframes", "Wireframes", 4, "design"),
    _Task("visual", "Visual design", "Visuelles Design", 6, "design"),
    _Task("design_ok", "Design approved", "Design freigegeben", parent="design"),
    _Task("photos", "Team photos", "Teamfotos", 1, "design", unscheduled=True),
    _Task("build", "Build", "Umsetzung", group=True),
    _Task("cms", "Set up the content system", "Redaktionssystem einrichten", 3, "build"),
    _Task("licences", "Clear the image licences", "Bildlizenzen klären", 4, "build"),
    _Task("texts", "Write the texts", "Texte schreiben", 9, "build"),
    _Task("templates", "Build the page templates", "Seitenvorlagen umsetzen", 8, "build"),
    _Task("content", "Move the content", "Inhalte übertragen", 5, "build"),
    _Task("launch", "Launch", "Start", group=True),
    _Task("training", "Train the editors", "Redaktion schulen", 2, "launch"),
    _Task("test", "Test on all devices", "Auf allen Geräten testen", 5, "launch"),
    _Task("redirects", "Set up redirects", "Weiterleitungen einrichten", 2, "launch"),
    _Task("golive", "Go live", "Website geht online", parent="launch"),
)
_WEBSITE_LINKS: Final[tuple[_Link, ...]] = (
    ("kickoff", "analyse", "fs", 0),
    ("kickoff", "interviews", "fs", 0),
    ("analyse", "structure", "fs", 0),
    ("interviews", "structure", "fs", 0),
    ("structure", "concept_ok", "fs", 0),
    ("concept_ok", "wireframes", "fs", 0),
    ("wireframes", "visual", "fs", 0),
    ("visual", "design_ok", "fs", 2),
    ("concept_ok", "cms", "fs", 0),
    ("concept_ok", "licences", "fs", 0),
    ("wireframes", "texts", "ss", 2),
    ("design_ok", "templates", "fs", 0),
    ("cms", "templates", "fs", 0),
    ("templates", "content", "ss", 3),
    ("texts", "content", "fs", 0),
    ("licences", "content", "fs", 0),
    ("templates", "test", "fs", 0),
    ("content", "training", "ss", 0),
    ("test", "redirects", "ff", 0),
    ("test", "golive", "fs", 0),
    ("redirects", "golive", "fs", 0),
    ("training", "golive", "fs", 0),
)
# What is over is done and what is under way is part done, but for these:
_LATE: Final = {"licences": 40}  # over, and not finished
_PART: Final = {"visual": 50, "texts": 60}
_DEADLINES: Final = {"texts": -1}  # days from today: yesterday's, and the texts aren't finished

_FAIR: Final = (
    _Task("planning", "Planning", "Planung", group=True),
    _Task("goals", "Set goals and budget", "Ziele und Budget festlegen", 4, "planning"),
    _Task("space", "Book the stand space", "Standfläche buchen", 3, "planning"),
    _Task("concept", "Stand concept", "Standkonzept", 8, "planning"),
    _Task("material", "Stand and material", "Stand und Material", group=True),
    _Task("order", "Order the stand", "Standbau beauftragen", 3, "material"),
    _Task("production", "Build the stand", "Stand anfertigen", 15, "material"),
    _Task("brochure", "Design the brochure", "Broschüre gestalten", 8, "material"),
    _Task("print", "Print the brochure", "Broschüre drucken", 6, "material"),
    _Task("giveaways", "Order giveaways", "Werbeartikel bestellen", 2, "material"),
    _Task("people", "Invitations and team", "Einladungen und Team", group=True),
    _Task("customers", "Make the customer list", "Kundenliste erstellen", 4, "people"),
    _Task("invite", "Send the invitations", "Einladungen versenden", 2, "people"),
    _Task("shifts", "Plan the stand shifts", "Standdienste planen", 3, "people"),
    _Task("travel", "Book travel and hotel", "Reise und Hotel buchen", 2, "people"),
    _Task("briefing", "Brief the team", "Team einweisen", 1, "people"),
    _Task("onsite", "At the fair", "Auf der Messe", group=True),
    _Task("setup", "Set up the stand", "Stand aufbauen", 2, "onsite"),
    _Task("opening", "Fair opens", "Messeeröffnung", parent="onsite", at_start=True),
    _Task("fair", "Trade fair", "Messetage", 3, "onsite"),
    _Task("dismantle", "Dismantle the stand", "Stand abbauen", 1, "onsite"),
)
_FAIR_LINKS: Final[tuple[_Link, ...]] = (
    ("goals", "space", "fs", 0),
    ("space", "concept", "fs", 0),
    ("concept", "order", "fs", 0),
    ("order", "production", "fs", 0),
    ("concept", "brochure", "ss", 3),
    ("brochure", "print", "fs", 0),
    ("goals", "giveaways", "fs", 0),
    ("customers", "invite", "fs", 0),
    ("brochure", "invite", "fs", 0),
    ("invite", "opening", "fs", 14),
    ("space", "travel", "fs", 5),
    ("shifts", "briefing", "fs", 0),
    ("briefing", "opening", "fs", 2),
    ("giveaways", "setup", "fs", 7),
    ("print", "setup", "fs", 3),
    ("production", "setup", "fs", 0),
    ("setup", "opening", "fs", 0),
    ("opening", "fair", "fs", 0),
    ("fair", "dismantle", "fs", 0),
)


def _change(session: SchedulerSession, plan_id: uuid.UUID, operations: Sequence[dict[str, Any]]) -> ChangeOut:
    return change_tasks(session, plan_id, ChangeIn.model_validate({"id": uuid.uuid4(), "operations": operations}))


def _build(
    session: SchedulerSession, plan_id: uuid.UUID, language: str, tasks: Sequence[_Task], links: Sequence[_Link]
) -> dict[str, TaskOut]:
    """The tree and its links, in one change; the tasks as the plan then has them, by their key."""
    ids = {task.key: uuid.uuid4() for task in tasks}
    operations: list[dict[str, Any]] = []
    for task in tasks:
        add: dict[str, Any] = {
            "op": "task.add",
            "id": ids[task.key],
            "name": task.de if language == "de" else task.en,
            "parent_id": ids[task.parent] if task.parent else None,
        }
        if task.unscheduled:
            add["unscheduled"] = True
        if not task.group:
            add |= {"duration": task.days} if task.days else {"milestone": True}
        operations.append(add)
        if task.at_start:
            operations.append({"op": "task.change", "id": ids[task.key], "version": 1, "milestone_at": "start"})
    operations += [
        {
            "op": "link.add",
            "id": uuid.uuid4(),
            "source_id": ids[source],
            "target_id": ids[target],
            "type": kind,
            "lag": lag,
        }
        for source, target, kind, lag in links
    ]
    made = {task.id: task for task in _change(session, plan_id, operations).tasks}
    return {key: made[id] for key, id in ids.items()}


def _progress(tasks: dict[str, TaskOut], today: date) -> list[dict[str, Any]]:
    """The operations that say how far the website is, from the dates the calculation gave it."""
    operations: list[dict[str, Any]] = []
    for key, task in tasks.items():
        if task.group or task.start is None or task.end is None:
            continue
        change: dict[str, Any] = {}
        # `end` is the day after the last one, also for a milestone at the end of its day
        over = date.fromisoformat(task.end) <= today
        if key in _LATE:
            change = {"progress": _LATE[key], "status": "doing"}
        elif over:
            change = {"progress": 100}
        elif date.fromisoformat(task.start) <= today:
            change = {"progress": _PART.get(key, 50), "status": "doing"}
        if key in _DEADLINES:
            change["deadline"] = (today + timedelta(days=_DEADLINES[key])).isoformat()
        if change:
            operations.append({"op": "task.change", "id": task.id, "version": task.version, **change})
    return operations


def make_sample_plans(session: SchedulerSession, language: str) -> None:
    """Both plans, as the activating admin's; `language`: the organization's, "de" or "en"."""
    today = gantt_context(session).today
    said = "de" if language == "de" else "en"
    website = make_plan(
        session,
        PlanIn(
            name={"en": "Website relaunch", "de": "Relaunch der Website"}[said],
            start=(today - timedelta(days=14)).isoformat(),
        ),
    )
    tasks = _build(session, website.id, said, _WEBSITE, _WEBSITE_LINKS)
    _change(session, website.id, _progress(tasks, today))
    fair = make_plan(
        session,
        PlanIn(
            name={"en": "Trade fair", "de": "Messeauftritt"}[said],
            color="#a0688c",
            direction="backward",
            end=(today + timedelta(days=71)).isoformat(),  # its last day is ten weeks ahead
        ),
    )
    _build(session, fair.id, said, _FAIR, _FAIR_LINKS)

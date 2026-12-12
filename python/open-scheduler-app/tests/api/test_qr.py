"""QR codes (M8 spec §6.2; part E plan decision 25, Review Focus 5): `qr.svg` holds one resource's permalink,
`qr-sheet.svg` one symbol per resource of a workspace's tree (or a node's part of it), each titled with the
resource's name; both read as the caller, and anything they may not see is the same 404."""

import re
import uuid
from collections.abc import Iterator
from pathlib import Path
from typing import Any
from xml.etree import ElementTree

import pytest

from open_scheduler.schemas import NodeIn, ResourceIn, ResourceTypeIn, WorkspaceIn
from open_scheduler.storage import Database
from open_scheduler_app.totp import qr_svg

from ..conftest import FakeClock, Secrets
from .conftest import make_world, problem
from .test_organization_admin import Acme, make_acme

QR = "/api/app/v1/qr.svg"
SHEET = "/api/app/v1/qr-sheet.svg"


@pytest.fixture
def acme(
    database: Database, clock: FakeClock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, secrets: Secrets
) -> Iterator[Acme]:
    with make_world(database, clock, tmp_path / "data", monkeypatch, secrets) as world:
        yield make_acme(world)


def get(acme: Acme, path: str, user: Any = None) -> Any:
    return acme.world.call("GET", path, session=acme.session(user or acme.alice), organization=acme.id)


def lab(acme: Acme, names: list[str], *, nest: bool = True) -> dict[str, uuid.UUID]:
    """A workspace "Lab" whose tree is a group "Room" holding the resources `names` in order, as Alice."""
    with acme.library(acme.alice) as ss:
        kind = ss.resource_types.create(ResourceTypeIn(name="Device"))
        workspace = ss.workspaces.create(WorkspaceIn(name="Lab"))
        room = ss.nodes.create(workspace.id, NodeIn(label="Room"))
        found = {"workspace": workspace.id, "room": room.id}
        for name in names:
            made = ss.resources.create(ResourceIn(resource_type_id=kind.id, name=name))
            ss.nodes.create(workspace.id, NodeIn(resource_id=made.id, parent_id=room.id if nest else None))
            found[name] = made.id
        return found


def symbols(svg: str) -> list[tuple[str, str]]:
    return re.findall(r'<symbol id="qr-([0-9a-f-]+)"[^>]*><title>(.*?)</title>', svg)


def test_one_code_holds_the_resources_permalink(acme: Acme) -> None:
    made = lab(acme, ["Microscope 1"])
    answer = get(acme, f"{QR}?resource={made['Microscope 1']}")
    assert answer.status_code == 200, answer.text
    link = f"{acme.world.state.settings.public_url}/o/{acme.id}/r/{made['Microscope 1']}"
    assert answer.text == qr_svg(link)
    assert answer.headers["content-type"].startswith("image/svg+xml")
    assert answer.headers["content-security-policy"] == "sandbox"
    assert answer.headers["x-content-type-options"] == "nosniff"


def test_another_tenants_resource_is_404(acme: Acme) -> None:
    other = acme.world.user("dave@y.example", "Dave")
    globex = acme.world.organization("Globex", other)
    acme.world.state.scheduler.bootstrap_owner(str(globex), str(other.id))
    made = lab(acme, ["Microscope 1"])
    session = acme.world.sign_in(other, globex)
    problem(acme.world.call("GET", f"{QR}?resource={made['Microscope 1']}", session=session, organization=globex),
            404, "qr.not_found")  # fmt: skip
    problem(get(acme, f"{QR}?resource={uuid.uuid4()}"), 404, "qr.not_found")


def test_the_sheet_has_a_titled_symbol_per_resource_in_tree_order(acme: Acme) -> None:
    made = lab(acme, ["Scope B", "Scope A", "</title><script>alert(1)</script>"])
    answer = get(acme, f"{SHEET}?workspace={made['workspace']}")
    assert answer.status_code == 200, answer.text
    found = symbols(answer.text)
    assert [name for _, name in found] == ["Scope B", "Scope A", "&lt;/title&gt;&lt;script&gt;alert(1)&lt;/script&gt;"]
    script = made["</title><script>alert(1)</script>"]
    assert [uuid.UUID(id) for id, _ in found] == [made["Scope B"], made["Scope A"], script]
    assert "<script" not in answer.text
    base = acme.world.state.settings.public_url
    links = re.findall(r'<symbol id="qr-[0-9a-f-]+" data-link="([^"]+)"', answer.text)
    assert links == [f"{base}/o/{acme.id}/r/{made[name]}" for name in ("Scope B", "Scope A")] + [
        f"{base}/o/{acme.id}/r/{script}"
    ]
    assert answer.headers["content-security-policy"] == "sandbox"


def test_a_control_character_in_a_name_leaves_the_sheet_well_formed(acme: Acme) -> None:
    """Review of M8 part E, M3: a vertical tab pasted from a spreadsheet isn't allowed in XML, even escaped, so the
    sheet would be ill-formed and the print page would find no codes in it. The title leaves it out."""
    made = lab(acme, ["A\x0bB", "C\x01D\x1fE"])
    answer = get(acme, f"{SHEET}?workspace={made['workspace']}")
    assert answer.status_code == 200, answer.text
    root = ElementTree.fromstring(answer.text)
    titles = [title.text for title in root.iter("{http://www.w3.org/2000/svg}title")]
    assert titles == ["AB", "CDE"]


def test_a_node_narrows_the_sheet_and_another_workspaces_node_is_404(acme: Acme) -> None:
    made = lab(acme, ["Scope A"])
    with acme.library(acme.alice) as ss:
        loose = ss.resources.create(ResourceIn(resource_type_id=ss.resource_types.list().items[0].id, name="Loose"))
        ss.nodes.create(made["workspace"], NodeIn(resource_id=loose.id))  # outside the room
        other = ss.workspaces.create(WorkspaceIn(name="Other"))
        foreign = ss.nodes.create(other.id, NodeIn(label="Elsewhere"))
    whole = symbols(get(acme, f"{SHEET}?workspace={made['workspace']}").text)
    assert [name for _, name in whole] == ["Scope A", "Loose"]
    room = symbols(get(acme, f"{SHEET}?workspace={made['workspace']}&node={made['room']}").text)
    assert [name for _, name in room] == ["Scope A"]
    problem(get(acme, f"{SHEET}?workspace={made['workspace']}&node={foreign.id}"), 404, "qr.not_found")


def test_a_member_who_may_not_view_the_workspace_gets_404(acme: Acme) -> None:
    made = lab(acme, ["Scope A"])
    problem(get(acme, f"{SHEET}?workspace={made['workspace']}", acme.carol), 404, "qr.not_found")
    problem(get(acme, f"{SHEET}?workspace={uuid.uuid4()}"), 404, "qr.not_found")


def test_more_than_500_codes_is_422(acme: Acme, monkeypatch: pytest.MonkeyPatch) -> None:
    from open_scheduler_app.api import routes_qr

    monkeypatch.setattr(routes_qr, "MAX_SHEET", 2)
    made = lab(acme, ["A", "B", "C"])
    body = problem(get(acme, f"{SHEET}?workspace={made['workspace']}"), 422, "qr.too_many")
    assert body["params"] == {"max": 2, "count": 3}


def test_it_takes_a_signed_in_member(acme: Acme) -> None:
    made = lab(acme, ["Scope A"])
    answer = acme.world.call("GET", f"{SHEET}?workspace={made['workspace']}", organization=acme.id)
    assert answer.status_code == 401

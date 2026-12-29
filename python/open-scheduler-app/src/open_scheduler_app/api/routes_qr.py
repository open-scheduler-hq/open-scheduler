"""QR codes of resources (M8 spec §6.2): a code opens the resource's page,
`<public URL>/o/<organization id>/r/<resource id>`, which asks a signed-out phone to sign in first.

- `GET /qr.svg?resource=<id>`: one code, for a member of the organization (resources are readable by every member).
- `GET /qr-sheet.svg?workspace=<id>&node=<id>`: one `<symbol id="qr-<resource id>">` per resource of the workspace's
  tree, or of the part under `node`, in tree order, each with a `<title>` of the resource's name and the address it
  holds in `data-link` (the print page shows it, and warns when it's a loopback address); at most
  `MAX_SHEET`. The print page lays them out.
- `POST /qr.svg` `{"path": "book#link=…"}`: a booking link's code (M10 spec §6.5). Its address holds a secret, so it
  comes in the body, where no log keeps it; only a booking link's address is drawn, below the public URL.

The first two read as the caller: a resource, workspace or node they may not see, or that isn't there, is the same 404.
All are served as `sandbox`ed SVG: the page fetches them with the app's client, never as a URL of their own."""

import re
import uuid
from collections.abc import Generator, Sequence
from contextlib import contextmanager
from typing import Annotated, Final
from xml.sax.saxutils import escape

import segno
from fastapi import APIRouter, Response
from pydantic import BaseModel, ConfigDict, Field

from open_scheduler.errors import Forbidden, NotFound
from open_scheduler.schemas import NodeOut, ResourceOut
from open_scheduler.service import SchedulerSession

from ..errors import AppError
from ..giving import library_user
from ..state import AppState
from ..totp import qr_svg
from .deps import OrgMember, State

__all__ = ["MAX_SHEET", "permalink", "qr_routes"]

MAX_SHEET: Final = 500
"""The most codes one sheet holds; a bigger tree is printed a node at a time."""
_SVG_HEADERS: Final = {"Content-Security-Policy": "sandbox", "X-Content-Type-Options": "nosniff"}
_BORDER: Final = 2  # modules of quiet zone around each code
# The characters XML 1.0 doesn't allow, even escaped: a name with one (a vertical tab pasted from a spreadsheet) would
# make the whole sheet ill-formed.
_NOT_XML: Final = re.compile("[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]")

qr_routes = APIRouter(prefix="/v1", tags=["organization"])


def permalink(state: AppState, organization: uuid.UUID, resource: uuid.UUID) -> str:
    """The address a resource's code holds: its page in the web app."""
    return f"{state.settings.public_url}/o/{organization}/r/{resource}"


@contextmanager
def _library(state: AppState, caller: OrgMember) -> Generator[SchedulerSession]:
    """The library as the caller in their organization; what they may not see, or that isn't there, is one 404."""
    with state.scheduler.session(str(caller.organization_id), library_user(caller)) as ss:
        try:
            yield ss
        except (NotFound, Forbidden):
            raise AppError(404, "qr.not_found") from None


def _svg(body: str) -> Response:
    return Response(body, media_type="image/svg+xml", headers=_SVG_HEADERS)


@qr_routes.get("/qr.svg", response_class=Response, responses={200: {"content": {"image/svg+xml": {}}}})
def resource_code(caller: OrgMember, state: State, resource: uuid.UUID) -> Response:
    """The resource's permalink as one QR code."""
    assert caller.organization_id is not None  # OrgMember
    with _library(state, caller) as ss:
        found = ss.resources.get(resource)
    return _svg(qr_svg(permalink(state, caller.organization_id, found.id)))


class LinkCodeIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    path: Annotated[str, Field(pattern=r"^book#link=[A-Za-z0-9_-]{22}$")]


@qr_routes.post("/qr.svg", response_class=Response, responses={200: {"content": {"image/svg+xml": {}}}})
def booking_link_code(caller: OrgMember, state: State, body: LinkCodeIn) -> Response:
    """A booking link's address as one QR code, for whoever has the address."""
    return _svg(qr_svg(f"{state.settings.public_url}/{body.path}"))


def _in_tree_order(nodes: Sequence[NodeOut], top: uuid.UUID | None) -> list[uuid.UUID]:
    """The resources under `top` (the whole tree for None), depth first, each level by position."""
    children: dict[uuid.UUID | None, list[NodeOut]] = {}
    for node in nodes:  # the list comes by position
        children.setdefault(node.parent_id, []).append(node)
    found: list[uuid.UUID] = []
    stack = list(reversed(children.get(top, [])))
    while stack:
        node = stack.pop()
        if node.resource_id is not None:
            found.append(node.resource_id)
        stack.extend(reversed(children.get(node.id, [])))
    return found


def _symbol(resource: ResourceOut, link: str) -> str:
    """One code as a `<symbol>`: a row's dark modules as one rectangle each, in a square of its modules."""
    code = segno.make(link, error="m")
    size = code.symbol_size(scale=1, border=_BORDER)[0]
    path: list[str] = []
    for y, row in enumerate(code.matrix_iter(scale=1, border=_BORDER)):
        x = 0
        cells = list(row)
        while x < len(cells):
            if not cells[x]:
                x += 1
                continue
            start = x
            while x < len(cells) and cells[x]:
                x += 1
            path.append(f"M{start} {y}h{x - start}v1h-{x - start}z")
    return (
        f'<symbol id="qr-{resource.id}" data-link="{escape(link, {chr(34): "&quot;"})}" viewBox="0 0 {size} {size}">'
        f"<title>{escape(_NOT_XML.sub('', resource.name))}</title>"
        f'<rect width="{size}" height="{size}" fill="#fff"/><path d="{"".join(path)}" fill="#000"/></symbol>'
    )


@qr_routes.get("/qr-sheet.svg", response_class=Response, responses={200: {"content": {"image/svg+xml": {}}}})
def sheet_codes(caller: OrgMember, state: State, workspace: uuid.UUID, node: uuid.UUID | None = None) -> Response:
    """A code per resource of the workspace's tree (under `node` when given), in tree order; 422 `qr.too_many` past
    `MAX_SHEET`."""
    assert caller.organization_id is not None  # OrgMember
    with _library(state, caller) as ss:
        nodes = ss.nodes.list(workspace)
        if node is not None and all(n.id != node for n in nodes):
            raise NotFound(f"node {node} not in workspace {workspace}")
        wanted = list(dict.fromkeys(_in_tree_order(nodes, node)))
        if len(wanted) > MAX_SHEET:
            raise AppError(422, "qr.too_many", params={"max": MAX_SHEET, "count": len(wanted)})
        resources: dict[uuid.UUID, ResourceOut] = {}
        cursor: str | None = None
        while True:
            page = ss.resources.list(limit=500, cursor=cursor)
            resources |= {r.id: r for r in page.items}
            if (cursor := page.next_cursor) is None:
                break
    symbols = [_symbol(resources[id], permalink(state, caller.organization_id, id)) for id in wanted if id in resources]
    return _svg(f'<svg xmlns="http://www.w3.org/2000/svg">{"".join(symbols)}</svg>')

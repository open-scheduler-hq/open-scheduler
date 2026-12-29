"""The codes of booking links and of visitors' own pages, and the addresses they stand in (M10 spec §6.5). An address is
made in `address` and nowhere else, and read in one place of the web app: the code stands in its fragment, which a
browser sends to no server, so it reaches no log and no `Referer`; the pages send it in a request's body.

A code is 128 random bits. The database keeps its SHA-256 hash, to find its row and tenant by, and the code sealed with
the host's key, to show the address again."""

import hashlib
import secrets
import uuid
from dataclasses import dataclass
from typing import Final, Literal

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from open_scheduler.errors import NotFound
from open_scheduler.hooks import VisitorHost
from open_scheduler.plugins import EncryptedColumn
from open_scheduler.secrets import SecretError, SecretStore
from open_scheduler.service import Scheduler

from ...models import BookingLinkRow, LinkCodeRow, VisitRow
from ..categories import EQUIPMENT

__all__ = [
    "SEALED",
    "LinkGone",
    "Opened",
    "VisitGone",
    "address",
    "drop_codes",
    "give_code",
    "opened_link",
    "opened_visit",
    "opens",
    "read_code",
    "wipe",
]

CodeKind = Literal["link", "visit"]
PAGES: Final[dict[CodeKind, str]] = {"link": "book", "visit": "visit"}
LINK_CODE: Final = EncryptedColumn("osp_products_booking_link", "code_sealed")
VISIT_CODE: Final = EncryptedColumn("osp_products_visit", "code_sealed")
SEALED: Final = (LINK_CODE, VISIT_CODE)


class LinkGone(NotFound):
    """The one answer for a code that is no link's, and for a link that is off, over or deleted, whose item is gone, or
    whose organization takes no visitors: nobody can tell one from another."""

    default_code = "products.link_gone"

    def __init__(self) -> None:
        super().__init__("this booking link isn't in use")


class VisitGone(NotFound):
    default_code = "products.visit_gone"

    def __init__(self) -> None:
        super().__init__("there is no booking at this address")


def address(kind: CodeKind, code: str) -> str:
    """Where the code stands, below the host's address: `book#link=…`, `visit#visit=…`."""
    return f"{PAGES[kind]}#{kind}={code}"


def _hashed(code: str) -> str:
    return hashlib.sha256(code.encode()).hexdigest()


def give_code(s: Session, store: SecretStore, tenant_id: str, row: BookingLinkRow | VisitRow) -> str:
    """A new code for the row, in place of the one it has, which opens nothing any more."""
    kind, where = _of(row)
    code = secrets.token_urlsafe(16)
    drop_codes(s, tenant_id, [row.id])
    row.code_sealed = store.seal(code.encode(), where=where, row_id=row.id)
    s.add(LinkCodeRow(hash=_hashed(code), tenant_id=tenant_id, kind=kind, row_id=row.id))
    return code


def read_code(store: SecretStore | None, row: BookingLinkRow | VisitRow) -> str | None:
    """The row's code; None when the host's key no longer opens it."""
    if store is None or row.code_sealed is None:
        return None
    try:
        return store.open(row.code_sealed, where=_of(row)[1], row_id=row.id).decode()
    except SecretError:
        return None


def drop_codes(s: Session, tenant_id: str, row_ids: list[uuid.UUID]) -> None:
    """The rows' codes open nothing any more."""
    s.execute(delete(LinkCodeRow).where(LinkCodeRow.tenant_id == tenant_id, LinkCodeRow.row_id.in_(row_ids)))


def opens(s: Session, tenant_id: str, link_id: uuid.UUID, code_hash: str | None) -> bool:
    """Whether the code with this hash is the link's still: not after a new address, nor once the link is deleted."""
    wanted = LinkCodeRow.hash == code_hash, LinkCodeRow.tenant_id == tenant_id, LinkCodeRow.row_id == link_id
    return code_hash is not None and s.scalars(select(LinkCodeRow.hash).where(*wanted)).first() is not None


def wipe(s: Session, tenant_id: str, visits: list[VisitRow]) -> None:
    """Nothing of the visitors is left, and their pages are gone. The rows stay for a day, so that forgetting and asking
    again passes no limit."""
    for visit in visits:
        visit.name = visit.email = visit.email_key = visit.note = visit.code_sealed = None
    drop_codes(s, tenant_id, [visit.id for visit in visits])
    s.flush()


def _of(row: BookingLinkRow | VisitRow) -> tuple[CodeKind, EncryptedColumn]:
    return ("link", LINK_CODE) if isinstance(row, BookingLinkRow) else ("visit", VISIT_CODE)


@dataclass(frozen=True, slots=True)
class Opened:
    """What a code opened: its row's id, the tenant, whose name is `organization`, and the host that takes visitors.
    `welcome`: whether visitors may ask for something there now. `code_hash`: the code's, to see later whether it still
    opens it (`opens`)."""

    host: VisitorHost
    tenant_id: str
    row_id: uuid.UUID
    organization: str
    welcome: bool
    code_hash: str


def opened_link(scheduler: Scheduler, code: str) -> Opened:
    found = _opened(scheduler, "link", code)
    if found is None or not found.welcome:
        raise LinkGone
    return found


def opened_visit(scheduler: Scheduler, code: str) -> Opened:
    found = _opened(scheduler, "visit", code)
    if found is None:
        raise VisitGone
    return found


def _opened(scheduler: Scheduler, kind: CodeKind, code: str) -> Opened | None:
    """None for a code that opens nothing of this kind, and for a host that takes no visitors."""
    host = scheduler.visitor_host
    if host is None:
        return None
    with scheduler.system_read() as s:
        code_hash = _hashed(code)
        row = s.get(LinkCodeRow, code_hash)
        found = (row.tenant_id, row.row_id) if row is not None and row.kind == kind else None
    if found is None:
        return None
    organization = host.visitor_organization(found[0])
    if organization is None:
        return None
    return Opened(host, *found, organization, host.visitors_welcome(found[0], EQUIPMENT), code_hash)

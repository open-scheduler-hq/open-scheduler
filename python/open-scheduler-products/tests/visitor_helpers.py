"""Helpers of the booking links' tests (M10 spec §6.5): Equipment with a host that takes visitors, a clock that moves,
and a visitor who follows a link, reads their mail and presses the buttons of the pages."""

import struct
import zlib
from collections.abc import Collection, Generator
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any, Final

from fastapi import Request

from open_scheduler.hooks import User, VisitorEmail
from open_scheduler.storage import Database

from .equipment_helpers import API, EQUIPMENT, Shop, activate_equipment
from .helpers import NOW, OWNER
from .people_helpers import PeopleHooks, place_at

PUBLIC: Final = "/v1/plugins/products/visitors"
SITE: Final = "https://acme.example/"
TEN, ELEVEN, NOON = "2027-03-15T09:00:00Z", "2027-03-15T10:00:00Z", "2027-03-15T11:00:00Z"
"""10:00, 11:00 and 12:00 in Berlin on the Monday after `NOW`, when Equipment is open from 8 to 18."""


class VisitorHooks(PeopleHooks):
    """Hooks that take visitors: `off` holds the tenants whose Equipment is switched off."""

    def __init__(self) -> None:
        super().__init__()
        self.sent: list[tuple[str, VisitorEmail]] = []
        self.email = True
        self.off: set[str] = set()
        self.client = "phone"

    def visitor_organization(self, tenant_id: str) -> str | None:
        return tenant_id.title()

    def visitors_welcome(self, tenant_id: str, product: str) -> bool:
        assert product == EQUIPMENT
        return tenant_id not in self.off

    def visitor_address(self, request: Request) -> str:
        return self.client

    def visitor_url(self, path: str) -> str:
        return SITE + path

    def visitor_email_ready(self) -> bool:
        return self.email

    def email_visitor(self, tenant_id: str, email: VisitorEmail) -> None:
        self.sent.append((tenant_id, email))

    def withdraw_visitor_emails(self, tenant_id: str, about: Collection[str]) -> None:
        self.sent = [(tenant, email) for tenant, email in self.sent if tenant != tenant_id or email.about not in about]


@dataclass
class Clock:
    at: datetime = NOW

    def __call__(self) -> datetime:
        return self.at

    def on(self, **by: float) -> None:
        self.at += timedelta(**by)


@dataclass
class Front:
    """Equipment, seen from the street."""

    shop: Shop
    hooks: VisitorHooks
    clock: Clock
    asked: int = field(default=0)

    # --- the admin's side ---

    def link(self, target: str, kind: str = "item", *, status: int = 201, user: str = "ada", **more: Any) -> Any:
        body = {"kind": kind, "target_id": target, **more}
        return self.shop.call("POST", f"{API}/links", body, status=status, user=user)

    def code(self, target: str, kind: str = "item", **more: Any) -> str:
        """The code of a new link, as its address holds it."""
        return code_of(self.link(target, kind, **more)["url"])

    # --- the visitor's ---

    def send(self, path: str, body: Any, *, status: int) -> Any:
        """A request of the pages: without a user, a tenant or a cookie."""
        answer = self.shop.place.client.post(f"{PUBLIC}{path}", json=body, headers={"X-User": "", "X-Tenant": ""})
        assert answer.status_code == status, answer.text
        assert answer.headers.get("cache-control") == "no-store" or status >= 400
        if answer.headers.get("content-type", "").startswith("image/"):
            return answer.content
        return answer.json() if answer.content else None

    def ask(self, link: str, item: str, start: str = TEN, end: str = ELEVEN, *, status: int = 202, **more: Any) -> Any:
        body = {
            "link": link,
            "item_id": item,
            "start": start,
            "end": end,
            "name": "Vera Visitor",
            "email": "vera@visitor.example",
            **more,
        }
        return self.send("/ask", body, status=status)

    def mail(self) -> list[VisitorEmail]:
        """What was sent since the last look."""
        self.shop.place.run_jobs()
        found = [email for _, email in self.hooks.sent]
        self.hooks.sent.clear()
        return found

    def confirmed(self, link: str, item: str, start: str = TEN, end: str = ELEVEN, **more: Any) -> str:
        """Ask, open the email's address and confirm: the visitor's code."""
        self.ask(link, item, start, end, **more)
        [email] = self.mail()
        visit = code_of(email.url)
        self.send("/visit/confirm", {"visit": visit}, status=200)
        return visit

    def visit(self, visit: str, *, status: int = 200) -> Any:
        return self.send("/visit", {"visit": visit}, status=status)

    def bookings(self, tenant: str = "acme") -> list[Any]:
        """The bookings of the week everything here happens in, as the owner reads them."""
        with self.shop.place.scheduler.session(tenant, User(id=OWNER)) as session:
            workspace = str(session.products.workspace_ids()[EQUIPMENT])
        params = {"workspace_id": workspace, "from": "2027-03-14T00:00:00Z", "to": "2027-03-28T00:00:00Z"}
        return self.shop.place.call("GET", "/bookings", status=200, params=params, tenant=tenant)["items"]


def code_of(url: str | None) -> str:
    assert url is not None
    return url.rpartition("=")[2]


@contextmanager
def front_at(db: Database, *, language: str = "en") -> Generator[Front]:
    hooks, clock = VisitorHooks(), Clock()
    with place_at(db, clock=clock, hooks=hooks, secret_key=b"k" * 32) as place:
        yield Front(activate_equipment(place, language=language), hooks, clock)


def png() -> bytes:
    """A picture of one pixel."""

    def chunk(name: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + name + data + struct.pack(">I", zlib.crc32(name + data))

    head = struct.pack(">IIBBBBB", 1, 1, 8, 0, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", head) + chunk(b"IDAT", zlib.compress(b"\0\0")) + chunk(b"IEND", b"")

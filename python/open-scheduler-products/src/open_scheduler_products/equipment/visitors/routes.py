"""The booking links' routes (M10 spec §6.5). Signed in: an Equipment admin's links, and the visitors of bookings, for
those who approve them. Public: what the pages `/book` and `/visit` ask, each with its code in the body, so it stands in
no address and no log. A public route answers one 404 for every code that opens nothing, whatever the reason."""

import uuid
from decimal import Decimal
from typing import Annotated

from fastapi import APIRouter, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from open_scheduler.plugins import Public, Session, public_router
from open_scheduler.service import SchedulerSession

from ..categories import equipment_workspace_id
from .codes import opened_link, opened_visit
from .links import (
    BookingLinkIn,
    BookingLinkOut,
    BookingLinkPatch,
    BookingLinks,
    change_link,
    delete_link,
    list_links,
    make_link,
    new_address,
)
from .shown import (
    PLUGIN,
    FreeItems,
    FreeSpans,
    LinkShown,
    VisitDay,
    VisitTime,
    free_items,
    free_spans,
    item_picture,
    show_link,
)
from .visits import (
    CATALOGUE,
    Asked,
    AskIn,
    Forgotten,
    VisitorOut,
    VisitShown,
    ask,
    cancel,
    confirm,
    emails_to_take_back,
    forget,
    forget_by_admin,
    show_visit,
    take_back_late,
    visitors_of,
)

__all__ = ["add_link_routes", "visitor_routes"]

MAX_ASKED = 50
_NO_STORE = {"Cache-Control": "no-store", "X-Robots-Tag": "noindex"}

Code = Annotated[str, Field(min_length=1, max_length=64)]


class VisitorList(BaseModel):
    items: list[VisitorOut]


def _keeper(session: SchedulerSession) -> None:
    """409 without Equipment, 403 for anyone but its admins."""
    equipment_workspace_id(session)
    session.authorize(CATALOGUE)


def add_link_routes(found: APIRouter) -> None:
    @found.get("/equipment/links")
    def get_booking_links(session: Session) -> BookingLinks:
        """The organization's booking links, by the names of their items and categories (Equipment's admins)."""
        host = session.visitor_host
        with session.read():
            _keeper(session)
        ready = host is not None and host.visitor_email_ready()
        return list_links(session, email_ready=ready)

    @found.post("/equipment/links", status_code=201)
    def post_booking_link(session: Session, body: BookingLinkIn) -> BookingLinkOut:
        """Make the booking link of an item or a category: whoever has its address may ask for a booking, without an
        account. 409 `products.link_exists`, and `products.link_qualified` where a qualification is needed; 501
        `products.visitors_unsupported` on a server that takes no visitors."""
        with session.write():
            _keeper(session)
            return make_link(session, body, by=session.user.id)

    @found.patch("/equipment/links/{link_id}")
    def patch_booking_link(session: Session, link_id: uuid.UUID, body: BookingLinkPatch) -> BookingLinkOut:
        """Change its limits, or switch it on and off."""
        with session.write():
            _keeper(session)
            return change_link(session, link_id, body)

    @found.post("/equipment/links/{link_id}/new-address")
    def post_booking_link_address(session: Session, link_id: uuid.UUID) -> BookingLinkOut:
        """A new address; the old one, on a poster too, stops working at once."""
        with session.write():
            _keeper(session)
            return new_address(session, link_id)

    @found.delete("/equipment/links/{link_id}", status_code=204)
    def delete_booking_link(session: Session, link_id: uuid.UUID) -> Response:
        """Delete the link. The bookings made through it stay."""
        with session.write():
            _keeper(session)
            delete_link(session, link_id)
        return Response(status_code=204)

    @found.get("/equipment/visitors")
    def get_visitors(
        session: Session,
        booking_id: Annotated[
            list[uuid.UUID], Query(min_length=1, max_length=MAX_ASKED, description="The bookings asked about, 1–50.")
        ],
    ) -> VisitorList:
        """Of the bookings asked about, those made through a booking link, with the visitor's name, email and note: for
        those who may approve the booking, the desk and Equipment's admins. A booking the caller may not view, or not
        read this of, is left out."""
        return VisitorList(items=visitors_of(session, booking_id))

    @found.delete("/equipment/visitors/{booking_id}")
    def delete_visitor(session: Session, booking_id: uuid.UUID) -> Forgotten:
        """Delete all that is kept of the booking's visitor, as their own "Delete my data" does (Equipment's admins):
        the name, email and note of everything asked for with their address, once they confirmed it, else of this
        booking; what is ahead is cancelled, and a loan that is out goes once it's back. 404 `products.not_a_visit`."""
        with session.read():
            _keeper(session)
            with session.as_plugin():
                waiting = emails_to_take_back(session, booking_id)
        host = session.visitor_host
        if host is not None:
            host.withdraw_visitor_emails(session.tenant_id, waiting)
        with session.write():
            _keeper(session)
            with session.as_plugin():
                done, gone = forget_by_admin(session, booking_id)
        if host is not None:
            take_back_late(host, session.tenant_id, gone)
        return done


# --- public -----------------------------------------------------------------------------------------------------------


class _In(BaseModel):
    model_config = ConfigDict(extra="forbid")


class LinkCode(_In):
    link: Code


class VisitCode(_In):
    visit: Code


class ItemsIn(LinkCode):
    """`amount`: how many units; null: the category's default. `cursor`: the answer's before, for the next page."""

    start: VisitTime
    end: VisitTime
    amount: Annotated[Decimal | None, Field(gt=0, max_digits=12, decimal_places=4)] = None
    cursor: Annotated[str | None, Field(max_length=20)] = None


class TimesIn(LinkCode):
    item_id: uuid.UUID
    day: VisitDay
    amount: Annotated[Decimal | None, Field(gt=0, max_digits=12, decimal_places=4)] = None


class PictureIn(LinkCode):
    item_id: uuid.UUID


def visitor_routes() -> APIRouter:
    found = public_router()

    @found.post("/visitors/link")
    def post_shown_link(scheduler: Public, body: LinkCode, response: Response) -> LinkShown:
        """What the link leads to, and what may be asked for through it."""
        opened = opened_link(scheduler, body.link)
        by_email = opened.host.visitor_email_ready()
        response.headers.update(_NO_STORE)
        with scheduler.plugin_session(opened.tenant_id, PLUGIN) as session:
            return show_link(session, opened, by_email=by_email)

    @found.post("/visitors/items")
    def post_free_items(scheduler: Public, body: ItemsIn, response: Response) -> FreeItems:
        """The link's items that are free then, or why its one item can't be booked."""
        opened = opened_link(scheduler, body.link)
        response.headers.update(_NO_STORE)
        with scheduler.plugin_session(opened.tenant_id, PLUGIN) as session:
            return free_items(session, opened.row_id, body.start, body.end, body.amount, body.cursor)

    @found.post("/visitors/times")
    def post_free_times(scheduler: Public, body: TimesIn, response: Response) -> FreeSpans:
        """The free times of one of the link's items on a day of Equipment's zone."""
        opened = opened_link(scheduler, body.link)
        response.headers.update(_NO_STORE)
        with scheduler.plugin_session(opened.tenant_id, PLUGIN) as session:
            return free_spans(session, opened.row_id, body.item_id, body.day, body.amount)

    @found.post(
        "/visitors/picture",
        response_class=Response,
        responses={200: {"content": {t: {} for t in ("image/png", "image/jpeg", "image/webp")}}},
    )
    def post_picture(scheduler: Public, body: PictureIn) -> Response:
        """The picture of one of the link's items."""
        opened = opened_link(scheduler, body.link)
        with scheduler.plugin_session(opened.tenant_id, PLUGIN) as session:
            data, media_type = item_picture(session, opened.row_id, body.item_id)
        headers = {**_NO_STORE, "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox"}
        return Response(data, media_type=media_type, headers=headers)

    @found.post("/visitors/ask", status_code=202)
    def post_ask(scheduler: Public, request: Request, body: AskIn, response: Response) -> Asked:
        """Ask for a booking: 409 `products.visit_taken`, `products.visit_refused` (`params.issues`); 429
        `products.visit_too_many`. The answer is the same whatever the address: nothing says that it's known, or had
        too many emails."""
        opened = opened_link(scheduler, body.link)
        client, by_email = opened.host.visitor_address(request), opened.host.visitor_email_ready()
        response.headers.update(_NO_STORE)
        return ask(scheduler, opened, body, client=client, by_email=by_email)

    @found.post("/visitors/visit")
    def post_visit(scheduler: Public, body: VisitCode, response: Response) -> VisitShown:
        """The visitor's own page: their booking, and all that is kept of them."""
        response.headers.update(_NO_STORE)
        return show_visit(scheduler, opened_visit(scheduler, body.visit))

    @found.post("/visitors/visit/confirm")
    def post_confirm(scheduler: Public, body: VisitCode, response: Response) -> VisitShown:
        """Confirm the address, and book what was asked for: 409 `products.visit_taken`, `products.visit_refused`,
        `products.visit_ahead`; 429 `products.visit_too_many`. Confirmed again, it shows the booking."""
        response.headers.update(_NO_STORE)
        return confirm(scheduler, opened_visit(scheduler, body.visit))

    @found.post("/visitors/visit/cancel")
    def post_cancel(scheduler: Public, body: VisitCode, response: Response) -> VisitShown:
        """Cancel the booking: 409 `products.visit_out` while the item is out, `products.visit_over` once it's over."""
        response.headers.update(_NO_STORE)
        return cancel(scheduler, opened_visit(scheduler, body.visit))

    @found.post("/visitors/visit/forget")
    def post_forget(scheduler: Public, body: VisitCode, response: Response) -> Forgotten:
        """Delete all that is kept of the visitor, their other bookings' too once their address is confirmed, and cancel
        what is ahead. A loan that is out keeps its person, and its page, until it's back."""
        response.headers.update(_NO_STORE)
        return forget(scheduler, opened_visit(scheduler, body.visit))

    return found

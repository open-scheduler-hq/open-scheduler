"""The caller's inbox (M7 spec §2.6): their notices in this tenant, how many are unread, and marking them read."""

from typing import Annotated

from fastapi import Query, Response

from ...schemas import LocaleTag, NoticeCountOut, NoticePage, NoticesReadIn, TimeZoneName
from ..routing import Session, make_router, problems

__all__ = ["notices"]

notices = make_router("notices")

Unread = Annotated[bool, Query(description="Only the notices not marked read.")]
After = Annotated[str | None, Query(description="`next_cursor` of the previous page.")]
NoticeLimit = Annotated[int, Query(ge=1, le=100, description="Page size (1–100).")]
Locale = Annotated[LocaleTag, Query(description="The texts' language, as `en` or `de-AT`; English by default.")]
Zone = Annotated[TimeZoneName, Query(description="The zone the texts give times in; UTC by default.")]


@notices.get("/notices", responses=problems())
def list_notices(
    s: Session,
    unread: Unread = False,
    after: After = None,
    limit: NoticeLimit = 50,
    locale: Locale = "en",
    time_zone: Zone = "UTC",
) -> NoticePage:
    """The caller's notices in this tenant, newest first, each as they may see it now: the subject as its `GET` gives
    it to them, its private block, or ids only, and the texts cut to match (M7 spec §2.5)."""
    return s.notices.list(unread=unread, after=after, limit=limit, locale=locale, time_zone=time_zone)


@notices.get("/notices/count", responses=problems())
def count_notices(s: Session) -> NoticeCountOut:
    """How many of the caller's notices are unread."""
    return s.notices.count()


@notices.post("/notices/read", status_code=204, response_class=Response, responses=problems())
def read_notices(s: Session, data: NoticesReadIn) -> None:
    """Mark the caller's notices `ids` read, or `all` of them. Others' and unknown ids are ignored."""
    s.notices.read(data)

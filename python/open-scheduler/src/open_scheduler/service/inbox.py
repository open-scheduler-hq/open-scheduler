"""The inbox (M7 spec §2.6): the caller's notices in this tenant, as they may see each now (`notice_views.seen`), with
texts in the locale and time zone they ask for; how many are unread; marking them read. Only rows whose `inbox` is on
count: a recipient whose preferences switched the inbox off gets the notice through their other channels only."""

from typing import cast

from sqlalchemy import and_, func, or_, select, update

from ..engine.fields import Issue
from ..errors import ValidationFailed
from ..schemas import NoticeCountOut, NoticeItem, NoticePage, NoticesReadIn, NoticeSubject
from ..storage.models import Notice, NoticeRecipient
from .context import Context, check_limit, decode_text_cursor, encode_text_cursor
from .notice_views import notice_ref, seen

__all__ = ["Inbox"]


MAX_SEQ = 2**63 - 1
"""The largest event seq a database column holds: a cursor past it is malformed, not a 500."""


def _after(cursor: str | None) -> tuple[int, str] | None:
    """The page's position: the last notice's event seq and kind."""
    text = decode_text_cursor(cursor)
    if text is None:
        return None
    seq, _, kind = text.partition(":")
    if not (seq.isascii() and seq.isdigit()) or not kind or int(seq) > MAX_SEQ:
        raise ValidationFailed([Issue("value.invalid", ("after",), {"reason": "invalid_cursor"})])
    return int(seq), kind


class Inbox:
    def __init__(self, ctx: Context) -> None:
        self._ctx = ctx

    def _mine(self) -> list[object]:
        return [NoticeRecipient.user_id == self._ctx.user.id, NoticeRecipient.inbox.is_(True)]

    def list(
        self,
        *,
        unread: bool = False,
        after: str | None = None,
        limit: int = 50,
        locale: str = "en",
        time_zone: str = "UTC",
    ) -> NoticePage:
        """The caller's notices, newest first (by their events, then kind), `limit` at a time after the cursor `after`;
        `unread`: only those not marked read. Each is read as the caller may see it now, its texts in `locale` and
        `time_zone`."""
        check_limit(limit)
        position = _after(after)
        with self._ctx.read() as s:
            query = select(Notice, NoticeRecipient.read_at, NoticeRecipient.deleted).join(
                NoticeRecipient,
                and_(NoticeRecipient.notice_id == Notice.id, NoticeRecipient.tenant_id == Notice.tenant_id),
            )
            query = query.where(*self._mine())  # pyright: ignore[reportArgumentType]
            if unread:
                query = query.where(NoticeRecipient.read_at.is_(None))
            if position is not None:
                seq, kind = position
                query = query.where(or_(Notice.event_seq < seq, and_(Notice.event_seq == seq, Notice.kind < kind)))
            rows = s.execute(query.order_by(Notice.event_seq.desc(), Notice.kind.desc()).limit(limit + 1)).all()
            more = len(rows) > limit
            names: dict[str, str] = {}
            items: list[NoticeItem] = []
            for row, read_at, deleted in rows[:limit]:
                ref = notice_ref(row, deleted)
                view = seen(self._ctx, ref, names)
                texts = view.texts(locale, time_zone)
                items.append(
                    NoticeItem(
                        id=ref.id,
                        kind=ref.kind,
                        created_at=ref.created_at,
                        read_at=read_at,
                        workspace_id=ref.workspace_id,
                        subject_kind=cast(NoticeSubject, ref.subject_kind),
                        subject_id=ref.subject_id,
                        level=view.level,
                        subject=view.subject,
                        title=texts.title,
                        lines=list(texts.lines),
                        actor_name=view.actor_name,
                        comment=view.comment,
                    )
                )
            last = rows[limit - 1][0] if more else None
            cursor = encode_text_cursor(f"{last.event_seq}:{last.kind}") if last is not None else None
            return NoticePage(items=items, next_cursor=cursor)

    def count(self) -> NoticeCountOut:
        """How many of the caller's notices are unread."""
        with self._ctx.read() as s:
            query = select(func.count()).select_from(NoticeRecipient).where(*self._mine())  # pyright: ignore[reportArgumentType]
            return NoticeCountOut(unread=s.scalar(query.where(NoticeRecipient.read_at.is_(None))) or 0)

    def read(self, data: NoticesReadIn) -> None:
        """Mark the caller's notices `ids` read, or `all` of them; others' and unknown ids are ignored, and a notice
        read already keeps its time."""
        if not data.all and not data.ids:
            return
        with self._ctx.write() as s:
            statement = update(NoticeRecipient).where(*self._mine(), NoticeRecipient.read_at.is_(None))  # pyright: ignore[reportArgumentType]
            if not data.all:
                statement = statement.where(NoticeRecipient.notice_id.in_(data.ids))
            s.execute(statement.values(read_at=self._ctx.now()).execution_options(synchronize_session=False))

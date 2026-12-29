"""The lists of accounts a page at a time, by name whatever its case and accents, then by id: an instance admin's
accounts, an organization's members and its people. PostgreSQL sorts the names as its collation says, SQLite as the
library does (`by_name`)."""

import base64
import json
import uuid
from typing import Any, Final

from sqlalchemy import Row, Select, and_, func, or_
from sqlalchemy.orm import Session

from open_scheduler.storage import by_name

from .errors import AppError
from .storage import UserRow

__all__ = ["MAX_PAGE", "page_by_name"]

MAX_PAGE: Final = 200
_KEY: Final = 100


def page_by_name(
    s: Session, statement: Select[*tuple[Any, ...]], *, cursor: str | None, limit: int
) -> tuple[list[Row[*tuple[Any, ...]]], str | None]:
    """The page after `cursor` of the accounts `statement` selects from `UserRow`, each row with its own columns first,
    and the cursor of the next page (None at the end); 422 `cursor.invalid` for one no list gave."""
    # The cursor holds what the page is sorted by. Its first 100 characters: an odd name's letters taken apart are many
    # more (`ﷺ` is 18), and a cursor longer than the API takes would leave everyone after it out of reach.
    name = func.substr(by_name(s)(UserRow.display_name), 1, _KEY)
    after = _after(cursor)
    if after is not None:
        statement = statement.where(or_(name > after[0], and_(name == after[0], UserRow.id > after[1])))
    size = max(1, min(limit, MAX_PAGE))
    statement = statement.add_columns(name.label("sorted_name"), UserRow.id.label("sorted_id"))
    rows = list(s.execute(statement.order_by(name, UserRow.id).limit(size + 1)))
    page = rows[:size]
    return page, _cursor(page[-1].sorted_name, page[-1].sorted_id) if len(rows) > size else None


def _cursor(name: str, id: uuid.UUID) -> str:
    """Where a page ends: both, so that the next one starts there though the account is renamed or gone by then."""
    return base64.urlsafe_b64encode(json.dumps([name, str(id)], ensure_ascii=False).encode()).rstrip(b"=").decode()


def _after(cursor: str | None) -> tuple[str, uuid.UUID] | None:
    """The name and id a page starts after; None for the first one, and for a cursor of the lists as they were, by id:
    there is no such place by name, and starting again leaves nobody out."""
    if cursor is None or _is_id(cursor):
        return None
    try:
        name, id = json.loads(base64.b64decode(cursor + "=" * (-len(cursor) % 4), altchars=b"-_", validate=True))
        if not isinstance(name, str) or "\0" in name:
            raise ValueError
        name.encode()  # refuses half of a surrogate pair, which no database takes
        return name, uuid.UUID(id)
    except (ValueError, TypeError, AttributeError, RecursionError):
        raise AppError(422, "cursor.invalid") from None


def _is_id(cursor: str) -> bool:
    try:
        uuid.UUID(cursor)
    except ValueError:
        return False
    return True

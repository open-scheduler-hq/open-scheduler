"""Calendar feeds (M4 spec §12.1–§12.3, §12.7): their settings, tables and bodies, and the signed-in routes that manage
them. A feed is its owner's. Its address holds a secret that the answer to making the feed, or to rotating the secret,
gives, and nothing ever gives again: the database keeps its SHA-256 hash, in a system table where the public route
finds the feed's tenant and owner."""

import base64
import binascii
import hashlib
import secrets
import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Annotated, Any, Literal, cast

from fastapi import APIRouter, Query, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator
from pydantic_core import PydanticCustomError
from sqlalchemy import Boolean, ForeignKeyConstraint, Index, String, UniqueConstraint, Uuid, delete, false, func, select
from sqlalchemy.orm import Mapped, mapped_column

from ..errors import Forbidden, Issue, NotFound, ValidationFailed
from ..plugins import Session, router
from ..schemas import Page, WorkspaceOut
from ..storage import Base, JSONType, OSSession, Record, SystemTable, UTCDateTime

__all__ = [
    "FEED_ROUTE",
    "MAX_DAYS",
    "STATUSES",
    "FeedCreated",
    "FeedIn",
    "FeedOut",
    "FeedPatch",
    "IcsFeed",
    "IcsSecret",
    "IcsSettings",
    "feed_address",
    "feed_out",
    "feed_routes",
    "hashed",
    "new_secret",
]

MAX_DAYS = 400  # the longest window a timeline reads (M1 spec §5.3)
FEED_ROUTE = "ics_feed"  # the public route's name and operation id, for `url_for`
FeedStatus = Literal["confirmed", "requested"]
STATUSES: tuple[FeedStatus, ...] = ("confirmed", "requested")


@dataclass(frozen=True, slots=True)
class IcsSettings:
    """What `IcsPlugin` takes (§12.7): the window a fetch reads, `past_days` back and `future_days` ahead, 400 days at
    most together; the most events a feed has; the most feeds a user has; and whether a feed may include private data
    at all (`allow_private`; when off, `include_private` is refused, and ignored on stored feeds)."""

    past_days: int = 30
    future_days: int = 365
    max_events: int = 5_000
    max_feeds_per_user: int = 50
    allow_private: bool = False

    def __post_init__(self) -> None:
        if self.past_days < 0 or self.future_days < 0:
            raise ValueError(f"past_days and future_days can't be negative: {self.past_days}, {self.future_days}")
        if not 1 <= self.past_days + self.future_days <= MAX_DAYS:
            raise ValueError(
                f"past_days and future_days add up to 1 to {MAX_DAYS} days, the longest window a timeline reads, not "
                f"{self.past_days + self.future_days}"
            )
        if self.max_events < 1:
            raise ValueError(f"max_events must be at least 1, not {self.max_events}")
        if self.max_feeds_per_user < 1:
            raise ValueError(f"max_feeds_per_user must be at least 1, not {self.max_feeds_per_user}")


# --- tables --------------------------------------------------------------------------------------------------------


class IcsFeed(Record, Base):
    """A feed (§12.1). The id lists hold ids as text; an empty one filters nothing (`workspace_ids`: every workspace
    the owner may view, at each fetch)."""

    __tablename__ = "osp_ics_feed"
    __table_args__ = (
        UniqueConstraint("tenant_id", "id"),  # what the secrets' key refers to
        Index("ix_osp_ics_feed_owner", "tenant_id", "owner"),
    )

    owner: Mapped[str] = mapped_column(String(255))
    name: Mapped[str] = mapped_column(String(200))
    workspace_ids: Mapped[list[str]] = mapped_column(JSONType)
    mine: Mapped[bool] = mapped_column(Boolean)
    for_me: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    resource_ids: Mapped[list[str]] = mapped_column(JSONType)
    booking_type_ids: Mapped[list[str]] = mapped_column(JSONType)
    statuses: Mapped[list[str]] = mapped_column(JSONType)
    details: Mapped[bool] = mapped_column(Boolean)
    include_private: Mapped[bool] = mapped_column(Boolean)
    locale: Mapped[str] = mapped_column(String(35))
    last_fetched_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)


class IcsSecret(SystemTable, Base):
    """The hash of a feed's secret (§12.2), outside the tenant filter: the public route finds the tenant here, and the
    owner, whom it asks the host about before it opens the tenant. The database deletes it with its feed."""

    __tablename__ = "osp_ics_secret"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id", "feed_id"], ["osp_ics_feed.tenant_id", "osp_ics_feed.id"], ondelete="CASCADE"
        ),
        Index("ix_osp_ics_secret_feed", "tenant_id", "feed_id"),
    )

    hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    tenant_id: Mapped[str] = mapped_column(String(64))
    feed_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    owner: Mapped[str] = mapped_column(String(255))


# --- bodies --------------------------------------------------------------------------------------------------------

FeedName = Annotated[str, Field(min_length=1, max_length=200, description="The calendar's name in calendar apps.")]
FeedLocale = Annotated[
    str,
    Field(
        min_length=2,
        max_length=35,
        pattern=r"^[A-Za-z]{2,8}(?:[-_][A-Za-z0-9]{1,8})*$",
        description="The language of the feed's words, such as `en` or `de-AT`: `en` and `de` have texts, other "
        "languages read English.",
    ),
]
Ids = Annotated[list[uuid.UUID], Field(max_length=1000)]
Statuses = Annotated[list[FeedStatus], Field(min_length=1, max_length=2)]


def _no_nul(value: Any) -> Any:
    if isinstance(value, str) and "\x00" in value:
        raise PydanticCustomError("value.invalid", "text can't contain NUL characters", {"reason": "nul_character"})
    return value


def _not_null(value: Any) -> Any:
    if value is None:
        raise PydanticCustomError("value.invalid", "this property can't be null")
    return value


class FeedIn(BaseModel):
    """A new feed (§12.1). `workspace_ids`: empty, every workspace the owner may view at each fetch. `mine`: only the
    bookings the owner is involved in: made by them, for them or on their row. `for_me`: only their own and those on
    their row, not what they made for others or for nobody, whatever `mine` says. `resource_ids`, `booking_type_ids`:
    empty, no filter. `details`: off, every booking is "Busy". `include_private`: private bookings in detail and
    private fields, where the owner may see them, if the server allows it."""

    model_config = ConfigDict(extra="forbid")

    name: FeedName
    workspace_ids: Ids = Field(default_factory=list[uuid.UUID])
    mine: bool = True
    for_me: bool = False
    resource_ids: Ids = Field(default_factory=list[uuid.UUID])
    booking_type_ids: Ids = Field(default_factory=list[uuid.UUID])
    statuses: Statuses = Field(default_factory=lambda: list(STATUSES))
    details: bool = False
    include_private: bool = False
    locale: FeedLocale = "en"

    _text = field_validator("name")(_no_nul)


class FeedPatch(BaseModel):
    """Only the properties that are set change; none can be cleared. Naming workspaces asks what making the feed does,
    and so does turning `include_private` on. `workspace_ids` may keep the ids of workspaces deleted since."""

    model_config = ConfigDict(extra="forbid")

    name: FeedName | None = None
    workspace_ids: Ids | None = None
    mine: bool | None = None
    for_me: bool | None = None
    resource_ids: Ids | None = None
    booking_type_ids: Ids | None = None
    statuses: Statuses | None = None
    details: bool | None = None
    include_private: bool | None = None
    locale: FeedLocale | None = None

    _set = field_validator(
        "name",
        "workspace_ids",
        "mine",
        "for_me",
        "resource_ids",
        "booking_type_ids",
        "statuses",
        "details",
        "include_private",
        "locale",
    )(_not_null)
    _text = field_validator("name")(_no_nul)

    def changes(self) -> dict[str, Any]:
        return {name: getattr(self, name) for name in self.model_fields_set}


class FeedOut(BaseModel):
    """A feed, without its secret. `owner`: the user whose calendar it is. `last_fetched_at`: about when a calendar
    app last fetched it (written at most once an hour), null if never."""

    model_config = ConfigDict(frozen=True)

    id: uuid.UUID
    owner: str
    name: str
    workspace_ids: list[uuid.UUID]
    mine: bool
    for_me: bool
    resource_ids: list[uuid.UUID]
    booking_type_ids: list[uuid.UUID]
    statuses: list[FeedStatus]
    details: bool
    include_private: bool
    locale: str
    last_fetched_at: datetime | None
    created_at: datetime
    updated_at: datetime


class FeedCreated(FeedOut):
    """A feed with its address: the answer to making it and to rotating its secret, and to nothing else. `url` is the
    request's own address; `path`, relative to where the API is mounted, is for a host behind a proxy that knows its
    public address better."""

    url: str
    path: str


def feed_out(row: IcsFeed) -> FeedOut:
    return FeedOut(
        id=row.id,
        owner=row.owner,
        name=row.name,
        workspace_ids=[uuid.UUID(id) for id in row.workspace_ids],
        mine=row.mine,
        for_me=row.for_me,
        resource_ids=[uuid.UUID(id) for id in row.resource_ids],
        booking_type_ids=[uuid.UUID(id) for id in row.booking_type_ids],
        statuses=cast(list[FeedStatus], row.statuses),
        details=row.details,
        include_private=row.include_private,
        locale=row.locale,
        last_fetched_at=row.last_fetched_at,
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


# --- secrets -------------------------------------------------------------------------------------------------------


def new_secret() -> tuple[str, str]:
    """A feed's secret (32 random bytes, base64url: 43 characters) and the hash that is stored."""
    secret = secrets.token_urlsafe(32)
    return secret, hashed(secret)


def hashed(secret: str) -> str:
    """The SHA-256 of a secret, as hex. Text that isn't UTF-8 (a lone surrogate) is no secret, but has a hash."""
    return hashlib.sha256(secret.encode("utf-8", "replace")).hexdigest()


def feed_address(request: Request, secret: str) -> tuple[str, str]:
    """`url`, from the request's own address (behind the mount), and `path`, relative to the mount."""
    path = f"/v1/plugins/ics/f/{secret}.ics"
    return str(request.url_for(FEED_ROUTE, secret=secret)), path


# --- routes --------------------------------------------------------------------------------------------------------


def _encode_cursor(id: uuid.UUID) -> str:
    return base64.urlsafe_b64encode(id.bytes).rstrip(b"=").decode()


def _decode_cursor(cursor: str | None) -> uuid.UUID | None:
    """The core's cursors' form: the base64url of the last id."""
    if cursor is None:
        return None
    try:
        raw = base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4))
        if len(raw) != 16:
            raise ValueError("wrong length")
        return uuid.UUID(bytes=raw)
    except (ValueError, binascii.Error) as error:
        raise ValidationFailed([Issue("value.invalid", ("cursor",), {"reason": "invalid_cursor"})]) from error


def _raise(issues: Sequence[Issue]) -> None:
    if issues:
        raise ValidationFailed(issues)


def _duplicates(field: str, values: Sequence[object]) -> list[Issue]:
    seen: set[object] = set()
    issues: list[Issue] = []
    for position, value in enumerate(values):
        if value in seen:
            issues.append(Issue("value.invalid", (field, position), {"reason": "duplicate"}))
        seen.add(value)
    return issues


def _named(
    session: Session, ids: Sequence[uuid.UUID], kept: Sequence[uuid.UUID]
) -> tuple[list[WorkspaceOut], list[Issue], Forbidden | None]:
    """The workspaces `ids` name, as the user may view them; an issue for each id named twice, and for each that names
    no workspace of the tenant, unless the feed already lists it (deleted since); and the first `Forbidden`, for a
    workspace the user may not view."""
    found: list[WorkspaceOut] = []
    issues: list[Issue] = []
    refused: Forbidden | None = None
    seen: set[uuid.UUID] = set()
    for position, id in enumerate(ids):
        if id in seen:
            issues.append(Issue("value.invalid", ("workspace_ids", position), {"reason": "duplicate"}))
            continue
        seen.add(id)
        try:
            found.append(session.workspaces.get(id))
        except NotFound:
            if id not in kept:
                issues.append(Issue("reference.not_found", ("workspace_ids", position), {"id": str(id)}))
        except Forbidden as error:
            refused = refused or error
    return found, issues, refused


def _own(s: OSSession, session: Session, feed_id: uuid.UUID) -> IcsFeed:
    row = s.scalar(select(IcsFeed).where(IcsFeed.id == feed_id, IcsFeed.owner == session.user.id))
    if row is None:
        raise NotFound(f"Feed {feed_id} not found")
    return row


def _admin(session: Session) -> bool:
    try:
        session.authorize("tenant.admin")
    except Forbidden:
        return False
    return True


def _ids(values: Sequence[uuid.UUID]) -> list[str]:
    return [str(value) for value in values]


def feed_routes(settings: IcsSettings) -> APIRouter:
    """The signed-in routes (§12.3): a user's feeds, and every feed of the tenant for its admins."""
    routes = router()

    @routes.get("/feeds")
    def list_feeds(
        session: Session,
        everyone: Annotated[
            bool, Query(alias="all", description="Every feed of the tenant, not only the user's: for `tenant.admin`.")
        ] = False,
        limit: Annotated[int, Query(ge=1, le=1000, description="Page size (1–1000).")] = 100,
        cursor: Annotated[str | None, Query(description="`next_cursor` of the previous page.")] = None,
    ) -> Page[FeedOut]:
        """The user's feeds, oldest first; with `all`, the tenant's."""
        after = _decode_cursor(cursor)
        with session.read() as s:
            if everyone:
                session.authorize("tenant.admin")
            query = select(IcsFeed).order_by(IcsFeed.id).limit(limit + 1)
            if not everyone:
                query = query.where(IcsFeed.owner == session.user.id)
            if after is not None:
                query = query.where(IcsFeed.id > after)
            rows = list(s.scalars(query))
            items = [feed_out(row) for row in rows[:limit]]
        more = len(rows) > limit
        return Page[FeedOut](items=items, next_cursor=_encode_cursor(items[-1].id) if more else None)

    @routes.post("/feeds", status_code=201)
    def create_feed(session: Session, request: Request, body: FeedIn) -> FeedCreated:
        """A feed of the user's (§12.1). Each workspace it names needs `workspace.view`, and with `include_private`
        `workspace.view_private`; 422 `ics.private_not_allowed` when the server doesn't let feeds include private data,
        and `ics.too_many_feeds` past the most feeds a user has. The answer holds the address; nothing else will."""
        issues: list[Issue] = []
        if body.include_private and not settings.allow_private:
            issues.append(Issue("ics.private_not_allowed", ("include_private",)))
        named, found, refused = _named(session, body.workspace_ids, ())
        issues += found
        issues += _duplicates("resource_ids", body.resource_ids)
        issues += _duplicates("booking_type_ids", body.booking_type_ids)
        issues += _duplicates("statuses", body.statuses)
        _raise(issues)
        if refused is not None:
            raise refused
        if body.include_private:
            for workspace in named:
                session.authorize("workspace.view_private", workspace)
        secret, digest = new_secret()
        with session.write() as s:
            owned = s.scalar(select(func.count(IcsFeed.id)).where(IcsFeed.owner == session.user.id)) or 0
            if owned >= settings.max_feeds_per_user:
                most = settings.max_feeds_per_user
                raise ValidationFailed([Issue("ics.too_many_feeds", (), {"max": most})], f"a user has at most {most}")
            row = IcsFeed(
                owner=session.user.id,
                name=body.name,
                workspace_ids=_ids(body.workspace_ids),
                mine=body.mine,
                for_me=body.for_me,
                resource_ids=_ids(body.resource_ids),
                booking_type_ids=_ids(body.booking_type_ids),
                statuses=list(body.statuses),
                details=body.details,
                include_private=body.include_private,
                locale=body.locale,
                last_fetched_at=None,
            )
            s.add(row)
            s.flush()
            s.add(IcsSecret(hash=digest, tenant_id=session.tenant_id, feed_id=row.id, owner=row.owner))
            s.flush()
            out = feed_out(row)
        url, path = feed_address(request, secret)
        return FeedCreated(**out.model_dump(), url=url, path=path)

    @routes.get("/feeds/{feed_id}")
    def get_feed(session: Session, feed_id: uuid.UUID) -> FeedOut:
        """One of the user's feeds; another's is 404, for its owner's eyes only."""
        with session.read() as s:
            return feed_out(_own(s, session, feed_id))

    @routes.patch("/feeds/{feed_id}")
    def update_feed(session: Session, feed_id: uuid.UUID, body: FeedPatch) -> FeedOut:
        """Change one of the user's feeds: naming workspaces asks what making it does; so does turning
        `include_private` on, in the workspaces it names."""
        with session.read() as s:
            before = feed_out(_own(s, session, feed_id))
        changes = body.changes()
        issues: list[Issue] = []
        if changes.get("include_private") and not settings.allow_private:
            issues.append(Issue("ics.private_not_allowed", ("include_private",)))
        named: list[WorkspaceOut] | None = None
        refused: Forbidden | None = None
        if "workspace_ids" in changes:
            named, found, refused = _named(session, changes["workspace_ids"], before.workspace_ids)
            issues += found
        for field in ("resource_ids", "booking_type_ids", "statuses"):
            if field in changes:
                issues += _duplicates(field, changes[field])
        _raise(issues)
        if refused is not None:
            raise refused
        private = bool(changes.get("include_private", before.include_private)) and settings.allow_private
        if private and ("workspace_ids" in changes or not before.include_private):
            if named is None:
                named, _, refused = _named(session, before.workspace_ids, before.workspace_ids)
                if refused is not None:
                    raise refused
            for workspace in named:
                session.authorize("workspace.view_private", workspace)
        with session.write() as s:
            row = _own(s, session, feed_id)
            for name, value in changes.items():
                setattr(row, name, _ids(value) if name.endswith("_ids") else value)
            s.flush()
            return feed_out(row)

    @routes.delete("/feeds/{feed_id}", status_code=204)
    def delete_feed(session: Session, feed_id: uuid.UUID) -> None:
        """Delete one of the user's feeds; a tenant admin deletes any, to revoke it. Its address is 404 at once."""
        with session.write() as s:
            row = s.scalar(select(IcsFeed).where(IcsFeed.id == feed_id))
            if row is None or (row.owner != session.user.id and not _admin(session)):
                raise NotFound(f"Feed {feed_id} not found")
            s.delete(row)

    @routes.post("/feeds/{feed_id}/rotate")
    def rotate_feed(session: Session, request: Request, feed_id: uuid.UUID) -> FeedCreated:
        """A new secret for one of the user's feeds: the old address is 404 at once. The answer holds the new one."""
        secret, digest = new_secret()
        with session.write() as s:
            row = _own(s, session, feed_id)
            s.execute(delete(IcsSecret).where(IcsSecret.tenant_id == session.tenant_id, IcsSecret.feed_id == row.id))
            s.add(IcsSecret(hash=digest, tenant_id=session.tenant_id, feed_id=row.id, owner=row.owner))
            s.flush()
            out = feed_out(row)
        url, path = feed_address(request, secret)
        return FeedCreated(**out.model_dump(), url=url, path=path)

    return routes

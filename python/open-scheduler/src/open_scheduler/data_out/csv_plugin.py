"""The built-in `csv` plugin (M4 spec §11): a workspace's bookings as a CSV file, one row per booking and resource, so
that a pivot table can sum amounts per person. The rows are those a list read gives the user: bookings they may not
view are left out, and so are the private fields they may not see (§11.1)."""

import json
import re
import uuid
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import date, datetime, timedelta, tzinfo
from decimal import ROUND_HALF_UP, Decimal
from typing import Annotated, Any, Literal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Query
from fastapi.responses import StreamingResponse

from ..errors import Issue, NotFound, ValidationFailed
from ..plugins import PluginRoutes, Session, hookimpl, router
from ..schemas import (
    BookingOut,
    BookingStatusName,
    BookingTypeOut,
    FieldDef,
    ResourceOut,
    ResourceTypeOut,
    TimeZoneName,
    UtcDateTime,
    WorkspaceOut,
)
from .csv_format import Cell, CsvOptions, attachment, csv_options, encode_rows

__all__ = ["BOOKING_KEYS", "MESSAGES", "CsvFile", "CsvPlugin", "ExportOptions", "export_options"]

PAGE = 1000  # the largest page the list reads give
BOOKING_KEYS = (
    "booking_id",
    "workspace",
    "type",
    "status",
    "start",
    "end",
    "hours",
    "resource",
    "resource_type",
    "amount",
    "unit",
    "booked_for",
    "created_by",
    "description",
    "series_id",
    "created_at",
    "updated_at",
)
_ARGUMENT = re.compile(r"\{(\w+)\}")

MESSAGES: Mapping[str, Mapping[str, str]] = {
    "en": {
        "csv.too_many_rows": "The export has more than {max, number} rows. Choose a shorter time range or add filters.",
        "csv.file.bookings": "{workspace} bookings {first} {last}",
        "csv.column.booking_id": "Booking ID",
        "csv.column.workspace": "Workspace",
        "csv.column.type": "Booking type",
        "csv.column.status": "Status",
        "csv.column.start": "Start",
        "csv.column.end": "End",
        "csv.column.hours": "Hours",
        "csv.column.resource": "Resource",
        "csv.column.resource_type": "Resource type",
        "csv.column.amount": "Amount",
        "csv.column.unit": "Unit",
        "csv.column.booked_for": "Booked for",
        "csv.column.created_by": "Created by",
        "csv.column.description": "Description",
        "csv.column.series_id": "Series",
        "csv.column.created_at": "Created",
        "csv.column.updated_at": "Updated",
        "csv.status.requested": "Requested",
        "csv.status.confirmed": "Confirmed",
        "csv.status.declined": "Declined",
        "csv.status.cancelled": "Cancelled",
    },
    "de": {
        "csv.too_many_rows": "Der Export hat mehr als {max, number} Zeilen. Wählen Sie einen kürzeren Zeitraum oder "
        "setzen Sie Filter.",
        "csv.file.bookings": "{workspace} Buchungen {first} {last}",
        "csv.column.booking_id": "Buchungs-ID",
        "csv.column.workspace": "Arbeitsbereich",
        "csv.column.type": "Buchungsart",
        "csv.column.status": "Status",
        "csv.column.start": "Beginn",
        "csv.column.end": "Ende",
        "csv.column.hours": "Stunden",
        "csv.column.resource": "Ressource",
        "csv.column.resource_type": "Ressourcentyp",
        "csv.column.amount": "Menge",
        "csv.column.unit": "Einheit",
        "csv.column.booked_for": "Gebucht für",
        "csv.column.created_by": "Erstellt von",
        "csv.column.description": "Beschreibung",
        "csv.column.series_id": "Serie",
        "csv.column.created_at": "Erstellt am",
        "csv.column.updated_at": "Geändert am",
        "csv.status.requested": "Angefragt",
        "csv.status.confirmed": "Bestätigt",
        "csv.status.declined": "Abgelehnt",
        "csv.status.cancelled": "Storniert",
    },
}

# --- what every export takes --------------------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class ExportOptions:
    """What every export takes besides its own filters (spec §11.1): the texts of the language asked for, how the file
    is written, and the zone its times are in (None: the workspace's)."""

    texts: Mapping[str, str]
    csv: CsvOptions
    time_zone: str | None

    def text(self, key: str, **params: str) -> str:
        """A text in the language, its `{name}` arguments filled in at once (the file's own texts are plain)."""
        return _ARGUMENT.sub(lambda match: params[match.group(1)], self.texts[key])

    def zone(self, workspace: WorkspaceOut) -> tzinfo:
        return ZoneInfo(self.time_zone or workspace.time_zone)


def export_options(
    locale: Annotated[
        str,
        Query(
            min_length=2,
            max_length=35,
            pattern=r"^[A-Za-z]{2,8}(?:[-_][A-Za-z0-9]{1,8})*$",
            description="The language of column titles and statuses, such as `en` or `de-AT`: `en` and `de` have "
            "texts, other languages read English.",
        ),
    ] = "en",
    headers: Annotated[
        Literal["labels", "keys"],
        Query(description="`labels`: column titles in the language; `keys`: stable keys, for programs."),
    ] = "labels",
    delimiter: Annotated[
        Literal["comma", "semicolon"], Query(description="`semicolon` is what German spreadsheets expect.")
    ] = "comma",
    decimal: Annotated[
        Literal["point", "comma"] | None,
        Query(description="The decimal mark: by default `comma` with `delimiter=semicolon`, else `point`."),
    ] = None,
    guard: Annotated[
        bool | None,
        Query(
            description="A leading `'` on text a spreadsheet would run as a formula: by default on with "
            "`headers=labels`, off with `headers=keys`."
        ),
    ] = None,
    time_zone: Annotated[
        TimeZoneName | None, Query(description="The zone of the times (IANA), by default the workspace's.")
    ] = None,
) -> ExportOptions:
    language = re.split(r"[-_]", locale, maxsplit=1)[0].lower()
    texts = {**MESSAGES["en"], **MESSAGES.get(language, {})}
    return ExportOptions(
        texts=texts,
        csv=csv_options(headers=headers, delimiter=delimiter, decimal=decimal, guard=guard),
        time_zone=time_zone,
    )


Options = Annotated[ExportOptions, Depends(export_options)]


class CsvFile(StreamingResponse):
    """A CSV file, streamed (spec §11.2). Starlette adds `charset=utf-8` to the type."""

    media_type = "text/csv"


_CSV_FILE: dict[int | str, dict[str, Any]] = {
    200: {
        "description": "A CSV file (RFC 4180, UTF-8 with a byte-order mark), as an attachment.",
        "content": {"text/csv": {"schema": {"type": "string"}}},
    }
}

# --- reading -------------------------------------------------------------------------------------------------------


class _Records:
    """The records an export names, each read once, as the user may see them; a resource that has gone since reads as
    its id."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self._resources: dict[uuid.UUID, ResourceOut | None] = {}
        self._types: dict[uuid.UUID, ResourceTypeOut] = {}
        self._people: dict[str, str] = {}

    def resource(self, id: uuid.UUID) -> ResourceOut | None:
        if id not in self._resources:
            try:
                self._resources[id] = self._session.resources.get(id)
            except NotFound:
                self._resources[id] = None
        return self._resources[id]

    def resource_type(self, id: uuid.UUID) -> ResourceTypeOut:
        if id not in self._types:
            self._types[id] = self._session.resource_types.get(id)
        return self._types[id]

    def person(self, user_id: str) -> str:
        """The name of the user's person row (M3 spec §2.1), else the user id."""
        if user_id not in self._people:
            page = self._session.resources.list(user_id=user_id, limit=1)
            self._people[user_id] = page.items[0].name if page.items else user_id
        return self._people[user_id]


def _booking_types(session: Session, workspace_id: uuid.UUID) -> list[BookingTypeOut]:
    found: list[BookingTypeOut] = []
    cursor: str | None = None
    while True:
        page = session.booking_types.list(workspace_id, limit=PAGE, cursor=cursor)
        found.extend(page.items)
        if (cursor := page.next_cursor) is None:
            return found


def _bookings(
    session: Session, workspace_id: uuid.UUID, start: datetime, end: datetime, statuses: Sequence[str] | None
) -> Iterable[BookingOut]:
    cursor: str | None = None
    while True:
        page = session.bookings.list(workspace_id, start=start, end=end, statuses=statuses, limit=PAGE, cursor=cursor)
        yield from page.items
        if (cursor := page.next_cursor) is None:
            return


def _field_columns(types: Sequence[BookingTypeOut]) -> list[tuple[str, str]]:
    """`(key, label)` for each field key of the types, in the order of the types by name and then of their fields: a key
    that several types have is one column, titled by the first of them (spec §11.3)."""
    columns: dict[str, str] = {}
    for booking_type in sorted(types, key=lambda t: (t.name.casefold(), t.name, str(t.id))):
        for definition in booking_type.field_defs:
            columns.setdefault(definition.key, definition.label)
    return list(columns.items())


# --- cells ---------------------------------------------------------------------------------------------------------


def _plain(number: Decimal) -> Decimal:
    """Without trailing zeros (`2.50` → `2.5`, `1.000000` → `1`), as stored numbers come back with any scale."""
    return number.normalize()


def _hours(span: timedelta) -> Decimal:
    exact = Decimal(span // timedelta(microseconds=1)) / Decimal(3_600_000_000)
    return _plain(exact.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def _field_value(value: Any, definition: FieldDef | None, options: CsvOptions) -> Cell:
    """A custom field's value as a cell: a select's option label with titles in the language (its value for programs),
    numbers as numbers, dates as dates; a value of a plugin's type as its text, or JSON."""
    if value is None:
        return None
    kind = definition.type if definition is not None else None
    if isinstance(value, bool):
        return value
    if isinstance(value, int | float | Decimal):
        return _plain(value if isinstance(value, Decimal) else Decimal(str(value)))
    if isinstance(value, str):
        if kind == "select" and options.labels and definition is not None:
            return next((o.label for o in definition.options or () if o.value == value), value)
        if kind == "date":
            try:
                return date.fromisoformat(value)
            except ValueError:
                return value
        return value
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


# --- the bookings export -------------------------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class _BookingExport:
    session: Session
    options: ExportOptions
    workspace: WorkspaceOut
    types: Mapping[uuid.UUID, BookingTypeOut]
    fields: Sequence[tuple[str, str]]
    zone: tzinfo
    max_rows: int

    def header(self) -> list[str]:
        if self.options.csv.labels:
            return [self.options.text(f"csv.column.{key}") for key in BOOKING_KEYS] + [
                label for _, label in self.fields
            ]
        return [*BOOKING_KEYS, *(f"field.{key}" for key, _ in self.fields)]

    def rows(self, bookings: Iterable[BookingOut], resource_ids: set[uuid.UUID] | None) -> list[list[Cell]]:
        """The rows, or 422 `csv.too_many_rows` as soon as there would be more than `max_rows`."""
        records = _Records(self.session)
        rows: list[list[Cell]] = []
        for booking in bookings:
            for allocation in booking.resources:
                if resource_ids is not None and allocation.resource_id not in resource_ids:
                    continue
                if len(rows) == self.max_rows:
                    raise ValidationFailed(
                        [Issue("csv.too_many_rows", (), {"max": self.max_rows})],
                        f"the export has more than {self.max_rows} rows",
                    )
                resource = records.resource(allocation.resource_id)
                resource_type = records.resource_type(resource.resource_type_id) if resource is not None else None
                amount = allocation.amount if allocation.amount is not None else (resource and resource.capacity)
                rows.append(
                    [
                        *self._booking_cells(booking, records),
                        resource.name if resource is not None else str(allocation.resource_id),
                        resource_type.name if resource_type is not None else None,
                        _plain(amount) if amount is not None else None,
                        resource_type.capacity_unit if resource_type is not None else None,
                        *self._person_cells(booking, records),
                        *self._field_cells(booking),
                    ]
                )
        return rows

    def _booking_cells(self, booking: BookingOut, records: _Records) -> list[Cell]:
        booking_type = self.types.get(booking.booking_type_id)
        status = self.options.text(f"csv.status.{booking.status}") if self.options.csv.labels else booking.status
        return [
            str(booking.id),
            self.workspace.name,
            booking_type.name if booking_type is not None else str(booking.booking_type_id),
            status,
            booking.start.astimezone(self.zone),
            booking.end.astimezone(self.zone),
            _hours(booking.end - booking.start),
        ]

    def _person_cells(self, booking: BookingOut, records: _Records) -> list[Cell]:
        return [
            records.person(booking.booked_for) if booking.booked_for is not None else None,
            booking.created_by,
            booking.description,
            str(booking.series_id) if booking.series_id is not None else None,
            booking.created_at.astimezone(self.zone),
            booking.updated_at.astimezone(self.zone),
        ]

    def _field_cells(self, booking: BookingOut) -> list[Cell]:
        booking_type = self.types.get(booking.booking_type_id)
        definitions = {d.key: d for d in booking_type.field_defs} if booking_type is not None else {}
        return [_field_value(booking.fields.get(key), definitions.get(key), self.options.csv) for key, _ in self.fields]


def _routes(max_rows: int) -> APIRouter:
    routes = router()

    @routes.get("/bookings", response_class=CsvFile, responses=_CSV_FILE)
    def bookings(
        session: Session,
        options: Options,
        workspace_id: uuid.UUID,
        start: Annotated[UtcDateTime, Query(alias="from", description="Window start, with an offset (e.g. `Z`).")],
        end: Annotated[
            UtcDateTime, Query(alias="to", description="Window end (exclusive), at most 400 days after `from`.")
        ],
        status: Annotated[
            list[BookingStatusName] | None, Query(description="Only bookings with one of these statuses.")
        ] = None,
        booking_type_id: Annotated[uuid.UUID | None, Query(description="Only bookings of this type.")] = None,
        resource_id: Annotated[list[uuid.UUID] | None, Query(description="Only the rows of these resources.")] = None,
    ) -> CsvFile:
        """The workspace's bookings that overlap `[from, to)` as a CSV file: one row per booking and resource, with the
        rows a list read gives the user (M4 spec §11)."""
        workspace = session.workspaces.get(workspace_id)
        types = _booking_types(session, workspace_id)
        export = _BookingExport(
            session=session,
            options=options,
            workspace=workspace,
            types={t.id: t for t in types},
            fields=_field_columns(types),
            zone=options.zone(workspace),
            max_rows=max_rows,
        )
        found = _bookings(session, workspace_id, start, end, status)
        if booking_type_id is not None:
            found = (b for b in found if b.booking_type_id == booking_type_id)
        rows = export.rows(found, set(resource_id) if resource_id is not None else None)
        first = start.astimezone(export.zone).date()
        last = (end - timedelta(microseconds=1)).astimezone(export.zone).date()
        name = options.text(
            "csv.file.bookings", workspace=workspace.name, first=first.isoformat(), last=last.isoformat()
        )
        return CsvFile(
            encode_rows(export.header(), rows, options.csv), headers={"Content-Disposition": attachment(f"{name}.csv")}
        )

    return routes


# --- the plugin ----------------------------------------------------------------------------------------------------


class CsvPlugin:
    """Exports as CSV files (M4 spec §11). `max_rows`: the most rows a file may have; an export with more is refused
    with 422 `csv.too_many_rows` before anything is sent (§11.5)."""

    OPEN_SCHEDULER_NAME = "csv"
    OPEN_SCHEDULER_REQUIRES = ">=0.1.0.dev0,<0.2"  # it ships with the core: a new minor version updates both

    def __init__(self, max_rows: int = 50_000) -> None:
        if max_rows < 1:
            raise ValueError(f"max_rows must be at least 1, not {max_rows}")
        self.max_rows = max_rows

    @hookimpl
    def api_routes(self) -> PluginRoutes:
        return PluginRoutes(router=_routes(self.max_rows))

    @hookimpl
    def messages(self) -> dict[str, dict[str, str]]:
        return {locale: dict(texts) for locale, texts in MESSAGES.items()}

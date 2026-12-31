"""The built-in `csv` plugin (M4 spec §11): bookings, resources and quota balances as CSV files, with the rows a list
read gives the user, and resources back in (M10 spec §3.13). The exports are in `csv_exports`, the import in
`csv_import`, their words in `csv_texts`, the format in `csv_format`."""

import uuid
from collections.abc import Collection
from dataclasses import dataclass, replace
from datetime import datetime
from typing import Annotated, Any, Final, Literal

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import StreamingResponse

from ..plugins import PluginRoutes, Session, hookimpl, router
from ..schemas import (
    BookingsExportIn,
    BookingStatusName,
    LocalDate,
    ResourceImportIn,
    ResourceImportOut,
    TimeZoneName,
    UtcDateTime,
)
from .csv_exports import Export, ExportOptions, balances_export, bookings_export, resources_export
from .csv_format import attachment, csv_options, encode_rows
from .csv_import import import_resources
from .csv_texts import MESSAGES, texts

__all__ = ["CsvFile", "CsvPlugin", "export_options", "guard_for"]

# `Sec-Fetch-Site` of a request another site's page, or a link from outside the browser, started
_BROWSER_ON_ITS_OWN: Final = frozenset({"cross-site", "same-site", "none"})


def export_options(
    locale: Annotated[
        str,
        Query(
            min_length=2,
            max_length=35,
            pattern=r"^[A-Za-z]{2,8}(?:[-_][A-Za-z0-9]{1,8})*$",
            description="The language of column titles, statuses and capacity units, such as `en` or `de-AT`: `en` and "
            "`de` have texts, other languages read English; a unit is in any language its resource type has it in.",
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
            "`headers=labels`, off with `headers=keys`. It stays on for a request a browser may send by itself, with "
            "cookies, or that another site or a link started (`Sec-Fetch-Site`), whatever this says."
        ),
    ] = None,
    time_zone: Annotated[
        TimeZoneName | None, Query(description="The zone of the times (IANA), by default the workspace's.")
    ] = None,
) -> ExportOptions:
    """The options every export takes (spec §11.1)."""
    return ExportOptions(
        texts=texts(locale),
        locale=locale,
        csv=csv_options(headers=headers, delimiter=delimiter, decimal=decimal, guard=guard),
        time_zone=time_zone,
    )


def guard_for(request: Request, options: Annotated[ExportOptions, Depends(export_options)]) -> ExportOptions:
    """The options, with the formula guard on for a request a browser may have sent by itself: a link can make a
    signed-in browser fetch a GET with its cookies, so a file without the guard goes only to a request without cookies
    that no other site, nor a link from outside the browser, started (`Sec-Fetch-Site`), as programs send them."""
    if options.csv.guard:
        return options
    started = request.headers.get("sec-fetch-site", "").strip().lower()
    if "cookie" in request.headers or started in _BROWSER_ON_ITS_OWN:
        return replace(options, csv=replace(options.csv, guard=True))
    return options


Options = Annotated[ExportOptions, Depends(guard_for)]


class CsvFile(StreamingResponse):
    """A CSV file, streamed (spec §11.2). Starlette adds `charset=utf-8` to the type."""

    media_type = "text/csv"


_CSV_FILE: dict[int | str, dict[str, Any]] = {
    200: {
        "description": "A CSV file (RFC 4180, UTF-8 with a byte-order mark), as an attachment.",
        "content": {"text/csv": {"schema": {"type": "string"}}},
    }
}


def _file(export: Export, options: ExportOptions) -> CsvFile:
    """The file, written as the rows are sent: they were all read, and counted, before."""
    body = encode_rows(export.header, export.rows, options.csv)
    return CsvFile(body, headers={"Content-Disposition": attachment(f"{export.name}.csv")})


@dataclass(frozen=True, slots=True)
class BookingsAsked:
    """Which bookings a file has, but for its resources."""

    workspace_id: uuid.UUID
    start: datetime
    end: datetime
    statuses: list[BookingStatusName] | None
    booking_type_id: uuid.UUID | None


def bookings_asked(
    workspace_id: uuid.UUID,
    start: Annotated[UtcDateTime, Query(alias="from", description="Window start, with an offset (e.g. `Z`).")],
    end: Annotated[
        UtcDateTime, Query(alias="to", description="Window end (exclusive), at most 400 days after `from`.")
    ],
    status: Annotated[
        list[BookingStatusName] | None, Query(description="Only bookings with one of these statuses.")
    ] = None,
    booking_type_id: Annotated[uuid.UUID | None, Query(description="Only bookings of this type.")] = None,
) -> BookingsAsked:
    return BookingsAsked(workspace_id, start, end, status, booking_type_id)


Asked = Annotated[BookingsAsked, Depends(bookings_asked)]


def _routes(max_rows: int) -> APIRouter:
    routes = router()

    def bookings_file(
        session: Session, options: ExportOptions, asked: BookingsAsked, resource_ids: Collection[uuid.UUID] | None
    ) -> CsvFile:
        export = bookings_export(
            session,
            options,
            workspace_id=asked.workspace_id,
            start=asked.start,
            end=asked.end,
            statuses=asked.statuses,
            booking_type_id=asked.booking_type_id,
            resource_ids=set(resource_ids) if resource_ids is not None else None,
            max_rows=max_rows,
        )
        return _file(export, options)

    @routes.get("/bookings", response_class=CsvFile, responses=_CSV_FILE)
    def bookings(
        session: Session,
        options: Options,
        asked: Asked,
        resource_id: Annotated[list[uuid.UUID] | None, Query(description="Only the rows of these resources.")] = None,
    ) -> CsvFile:
        """The workspace's bookings that overlap `[from, to)`: one row per booking and resource, with the rows a list
        read gives the user (M4 spec §11.3)."""
        return bookings_file(session, options, asked, resource_id)

    @routes.post("/bookings", response_class=CsvFile, responses=_CSV_FILE)
    def bookings_of(session: Session, options: Options, asked: Asked, body: BookingsExportIn) -> CsvFile:
        """The same file for up to 10,000 resources, which the body names: more than an address has room for. It
        changes nothing (M4 spec §11.1)."""
        return bookings_file(session, options, asked, body.resource_ids)

    @routes.get("/resources", response_class=CsvFile, responses=_CSV_FILE)
    def resources(
        session: Session,
        options: Options,
        workspace_id: Annotated[
            uuid.UUID | None,
            Query(description="The workspace whose tree to export, in tree order; without it, the tenant's resources."),
        ] = None,
    ) -> CsvFile:
        """A workspace's resources in tree order, each with its path (`Erlangen / Lab A`), or every resource of the
        tenant by name (M4 spec §11.4)."""
        return _file(resources_export(session, options, workspace_id=workspace_id, max_rows=max_rows), options)

    @routes.get("/balances", response_class=CsvFile, responses=_CSV_FILE)
    def balances(
        session: Session,
        options: Options,
        quota_id: uuid.UUID,
        day: Annotated[
            LocalDate | None,
            Query(
                alias="date",
                description="A day of the period to export (`YYYY-MM-DD`); default: today in the workspace's zone.",
            ),
        ] = None,
        subjects: Annotated[list[str] | None, Query(alias="subject", description="Only these subjects.")] = None,
    ) -> CsvFile:
        """The quota's balances for the period that contains `date`: one row per subject whose numbers the user may
        see, by name (M4 spec §11.4)."""
        export = balances_export(session, options, quota_id=quota_id, day=day, subjects=subjects, max_rows=max_rows)
        return _file(export, options)

    @routes.post("/resources/import")
    def import_resources_route(session: Session, body: ResourceImportIn) -> ResourceImportOut:
        """Create and update resources of one type from a CSV file with the resource export's column keys, as it
        writes them with `headers=keys` (M10 spec §3.13): `external_id`, `name`, `path`, `capacity`, `description`,
        `field.<key>`; the export's other columns are left alone. Rows match by `match` (`external_id` or a unique
        field); `columns` maps the file's headers. Each row is checked as the caller, with `resource.write`, and
        `node.write` when `workspace_id` places it. All rows are kept in one transaction, or none when any row has an
        error (`applied: false`, each row's `errors`); `dry_run` checks and keeps nothing. 422 before any row for a
        file that can't be read, has more than 5,000 rows, or whose columns don't fit."""
        return import_resources(
            session,
            csv=body.csv,
            resource_type_id=body.resource_type_id,
            match=body.match,
            workspace_id=body.workspace_id,
            columns=body.columns,
            dry_run=body.dry_run,
        )

    return routes


IMPORT_BODY_LIMIT = 6 * 1024 * 1024  # the file's 5 MB and the JSON around it (M10 spec §3.13)


# --- the plugin ----------------------------------------------------------------------------------------------------


class CsvPlugin:
    """Exports as CSV files (M4 spec §11). `max_rows`: the most rows a file may have; an export with more is refused
    with 422 `csv.too_many_rows` before anything is sent (§11.5)."""

    OPEN_SCHEDULER_NAME = "csv"
    OPEN_SCHEDULER_REQUIRES = ">=0.2.0.dev0,<0.3"  # it ships with the core: a new minor version updates both

    def __init__(self, max_rows: int = 50_000) -> None:
        if max_rows < 1:
            raise ValueError(f"max_rows must be at least 1, not {max_rows}")
        self.max_rows = max_rows

    @hookimpl
    def api_routes(self) -> PluginRoutes:
        return PluginRoutes(
            router=_routes(self.max_rows), body_limits={("POST", "/resources/import"): IMPORT_BODY_LIMIT}
        )

    @hookimpl
    def messages(self) -> dict[str, dict[str, str]]:
        return {locale: dict(words) for locale, words in MESSAGES.items()}

"""The `csv` plugin's exports (M4 spec §11.3, §11.4): their columns and rows, read through the user's session, so that
a file holds what list reads give the user: the bookings, resources and quota subjects they may see, without the
private values they may not."""

import contextlib
import itertools
import json
import re
import uuid
from collections.abc import Callable, Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass
from datetime import date, datetime, timedelta, tzinfo
from decimal import ROUND_HALF_UP, Decimal
from typing import Any, TypeVar, cast
from zoneinfo import ZoneInfo

from ..errors import Issue, NotFound, ValidationFailed
from ..hooks import is_guest
from ..plugins import Session, tree_order
from ..schemas import (
    BalanceOut,
    BookingOut,
    BookingTypeOut,
    FieldDef,
    NodeOut,
    Page,
    ResourceOut,
    ResourceTypeOut,
    WorkspaceOut,
)
from ..storage import name_key
from .csv_format import Cell, CsvOptions

__all__ = [
    "BALANCE_KEYS",
    "BOOKING_KEYS",
    "RESOURCE_KEYS",
    "Export",
    "ExportOptions",
    "balances_export",
    "bookings_export",
    "resources_export",
    "tree_order",
]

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
    "tentative",  # M8 spec §7.1: last, so the earlier columns keep their places
    "booked_for_id",  # to join by, now that both people are named
    "created_by_id",
)
_START = BOOKING_KEYS.index("start")  # the column the rows are sorted by
RESOURCE_KEYS = (
    "resource_id",
    "name",
    "type",
    "capacity",
    "unit",
    "calendar",
    "user_id",
    "path",
    "description",
    "external_id",
)
BALANCE_KEYS = (
    "subject",
    "subject_id",
    "period_start",
    "period_end",
    "allowance",
    "allowance_full",
    "granted",
    "deducted",
    "used",
    "requested",
    "carried_over",
    "used_past",
    "used_future",
    "remaining",
    "unit",
)
_ARGUMENT = re.compile(r"\{(\w+)\}")
T = TypeVar("T")


@dataclass(frozen=True, slots=True)
class ExportOptions:
    """What every export takes besides its own filters (spec §11.1): the files' texts in the language asked for, how
    the file is written, and the zone of its times (None: the workspace's)."""

    texts: Mapping[str, str]
    locale: str
    csv: CsvOptions
    time_zone: str | None

    def text(self, key: str, **params: str) -> str:
        """A text in the language, its `{name}` arguments filled in in one pass (the files' texts are plain)."""
        return _ARGUMENT.sub(lambda match: params[match.group(1)], self.texts[key])

    def unit(self, kind: ResourceTypeOut) -> str:
        """The type's capacity unit in the language, or its one string in a file for programs."""
        return kind.unit_label(self.locale) if self.csv.labels else kind.capacity_unit

    def zone(self, workspace: WorkspaceOut) -> tzinfo:
        return ZoneInfo(self.time_zone or workspace.time_zone)

    def header(self, export: str, keys: Sequence[str], fields: Sequence[tuple[str, str]]) -> list[str]:
        """Column titles in the language, or the stable keys (`field.<key>` for custom fields)."""
        if self.csv.labels:
            return [self.text(f"{export}.{key}") for key in keys] + [label for _, label in fields]
        return [*keys, *(f"field.{key}" for key, _ in fields)]


@dataclass(frozen=True, slots=True)
class Export:
    """A file: its name without `.csv`, its column titles and its rows."""

    name: str
    header: list[str]
    rows: list[list[Cell]]


def too_many_rows(max_rows: int) -> ValidationFailed:
    return ValidationFailed(
        [Issue("csv.too_many_rows", (), {"max": max_rows})], f"the export has more than {max_rows} rows"
    )


def _counted(items: Iterator[T], max_rows: int) -> Iterator[T]:
    """`items`, stopped with 422 `csv.too_many_rows` at the first one past `max_rows` (spec §11.2)."""
    for count, item in enumerate(items, start=1):
        if count > max_rows:
            raise too_many_rows(max_rows)
        yield item


def _page_lists(read: Callable[[str | None], Page[T]]) -> Iterator[Sequence[T]]:
    cursor: str | None = None
    while True:
        page = read(cursor)
        yield page.items
        if (cursor := page.next_cursor) is None:
            return


def _pages(read: Callable[[str | None], Page[T]]) -> Iterator[T]:
    return itertools.chain.from_iterable(_page_lists(read))


class Records:
    """The records an export names, each read once through the session, as the user may see them. A resource that
    has gone since reads as None. `visitor`: what a person without an account is called."""

    def __init__(self, session: Session, *, visitor: str) -> None:
        self._session = session
        self._visitor = visitor
        self._resources: dict[uuid.UUID, ResourceOut | None] = {}
        self._types: dict[uuid.UUID, ResourceTypeOut] = {}
        self._calendars: dict[uuid.UUID, str | None] = {}
        self._people: dict[str, str] = {}
        self._workspaces: dict[uuid.UUID, WorkspaceOut] = {}

    def read_resources(self, ids: Iterable[uuid.UUID]) -> None:
        """Reads those of the resources that aren't known yet together, before `resource` is asked for each."""
        missing = {id for id in ids if id not in self._resources}
        found = self._session.resources.get_many(missing)
        self._resources.update({id: found.get(id) for id in missing})

    def read_people(self, user_ids: Iterable[str], *, by_host: bool = False) -> None:
        """The same for `person`. `by_host`: the host names those without a person row, all of them asked together.
        Only for people whose names the user's reads give too, as a booking's (`include=users`)."""
        missing = {id for id in user_ids if id not in self._people and not is_guest(id)}
        names = {id: row.name for id, row in self._session.resources.of_users(missing).items()}
        if by_host:
            names |= {u.id: u.display_name for u in self._session.names.users(missing - names.keys()) if u.display_name}
        self._people.update({id: names.get(id, id) for id in missing})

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

    def calendar_name(self, id: uuid.UUID) -> str | None:
        if id not in self._calendars:
            try:
                self._calendars[id] = self._session.calendars.get(id).name
            except NotFound:
                self._calendars[id] = None
        return self._calendars[id]

    def person(self, user_id: str) -> str:
        """The name of the user's person row (M3 spec §2.1), else the host's if it was asked (`read_people`), else the
        user id. A guest has no name here: who they are is the plugin's to say that booked for them."""
        if is_guest(user_id):
            return self._visitor
        if user_id not in self._people:
            page = self._session.resources.list(user_id=user_id, limit=1)
            self._people[user_id] = page.items[0].name if page.items else user_id
        return self._people[user_id]

    def workspace(self, id: uuid.UUID) -> WorkspaceOut:
        if id not in self._workspaces:
            self._workspaces[id] = self._session.workspaces.get(id)
        return self._workspaces[id]


# --- cells ---------------------------------------------------------------------------------------------------------


def plain(number: Decimal) -> Decimal:
    """Without trailing zeros (`2.50` → `2.5`, `1.000000` → `1`): stored numbers come back with any scale."""
    return number.normalize()


def _hours(span: timedelta) -> Decimal:
    exact = Decimal(span // timedelta(microseconds=1)) / Decimal(3_600_000_000)
    return plain(exact.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def field_columns(types: Sequence[BookingTypeOut | ResourceTypeOut]) -> list[tuple[str, str]]:
    """`(key, label)` for each custom field of the types, in the order of the types by name and then of their fields:
    a key several types have is one column, titled by the first of them (spec §11.3)."""
    columns: dict[str, str] = {}
    for kind in sorted(types, key=lambda t: (name_key(t.name), t.name, str(t.id))):
        for definition in kind.field_defs:
            columns.setdefault(definition.key, definition.label)
    return list(columns.items())


def _principal(entry: object) -> str | None:
    """A `principals` entry as `kind:id`, or None for one of a wrong shape."""
    if not isinstance(entry, dict):
        return None
    item = cast(dict[object, object], entry)
    kind, id = item.get("kind"), item.get("id")
    if set(item) != {"kind", "id"} or kind not in ("user", "group") or not isinstance(id, str) or not id:
        return None
    return f"{kind}:{id}"


def principal_keys(value: object) -> list[str]:
    """The `kind:id` keys of a `principals` value; none for a value of a wrong shape."""
    if not isinstance(value, list):
        return []
    keys = [_principal(entry) for entry in cast(list[object], value)]
    return [key for key in keys if key is not None]


def _list_value(value: list[Any], definition: FieldDef, options: CsvOptions, names: Mapping[str, str]) -> Cell:
    """A multiple `select`'s option labels, or a `principals` value's names, joined by `; ` (their values or
    `kind:id` keys for programs, M8 spec §2.2); None for a value of a wrong shape, which is written as JSON."""
    if definition.type == "select" and definition.multiple and all(isinstance(v, str) for v in value):
        labels = {o.value: o.label for o in definition.options or ()} if options.labels else {}
        return "; ".join(labels.get(v) or v for v in value)
    if definition.type == "principals":
        keys = principal_keys(value)
        if len(keys) == len(value):
            return "; ".join(names.get(key, key.partition(":")[2]) if options.labels else key for key in keys)
    return None


def field_value(
    value: Any, definition: FieldDef | None, options: CsvOptions, names: Mapping[str, str] | None = None
) -> Cell:
    """A custom field's value as a cell: a select's option label with titles in the language (its value for programs),
    a multiple select's labels and a `principals` value's names joined by `; ` (`names`: `kind:id` → name, from
    `s.names`), numbers as numbers, dates as dates; a value of a plugin's type as its text, or JSON."""
    if value is None:
        return None
    kind = definition.type if definition is not None else None
    if isinstance(value, list) and definition is not None:
        listed = _list_value(cast(list[Any], value), definition, options, names or {})
        if listed is not None:
            return listed
    if isinstance(value, bool):
        return value
    if isinstance(value, int | float | Decimal):
        return plain(value if isinstance(value, Decimal) else Decimal(str(value)))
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


# --- bookings (§11.3) ----------------------------------------------------------------------------------------------


def bookings_export(
    session: Session,
    options: ExportOptions,
    *,
    workspace_id: uuid.UUID,
    start: datetime,
    end: datetime,
    statuses: Sequence[str] | None,
    booking_type_id: uuid.UUID | None,
    resource_ids: set[uuid.UUID] | None,
    max_rows: int,
) -> Export:
    """One row per booking and resource, so that a pivot table can sum amounts per person; the bookings a list read
    gives the user, in order of start (a booking's rows in the order of its resources)."""
    records = Records(session, visitor=options.text("person.visitor"))
    workspace = records.workspace(workspace_id)
    types = list(_pages(lambda cursor: session.booking_types.list(workspace_id, limit=PAGE, cursor=cursor)))
    by_id = {t.id: t for t in types}
    columns = field_columns(types)
    zone = options.zone(workspace)
    found = _page_lists(
        lambda cursor: session.bookings.list(
            workspace_id, start=start, end=end, statuses=statuses, limit=PAGE, cursor=cursor
        )
    )

    def rows() -> Iterator[list[Cell]]:
        for page in found:
            bookings = [b for b in page if booking_type_id is None or b.booking_type_id == booking_type_id]
            kept = [
                (booking, allocation)
                for booking in bookings
                for allocation in booking.resources
                if resource_ids is None or allocation.resource_id in resource_ids
            ]
            records.read_resources(allocation.resource_id for _, allocation in kept)
            people = (id for booking, _ in kept for id in (booking.booked_for, booking.created_by) if id is not None)
            records.read_people(people, by_host=True)
            for booking, allocation in kept:
                kind = by_id.get(booking.booking_type_id)
                yield _booking_row(booking, allocation.resource_id, allocation.amount, kind)

    def _booking_row(
        booking: BookingOut, resource_id: uuid.UUID, amount: Decimal | None, kind: BookingTypeOut | None
    ) -> list[Cell]:
        resource = records.resource(resource_id)
        resource_type = records.resource_type(resource.resource_type_id) if resource is not None else None
        if amount is None and resource is not None:
            amount = resource.capacity  # the whole of it, as the engine counts it
        status = options.text(f"status.{booking.status}") if options.csv.labels else booking.status
        return [
            str(booking.id),
            workspace.name,
            kind.name if kind is not None else str(booking.booking_type_id),
            status,
            booking.start.astimezone(zone),
            booking.end.astimezone(zone),
            _hours(booking.end - booking.start),
            resource.name if resource is not None else str(resource_id),
            resource_type.name if resource_type is not None else None,
            plain(amount) if amount is not None else None,
            options.unit(resource_type) if resource_type is not None else None,
            records.person(booking.booked_for) if booking.booked_for is not None else None,
            records.person(booking.created_by) if booking.created_by is not None else None,
            booking.description,
            str(booking.series_id) if booking.series_id is not None else None,
            booking.created_at.astimezone(zone),
            booking.updated_at.astimezone(zone),
            booking.tentative,
            booking.booked_for,
            booking.created_by,
            *_field_cells(booking.fields, kind, columns, options),
        ]

    built = list(_counted(rows(), max_rows))
    built.sort(key=lambda row: cast(datetime, row[_START]))  # stable: a list read gives them in the order made
    first = start.astimezone(zone).date()
    last = (end - timedelta(microseconds=1)).astimezone(zone).date()  # `end` is exclusive
    name = options.text("file.bookings", workspace=workspace.name, first=first.isoformat(), last=last.isoformat())
    return Export(name, options.header("bookings", BOOKING_KEYS, columns), built)


def _field_cells(
    values: Mapping[str, Any],
    kind: BookingTypeOut | ResourceTypeOut | None,
    columns: Sequence[tuple[str, str]],
    options: ExportOptions,
    names: Mapping[str, str] | None = None,
) -> list[Cell]:
    """The record's custom field cells; its own type's definitions decide, since two types may give one key different
    types."""
    definitions = {d.key: d for d in kind.field_defs} if kind is not None else {}
    return [field_value(values.get(key), definitions.get(key), options.csv, names) for key, _ in columns]


# --- resources (§11.4) ---------------------------------------------------------------------------------------------


def resources_export(
    session: Session, options: ExportOptions, *, workspace_id: uuid.UUID | None, max_rows: int
) -> Export:
    """A workspace's tree in tree order, each resource with its path; without a workspace, every resource of the
    tenant by name, without paths."""
    records = Records(session, visitor=options.text("person.visitor"))
    entries: list[tuple[ResourceOut, str]] = []
    if workspace_id is None:
        listed = _counted(_pages(lambda cursor: session.resources.list(limit=PAGE, cursor=cursor)), max_rows)
        entries = [(r, "") for r in sorted(listed, key=lambda r: (name_key(r.name), r.name, str(r.id)))]
        name = options.text("file.all_resources")
    else:
        workspace = records.workspace(workspace_id)
        nodes = list(_counted(iter(tree_order(session.nodes.list(workspace_id))), max_rows))
        records.read_resources(node.resource_id for node, _ in nodes if node.resource_id is not None)
        for node, ancestors in nodes:
            resource = records.resource(node.resource_id) if node.resource_id is not None else None
            if resource is not None:
                entries.append((resource, " / ".join(_node_name(a, records) for a in ancestors)))
        name = options.text("file.resources", workspace=workspace.name)
    kinds = {r.resource_type_id: records.resource_type(r.resource_type_id) for r, _ in entries}
    columns = field_columns(list(kinds.values()))
    names: dict[str, str] = {}
    if options.csv.labels:  # the names of the principals the shown fields hold, asked once (M8 spec §2.1)
        keys = {
            key
            for resource, _ in entries
            for d in kinds[resource.resource_type_id].field_defs
            if d.type == "principals"
            for key in principal_keys(resource.fields.get(d.key))
        }
        names = session.names.principals(keys) if keys else {}
    rows: list[list[Cell]] = []
    for resource, path in entries:
        kind = kinds[resource.resource_type_id]
        calendar_id = resource.calendar_id or kind.calendar_id  # its own, else its type's
        rows.append(
            [
                str(resource.id),
                resource.name,
                kind.name,
                plain(resource.capacity),
                options.unit(kind),
                records.calendar_name(calendar_id) if calendar_id is not None else None,
                resource.user_id,
                path or None,
                resource.description,
                resource.external_id,
                *_field_cells(resource.fields, kind, columns, options, names),
            ]
        )
    return Export(name, options.header("resources", RESOURCE_KEYS, columns), rows)


def _node_name(node: NodeOut, records: Records) -> str:
    if node.label is not None:
        return node.label
    resource = records.resource(node.resource_id) if node.resource_id is not None else None
    return resource.name if resource is not None else ""


# --- balances (§11.4) ----------------------------------------------------------------------------------------------


def balances_export(
    session: Session,
    options: ExportOptions,
    *,
    quota_id: uuid.UUID,
    day: date | None,
    subjects: Sequence[str] | None,
    max_rows: int,
) -> Export:
    """One row per subject whose numbers the user may see (M3 spec §4.5), as the quota's balances give them, by
    name."""
    records = Records(session, visitor=options.text("person.visitor"))
    quota = session.quotas.get(quota_id)

    def subject_name(balance: BalanceOut) -> str:
        subject = balance.subject
        match quota.per:
            case "resource":
                try:
                    resource = records.resource(uuid.UUID(subject))
                except ValueError:
                    return subject
                return resource.name if resource is not None else subject
            case "user":
                return records.person(subject)
            case "group":
                return balance.subject_name or subject
            case "workspace":
                return records.workspace(quota.workspace_id).name

    read = _pages(
        lambda cursor: session.quotas.balances(quota_id, day=day, subjects=subjects, limit=PAGE, cursor=cursor)
    )
    balances = list(_counted(read, max_rows))
    if quota.per == "resource":
        records.read_resources(_uuids(b.subject for b in balances))
    elif quota.per == "user":
        records.read_people(b.subject for b in balances)
    named = [(subject_name(b), b) for b in balances]
    named.sort(key=lambda entry: (name_key(entry[0]), entry[0], entry[1].subject))
    unit = options.text(f"unit.{quota.unit}") if options.csv.labels else quota.unit
    rows = [_balance_row(name, balance, unit, titled=options.csv.labels) for name, balance in named]
    period = named[0][1] if named else None
    if period is not None and period.period_start is not None and period.period_end is not None:
        first, last = period.period_start.isoformat(), period.period_end.isoformat()
        name = options.text("file.balances", quota=quota.name, first=first, last=last)
    else:
        name = options.text("file.balances_undated", quota=quota.name)
    return Export(name, options.header("balances", BALANCE_KEYS, ()), rows)


def _uuids(subjects: Iterable[str]) -> Iterator[uuid.UUID]:
    for subject in subjects:
        with contextlib.suppress(ValueError):
            yield uuid.UUID(subject)


def _balance_row(name: str, balance: BalanceOut, unit: str, *, titled: bool) -> list[Cell]:
    """Under titles, for people, "Used" is without what is only requested, which has a column of its own, as in the
    app's tables. Under the keys, for programs, `used` is the API's, which holds both."""
    used = balance.used - balance.requested if titled else balance.used
    return [
        name,
        balance.subject or None,
        balance.period_start,
        balance.period_end,
        plain(balance.allowance) if balance.allowance is not None else None,
        plain(balance.allowance_full) if balance.allowance_full is not None else None,
        plain(balance.granted),
        plain(balance.deducted),
        plain(used),
        plain(balance.requested),
        plain(balance.carried_over),
        plain(balance.used_past),
        plain(balance.used_future),
        plain(balance.remaining),
        unit,
    ]

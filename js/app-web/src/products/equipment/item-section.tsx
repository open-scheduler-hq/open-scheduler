/**
 * Equipment & rooms on an item's page (M10 spec §6.3; the page is `/o/:org/r/:resource`, which printed QR codes hold):
 * what of it is out of service, until when, with the desk's note; what the person needs to book it; "Book" at a time
 * picked in Equipment's zone, with Equipment's own dialog; the agenda without Maintenance (out of service is said
 * above); and for desk staff every loan of it that is out and every hand-over due today, each with its person and its
 * button, and "Take out of service" (§6.2).
 *
 * The page shows it only when the organization has Equipment and the item is in Equipment's workspace among those the
 * person may view; otherwise, and when the plugin says it isn't an item (404), the person may not read it (403) or
 * Equipment was removed since the shell was read (409), the page is as it was, with the workspace's own agenda and
 * "Book". The time to book it starts at the next step from now; until the person picks another, it moves on when it
 * passes.
 */
import type { ApiClient, Booking, Resource, Schemas } from '@open-scheduler/core';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import type { ProductsClient } from '../../api/clients';
import { unwrap } from '../../api/problems';
import type { components } from '../../api/products-schema';
import { useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { HandoverActions } from '../../reads/handover-actions';
import { MAX_PAGES } from '../../reads/pages';
import { useClients } from '../../session/session';
import { formatWhen } from '../../ui/when';
import type { Shell } from '../shell-data';
import { instantOf, localOf } from '../times';
import { BookDialog, InEquipmentZone } from './book';
import { type EquipmentCategory, type EquipmentData, readEquipment } from './data';
import { instantOrNull, openingTimes, useWhenPassed } from './find';
import { DayAndTime, TakeOutOfService } from './out-of-service';

type ItemOut = components['schemas']['ItemOut'];
type OutOfService = components['schemas']['OutOfServiceOut'];

const EQUIPMENT = 'products.equipment';
/**
 * What the plugin answers for something that isn't an item, for someone who may not read it, or once Equipment was
 * removed after the app was read (`products.equipment_not_active`): the page as it was.
 */
const QUIET = new Set([403, 404, 409]);

/** Equipment's workspace when the organization has it switched on and the person may view it, else null. */
export function equipmentWorkspaceOf(shell: Shell | null): string | null {
  const found = shell?.products.find(
    (product) => product.id === EQUIPMENT && product.added && product.enabled === true,
  );
  // The server names a product's workspace only to those who may view it.
  return found?.workspace_id ?? null;
}

interface ItemRead {
  data: EquipmentData;
  item: ItemOut;
}

async function readItem(
  library: ApiClient,
  products: ProductsClient,
  workspace: string,
  resource: string,
  signal: AbortSignal,
): Promise<ItemRead> {
  const [data, item] = await Promise.all([
    readEquipment(library, products, workspace, signal),
    unwrap(
      products.GET('/v1/plugins/products/equipment/items/{resource_id}', {
        params: { path: { resource_id: resource } },
        signal,
      }),
    ),
  ]);
  return { data, item };
}

export function ItemSection(props: {
  organization: string;
  /** Equipment's workspace. */
  workspace: string;
  resource: Resource;
  /** Whether the person may book in Equipment's workspace (a hint). */
  canBook: boolean;
  /** Equipment's agenda of the item: `hidden`, a booking type it leaves out; `offerBook`, the workspace's "Book". */
  agenda(hidden: string | null, offerBook: boolean): ReactNode;
  /** Something changed: the page reads its agenda and loans again. */
  onChanged(): void;
}) {
  const { t } = useI18n();
  const { library, products } = useClients();
  const id = props.resource.id;
  const read = useApi(
    (signal) => readItem(library, products, props.workspace, id, signal),
    [library, products, props.workspace, id],
  );
  if (!read.data) {
    if (read.loading) {
      return (
        <p className="read-loading" aria-busy="true">
          {t('app.loading')}
        </p>
      );
    }
    const quiet = read.problem === null || QUIET.has(read.problem.status);
    return (
      <>
        {!quiet && (
          <p className="notice problem" role="alert">
            {t('app.equipment.item.failed')}
          </p>
        )}
        {props.agenda(null, true)}
      </>
    );
  }
  return (
    <InEquipmentZone zone={read.data.data.zone}>
      <ItemBody
        {...props}
        read={read.data}
        onChanged={() => {
          read.reload();
          props.onChanged();
        }}
      />
    </InEquipmentZone>
  );
}

function ItemBody(props: Parameters<typeof ItemSection>[0] & { read: ItemRead }) {
  const { t } = useI18n();
  const { data, item } = props.read;
  const { resource } = props;
  const capacity = Number(resource.capacity);
  const category = data.categories.find((each) => each.id === item.category_id);
  // A hint: the server decides. Desk staff book for someone who has the qualification.
  const mayBook = props.canBook && (!item.qualification_required || item.qualified || data.can.desk);
  return (
    <>
      <div className="equipment-on-item">
        <OutOfServiceLines entries={item.out_of_service} capacity={capacity} />
        {item.qualification_required && (
          <p>{t(item.qualified ? 'app.equipment.item.qualified' : 'app.equipment.item.needsQualification')}</p>
        )}
        {mayBook && category && (
          <BookIt
            organization={props.organization}
            data={data}
            category={category}
            item={{ id: resource.id, name: resource.name, category: category.id, capacity }}
            onBooked={props.onChanged}
          />
        )}
      </div>
      {props.agenda(data.maintenanceType, false)}
      {data.can.desk && (
        <AtTheDesk
          organization={props.organization}
          workspace={props.workspace}
          data={data}
          item={{ id: resource.id, name: resource.name, capacity }}
          onChanged={props.onChanged}
        />
      )}
    </>
  );
}

/** "Out of service until reopened", "2 of 5 out of service from … until …", each with the desk's note. */
function OutOfServiceLines(props: { entries: readonly OutOfService[]; capacity: number }) {
  const { t, tag, zone } = useI18n();
  if (props.entries.length === 0) return null;
  const at = (instant: string) =>
    new Intl.DateTimeFormat(tag, { timeZone: zone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(instant));
  return (
    <div className="notice equipment-out-of-service">
      {props.entries.map((entry) => {
        const count = Number(entry.amount);
        const params = {
          started: String(Date.parse(entry.start) <= Date.now()),
          open: String(entry.until_reopened),
          start: at(entry.start),
          end: at(entry.end),
          count,
          capacity: props.capacity,
        };
        return (
          <div key={entry.booking_id}>
            <p className="equipment-out-line">
              {t(count < props.capacity ? 'app.equipment.item.outSome' : 'app.equipment.item.outAll', params)}
            </p>
            {entry.note && <p className="equipment-out-note">{entry.note}</p>}
          </div>
        );
      })}
    </div>
  );
}

interface Times {
  startDay: string;
  startTime: string;
  endDay: string;
  endTime: string;
}

/** A time to book it, in Equipment's zone, and "Book", which opens Equipment's dialog at that time. */
function BookIt(props: {
  organization: string;
  data: EquipmentData;
  category: EquipmentCategory;
  item: { id: string; name: string; category: string; capacity: number };
  onBooked(): void;
}) {
  const { t } = useI18n();
  const { data, category } = props;
  const zone = data.zone;
  const [times, setTimes] = useState<Times>(() => openingTimes(zone, category.minuteStep, null, Date.now()));
  /** Whether the person picked a time: until then it is the default, which moves on when it passes. */
  const [picked, setPicked] = useState(false);
  const [, setPassed] = useState(0);
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState<Booking | null>(null);
  const status = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (done) status.current?.focus();
  }, [done]);

  const start = instantOrNull(times.startDay, times.startTime, zone);
  const end = instantOrNull(times.endDay, times.endTime, zone);
  let startError: string | undefined;
  let endError: string | undefined;
  if (start === null) startError = t('app.equipment.find.incomplete');
  else if (Date.parse(start) < Date.now()) startError = t('app.equipment.find.over');
  if (end === null) endError = t('app.equipment.find.incomplete');
  else if (start !== null && Date.parse(end) <= Date.parse(start)) endError = t('app.equipment.find.endBeforeStart');
  const ready = start !== null && end !== null && !startError && !endError;
  useWhenPassed(start, () => {
    setPassed((count) => count + 1);
    if (!picked) setTimes(openingTimes(zone, category.minuteStep, null, Date.now()));
  });

  const moveStart = (next: { day: string; time: string }) => {
    const merged = { ...times, startDay: next.day, startTime: next.time };
    // The end follows the start, keeping the length.
    const moved = instantOrNull(next.day, next.time, zone);
    if (moved !== null && start !== null && end !== null && Date.parse(end) > Date.parse(start)) {
      const to = localOf(new Date(Date.parse(moved) + Date.parse(end) - Date.parse(start)).toISOString(), zone);
      merged.endDay = to.day;
      merged.endTime = to.time;
    }
    setTimes(merged);
    setPicked(true);
  };

  return (
    <div className="equipment-book-it">
      <fieldset className="field-group equipment-book-times">
        <legend>{t('app.equipment.item.when')}</legend>
        <DayAndTime
          name="start"
          dayLabel={t('app.equipment.find.startDay')}
          timeLabel={t('app.equipment.find.startTime')}
          day={times.startDay}
          time={times.startTime}
          step={category.minuteStep}
          error={startError}
          onChange={moveStart}
        />
        <DayAndTime
          name="end"
          dayLabel={t('app.equipment.find.endDay')}
          timeLabel={t('app.equipment.find.endTime')}
          day={times.endDay}
          time={times.endTime}
          step={category.minuteStep}
          error={endError}
          onChange={(next) => {
            setTimes({ ...times, endDay: next.day, endTime: next.time });
            setPicked(true);
          }}
        />
      </fieldset>
      <div className="actions">
        <button type="button" className="button primary" disabled={!ready} onClick={() => setOpen(true)}>
          {t('app.equipment.item.book')}
        </button>
      </div>
      {done && (
        <p className="list-note equipment-done" role="status" tabIndex={-1} ref={status}>
          {t(done.status === 'requested' ? 'app.equipment.find.requested' : 'app.equipment.find.booked', {
            name: props.item.name,
          })}{' '}
          <Link to={`/o/${encodeURIComponent(props.organization)}/bookings/${encodeURIComponent(done.id)}`}>
            {t('app.equipment.find.open')}
          </Link>
        </p>
      )}
      {open && start !== null && end !== null && (
        <BookDialog
          data={data}
          item={props.item}
          start={start}
          end={end}
          amount={1}
          onBooked={(made) => {
            setDone(made);
            setOpen(false);
            props.onBooked();
          }}
          onRefused={props.onBooked}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}

// --- for desk staff ---------------------------------------------------------------------------------------------------

interface Listed {
  items: Booking[];
  allowed: Record<string, readonly string[]>;
  users: Map<string, string>;
}

interface DeskLoans {
  /** Out now, the overdue first, by when they are due back. */
  out: Booking[];
  overdue: ReadonlySet<string>;
  /** Confirmed, of a category handed over, not checked out, starting today or begun and not over. */
  handOver: Booking[];
  allowed: Record<string, readonly string[]>;
  users: Map<string, string>;
}

async function readListed(
  library: ApiClient,
  query: {
    workspace_id: string;
    resource_id: string;
    overdue?: boolean;
    from?: string;
    to?: string;
    status?: ['confirmed'];
  },
  signal: AbortSignal,
): Promise<Listed> {
  const found: Listed = { items: [], allowed: {}, users: new Map() };
  let cursor: string | null = null;
  for (let read = 0; read < MAX_PAGES; read += 1) {
    const page: Schemas['BookingPage'] = await unwrap(
      library.GET('/v1/bookings', {
        params: { query: { ...query, include: 'allowed,users', ...(cursor ? { cursor } : {}) } },
        signal,
      }),
    );
    found.items.push(...page.items);
    Object.assign(found.allowed, page.allowed ?? {});
    for (const user of page.users ?? []) found.users.set(user.id, user.display_name);
    cursor = page.next_cursor ?? null;
    if (cursor === null) break;
  }
  return found;
}

/** The day after `day` (`YYYY-MM-DD`). */
function nextDay(day: string): string {
  const [year, month, date] = day.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, date + 1)).toISOString().slice(0, 10);
}

async function readDeskLoans(
  library: ApiClient,
  workspace: string,
  resource: string,
  data: EquipmentData,
  signal: AbortSignal,
): Promise<DeskLoans> {
  const now = new Date().toISOString();
  const to = instantOf(nextDay(localOf(now, data.zone).day), '00:00', data.zone);
  const asked = { workspace_id: workspace, resource_id: resource };
  const [current, late] = await Promise.all([
    readListed(library, { ...asked, from: now, to, status: ['confirmed'] }, signal),
    readListed(library, { ...asked, overdue: true }, signal),
  ]);
  const handed = new Set(data.categories.filter((each) => each.handover !== 'none').map((each) => each.bookingType));
  const lateIds = new Set(late.items.filter((booking) => !booking.returned_at).map((booking) => booking.id));
  const seen = new Set<string>();
  const out = [...late.items, ...current.items].filter((booking) => {
    if (!booking.checked_out_at || booking.returned_at || seen.has(booking.id)) return false;
    seen.add(booking.id);
    return true;
  });
  out.sort((a, b) => Number(lateIds.has(b.id)) - Number(lateIds.has(a.id)) || Date.parse(a.end) - Date.parse(b.end));
  const handOver = current.items
    .filter(
      (booking) =>
        booking.status === 'confirmed' &&
        handed.has(booking.booking_type_id) &&
        !booking.checked_out_at &&
        !booking.returned_at &&
        Date.parse(booking.start) < Date.parse(to),
    )
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  return {
    out,
    overdue: lateIds,
    handOver,
    allowed: { ...current.allowed, ...late.allowed },
    users: new Map([...current.users, ...late.users]),
  };
}

function AtTheDesk(props: {
  organization: string;
  workspace: string;
  data: EquipmentData;
  item: { id: string; name: string; capacity: number };
  onChanged(): void;
}) {
  const { t } = useI18n();
  const { library } = useClients();
  const { data, item } = props;
  const heading = useId();
  const read = useApi(
    (signal) => readDeskLoans(library, props.workspace, item.id, data, signal),
    [library, props.workspace, item.id, data],
  );
  const changed = () => {
    read.reload();
    props.onChanged();
  };
  const found = read.data;
  return (
    <section aria-labelledby={heading} className="equipment-item-desk">
      <h2 id={heading}>{t('app.equipment.item.desk')}</h2>
      {read.problem && !found && (
        <p className="notice problem" role="alert">
          {t('app.equipment.item.deskFailed')}
        </p>
      )}
      {read.loading && !found && (
        <p className="read-loading" aria-busy="true">
          {t('app.loading')}
        </p>
      )}
      {found && (
        <>
          <DeskList title={t('app.equipment.item.onLoan')} none={t('app.equipment.item.noneOnLoan')}>
            {found.out.map((booking) => (
              <LoanRow
                key={booking.id}
                organization={props.organization}
                zone={data.zone}
                item={item}
                booking={booking}
                late={found.overdue.has(booking.id)}
                read={found}
                onChanged={changed}
              />
            ))}
          </DeskList>
          <DeskList title={t('app.equipment.item.handOver')} none={t('app.equipment.item.noHandOver')}>
            {found.handOver.map((booking) => (
              <LoanRow
                key={booking.id}
                organization={props.organization}
                zone={data.zone}
                item={item}
                booking={booking}
                late={false}
                read={found}
                onChanged={changed}
              />
            ))}
          </DeskList>
        </>
      )}
      {data.maintenanceType !== null && (
        <TakeOutOfService organization={props.organization} data={data} item={item} onTaken={props.onChanged} />
      )}
    </section>
  );
}

function DeskList(props: { title: string; none: string; children: ReactNode[] }) {
  const id = useId();
  return (
    <>
      <h3 id={id}>{props.title}</h3>
      {props.children.length === 0 ? (
        <p>{props.none}</p>
      ) : (
        <ul aria-labelledby={id} className="booking-rows">
          {props.children}
        </ul>
      )}
    </>
  );
}

function LoanRow(props: {
  organization: string;
  zone: string;
  item: { id: string; name: string };
  booking: Booking;
  late: boolean;
  read: DeskLoans;
  onChanged(): void;
}) {
  const { t, tag } = useI18n();
  const { library } = useClients();
  const { booking, zone } = props;
  const amount = booking.resources.find((each) => each.resource_id === props.item.id)?.amount ?? null;
  const label =
    amount !== null && amount !== 1
      ? t('app.equipment.desk.units', { count: amount, item: props.item.name })
      : props.item.name;
  const person = props.read.users.get(booking.booked_for ?? booking.created_by ?? '') ?? t('app.names.unknown');
  const at = (instant: string) =>
    new Intl.DateTimeFormat(tag, { timeZone: zone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(instant));
  const when = props.late
    ? t('app.equipment.desk.overdueSince', { when: at(booking.end) })
    : booking.checked_out_at
      ? t('app.equipment.desk.dueAt', { when: at(booking.end) })
      : formatWhen(booking.start, booking.end, tag, zone);
  return (
    <li className="booking-row">
      <div className="booking-row-main">
        <Link
          to={`/o/${encodeURIComponent(props.organization)}/bookings/${encodeURIComponent(booking.id)}`}
          className="booking-row-title"
        >
          {label}
        </Link>
        <span>{t('app.equipment.desk.for', { name: person })}</span>
        <span>{when}</span>
      </div>
      <HandoverActions
        library={library}
        booking={booking}
        allowed={props.read.allowed[booking.id] ?? []}
        onDone={props.onChanged}
        onStale={props.onChanged}
      />
    </li>
  );
}

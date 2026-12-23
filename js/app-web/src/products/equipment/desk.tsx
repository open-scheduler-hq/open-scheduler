/**
 * Today at the desk (M10 spec §6.3), for desk staff, in Equipment's day and zone: the loans overdue; those to hand
 * over (confirmed, of a category with a hand-over, not checked out, starting today or begun and not over, so
 * yesterday's uncollected loan is still there); those due back today; folded, "Due back later": the others out on
 * loan, due back after today, so one that comes back early is returned here too; the items out of service now (§6.2)
 * with the bookings in the way, which link to the booking, where the desk cancels; and folded, those planned to go
 * out of service later, from when, which the desk can call off (they aren't out, so not "back in service"). A request
 * waiting for approval isn't listed.
 * Four reads, then the names of the items the lists show, by their ids (at most 100 a read); out of service is said
 * beside a hand-over it touches, and the button stays: the server decides. A refusal's times are in Equipment's zone
 * too.
 */
import { type ApiClient, type Booking, CHECK_OUT_AHEAD_MS, type Problem, type Schemas } from '@open-scheduler/core';
import { Fragment, type ReactNode, useId, useState } from 'react';
import { Link } from 'react-router';
import type { ProductsClient } from '../../api/clients';
import { problemOf, unwrap } from '../../api/problems';
import type { components } from '../../api/products-schema';
import { useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { useWorkspaceToday } from '../../pages/workspace-today';
import { resourceLink } from '../../reads/describe';
import { HandoverActions } from '../../reads/handover-actions';
import { MAX_PAGES, readAll } from '../../reads/pages';
import { useClients } from '../../session/session';
import { ConfirmButton } from '../../ui/confirm-button';
import { Loaded } from '../../ui/loaded';
import { Page } from '../../ui/page';
import { formatWhen } from '../../ui/when';
import type { BuiltinPageProps } from '../builtin';
import { instantOf } from '../times';
import { InEquipmentZone } from './book';
import { type EquipmentData, useEquipment } from './data';
import { type DeskItem, ReturnLoan, readDeskItems } from './return';

type Outage = components['schemas']['OutageOut'];

interface Listed {
  items: Booking[];
  allowed: Record<string, readonly string[]>;
  users: Map<string, string>;
}

interface DeskRead {
  overdue: Listed;
  handOver: Listed;
  dueBack: Listed;
  /** Out on loan and due back after today. */
  onLoan: Listed;
  outages: Outage[];
  /** The items the lists show, by id. */
  items: Map<string, DeskItem>;
}

type ListName = 'overdue' | 'dueBack' | 'onLoan';

/** The day after `day` (`YYYY-MM-DD`). */
function nextDay(day: string): string {
  const [year, month, date] = day.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, date + 1)).toISOString().slice(0, 10);
}

async function readBookings(
  library: ApiClient,
  query: {
    workspace_id: string;
    overdue?: boolean;
    from?: string;
    to?: string;
    status?: ('requested' | 'confirmed' | 'declined' | 'cancelled')[];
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

async function readDesk(
  library: ApiClient,
  products: ProductsClient,
  workspace: string,
  data: EquipmentData,
  today: string,
  signal: AbortSignal,
): Promise<DeskRead> {
  const now = new Date().toISOString();
  const from = instantOf(today, '00:00', data.zone);
  const to = instantOf(nextDay(today), '00:00', data.zone);
  // The loans out: begun, or checked out at most a day before their start, so each overlaps today or tomorrow.
  const loansTo = new Date(
    Math.max(Date.parse(instantOf(nextDay(nextDay(today)), '00:00', data.zone)), Date.now() + CHECK_OUT_AHEAD_MS),
  ).toISOString();
  const confirmed: ['confirmed'] = ['confirmed'];
  const [overdue, handOver, loans, outages] = await Promise.all([
    readBookings(library, { workspace_id: workspace, overdue: true }, signal),
    readBookings(library, { workspace_id: workspace, from: now, to, status: confirmed }, signal),
    readBookings(library, { workspace_id: workspace, from, to: loansTo, status: confirmed }, signal),
    readAll((cursor) =>
      unwrap(
        products.GET('/v1/plugins/products/equipment/outages', { params: { query: cursor ? { cursor } : {} }, signal }),
      ),
    ),
  ]);
  const handed = new Set(data.categories.filter((c) => c.handover !== 'none').map((c) => c.bookingType));
  const end = Date.parse(to);
  const byStart = (a: Booking, b: Booking) => Date.parse(a.start) - Date.parse(b.start);
  const byEnd = (a: Booking, b: Booking) => Date.parse(a.end) - Date.parse(b.end);
  const out = (booking: Booking) => booking.checked_out_at !== null && booking.checked_out_at !== undefined;
  const outNow = loans.items.filter((b) => out(b) && !b.returned_at && !b.overdue).sort(byEnd);
  const read: Omit<DeskRead, 'items'> = {
    overdue: { ...overdue, items: overdue.items.filter((b) => !b.returned_at).sort(byEnd) },
    handOver: {
      ...handOver,
      items: handOver.items
        .filter((b) => b.status === 'confirmed' && handed.has(b.booking_type_id) && !out(b) && !b.returned_at)
        .sort(byStart),
    },
    dueBack: { ...loans, items: outNow.filter((b) => Date.parse(b.end) <= end) },
    onLoan: { ...loans, items: outNow.filter((b) => Date.parse(b.end) > end) },
    outages,
  };
  const shown = [
    ...read.overdue.items,
    ...read.handOver.items,
    ...read.dueBack.items,
    ...read.onLoan.items,
    ...outages.map((outage) => outage.booking),
  ].flatMap((booking) => booking.resources.map((allocation) => allocation.resource_id));
  return { ...read, items: await readDeskItems(library, shown, signal) };
}

export function DeskPage(props: BuiltinPageProps) {
  const equipment = useEquipment(props.workspace);
  const today = useWorkspaceToday(equipment.data?.zone ?? null);
  return (
    <Page title={props.title}>
      <Loaded loading={equipment.loading && !equipment.data} problem={equipment.problem} reload={equipment.reload}>
        {equipment.data && today && (
          <InEquipmentZone zone={equipment.data.zone}>
            <Desk organization={props.organization} workspace={props.workspace} data={equipment.data} today={today} />
          </InEquipmentZone>
        )}
      </Loaded>
    </Page>
  );
}

function Desk(props: { organization: string; workspace: string; data: EquipmentData; today: string }) {
  const { t } = useI18n();
  const { library, products } = useClients();
  const { workspace, data, today } = props;
  const read = useApi(
    (signal) => readDesk(library, products, workspace, data, today, signal),
    [library, products, workspace, data, today],
  );
  /**
   * Returned loans whose outage is still to take: kept in their list until it's done or left, with their items' names,
   * which a read after the return no longer asks for.
   */
  const [kept, setKept] = useState<ReadonlyMap<string, Kept>>(new Map());
  /** Outages reopened here, gone before the next read. */
  const [reopened, setReopened] = useState<ReadonlySet<string>>(new Set());
  const found = read.data;
  const items = new Map([...[...kept.values()].flatMap((each) => each.items), ...(found?.items ?? [])]);
  const keep = (list: ListName, booking: Booking) => {
    const named = booking.resources.flatMap((allocation): [string, DeskItem][] => {
      const item = items.get(allocation.resource_id);
      return item ? [[allocation.resource_id, item]] : [];
    });
    setKept((now) => new Map(now).set(booking.id, { list, booking, items: named }));
  };
  const done = (id: string) => {
    setKept((now) => {
      const next = new Map(now);
      next.delete(id);
      return next;
    });
    read.reload();
  };
  const rows = (list: ListName, listed: Listed) => {
    const ids = new Set(listed.items.map((b) => b.id));
    const extra = [...kept.values()].filter((each) => each.list === list && !ids.has(each.booking.id));
    return [...listed.items, ...extra.map((each) => each.booking)];
  };
  const context = { organization: props.organization, data, items };
  /** The outages not reopened or called off here: those begun are out of service now, the others later. */
  const outages = (found?.outages ?? []).filter((outage) => !reopened.has(outage.booking.id));
  const begun = (outage: Outage) => Date.parse(outage.booking.start) <= Date.now();
  const outageRows = (listed: Outage[]) =>
    listed.map((outage) => (
      <OutageRow
        key={outage.booking.id}
        {...context}
        outage={outage}
        onReopened={() => {
          setReopened((now) => new Set(now).add(outage.booking.id));
          read.reload(); // what it says beside a hand-over
        }}
      />
    ));
  const later = outages.filter((outage) => !begun(outage));
  /** A list's rows of loans out, each with the desk's Return. */
  const returnable = (list: ListName, listed: Listed, flag: { late?: boolean; due?: boolean }) =>
    rows(list, listed).map((booking) => (
      <LoanRow key={booking.id} {...context} booking={booking} users={listed.users} {...flag}>
        <ReturnLoan
          library={library}
          products={products}
          booking={booking}
          items={items}
          onReturned={() => keep(list, booking)}
          onDone={() => done(booking.id)}
          onStale={read.reload}
        />
      </LoanRow>
    ));
  return (
    <Loaded loading={read.loading && !found} problem={read.problem} reload={read.reload}>
      {found && (
        <>
          <DeskList title={t('app.equipment.desk.overdue')} none={t('app.equipment.desk.noOverdue')}>
            {returnable('overdue', found.overdue, { late: true })}
          </DeskList>
          <DeskList title={t('app.equipment.desk.handOver')} none={t('app.equipment.desk.noHandOver')}>
            {found.handOver.items.map((booking) => (
              <LoanRow key={booking.id} {...context} booking={booking} users={found.handOver.users}>
                <OutThen booking={booking} outages={found.outages} items={items} />
                <HandoverActions
                  library={library}
                  booking={booking}
                  allowed={found.handOver.allowed[booking.id] ?? []}
                  onDone={read.reload}
                  onStale={read.reload}
                />
              </LoanRow>
            ))}
          </DeskList>
          <DeskList title={t('app.equipment.desk.dueBack')} none={t('app.equipment.desk.noDueBack')}>
            {returnable('dueBack', found.dueBack, { due: true })}
          </DeskList>
          <FoldedList
            title={t('app.equipment.desk.onLoan', { count: rows('onLoan', found.onLoan).length })}
            none={t('app.equipment.desk.noneOnLoan')}
          >
            {returnable('onLoan', found.onLoan, { due: true })}
          </FoldedList>
          <DeskList title={t('app.equipment.desk.outOfService')} none={t('app.equipment.desk.noneOut')}>
            {outageRows(outages.filter(begun))}
          </DeskList>
          <FoldedList
            title={t('app.equipment.desk.outLater', { count: later.length })}
            none={t('app.equipment.desk.noneOutLater')}
          >
            {outageRows(later)}
          </FoldedList>
        </>
      )}
    </Loaded>
  );
}

function DeskList(props: { title: string; none: string; children: ReactNode[] }) {
  const id = useId();
  return (
    <section aria-labelledby={id}>
      <h2 id={id}>{props.title}</h2>
      {props.children.length === 0 ? <p>{props.none}</p> : <ul className="booking-rows">{props.children}</ul>}
    </section>
  );
}

/** A list folded at first: its heading, with the count, opens it. */
function FoldedList(props: { title: string; none: string; children: ReactNode[] }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="equipment-desk-folded">
      <details>
        <summary>
          <h2 id={id}>{props.title}</h2>
        </summary>
        {props.children.length === 0 ? <p>{props.none}</p> : <ul className="booking-rows">{props.children}</ul>}
      </details>
    </section>
  );
}

/** A returned loan whose outage is still to take, in its list, with its items' names. */
interface Kept {
  list: ListName;
  booking: Booking;
  items: [string, DeskItem][];
}

interface RowContext {
  organization: string;
  data: EquipmentData;
  /** The items the rows name, by id. */
  items: ReadonlyMap<string, DeskItem>;
}

/** The items of a booking in words: "Tripod", "2 × Laptop". */
function useItemsLabel(booking: Booking, items: ReadonlyMap<string, DeskItem>): string {
  const { t } = useI18n();
  return booking.resources
    .map((allocation) => {
      const item = items.get(allocation.resource_id)?.name ?? t('app.names.unknown');
      return allocation.amount !== null && allocation.amount !== 1
        ? t('app.equipment.desk.units', { count: allocation.amount, item })
        : item;
    })
    .join(', ');
}

function LoanRow(
  props: RowContext & {
    booking: Booking;
    users: ReadonlyMap<string, string>;
    late?: boolean;
    due?: boolean;
    children: ReactNode;
  },
) {
  const { t, tag } = useI18n();
  const { booking, data } = props;
  const label = useItemsLabel(booking, props.items);
  const person = props.users.get(booking.booked_for ?? booking.created_by ?? '') ?? t('app.names.unknown');
  const at = (instant: string) =>
    new Intl.DateTimeFormat(tag, { timeZone: data.zone, dateStyle: 'medium', timeStyle: 'short' }).format(
      new Date(instant),
    );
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
        <span>
          {props.late
            ? t('app.equipment.desk.overdueSince', { when: at(booking.end) })
            : props.due
              ? t('app.equipment.desk.dueAt', { when: at(booking.end) })
              : formatWhen(booking.start, booking.end, tag, data.zone)}
        </span>
      </div>
      {props.children}
    </li>
  );
}

/** Units of `resource` that `outages` take out at some time in `[start, end)`; null for "all of them". */
function unitsOut(outages: readonly Outage[], resource: string, start: string, end: string): number | null {
  let units = 0;
  for (const { booking } of outages) {
    if (Date.parse(booking.start) >= Date.parse(end) || Date.parse(booking.end) <= Date.parse(start)) continue;
    for (const allocation of booking.resources) {
      if (allocation.resource_id !== resource) continue;
      if (allocation.amount === null) return null;
      units += allocation.amount;
    }
  }
  return units;
}

/** Beside a hand-over: whether its items are out of service in its time, all of them or some units. */
function OutThen(props: { booking: Booking; outages: readonly Outage[]; items: ReadonlyMap<string, DeskItem> }) {
  const { t } = useI18n();
  const { booking } = props;
  const inTheWay = props.outages.some((outage) => outage.overlapping.some((other) => other.id === booking.id));
  const lines = booking.resources.flatMap((allocation) => {
    const item = props.items.get(allocation.resource_id);
    const name = item?.name ?? t('app.names.unknown');
    const units = unitsOut(props.outages, allocation.resource_id, booking.start, booking.end);
    if (units === 0) return [];
    if (units === null || !item || units >= item.capacity || inTheWay) {
      return [t('app.equipment.desk.outThen', { item: name })];
    }
    return [t('app.equipment.desk.partlyOutThen', { item: name, count: units, capacity: item.capacity })];
  });
  if (lines.length === 0) return null;
  return (
    <p className="notice">
      {lines.map((line) => (
        <span key={line}>{line} </span>
      ))}
    </p>
  );
}

/**
 * An item out of service, as a loan's row: its words in one column (the item, since or from when and until when, the
 * desk's note, the bookings in the way), the button beside it: "Back in service" once it has begun, else "Call it off"
 * (the same call: the server ends one that has begun and calls off one that hasn't).
 */
function OutageRow(props: RowContext & { outage: Outage; onReopened(): void }) {
  const { t, tag, translator } = useI18n();
  const { products } = useClients();
  const { outage, data, organization } = props;
  const { booking } = outage;
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<Problem | null>(null);
  const at = (instant: string) =>
    new Intl.DateTimeFormat(tag, { timeZone: data.zone, dateStyle: 'medium', timeStyle: 'short' }).format(
      new Date(instant),
    );
  const begun = Date.parse(booking.start) <= Date.now();
  const started = begun ? 'true' : 'false';
  const reopen = async () => {
    setBusy(true);
    setRefusal(null);
    try {
      await unwrap(
        products.POST('/v1/plugins/products/equipment/outages/{booking_id}/reopen', {
          params: { path: { booking_id: booking.id } },
        }),
      );
      props.onReopened();
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setRefusal(found.problem);
    } finally {
      setBusy(false);
    }
  };
  const shownCount = outage.overlapping.length;
  return (
    <li className="booking-row">
      <div className="equipment-outage">
        <div className="booking-row-main">
          {booking.resources.map((allocation) => {
            const item = props.items.get(allocation.resource_id);
            const partly = item && allocation.amount !== null && allocation.amount < item.capacity;
            return (
              <Fragment key={allocation.resource_id}>
                <Link to={resourceLink(organization, allocation.resource_id)} className="booking-row-title">
                  {item?.name ?? t('app.names.unknown')}
                </Link>
                {partly && (
                  <span>{t('app.equipment.desk.outOf', { count: allocation.amount, capacity: item.capacity })}</span>
                )}
              </Fragment>
            );
          })}
          <span>
            {outage.until_reopened
              ? t('app.equipment.desk.untilBack', { started, start: at(booking.start) })
              : t('app.equipment.desk.untilEnd', { started, start: at(booking.start), end: at(booking.end) })}
          </span>
        </div>
        {booking.description && <p className="equipment-outage-line">{booking.description}</p>}
        {outage.overlapping_count > 0 && (
          <InTheWay
            organization={organization}
            zone={data.zone}
            outage={outage}
            more={outage.overlapping_count - shownCount}
          />
        )}
        {refusal && (
          <p className="notice problem equipment-outage-line" role="alert">
            {translator.formatProblem(refusal)}
          </p>
        )}
      </div>
      <ConfirmButton
        label={t(begun ? 'app.equipment.desk.reopen' : 'app.equipment.desk.callOff')}
        confirm={t(begun ? 'app.equipment.desk.reopenConfirm' : 'app.equipment.desk.callOffConfirm')}
        disabled={busy}
        onConfirm={() => void reopen()}
      />
    </li>
  );
}

function InTheWay(props: { organization: string; zone: string; outage: Outage; more: number }) {
  const { t, tag } = useI18n();
  const id = useId();
  return (
    <div className="equipment-outage-way">
      <p id={id} className="equipment-outage-line">
        {t('app.equipment.desk.inTheWay')}
      </p>
      <ul aria-labelledby={id}>
        {props.outage.overlapping.map((other) => (
          <li key={other.id}>
            <Link to={`/o/${encodeURIComponent(props.organization)}/bookings/${encodeURIComponent(other.id)}`}>
              {formatWhen(other.start, other.end, tag, props.zone)}
            </Link>
            {other.status === 'requested' && ` (${t('app.equipment.desk.waiting')})`}
          </li>
        ))}
      </ul>
      {props.more > 0 && <p className="equipment-outage-line">{t('app.equipment.desk.more', { count: props.more })}</p>}
    </div>
  );
}

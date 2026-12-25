/**
 * My bookings (M10 spec §6.3): the person's own bookings and loans in Equipment & rooms, with due dates. Only those of a
 * category that are for the person (`booked_for`, else who made it): not what the desk entered for others, nor an
 * item out of service. The loans out come first, with when they are due back or since when they are overdue (a second
 * read brings those whose end is past); then what comes, with its status and Cancel; then the person's
 * qualifications with their last day, when they have any. Times are Equipment's, in its zone.
 */
import type { ApiClient, BookingAction } from '@open-scheduler/core';
import { type ReactNode, useId } from 'react';
import type { ProductsClient } from '../../api/clients';
import { unwrap } from '../../api/problems';
import type { components } from '../../api/products-schema';
import { type ApiState, useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { type MinePage, MyBookingRow, type MyRow, readMine } from '../../pages/my-bookings';
import { type Names, readNames } from '../../reads/names';
import { readAll } from '../../reads/pages';
import { Rows } from '../../reads/rows';
import { useClients, useSignedIn } from '../../session/session';
import { Loaded } from '../../ui/loaded';
import { Page } from '../../ui/page';
import { formatWhen } from '../../ui/when';
import type { BuiltinPageProps } from '../builtin';
import { type EquipmentData, useEquipment } from './data';

type Qualification = components['schemas']['QualificationOut'];

interface MyEquipment {
  /** The loans out, by when they are due back. */
  out: MyRow[];
  /** What comes, by start. */
  coming: MyRow[];
  qualifications: Qualification[];
  names: Names;
}

const isOut = (row: MyRow) => Boolean(row.booking.checked_out_at) && !row.booking.returned_at;

async function readMyEquipment(
  library: ApiClient,
  products: ProductsClient,
  workspace: string,
  data: EquipmentData,
  me: string,
  signal: AbortSignal,
): Promise<MyEquipment> {
  const allowed: Record<string, readonly BookingAction[]> = {};
  const every = (overdue: boolean) =>
    readAll(async (cursor) => {
      const page: MinePage = await readMine(library, { zone: data.zone, workspace, overdue, cursor }, signal);
      Object.assign(allowed, page.allowed);
      return page;
    });
  const [windowed, overdue, qualifications, names] = await Promise.all([
    every(false),
    every(true),
    // Without them, or when they can't be read, there is no list of them: the bookings still show.
    unwrap(products.GET('/v1/plugins/products/equipment/qualifications/mine', { signal })).then(
      (page) => page.items,
      () => [],
    ),
    readNames(library, { workspaces: [workspace] }, signal),
  ]);
  const categories = new Set(data.categories.map((category) => category.bookingType));
  const rows = new Map<string, MyRow>();
  for (const booking of [...overdue, ...windowed]) {
    const person = booking.booked_for ?? booking.created_by;
    if (person !== me || !categories.has(booking.booking_type_id)) continue;
    rows.set(booking.id, { booking, allowed: allowed[booking.id] ?? [], names });
  }
  const all = [...rows.values()];
  const now = Date.now();
  const by = (key: 'start' | 'end') => (a: MyRow, b: MyRow) => Date.parse(a.booking[key]) - Date.parse(b.booking[key]);
  return {
    out: all.filter(isOut).sort(by('end')),
    coming: all
      .filter((row) => !isOut(row) && !row.booking.returned_at && Date.parse(row.booking.end) > now)
      .sort(by('start')),
    qualifications,
    names,
  };
}

export function MyBookingsPage(props: BuiltinPageProps) {
  const { t } = useI18n();
  const { library, products } = useClients();
  const me = useSignedIn().session.user.id;
  const equipment = useEquipment(props.workspace);
  const data = equipment.data;
  const mine = useApi(
    async (signal) => (data ? readMyEquipment(library, products, props.workspace, data, me, signal) : undefined),
    [library, products, props.workspace, data, me],
  );
  const state: ApiState<MyEquipment | undefined> = {
    ...mine,
    loading: equipment.loading || mine.loading,
    problem: equipment.problem ?? mine.problem,
    reload: () => (equipment.problem ? equipment.reload() : mine.reload()),
  };
  return (
    <Page title={props.title}>
      <Loaded loading={state.loading && !state.data} problem={state.problem} reload={state.reload}>
        {data && state.data && (
          <>
            {state.data.out.length > 0 && (
              <Section title={t('app.equipment.bookings.out')}>
                <BookingRows rows={state.data.out} data={data} organization={props.organization} />
              </Section>
            )}
            <Section title={t('app.equipment.bookings.coming')}>
              {state.data.coming.length === 0 ? (
                <p>{t('app.equipment.bookings.none')}</p>
              ) : (
                <BookingRows rows={state.data.coming} data={data} organization={props.organization} />
              )}
            </Section>
            {state.data.qualifications.length > 0 && (
              <Section title={t('app.equipment.bookings.qualifications')}>
                <Qualifications items={state.data.qualifications} data={data} names={state.data.names} />
              </Section>
            )}
          </>
        )}
      </Loaded>
    </Page>
  );
}

function Section(props: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id}>
      <h2 id={id}>{props.title}</h2>
      {props.children}
    </section>
  );
}

/** Its items' names, else its category's. */
function titleOf(row: MyRow, data: EquipmentData, unknown: string): string {
  const items = row.booking.resources.flatMap((item) => row.names.resource(item.resource_id) ?? []);
  if (items.length > 0) return items.join(', ');
  return data.categories.find((category) => category.bookingType === row.booking.booking_type_id)?.name ?? unknown;
}

function BookingRows(props: { rows: MyRow[]; data: EquipmentData; organization: string }) {
  const { t, tag } = useI18n();
  const { zone } = props.data;
  const moment = new Intl.DateTimeFormat(tag, { timeZone: zone, dateStyle: 'medium', timeStyle: 'short' });
  return (
    <Rows>
      {props.rows.map((row) => {
        const { booking } = row;
        const out = isOut(row);
        const late = booking.overdue === true || Date.parse(booking.end) <= Date.now();
        const due = out ? (
          <span className={late ? 'loan-due overdue' : 'loan-due'}>
            {t(late ? 'app.equipment.bookings.overdueSince' : 'app.equipment.bookings.dueBack', {
              when: moment.format(new Date(booking.end)),
            })}
          </span>
        ) : null;
        return (
          <MyBookingRow
            key={booking.id}
            row={row}
            organization={props.organization}
            title={titleOf(row, props.data, t('app.names.unknown'))}
            when={<time dateTime={booking.start}>{formatWhen(booking.start, booking.end, tag, zone)}</time>}
            note={due}
            workspace={false}
            cancel={!out}
          />
        );
      })}
    </Rows>
  );
}

function Qualifications(props: { items: Qualification[]; data: EquipmentData; names: Names }) {
  const { t, tag } = useI18n();
  const day = new Intl.DateTimeFormat(tag, { timeZone: 'UTC', dateStyle: 'medium' });
  return (
    <ul className="booking-list">
      {props.items.map((item) => {
        const name =
          item.target_kind === 'item'
            ? props.names.resource(item.target_id)
            : (props.data.categories.find((category) => category.id === item.target_id)?.name ?? null);
        return (
          <li key={item.id} className="booking-row">
            <div className="booking-row-main">
              <span className="booking-row-title">{name ?? t('app.names.unknown')}</span>
              <span>
                {item.valid_until
                  ? t('app.equipment.bookings.until', { day: day.format(new Date(`${item.valid_until}T00:00:00Z`)) })
                  : t('app.equipment.bookings.noEnd')}
              </span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

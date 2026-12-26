/**
 * My bookings (M10 spec §6.3): the person's own bookings and loans in Equipment & rooms, with due dates. Only those of a
 * category that are for the person (`booked_for`, else who made it): not what the desk entered for others, nor an
 * item out of service. The loans out come first, with when they are due back or since when they are overdue (a second
 * read brings those whose end is past), and Change of when that is; then what comes, with its status, whether it
 * repeats, Change in Equipment's own form (`change.tsx`) and Cancel; then the person's qualifications with their last
 * day, when they have any. "Subscribe" makes a calendar feed of them. Times are Equipment's, in its zone.
 */
import WorkspacePremiumOutlined from '@mui/icons-material/WorkspacePremiumOutlined';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import type { ApiClient, Booking, BookingAction } from '@open-scheduler/core';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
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
import { Empty } from '../../ui/empty';
import { Loaded } from '../../ui/loaded';
import { Notice } from '../../ui/notice';
import { Page, Readable } from '../../ui/page';
import { Tag } from '../../ui/tag';
import { formatWhen } from '../../ui/when';
import { productBase } from '../addresses';
import type { BuiltinPageProps } from '../builtin';
import { Subscribe } from '../parts/subscribe';
import { Booked } from './booked';
import { ChangeOf, changeable } from './change';
import { type EquipmentData, useEquipment } from './data';
import { ItemTile, tint } from './parts';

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

/**
 * What the page says after a change: what became of it; `changed` null: that somebody else was quicker, or that all of a
 * series is cancelled.
 */
interface Said {
  changed: Booking | null;
  text: string;
}

export function MyBookingsPage(props: BuiltinPageProps) {
  const { t } = useI18n();
  const [said, setSaid] = useState<Said | null>(null);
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
  const changed = (next: Said) => {
    setSaid(next);
    state.reload();
  };
  return (
    <Page
      wide
      title={props.title}
      actions={
        <Subscribe
          organization={props.organization}
          workspace={props.workspace}
          name={props.title}
          intro={t('app.equipment.bookings.feed')}
        />
      }
    >
      <Readable>
        <Loaded loading={state.loading && !state.data} problem={state.problem} reload={state.reload}>
          {data && state.data && (
            <>
              {said && <ChangeSaid organization={props.organization} said={said} />}
              {state.data.out.length > 0 && (
                <Section title={t('app.equipment.bookings.out')}>
                  <BookingRows
                    rows={state.data.out}
                    data={data}
                    organization={props.organization}
                    onChanged={changed}
                  />
                </Section>
              )}
              <Section title={t('app.equipment.bookings.coming')}>
                {state.data.coming.length === 0 ? (
                  <Empty
                    title={t('app.equipment.bookings.none')}
                    action={
                      <Button component={Link} to={productBase(props.organization, 'products.equipment')}>
                        {t('app.equipment.bookings.toFind')}
                      </Button>
                    }
                  />
                ) : (
                  <BookingRows
                    rows={state.data.coming}
                    data={data}
                    organization={props.organization}
                    onChanged={changed}
                  />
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
      </Readable>
    </Page>
  );
}

function Section(props: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <Box component="section" aria-labelledby={id} sx={{ mb: 4 }}>
      <Typography variant="h2" id={id} sx={{ mb: 1.5 }}>
        {props.title}
      </Typography>
      {props.children}
    </Box>
  );
}

function ChangeSaid(props: { organization: string; said: Said }) {
  const { changed, text } = props.said;
  const notice = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: said again, it is read out again.
  useEffect(() => {
    notice.current?.focus();
  }, [props.said]);
  return (
    <Box sx={{ mb: 3 }}>
      {changed ? (
        <Booked organization={props.organization} booking={changed} name="" said={text} />
      ) : (
        <Notice kind="info" role="status" tabIndex={-1} ref={notice}>
          {text}
        </Notice>
      )}
    </Box>
  );
}

/** Its items' names, else its category's. */
function titleOf(row: MyRow, data: EquipmentData, unknown: string): string {
  const items = row.booking.resources.flatMap((item) => row.names.resource(item.resource_id) ?? []);
  if (items.length > 0) return items.join(', ');
  return data.categories.find((category) => category.bookingType === row.booking.booking_type_id)?.name ?? unknown;
}

/** Where a loan out goes back: its items' place, each by its item's name when they differ; null when none has one. */
function keptAt(row: MyRow, data: EquipmentData): string | null {
  const items = row.booking.resources.flatMap((item) => {
    const place = data.places[item.resource_id]?.join(' › ');
    return place ? [{ place, name: row.names.resource(item.resource_id) }] : [];
  });
  const [first] = items;
  if (!first) return null;
  if (items.length === row.booking.resources.length && items.every((item) => item.place === first.place)) {
    return first.place;
  }
  return items.map((item) => (item.name ? `${item.place} (${item.name})` : item.place)).join(', ');
}

/** `onChanged`: bookings of the list were changed, or somebody else had changed one. */
function BookingRows(props: { rows: MyRow[]; data: EquipmentData; organization: string; onChanged(said: Said): void }) {
  const { t, tag } = useI18n();
  const [changing, setChanging] = useState<Booking | null>(null);
  const { onChanged } = props;
  const { zone } = props.data;
  const moment = new Intl.DateTimeFormat(tag, { timeZone: zone, dateStyle: 'medium', timeStyle: 'short' });
  const rows = (
    <Rows>
      {props.rows.map((row) => {
        const { booking } = row;
        const out = isOut(row);
        const late = booking.overdue === true || Date.parse(booking.end) <= Date.now();
        const due = out ? (
          <Tag wrap {...(late ? { tone: 'error', strong: true } : {})}>
            {t(late ? 'app.equipment.bookings.overdueSince' : 'app.equipment.bookings.dueBack', {
              when: moment.format(new Date(booking.end)),
            })}
          </Tag>
        ) : null;
        const title = titleOf(row, props.data, t('app.names.unknown'));
        const kept = out ? keptAt(row, props.data) : null;
        return (
          <MyBookingRow
            // Changed, it is a new row: a row keeps the booking it began with.
            key={`${booking.id} ${booking.version}`}
            row={row}
            organization={props.organization}
            title={title}
            picture={
              <ItemTile
                name={title}
                categories={props.data.allCategories}
                category={props.data.categories.find((item) => item.bookingType === booking.booking_type_id)?.id}
              />
            }
            when={
              <>
                <time dateTime={booking.start}>{formatWhen(booking.start, booking.end, tag, zone)}</time>
                {kept && (
                  <Box component="span" sx={{ flexBasis: '100%' }}>
                    {t('app.equipment.bookings.keptAt', { place: kept })}
                  </Box>
                )}
              </>
            }
            note={due}
            workspace={false}
            change={
              row.allowed.includes('update') &&
              changeable(booking) && (
                <Button onClick={() => setChanging(booking)}>{t('app.equipment.change.button')}</Button>
              )
            }
            cancel={!out}
            onOutdated={(text) => onChanged({ changed: null, text })}
          />
        );
      })}
    </Rows>
  );
  const close = () => setChanging(null);
  return (
    <>
      {rows}
      {changing && (
        <ChangeOf
          data={props.data}
          booking={changing}
          onClose={close}
          onChanged={(changed, text) => {
            close();
            onChanged({ changed, text });
          }}
          onStale={() => {
            close();
            onChanged({ changed: null, text: t('app.booking.changed') });
          }}
        />
      )}
    </>
  );
}

function Qualifications(props: { items: Qualification[]; data: EquipmentData; names: Names }) {
  const { t, tag } = useI18n();
  const day = new Intl.DateTimeFormat(tag, { timeZone: 'UTC', dateStyle: 'medium' });
  return (
    <Rows>
      {props.items.map((item) => {
        const name =
          item.target_kind === 'item'
            ? props.names.resource(item.target_id)
            : (props.data.categories.find((category) => category.id === item.target_id)?.name ?? null);
        return (
          <li key={item.id}>
            <Box
              aria-hidden="true"
              sx={{
                flex: 'none',
                display: 'grid',
                placeItems: 'center',
                width: 44,
                height: 44,
                borderRadius: 1,
                color: 'primary.main',
                bgcolor: tint('primary', 14),
              }}
            >
              <WorkspacePremiumOutlined />
            </Box>
            <Box sx={{ flex: '1 1 0', minWidth: 0, overflowWrap: 'anywhere' }}>
              <Typography variant="subtitle1" component="p">
                {name ?? t('app.names.unknown')}
              </Typography>
              <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                {item.valid_until
                  ? t('app.equipment.bookings.until', { day: day.format(new Date(`${item.valid_until}T00:00:00Z`)) })
                  : t('app.equipment.bookings.noEnd')}
              </Typography>
            </Box>
          </li>
        );
      })}
    </Rows>
  );
}

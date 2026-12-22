/**
 * Rooms (M10 spec §6.3), for everyone: a meeting room's day or week on the calendar, where a drawn time is booked.
 *
 * - The rooms are the items of the categories whose preset is a room, by site (the tree's top groups, in its order;
 *   a room in no site first), then name. A room retired before Equipment's today isn't offered (§3.15). The address
 *   keeps the room, the view and the day (`?room=&view=&date=`); without them: the first room, a week (a day on a
 *   phone), Equipment's today.
 * - The calendar's own controls are off: the page's bar has the room, Today, Back, Forward, Day and Week, and names the
 *   period, a week from the locale's first day as the calendar's weeks start. The plugins' toolbar buttons (Export
 *   CSV, Subscribe) don't show either. A booking on it is named by its note, else by its person, else its category.
 * - Drawing opens Equipment's booking dialog for the room, the times rounded to its category's step in Equipment's zone
 *   (the start down, the end up); a double click is an hour. "Book" (the phone's way) opens it with the day and the
 *   times to pick: from the next step for an hour, or at 09:00 on the day shown when that is later than today. A
 *   booking made, or a time someone else took meanwhile, reads the calendar again.
 */
import {
  type BarNameContribution,
  type Booking,
  dateFormat,
  type Problem,
  type Registry,
  weekStartDay,
} from '@open-scheduler/core';
import { Calendar } from '@open-scheduler/react/calendar';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { nextDay } from '../../admin/zoned';
import { useI18n } from '../../i18n/provider';
import { API_BASE } from '../../pages/workspace';
import { useWorkspaceToday } from '../../pages/workspace-today';
import { usePlugins } from '../../plugins/load';
import { useClients } from '../../session/session';
import { useNarrow } from '../../shell/narrow';
import { SelectField } from '../../ui/field';
import { Loaded } from '../../ui/loaded';
import { Page } from '../../ui/page';
import { productBase } from '../addresses';
import type { BuiltinPageProps } from '../builtin';
import { instantOf, localOf } from '../times';
import { BookDialog, type BookItem, InEquipmentZone } from './book';
import { type EquipmentData, linkedDay, useEquipment } from './data';
import { openingTimes } from './find';
import { type EquipmentTree, useEquipmentTree } from './tree';
import { equipmentRegistry } from './words';

const VIEWS = ['day', 'week'] as const;
type RoomsView = (typeof VIEWS)[number];

const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
const DAY_MINUTES = 1440;

export interface Room extends BookItem {
  /** Its site (a top group of the tree); null when it is in none. */
  site: string | null;
}

/** The meeting rooms of `tree` that are offered on `today`: by site in the tree's order (none first), then name. */
export function roomsOf(tree: EquipmentTree, data: EquipmentData, today: string, tag: string): Room[] {
  const kinds = new Set(
    data.categories.filter((category) => category.preset === 'room').map((category) => category.id),
  );
  const nodes = new Map(tree.nodes.map((node) => [node.id, node]));
  const siteOf = (nodeId: string | null): string | null => {
    let node = nodeId === null ? undefined : nodes.get(nodeId);
    while (node && node.parentId !== null) node = nodes.get(node.parentId);
    return node && node.resourceId === null ? node.id : null;
  };
  const order = new Map(data.sites.map((site, index) => [site.id, index]));
  const rank = (room: Room) => (room.site === null ? -1 : (order.get(room.site) ?? data.sites.length));
  const collator = new Intl.Collator(tag);
  return [...tree.items.values()]
    .filter((item) => kinds.has(item.categoryId) && !(item.activeUntil !== null && item.activeUntil < today))
    .map((item) => ({
      id: item.id,
      name: item.name,
      category: item.categoryId,
      capacity: item.capacity,
      site: siteOf(item.node),
    }))
    .sort((a, b) => rank(a) - rank(b) || collator.compare(a.name, b.name) || (a.id < b.id ? -1 : 1));
}

/**
 * A room's booking on the calendar says what it is for: its note, else whom it is for (or who made it) when the read
 * named them, which it does only for people the reader may see; else its category names it.
 */
const ROOM_NAME: BarNameContribution = {
  id: 'app.equipment.rooms.name',
  plugin: 'app',
  render: ({ booking, personName }) =>
    booking.description?.trim() || personName(booking.booked_for ?? booking.created_by) || null,
};

const registries = new WeakMap<Registry, Registry>();

/**
 * `base` with Equipment's words, a booking named by `ROOM_NAME`, and without the calendar's toolbar buttons: Rooms is
 * for booking, and the bookings' export and calendar feeds are elsewhere. One per `base`, so the calendar doesn't
 * start over with each render.
 */
export function roomsRegistry(base: Registry): Registry {
  const found = registries.get(base);
  if (found) return found;
  const words = equipmentRegistry(base);
  const made: Registry = {
    ...words,
    list(point, active) {
      if (point === 'toolbarActions') return [];
      const listed = words.list(point, active);
      return point === 'barName' ? ([ROOM_NAME, ...listed] as unknown as typeof listed) : listed;
    },
  };
  registries.set(base, made);
  return made;
}

const pad = (value: number) => String(value).padStart(2, '0');

/** `instant` rounded to a multiple of `step` minutes of its day in `zone`: `down` before it, `up` after it. */
export function roundedIn(instant: string, zone: string, step: number, way: 'down' | 'up'): string {
  const local = localOf(instant, zone);
  const [hours = 0, minutes = 0] = local.time.split(':').map(Number);
  // `localOf` drops the seconds: an end within a minute rounds up past it.
  const within = way === 'up' && Date.parse(instant) % MINUTE_MS !== 0 ? 1 : 0;
  const at = hours * 60 + minutes + within;
  let rounded = (way === 'down' ? Math.floor(at / step) : Math.ceil(at / step)) * step;
  let day = local.day;
  while (rounded >= DAY_MINUTES) {
    rounded -= DAY_MINUTES;
    day = nextDay(day);
  }
  return instantOf(day, `${pad(Math.floor(rounded / 60))}:${pad(rounded % 60)}`, zone);
}

function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** The day's full date, or the week's first and last day (the week starting on the locale's first day). */
export function periodTitle(view: RoomsView, day: string, tag: string): string {
  const at = (value: string) => new Date(`${value}T00:00:00Z`);
  if (view === 'day') {
    return dateFormat(tag, { timeZone: 'UTC', weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }).format(
      at(day),
    );
  }
  const first = addDays(day, -((at(day).getUTCDay() - weekStartDay(tag) + 7) % 7));
  return dateFormat(tag, { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' }).formatRange(
    at(first),
    at(addDays(first, 6)),
  );
}

export function RoomsPage(props: BuiltinPageProps) {
  const equipment = useEquipment(props.workspace);
  return (
    <Page title={props.title} className="workspace-page equipment-rooms">
      <Loaded loading={equipment.loading && !equipment.data} problem={equipment.problem} reload={equipment.reload}>
        {equipment.data && (
          <InEquipmentZone zone={equipment.data.zone}>
            <RoomsRead {...props} data={equipment.data} />
          </InEquipmentZone>
        )}
      </Loaded>
    </Page>
  );
}

function RoomsRead(props: BuiltinPageProps & { data: EquipmentData }) {
  const { t, tag } = useI18n();
  const { data } = props;
  const tree = useEquipmentTree(props.workspace, data);
  const today = useWorkspaceToday(data.zone) ?? localOf(new Date().toISOString(), data.zone).day;
  const rooms = tree.data ? roomsOf(tree.data, data, today, tag) : [];
  return (
    <Loaded loading={tree.loading && !tree.data} problem={tree.problem} reload={tree.reload}>
      {tree.data &&
        (rooms.length === 0 ? (
          <p>
            {t('app.equipment.rooms.none')}
            {data.can.admin && (
              <>
                {' '}
                <Link to={`${productBase(props.organization, 'products.equipment')}/catalogue`}>
                  {t('app.equipment.rooms.addInCatalogue')}
                </Link>
              </>
            )}
          </p>
        ) : (
          <Rooms {...props} rooms={rooms} today={today} />
        ))}
    </Loaded>
  );
}

type Drawn = CustomEvent<{ resources: string[]; start: Date; end: Date }>;
type Refused = CustomEvent<{ problem: Problem; message: string }>;

interface Asked {
  room: Room;
  start: string;
  end: string;
  editTimes: boolean;
}

function Rooms(props: BuiltinPageProps & { data: EquipmentData; rooms: Room[]; today: string }) {
  const { t, tag } = useI18n();
  const { connection } = useClients();
  const { registry } = usePlugins(props.organization);
  const narrow = useNarrow();
  const { data, rooms, today } = props;
  const [search, setSearch] = useSearchParams();
  const room = rooms.find((item) => item.id === search.get('room')) ?? (rooms[0] as Room);
  const asked = search.get('view');
  const view: RoomsView = VIEWS.find((item) => item === asked) ?? (narrow ? 'day' : 'week');
  const date = linkedDay(`?${search.toString()}`) ?? today;
  const [booking, setBooking] = useState<Asked | null>(null);
  const [done, setDone] = useState<{ booking: Booking; name: string } | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const calendar = useRef<HTMLElement & { reload?(): Promise<void> }>(null);
  const status = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (done) status.current?.focus();
  }, [done]);

  const go = (next: { room?: string; view?: RoomsView; date?: string }) => {
    const moved = new URLSearchParams(search);
    for (const [name, value] of Object.entries(next)) if (value !== undefined) moved.set(name, value);
    setSearch(moved, { replace: true });
  };
  const step = (room: Room) => data.categories.find((item) => item.id === room.category)?.minuteStep ?? 1;
  const reload = () => {
    calendar.current?.reload?.().catch(() => undefined);
  };

  const getHeaders = useCallback(() => connection.headers(), [connection]);
  const refused = useCallback(
    async (event: Refused) => {
      const { problem, message } = event.detail;
      if ((await connection.answered(problem.status, problem)) !== 'handled') setRefusal(message);
    },
    [connection],
  );
  const drawn = (event: Drawn) => {
    event.preventDefault();
    const { resources, start, end } = event.detail;
    const drawnRoom = rooms.find((item) => item.id === resources[0]) ?? room;
    const minutes = step(drawnRoom);
    const from = roundedIn(start.toISOString(), data.zone, minutes, 'down');
    // A double click names an instant: an hour from it.
    const until = end > start ? end.toISOString() : new Date(Date.parse(from) + HOUR_MS).toISOString();
    setBooking({ room: drawnRoom, start: from, end: roundedIn(until, data.zone, minutes, 'up'), editTimes: false });
  };
  const bookNow = () => {
    const opening = openingTimes(data.zone, step(room), date > today ? date : null, Date.now());
    const start = instantOf(opening.startDay, opening.startTime, data.zone);
    // The dialog picks one day: an hour past midnight ends at it.
    const end =
      opening.endDay === opening.startDay
        ? instantOf(opening.endDay, opening.endTime, data.zone)
        : instantOf(nextDay(opening.startDay), '00:00', data.zone);
    setBooking({ room, start, end, editTimes: true });
  };
  const viewChanged = (event: CustomEvent<{ view: string; date: string }>) => {
    const shown = VIEWS.find((item) => item === event.detail.view);
    if (!shown || (shown === view && event.detail.date === date)) return;
    go({ view: shown, date: event.detail.date });
  };
  const changed = () => setRefusal(null);
  const shift = view === 'day' ? 1 : 7;
  const siteName = (site: string | null) =>
    site === null ? undefined : (data.sites.find((item) => item.id === site)?.label ?? '');

  return (
    <>
      <div className="workspace-toolbar equipment-rooms-bar">
        <SelectField
          name="room"
          label={t('app.equipment.rooms.room')}
          value={room.id}
          options={rooms.map((item) => {
            const group = siteName(item.site);
            return { value: item.id, label: item.name, ...(group === undefined ? {} : { group }) };
          })}
          onChange={(event) => go({ room: event.target.value })}
        />
        <fieldset className="equipment-rooms-nav">
          <legend className="visually-hidden">{t('app.equipment.rooms.period')}</legend>
          <button type="button" className="button" onClick={() => go({ date: today })}>
            {t('app.equipment.rooms.today')}
          </button>
          <button
            type="button"
            className="button"
            aria-label={t('app.equipment.rooms.back')}
            title={t('app.equipment.rooms.back')}
            onClick={() => go({ date: addDays(date, -shift) })}
          >
            <span aria-hidden="true">‹</span>
          </button>
          <button
            type="button"
            className="button"
            aria-label={t('app.equipment.rooms.forward')}
            title={t('app.equipment.rooms.forward')}
            onClick={() => go({ date: addDays(date, shift) })}
          >
            <span aria-hidden="true">›</span>
          </button>
        </fieldset>
        <fieldset className="view-switch">
          <legend className="visually-hidden">{t('app.equipment.rooms.view')}</legend>
          {VIEWS.map((item) => (
            <button
              key={item}
              type="button"
              className="button"
              aria-pressed={view === item}
              onClick={() => go({ view: item })}
            >
              {t(`app.equipment.rooms.${item}`)}
            </button>
          ))}
        </fieldset>
        <button type="button" className="button primary" onClick={bookNow}>
          {t('app.equipment.rooms.book')}
        </button>
      </div>
      <h2 className="equipment-rooms-period" aria-live="polite">
        {periodTitle(view, date, tag)}
      </h2>
      <p className="field-hint">{t('app.equipment.rooms.hint')}</p>
      {done && (
        <p className="list-note equipment-done" role="status" tabIndex={-1} ref={status}>
          {t(done.booking.status === 'requested' ? 'app.equipment.find.requested' : 'app.equipment.find.booked', {
            name: done.name,
          })}{' '}
          <Link to={`/o/${encodeURIComponent(props.organization)}/bookings/${encodeURIComponent(done.booking.id)}`}>
            {t('app.equipment.find.open')}
          </Link>
        </p>
      )}
      <Calendar
        ref={calendar}
        workspace={props.workspace}
        apiBase={API_BASE}
        locale={tag}
        theme="auto"
        timeZone={data.zone}
        controls="off"
        registry={roomsRegistry(registry)}
        getHeaders={getHeaders}
        resources={room.id}
        view={view}
        date={date}
        className="workspace-view equipment-rooms-calendar"
        onNewBooking={drawn}
        onViewChange={viewChanged}
        onBookingSaved={changed}
        onBookingDeleted={changed}
        onBookingRejected={refused}
        onError={refused}
      />
      {refusal && (
        <p className="notice problem" role="alert">
          {refusal}
        </p>
      )}
      {booking && (
        <BookDialog
          data={data}
          item={booking.room}
          start={booking.start}
          end={booking.end}
          amount={1}
          editTimes={booking.editTimes}
          onBooked={(made) => {
            setDone({ booking: made, name: booking.room.name });
            setBooking(null);
            setRefusal(null);
            reload();
          }}
          onRefused={reload}
          onClose={() => setBooking(null)}
        />
      )}
    </>
  );
}

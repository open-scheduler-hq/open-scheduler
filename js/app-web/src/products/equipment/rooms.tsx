/**
 * Rooms (M10 spec §6.3), for everyone: a meeting room's day or week on the calendar, or every room's on the timeline, a
 * row each. A time drawn on either is booked.
 *
 * - The rooms are the items of the categories whose preset is a room, by site (the tree's top groups, in its order;
 *   a room in no site first), then name. A room retired before Equipment's today isn't offered (§3.15). The address
 *   keeps the room, the view, the day and which of the two shows (`?room=&view=&date=&show=`); without them: the first
 *   room, the view each opens in (the timeline a day; the calendar a week, on a phone a day), Equipment's today, and
 *   the one this person had last in this browser, at first the calendar. Only a view someone picks is kept, for both.
 * - Their own controls are off: the page's bar (plan-bar.tsx) has Today, Back, Forward, Day and Week, and names the
 *   period, a week from the locale's first day as their weeks start. The room stands beside the title. So do Export CSV
 *   and Subscribe, of the plugins' toolbar buttons (plan-actions.ts): the bookings of that period as a file, or a
 *   calendar feed, of the room on the calendar, or of the timeline's rooms. A booking is named by its note, else by its
 *   person, else its category; its tooltip says the person too.
 * - The timeline's week has days wide enough to see an hour and to hit it, and scrolls to the ones that don't fit.
 * - The timeline's rows are the rooms the list offers, under their sites. The list then says which room "Book" means:
 *   the way in for the keyboard and for phones, in both.
 * - Drawing opens Equipment's booking dialog for the room, the times rounded to its category's step in Equipment's zone
 *   (the start down, the end up); a double click is an hour. "Book" (the phone's way) opens it with the day and the
 *   times to pick: an hour from the next step the room is open for, on the day shown when that is later than today, or
 *   on the next day it opens. A booking made, or a time someone else took meanwhile, reads the one shown again.
 * - One's own booking opens to change in Equipment's form (`change.tsx`) with one click or a tap, where the server lets
 *   one; dragging it still moves it. One of several rooms, or of a series, opens in the library's form with one click
 *   too. Someone else's opens as the calendar and the timeline open it: with a double click or a tap.
 */
import Button from '@mui/material/Button';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import type { Booking, BookingAction } from '@open-scheduler/core';
import { Timeline } from '@open-scheduler/react';
import { Calendar } from '@open-scheduler/react/calendar';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { nextDay } from '../../admin/zoned';
import type { Clients } from '../../api/clients';
import { useI18n } from '../../i18n/provider';
import { browserStorage, readRemembered, remember } from '../../pages/remembered-view';
import { dateIn, useWorkspaceToday } from '../../pages/workspace-today';
import { usePlugins } from '../../plugins/load';
import { useBookingChanged } from '../../reads/booking-changed';
import { useBookingDialog, usePageQuery, useResourceDialog } from '../../routing/dialog-address';
import { useClients, useSession } from '../../session/session';
import { useNarrow } from '../../shell/narrow';
import { Empty } from '../../ui/empty';
import { SelectField } from '../../ui/field';
import { Hint } from '../../ui/hint';
import { Loaded } from '../../ui/loaded';
import { Notice } from '../../ui/notice';
import { Page } from '../../ui/page';
import { At, FREE_ROOM, Plan } from '../../ui/plan-page';
import type { BuiltinPageProps } from '../builtin';
import { barOf, FromBar } from '../parts/from-bar';
import { instantOf, localOf } from '../times';
import { BookDialog, type BookItem, InEquipmentZone, type SeriesMade } from './book';
import { Booked } from './booked';
import { ChangeDialog, categoryOf, changeable } from './change';
import { type EquipmentData, linkedDay, readEquipment, useEquipment } from './data';
import { firstFree, freeHoursOf, openHoursOf, openingTimes } from './find';
import { roomsFeed, usePlanActions } from './plan-actions';
import { PlanBar, Said } from './plan-bar';
import { PlanButtons } from './plan-buttons';
import { ROOM_NAMES } from './plan-names';
import { drawnTimes, followed, type Moved, periodRange } from './plan-times';
import { type PlanElement, usePlanView, WEEK_DAYS } from './plan-view';
import { type EquipmentTree, readEquipmentTree, useEquipmentTree } from './tree';
import { catalogueHref } from './view';

const VIEWS = ['day', 'week'] as const;
type RoomsView = (typeof VIEWS)[number];

/** What the rooms show on: one room's calendar, or the timeline with a row for each. */
const SHOWS = ['calendar', 'timeline'] as const;
type RoomsShow = (typeof SHOWS)[number];

export interface Room extends BookItem {
  /** Its site (a top group of the tree); null when it is in none. */
  site: string | null;
  /** The calendar of its opening hours, its own or its category's; null: open at any time. */
  calendar: string | null;
}

/** The meeting rooms of `tree` that are offered on `today`: by site in the tree's order (none first), then name. */
export function roomsOf(tree: EquipmentTree, data: EquipmentData, today: string, tag: string): Room[] {
  const kinds = new Map(
    data.categories.filter((category) => category.preset === 'room').map((category) => [category.id, category]),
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
      calendar: item.calendarId ?? kinds.get(item.categoryId)?.calendarId ?? null,
    }))
    .sort((a, b) => rank(a) - rank(b) || collator.compare(a.name, b.name) || (a.id < b.id ? -1 : 1));
}

/** The rooms the page offers today, for who makes something of them elsewhere: a calendar feed, in its settings. */
export async function readRooms(
  { library, products }: Pick<Clients, 'library' | 'products'>,
  workspace: string,
  tag: string,
  signal: AbortSignal,
): Promise<Room[]> {
  const data = await readEquipment(library, products, workspace, signal);
  return roomsOf(await readEquipmentTree(library, workspace, data, signal), data, dateIn(data.zone), tag);
}

export function RoomsPage(props: BuiltinPageProps) {
  const equipment = useEquipment(props.workspace);
  return (
    <Page plan title={props.title}>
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
          <Empty
            title={t('app.equipment.rooms.none')}
            action={
              data.can.admin && (
                <Button component={Link} to={catalogueHref(props.organization)} variant="contained" color="primary">
                  {t('app.equipment.plan.addInCatalogue')}
                </Button>
              )
            }
          />
        ) : (
          <Rooms {...props} rooms={rooms} today={today} />
        ))}
    </Loaded>
  );
}

type Drawn = CustomEvent<{ resources: string[]; start: Date; end: Date }>;
type Opened = CustomEvent<{ booking: Booking; allowed: readonly BookingAction[] }>;

interface Asked {
  room: Room;
  start: string;
  end: string;
  editTimes: boolean;
}

function Rooms(props: BuiltinPageProps & { data: EquipmentData; rooms: Room[]; today: string }) {
  const { t, tag } = useI18n();
  const { library } = useClients();
  const { session } = useSession();
  const { registry } = usePlugins(props.organization);
  const narrow = useNarrow();
  const { data, rooms, today } = props;
  const [search, setSearch] = usePageQuery();
  const room = rooms.find((item) => item.id === search.get('room')) ?? (rooms[0] as Room);
  const date = linkedDay(`?${search.toString()}`) ?? today;
  const user = session?.user.id ?? '';
  const place = { page: 'rooms', user, workspace: props.workspace };
  const askedShow = SHOWS.find((item) => item === search.get('show'));
  const show: RoomsShow = askedShow ?? readRemembered(browserStorage(), place, SHOWS) ?? 'calendar';
  const asked = search.get('view');
  // A day of the timeline says which room is free; a week of the calendar, when one room is.
  const view: RoomsView = VIEWS.find((item) => item === asked) ?? (show === 'timeline' || narrow ? 'day' : 'week');
  const [booking, setBooking] = useState<Asked | null>(null);
  /** The booking open in Equipment's own form. */
  const [changing, setChanging] = useState<{ booking: Booking; room: Room; bar: HTMLElement | null } | null>(null);
  const [done, setDone] = useState<{
    booking: Booking;
    name: string;
    said?: string;
    series?: SeriesMade | undefined;
  } | null>(null);
  /** Somebody else changed the booking meanwhile: the change wasn't saved. */
  const [outdated, setOutdated] = useState(false);
  /** The calendar or the timeline, whichever shows. */
  const shown = useRef<PlanElement>(null);

  // What the address names is the choice made last, as on a workspace's page.
  useEffect(() => {
    if (askedShow) remember(browserStorage(), { page: 'rooms', user, workspace: props.workspace }, askedShow);
  }, [askedShow, user, props.workspace]);

  // The address as last set: the router draws a new one a moment later, and a choice made until then adds to it.
  const latest = useRef(search);
  useEffect(() => {
    latest.current = search;
  }, [search]);
  const go = (next: { room?: string; view?: RoomsView; date?: string; show?: RoomsShow }) => {
    const moved = new URLSearchParams(latest.current);
    for (const [name, value] of Object.entries(next)) if (value !== undefined) moved.set(name, value);
    latest.current = moved;
    setSearch(moved);
  };
  const categoryOfRoom = (room: Room) => data.categories.find((item) => item.id === room.category);
  const step = (room: Room) => categoryOfRoom(room)?.minuteStep ?? 1;
  const reload = () => {
    shown.current?.reload?.().catch(() => undefined);
  };
  useBookingChanged(reload);
  const details = useBookingDialog();
  const resourceDetails = useResourceDialog();

  const drawn = (event: Drawn) => {
    event.preventDefault();
    const { resources, start, end } = event.detail;
    const drawnRoom = rooms.find((item) => item.id === resources[0]) ?? room;
    setBooking({ room: drawnRoom, ...drawnTimes(start, end, data.zone, step(drawnRoom)), editTimes: false });
  };
  const own = (stored: Booking) => (stored.booked_for ?? stored.created_by) === user;
  /** One's own booking that Equipment's form can show and the server lets one change: opens it there. */
  const openOwn = (event: Opened): boolean => {
    const { booking: stored, allowed } = event.detail;
    const itsRoom = rooms.find((item) => item.id === stored.resources[0]?.resource_id);
    const fits = itsRoom && changeable(stored) && categoryOf(data, stored) !== undefined;
    if (!fits || !own(stored) || !allowed.includes('update')) return false;
    setOutdated(false);
    setChanging({ booking: stored, room: itsRoom, bar: barOf(event) });
    return true;
  };
  const opened = (event: Opened) => {
    if (openOwn(event)) event.preventDefault();
  };
  const clicked = (event: Opened) => {
    const { booking: stored } = event.detail;
    if (own(stored) && !openOwn(event)) shown.current?.openBooking?.(stored.id);
  };
  const opening = useRef(false);
  /** “Book”: at the first hour the room is free, on the day shown or from now on; else at the next time it is open. */
  const bookNow = async () => {
    if (opening.current) return;
    opening.current = true;
    const later = date > today ? date : null;
    const open = await openHoursOf(library, room.calendar, data.zone, later);
    const opens = openingTimes(data.zone, step(room), later, Date.now(), open, true);
    const bookingType = categoryOfRoom(room)?.bookingType;
    const asked = bookingType && { workspace: props.workspace, id: room.id, bookingType, step: step(room) };
    const free = asked ? await freeHoursOf(library, asked, opens, data.zone, later !== null) : [];
    opening.current = false;
    const first = firstFree(free, data.zone, Date.now()) ?? opens;
    const start = instantOf(first.startDay, first.startTime, data.zone);
    // The dialog picks one day: an hour past midnight ends at it.
    const end =
      first.endDay === first.startDay
        ? instantOf(first.endDay, first.endTime, data.zone)
        : instantOf(nextDay(first.startDay), '00:00', data.zone);
    setBooking({ room, start, end, editTimes: true });
  };
  const viewChanged = (event: CustomEvent<Moved>) => {
    const next = followed({ view, date }, event.detail, VIEWS, show === 'timeline' ? data.zone : null);
    if (next) go(next);
  };
  const actions = usePlanActions(registry, ROOM_NAMES, show, {
    feed:
      show === 'timeline'
        ? roomsFeed(t, props.title, rooms)
        : { name: room.name, intro: t('app.equipment.rooms.feedRoom', { room: room.name }), items: [room.id] },
    items: show === 'timeline' ? rooms.map((item) => item.id) : [room.id],
    range: periodRange(view, date, tag, data.zone),
  });
  const plan = usePlanView({
    workspace: props.workspace,
    zone: data.zone,
    registry: actions.registry,
    view,
    date,
  });
  const { refusal, setRefusal } = plan;
  const common = {
    ...plan.common,
    onNewBooking: drawn,
    onOpenBooking: opened,
    onBookingClick: clicked,
    onViewChange: viewChanged,
  };
  const siteName = (site: string | null) =>
    site === null ? undefined : (data.sites.find((item) => item.id === site)?.label ?? '');

  return (
    <>
      <At place="tools">
        <SelectField
          name="room"
          label={t('app.equipment.rooms.room')}
          value={room.id}
          options={rooms.map((item) => {
            const group = siteName(item.site);
            return { value: item.id, label: item.name, ...(group === undefined ? {} : { group }) };
          })}
          onChange={(value) => go({ room: value })}
        />
        <Hint sx={FREE_ROOM}>
          {t(show === 'timeline' ? 'app.equipment.rooms.hintTimeline' : 'app.equipment.rooms.hint')}
        </Hint>
      </At>
      <At place="actions">
        <PlanButtons buttons={actions.buttons} />
        <Button variant="contained" color="primary" onClick={() => void bookNow()}>
          {t('app.equipment.rooms.book')}
        </Button>
      </At>
      <Said>
        {done && (
          <Booked
            booking={done.booking}
            name={done.name}
            series={done.series}
            {...(done.said ? { said: done.said } : {})}
          />
        )}
        {outdated && (
          <Notice kind="info" role="status">
            {t('app.booking.changed')}
          </Notice>
        )}
        {refusal && <Notice kind="error">{refusal}</Notice>}
      </Said>
      <Plan
        sx={WEEK_DAYS}
        bar={
          <PlanBar views={VIEWS} view={view} date={date} today={today} onGo={go}>
            <ToggleButtonGroup
              exclusive
              aria-label={t('app.equipment.rooms.show')}
              value={show}
              sx={{ order: { xs: 2, sm: 0 } }}
              onChange={(_, chosen: RoomsShow | null) => go({ show: chosen ?? show })}
            >
              {SHOWS.map((item) => (
                <ToggleButton key={item} value={item}>
                  {t(`app.equipment.rooms.${item}`)}
                </ToggleButton>
              ))}
            </ToggleButtonGroup>
          </PlanBar>
        }
      >
        {show === 'timeline' ? (
          // Naming no resource would show them all, the instruments too: the page has no timeline without a room.
          <Timeline
            ref={shown}
            {...common}
            utilization="none"
            resources={rooms.map((item) => item.id)}
            openResources
            onOpenResource={(event) => resourceDetails.open(event.detail.resource)}
          />
        ) : (
          <Calendar ref={shown} {...common} resources={room.id} />
        )}
      </Plan>
      {booking && (
        <BookDialog
          data={data}
          item={booking.room}
          start={booking.start}
          end={booking.end}
          amount={1}
          editTimes={booking.editTimes}
          onBooked={(made, series) => {
            setDone({ booking: made, name: booking.room.name, series });
            setBooking(null);
            setRefusal(null);
            reload();
          }}
          onRefused={reload}
          onClose={() => setBooking(null)}
        />
      )}
      {changing && (
        <FromBar bar={changing.bar}>
          <ChangeDialog
            data={data}
            item={changing.room}
            booking={changing.booking}
            page={details.link(changing.booking.id)}
            onChanged={(changed, said) => {
              setDone({ booking: changed, name: changing.room.name, said });
              setChanging(null);
              setRefusal(null);
              reload();
            }}
            onStale={() => {
              setDone(null);
              setOutdated(true);
              setChanging(null);
              reload();
            }}
            onClose={() => setChanging(null)}
          />
        </FromBar>
      )}
    </>
  );
}

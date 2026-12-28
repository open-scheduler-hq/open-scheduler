/**
 * Rooms (M10 spec §6.3), for everyone: a meeting room's day or week on the calendar, or every room's on the timeline, a
 * row each. A time drawn on either is booked.
 *
 * - The rooms are the items of the categories whose preset is a room, by site (the tree's top groups, in its order;
 *   a room in no site first), then name. A room retired before Equipment's today isn't offered (§3.15). The address
 *   keeps the room, the view, the day and which of the two shows (`?room=&view=&date=&show=`); without them: the first
 *   room, the view each opens in (the timeline a day; the calendar a week, on a phone a day), Equipment's today, and
 *   the one this person had last in this browser, at first the calendar. Only a view someone picks is kept, for both.
 * - Their own controls are off: the page's bar has Today, Back, Forward, Day and Week, and names the period, a week from
 *   the locale's first day as their weeks start. The room stands beside the title. So does Subscribe, the only one of
 *   the plugins' toolbar buttons here: a calendar feed of the room on the calendar, or of the timeline's rooms. A
 *   booking is named by its note, else by its person, else its category; its tooltip says the person too.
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
import ChevronLeftOutlined from '@mui/icons-material/ChevronLeftOutlined';
import ChevronRightOutlined from '@mui/icons-material/ChevronRightOutlined';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import { styled } from '@mui/material/styles';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import {
  type BarNameContribution,
  type Booking,
  type BookingAction,
  type BookingContext,
  dateFormat,
  type Problem,
  type Registry,
  type TooltipLinesContribution,
  weekStartDay,
} from '@open-scheduler/core';
import { Timeline } from '@open-scheduler/react';
import { Calendar } from '@open-scheduler/react/calendar';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { nextDay } from '../../admin/zoned';
import type { Clients } from '../../api/clients';
import { useI18n } from '../../i18n/provider';
import { API_BASE } from '../../pages/new-booking';
import { browserStorage, readRemembered, remember } from '../../pages/remembered-view';
import { dateIn, useWorkspaceToday } from '../../pages/workspace-today';
import { usePlugins } from '../../plugins/load';
import { useBookingChanged } from '../../reads/booking-changed';
import { useBookingDialog, usePageQuery, useResourceDialog } from '../../routing/dialog-address';
import { useClients, useSession } from '../../session/session';
import { useNarrow } from '../../shell/narrow';
import { Empty } from '../../ui/empty';
import { SelectField } from '../../ui/field';
import { Loaded } from '../../ui/loaded';
import { Notice } from '../../ui/notice';
import { Page } from '../../ui/page';
import { At, Hint, Plan } from '../../ui/plan-page';
import type { BuiltinPageProps } from '../builtin';
import { SUBSCRIBE } from '../parts/feed-action';
import { barOf, FromBar } from '../parts/from-bar';
import { instantOf, localOf } from '../times';
import { BookDialog, type BookItem, InEquipmentZone, type SeriesMade } from './book';
import { Booked } from './booked';
import { ChangeDialog, categoryOf, changeable } from './change';
import { type EquipmentData, linkedDay, readEquipment, useEquipment } from './data';
import { firstFree, freeHoursOf, openHoursOf, openingTimes } from './find';
import { type RoomsFeed, roomsFeed, type Subscribe, subscribeTo } from './rooms-feed';
import { type EquipmentTree, readEquipmentTree, useEquipmentTree } from './tree';
import { catalogueHref } from './view';
import { equipmentRegistry } from './words';

const VIEWS = ['day', 'week'] as const;
type RoomsView = (typeof VIEWS)[number];

/** What the rooms show on: one room's calendar, or the timeline with a row for each. */
const SHOWS = ['calendar', 'timeline'] as const;
type RoomsShow = (typeof SHOWS)[number];

/** A day of the timeline's week: 12 px for an hour. */
const DAY_WIDTH = '288px';

const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
const DAY_MINUTES = 1440;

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

/** Whom a booking is for, or who made it, when the read named them: it does only for people the reader may see. */
const whose = ({ booking, personName }: BookingContext): string => personName(booking.booked_for ?? booking.created_by);

/** A room's booking says what it is for: its note, else whom it is for; else its category names it. */
const ROOM_NAME: BarNameContribution = {
  id: 'app.equipment.rooms.name',
  plugin: 'app',
  render: (context) => context.booking.description?.trim() || whose(context) || null,
};

/** Its tooltip has the category, the times and the note already: the person is what a bar without room can't say. */
const ROOM_PERSON: TooltipLinesContribution = {
  id: 'app.equipment.rooms.person',
  plugin: 'app',
  render: (context) => {
    const person = whose(context);
    return person ? [['', person]] : [];
  },
};

/**
 * `base` with Equipment's words, a booking named by `ROOM_NAME` and `ROOM_PERSON`, and none of the toolbar's buttons:
 * Rooms is for booking, and has no export; Subscribe, for a feed of `shown()`, goes to `offered`, for the page to show
 * beside "Book". Made once for a page, so the calendar doesn't start over with each render.
 */
function roomsRegistry(base: Registry, shown: () => RoomsFeed, offered: (subscribe: Subscribe) => void): Registry {
  const words = equipmentRegistry(base);
  return {
    ...words,
    list(point, active) {
      const listed = words.list(point, active);
      if (point === 'toolbarActions') {
        const buttons = words.list('toolbarActions', active).filter(({ id }) => id === SUBSCRIBE);
        return buttons.map((button) => subscribeTo(button, shown, offered)) as unknown as typeof listed;
      }
      const own = point === 'barName' ? [ROOM_NAME] : point === 'tooltipLines' ? [ROOM_PERSON] : [];
      return own.length > 0 ? ([...own, ...listed] as unknown as typeof listed) : listed;
    },
  };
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

/** What the calendar and the timeline say when they move (`os-view-change`), as instants of Equipment's days. */
interface Moved {
  view: string;
  /** The calendar's day; the timeline's first day on screen, which in a week needn't be the day it was opened for. */
  date: string;
  start: Date;
  end: Date;
  visibleStart: Date;
  visibleEnd: Date;
}

/** Whether all of `day` is on screen, in the period that `moved` names. */
function stillShown(day: string, moved: Moved, zone: string): boolean {
  const [from, to] = [day, nextDay(day)].map((at) => Date.parse(instantOf(at, '00:00', zone))) as [number, number];
  return (
    from >= Math.max(moved.start.getTime(), moved.visibleStart.getTime() - MINUTE_MS) &&
    to <= Math.min(moved.end.getTime(), moved.visibleEnd.getTime() + MINUTE_MS)
  );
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
                  {t('app.equipment.rooms.addInCatalogue')}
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
type Refused = CustomEvent<{ problem: Problem; message: string }>;
type Opened = CustomEvent<{ booking: Booking; allowed: readonly BookingAction[] }>;

interface Asked {
  room: Room;
  start: string;
  end: string;
  editTimes: boolean;
}

/** What the page has to say of the last booking, over the plan. */
const Said = styled('div')({ display: 'grid', gap: 8, '&:not(:empty)': { marginBottom: 12 } });

function Rooms(props: BuiltinPageProps & { data: EquipmentData; rooms: Room[]; today: string }) {
  const { t, tag } = useI18n();
  const { connection, library } = useClients();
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
  const [refusal, setRefusal] = useState<string | null>(null);
  /** Somebody else changed the booking meanwhile: the change wasn't saved. */
  const [outdated, setOutdated] = useState(false);
  /** The calendar or the timeline, whichever shows. */
  const shown = useRef<HTMLElement & { reload?(): Promise<void>; openBooking?(id: string): void }>(null);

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
    const next = VIEWS.find((item) => item === event.detail.view);
    if (!next || (next === view && event.detail.date === date)) return;
    // The day asked for stays the day while the timeline has it on screen: Day opens it, and Forward counts from it.
    // Once scrolled away from, the first day on screen is: the timeline stands there, so naming it moves nothing.
    if (show === 'timeline' && next === view && stillShown(date, event.detail, data.zone)) return;
    // Only another view is a choice of one: a move in the view that shows by itself doesn't keep it.
    go(next === view ? { date: event.detail.date } : { view: next, date: event.detail.date });
  };
  const changed = () => setRefusal(null);
  // What Subscribe makes a feed of: read when it's pressed, so the registry stays the same as another room is picked.
  const feed = useRef<RoomsFeed>(null);
  feed.current =
    show === 'timeline'
      ? roomsFeed(t, props.title, rooms)
      : { name: room.name, intro: t('app.equipment.rooms.feedRoom', { room: room.name }), rooms: [room.id] };
  /** What Subscribe says, once the calendar or the timeline that shows can run it, as it last could. */
  const [subscribe, setSubscribe] = useState<{ of: RoomsShow; text: string } | null>(null);
  const subscribing = useRef<Subscribe>(null);
  const showing = useRef(show);
  showing.current = show;
  const ownRegistry = useMemo(
    () =>
      roomsRegistry(
        registry,
        () => feed.current as RoomsFeed,
        (offered) => {
          subscribing.current = offered;
          const now = { of: showing.current, text: offered.text };
          setSubscribe((last) => (last?.of === now.of && last.text === now.text ? last : now));
        },
      ),
    [registry],
  );
  const common = {
    workspace: props.workspace,
    apiBase: API_BASE,
    locale: tag,
    theme: 'auto',
    timeZone: data.zone,
    controls: 'off',
    registry: ownRegistry,
    getHeaders,
    view,
    date,
    onNewBooking: drawn,
    onOpenBooking: opened,
    onBookingClick: clicked,
    onViewChange: viewChanged,
    onBookingSaved: changed,
    onBookingDeleted: changed,
    onBookingRejected: refused,
    onError: refused,
  } as const;
  const shift = view === 'day' ? 1 : 7;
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
        <Hint>{t(show === 'timeline' ? 'app.equipment.rooms.hintTimeline' : 'app.equipment.rooms.hint')}</Hint>
      </At>
      <At place="actions">
        {subscribe?.of === show && <Button onClick={() => subscribing.current?.run()}>{subscribe.text}</Button>}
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
        sx={{ '--os-day-width': DAY_WIDTH }}
        bar={
          <Box
            sx={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: 1,
              px: 1,
              py: 0.75,
              borderBottom: '1px solid',
              borderColor: 'divider',
            }}
          >
            <Box
              role="group"
              aria-label={t('app.equipment.rooms.period')}
              sx={{ display: 'flex', gap: 0.5, mr: { xs: 'auto', sm: 0 } }}
            >
              <Button onClick={() => go({ date: today })}>{t('app.equipment.rooms.today')}</Button>
              <IconButton
                aria-label={t('app.equipment.rooms.back')}
                title={t('app.equipment.rooms.back')}
                onClick={() => go({ date: addDays(date, -shift) })}
              >
                <ChevronLeftOutlined fontSize="small" />
              </IconButton>
              <IconButton
                aria-label={t('app.equipment.rooms.forward')}
                title={t('app.equipment.rooms.forward')}
                onClick={() => go({ date: addDays(date, shift) })}
              >
                <ChevronRightOutlined fontSize="small" />
              </IconButton>
            </Box>
            {/* On a phone the title goes under the moves, with Calendar and Timeline: two lines of controls, not 3. */}
            <Typography
              variant="h3"
              component="h2"
              aria-live="polite"
              sx={{
                flex: { xs: '1 1 8rem', sm: '1 1 12rem' },
                minWidth: 0,
                order: { xs: 1, sm: 0 },
                fontSize: { xs: '0.875rem', sm: '1rem' },
              }}
            >
              {periodTitle(view, date, tag)}
            </Typography>
            <ToggleButtonGroup
              exclusive
              aria-label={t('app.equipment.rooms.view')}
              value={view}
              // Pressing the view that shows leaves it there.
              onChange={(_, chosen: RoomsView | null) => go({ view: chosen ?? view })}
            >
              {VIEWS.map((item) => (
                <ToggleButton key={item} value={item}>
                  {t(`app.equipment.rooms.${item}`)}
                </ToggleButton>
              ))}
            </ToggleButtonGroup>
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
          </Box>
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

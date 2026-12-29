/**
 * Find & book (M10 spec §6.3), Equipment's home: a name, a time, a category, a site and how many; the items by category
 * as cards with what is free of each then, or the sentences a booking of it would be refused or warned with; and
 * "Book". On a narrow window the time, the site and how many are in a sheet from the bottom.
 *
 * - The time is picked in Equipment's zone. It starts at the first full step from now (the category's `minuteStep`;
 *   without a category, the coarsest) whose hour lies within the opening hours (§6.2): the category's, without one any
 *   category's, read for the next 31 days; a link's `?date=` of another day starts at that day's first such step, or
 *   at 09:00 when it is open from midnight on. With no opening hours to keep to (a category without any, hours that
 *   can't be read, or none open then) it is the next full step, and a linked day's 09:00. An item's own hours aren't
 *   read for it: at a time it is closed the list says so, item by item.
 * - A time that is over, or an end not after the start, is said beside the field and asks nothing; so is a start the
 *   server says is over (its clock ahead of the browser's). While the page stays open, a start that passes is said
 *   over then; one still the default (nobody picked another) moves to the next step instead.
 * - Every choice is kept in the address (`date`, `from`, `until`, `to`, `category`, `site`, `amount`, `q`, `all`), so a
 *   reload or a shared link shows the same list. `q`, a part of an item's name or place, follows once typing stops.
 * - "Only what is free" is on at first; when nothing is free then, the list shows everything with its reasons.
 * - Desk staff keep "Book" on an item refused to them only for their own missing qualification: they book it for
 *   someone who has it (`BookDialog` then requires "For"). The server's "only what is free" leaves such items out, so
 *   for desk staff the page asks for everything and keeps what they may book itself.
 * - "Describe it" (§10), when the organization's AI books: the draft's time is written into the page's own fields first,
 *   so a time that is over or off the category's step is seen and fixed there, with the item's category. The item is
 *   the first the draft names (more are said to be left out, as the dates after a repeat's first are), booked in its
 *   own category whatever type the draft carries, Maintenance too, as many as the description says, else one (an
 *   earlier search's number doesn't carry over). The dialog opens filled in, the description its note, only once its
 *   own dry run allows it (`checkFirst`); otherwise a sentence under the field says why: no item named, one no longer
 *   offered or of no category here, a time that is over, or the dry run's own refusal.
 */
import Box from '@mui/material/Box';
import Skeleton from '@mui/material/Skeleton';
import Typography from '@mui/material/Typography';
import type { ApiClient, Booking, Problem, Schemas, Translator } from '@open-scheduler/core';
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { formatDay } from '../../admin/numbers';
import { problemOf, unwrap } from '../../api/problems';
import type { components } from '../../api/products-schema';
import type { AiProposeOut } from '../../api/types';
import { useApi } from '../../api/use-api';
import { usePaged } from '../../api/use-paged';
import { useI18n } from '../../i18n/provider';
import { BookIt } from '../../pages/book-it';
import { useBookingChanged } from '../../reads/booking-changed';
import { MAX_PAGES } from '../../reads/pages';
import { usePageQuery } from '../../routing/dialog-address';
import { useClients } from '../../session/session';
import { Loaded, ShowMore } from '../../ui/loaded';
import { Notice } from '../../ui/notice';
import { Page } from '../../ui/page';
import type { BuiltinPageProps } from '../builtin';
import { instantOf, localOf } from '../times';
import {
  BookDialog,
  type BookItem,
  checkFirst,
  InEquipmentZone,
  type ItemLook,
  type SeriesMade,
  spanOf,
  startMoved,
  type Times,
} from './book';
import { Booked } from './booked';
import { type EquipmentData, linkedDay, useEquipment } from './data';
import { type Choice, FindForm, shortSpan } from './find-form';
import { type FoundItem, FoundList, REFUSED, Waiting } from './found';
import { MAX_NAME } from './name-field';

type FoundPage = components['schemas']['FoundPage'];

const PAGE = 20;
/** Before a page's cursor: whether the pages before it held only what is free. */
const [FREE, ALL] = ['free ', 'all '];
const HOUR_MS = 3_600_000;
const DAY_MINUTES = 1440;
/** Where a link to another day starts. */
const LINKED_START = '09:00';
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

const pad = (value: number) => String(value).padStart(2, '0');
const clock = (minutes: number) => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;

function nextDay(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

/** A time a calendar is open, as the library's working time gives it. */
export interface Span {
  start: string;
  end: string;
}

/** Opening hours to keep to: each calendar's spans; null for none (open at any time). */
export type OpenHours = readonly (readonly Span[])[] | null;

const iso = (at: number) => new Date(at).toISOString();

/** The first instant at or after `at` whose time in `zone` is on the grid of `step` minutes from midnight. */
function onStep(at: number, step: number, zone: string): number {
  const local = localOf(iso(at), zone); // to the minute: a second past it is the next step's
  const [hours = 0, minutes = 0] = local.time.split(':').map(Number);
  let day = local.day;
  let next = Math.ceil((hours * 60 + minutes) / step) * step;
  for (let tries = 0; tries <= DAY_MINUTES; tries += 1) {
    if (next >= DAY_MINUTES) {
      day = nextDay(day);
      next = 0;
    }
    const found = Date.parse(instantOf(day, clock(next), zone));
    if (found >= at) return found;
    next += step;
  }
  return at;
}

/** A calendar's spans in order, those that touch (one day's end, the next day's start) joined. */
function joined(spans: readonly Span[]): [number, number][] {
  const sorted = spans
    .map((span): [number, number] => [Date.parse(span.start), Date.parse(span.end)])
    .sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const [start, end] of sorted) {
    const last = out.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else out.push([start, end]);
  }
  return out;
}

/** The first start on the step grid, at or after `from` and before `before`, whose hour one calendar is open for. */
function firstOpen(hours: readonly (readonly Span[])[], from: number, before: number, step: number, zone: string) {
  let first: number | null = null;
  for (const spans of hours) {
    for (const [open, close] of joined(spans)) {
      if (close <= from) continue;
      const start = onStep(Math.max(from, open), step, zone);
      if (start >= before || (first !== null && start >= first)) break;
      if (start + HOUR_MS <= close) {
        first = start;
        break;
      }
    }
  }
  return first;
}

/**
 * The start and end a page opens with, for steps of `step` minutes: an hour from the next step, or from the first
 * whose hour `open` is open for; `linked`: a day a link names, from its first such step (its 09:00 when it's open from
 * midnight on), else its 09:00. `later`: of a day closed all day, the next one that opens.
 */
export function openingTimes(
  zone: string,
  step: number,
  linked: string | null,
  now: number,
  open: OpenHours = null,
  later = false,
) {
  const today = localOf(iso(now), zone);
  let start: string;
  if (linked && linked !== today.day) {
    const at = (day: string, time: string) => Date.parse(instantOf(day, time, zone));
    const [midnight, nine, end] = [at(linked, '00:00'), at(linked, LINKED_START), at(nextDay(linked), '00:00')];
    const from = (instant: number, before: number) => (open ? firstOpen(open, instant, before, step, zone) : null);
    const opens = from(midnight, end);
    const first = opens === midnight ? (from(nine, end) ?? opens) : opens;
    start = iso(first ?? (later ? from(end, Number.POSITIVE_INFINITY) : null) ?? nine);
  } else {
    const [hours = 0, minutes = 0] = today.time.split(':').map(Number);
    const next = (Math.floor((hours * 60 + minutes) / step) + 1) * step;
    const plain =
      next >= DAY_MINUTES
        ? instantOf(nextDay(today.day), clock(next - DAY_MINUTES), zone)
        : instantOf(today.day, clock(next), zone);
    const first = open ? firstOpen(open, Date.parse(plain), Number.POSITIVE_INFINITY, step, zone) : null;
    start = first === null ? plain : iso(first);
  }
  return hourFrom(start, zone);
}

/** How far ahead a page's first time looks for opening hours. */
const LOOK_AHEAD_MS = 31 * 24 * HOUR_MS;

/** When `linked`, a later day a link names, starts in `zone`; now without one. */
const lookingFrom = (linked: string | null, zone: string): number => {
  const now = Date.now();
  return linked && linked !== localOf(iso(now), zone).day ? Date.parse(instantOf(linked, '00:00', zone)) : now;
};

/** The working time of the calendars `ids` in the 31 days from `from`, by calendar; one not read is left out. */
async function readOpeningHours(
  library: ApiClient,
  ids: ReadonlySet<string>,
  from: number,
  signal?: AbortSignal,
): Promise<ReadonlyMap<string, readonly Span[]>> {
  const read = new Map<string, readonly Span[]>();
  await Promise.all(
    [...ids].map(async (id) => {
      try {
        const found = await unwrap(
          library.GET('/v1/calendars/{calendar_id}/working-time', {
            params: { path: { calendar_id: id }, query: { from: iso(from), to: iso(from + LOOK_AHEAD_MS) } },
            ...(signal ? { signal } : {}),
          }),
        );
        read.set(id, found.working);
      } catch {
        // Not read: a time of its categories keeps to no opening hours, as one without any.
      }
    }),
  );
  return read;
}

/**
 * One item's opening hours, those of `calendar` (its own, or its category's), from now on or from a linked day's
 * start: what its first time keeps to. None without a calendar, or when it can't be read.
 */
export async function openHoursOf(
  library: ApiClient,
  calendar: string | null,
  zone: string,
  linked: string | null,
  signal?: AbortSignal,
): Promise<OpenHours> {
  if (calendar === null) return null;
  const read = await readOpeningHours(library, new Set([calendar]), lookingFrom(linked, zone), signal);
  return read.size > 0 ? [...read.values()] : null;
}

/** An hour from `start`, as the fields of a time in `zone` hold it. */
function hourFrom(start: string, zone: string): Times {
  const from = localOf(start, zone);
  const to = localOf(iso(Date.parse(start) + HOUR_MS), zone);
  return { startDay: from.day, startTime: from.time, endDay: to.day, endTime: to.time };
}

/**
 * When an hour of an item's is free, as a booking of its category would find it: the starts from `first`, the first
 * time it is open, on; those of that day only where the page is about one (`thatDay`). None when it can't be read.
 */
export async function freeHoursOf(
  library: ApiClient,
  item: { workspace: string; id: string; bookingType: string; step: number },
  first: Times,
  zone: string,
  thatDay: boolean,
  signal?: AbortSignal,
): Promise<readonly string[]> {
  const from = instantOf(first.startDay, first.startTime, zone);
  const to = thatDay ? instantOf(nextDay(first.startDay), '00:00', zone) : iso(Date.parse(from) + LOOK_AHEAD_MS);
  try {
    const found = await unwrap(
      library.GET('/v1/availability/free', {
        params: {
          query: {
            workspace_id: item.workspace,
            resource_id: [item.id],
            booking_type_id: item.bookingType,
            from: iso(Date.parse(from)),
            to: iso(Date.parse(to)),
            length: 'PT60M',
            step: `PT${item.step}M`,
          },
        },
        ...(signal ? { signal } : {}),
      }),
    );
    return found.slots.map((slot) => slot.start);
  } catch {
    return []; // Not read: the first time it is open stays.
  }
}

/** The first of the `free` hours (`freeHoursOf`) still to come; null without one. */
export function firstFree(free: readonly string[], zone: string, now: number): Times | null {
  const start = free.find((at) => Date.parse(at) > now);
  return start === undefined ? null : hourFrom(start, zone);
}

/**
 * The opening hours a first time keeps to: the category's, without one (or an unknown one) any category's; null when
 * one of them has none, or they weren't read.
 */
function hoursFor(data: EquipmentData, category: string, read: ReadonlyMap<string, readonly Span[]>): OpenHours {
  const chosen = data.categories.filter((item) => item.id === category);
  const ids = new Set<string>();
  for (const item of chosen.length > 0 ? chosen : data.categories) {
    if (item.calendarId === null || !read.has(item.calendarId)) return null;
    ids.add(item.calendarId);
  }
  return ids.size > 0 ? [...ids].map((id) => read.get(id) ?? []) : null;
}

/**
 * The categories' opening hours from now on (from a linked day's start), once `data` is read; undefined until then.
 * They only refine the first time: when they can't be had, none (the page never waits on them for good).
 */
function useOpeningHours(data: EquipmentData | undefined, linked: string | null) {
  const { library } = useClients();
  return useApi(
    async (signal): Promise<ReadonlyMap<string, readonly Span[]> | undefined> => {
      if (!data) return undefined;
      try {
        const ids = new Set(data.categories.flatMap((item) => (item.calendarId === null ? [] : [item.calendarId])));
        return await readOpeningHours(library, ids, lookingFrom(linked, data.zone), signal);
      } catch {
        return new Map();
      }
    },
    [library, data, linked],
  ).data;
}

/** The instant of a day and a time in `zone`; null for an incomplete one. */
export function instantOrNull(day: string, time: string, zone: string): string | null {
  if (!DAY.test(day) || !TIME.test(time)) return null;
  try {
    return instantOf(day, time, zone);
  } catch {
    return null;
  }
}

function readChoice(search: URLSearchParams, defaults: ReturnType<typeof openingTimes>, data: EquipmentData): Choice {
  const day = (key: string, fallback: string) => {
    const value = search.get(key);
    return value && DAY.test(value) ? value : fallback;
  };
  const time = (key: string, fallback: string) => {
    const value = search.get(key);
    return value && TIME.test(value) ? value : fallback;
  };
  const category = search.get('category') ?? '';
  const site = search.get('site') ?? '';
  const amount = search.get('amount') ?? '';
  return {
    startDay: day('date', defaults.startDay),
    startTime: time('from', defaults.startTime),
    endDay: day('until', defaults.endDay),
    endTime: time('to', defaults.endTime),
    category: data.categories.some((item) => item.id === category) ? category : '',
    site: data.sites.some((item) => item.id === site) ? site : '',
    amount: /^\d+$/.test(amount) && Number(amount) > 0 ? amount : '',
    name: (search.get('q') ?? '').slice(0, MAX_NAME),
    all: search.get('all') === '1',
  };
}

function addressOf(choice: Choice): URLSearchParams {
  const search = new URLSearchParams({
    date: choice.startDay,
    from: choice.startTime,
    until: choice.endDay,
    to: choice.endTime,
  });
  if (choice.category) search.set('category', choice.category);
  if (choice.site) search.set('site', choice.site);
  if (choice.amount) search.set('amount', choice.amount);
  if (choice.name) search.set('q', choice.name);
  if (choice.all) search.set('all', '1');
  return search;
}

/** The longest wait a browser's timer takes. */
const MAX_WAIT_MS = 2 ** 31 - 1;

/** Calls `passed` once `instant` is over (a time shown on a page that stays open); null, or already over: never. */
export function useWhenPassed(instant: string | null, passed: () => void): void {
  const latest = useRef(passed);
  latest.current = passed;
  useEffect(() => {
    if (instant === null) return;
    const wait = Date.parse(instant) - Date.now();
    if (wait < 0 || wait >= MAX_WAIT_MS) return;
    // A millisecond after it: then it is over.
    const timer = window.setTimeout(() => latest.current(), wait + 1);
    return () => window.clearTimeout(timer);
  }, [instant]);
}

/** Whether the server refused a time as over (`value.invalid`, reason `past`, on `start`): a browser clock behind. */
export function saysOver(problem: Problem | null): boolean {
  return (problem?.errors ?? []).some(
    (error) => error.code === 'value.invalid' && error.params.reason === 'past' && error.path.at(-1) === 'start',
  );
}

const TIME_KEYS = [
  ['date', 'startDay'],
  ['from', 'startTime'],
  ['until', 'endDay'],
  ['to', 'endTime'],
] as const;

/**
 * The time an address asks for, as Find & book writes it, when it is a whole one that isn't over; else null. What
 * stands over that page starts with it.
 */
export function searchedTimes(search: URLSearchParams, zone: string, now: number): Times | null {
  const [startDay = '', startTime = '', endDay = '', endTime = ''] = TIME_KEYS.map(([name]) => search.get(name) ?? '');
  const times = { startDay, startTime, endDay, endTime };
  const { start, end, errors } = spanOf(times, zone, now);
  return start !== null && end !== null && !errors.start && !errors.end ? times : null;
}

/** The coarsest step of the categories, in minutes. */
const coarsest = (data: EquipmentData) => Math.max(1, ...data.categories.map((item) => item.minuteStep));

export function FindPage(props: BuiltinPageProps) {
  const equipment = useEquipment(props.workspace);
  const [search] = useSearchParams();
  // The day the address names as the page opens: the page writes its own `date` after.
  const [linked] = useState(() => linkedDay(`?${search.toString()}`));
  const hours = useOpeningHours(equipment.data, linked);
  const waits = (equipment.loading && !equipment.data) || (equipment.data !== undefined && hours === undefined);
  return (
    <Page wide title={props.title}>
      {waits && !equipment.problem ? (
        <>
          <Skeleton variant="rounded" height={138} sx={{ mb: 3 }} />
          <Waiting />
        </>
      ) : (
        <Loaded loading={false} problem={equipment.problem} reload={equipment.reload}>
          {equipment.data && hours && (
            <InEquipmentZone zone={equipment.data.zone}>
              <Finder
                data={equipment.data}
                hours={hours}
                linked={linked}
                organization={props.organization}
                workspace={props.workspace}
              />
            </InEquipmentZone>
          )}
        </Loaded>
      )}
    </Page>
  );
}

/** What the booking dialog opens on: from the list, the item and what is free of it; from a description, its own. */
interface Opening {
  item: BookItem;
  look?: ItemLook;
  left?: number;
  described?: { start: string; end: string; amount: number; note?: string; intro?: string };
}

function Finder(props: {
  data: EquipmentData;
  /** The categories' opening hours, by calendar. */
  hours: ReadonlyMap<string, readonly Span[]>;
  linked: string | null;
  organization: string;
  workspace: string;
}) {
  const { t, tag } = useI18n();
  const { products } = useClients();
  const { data, linked } = props;
  const [search, setSearch] = usePageQuery();
  const [defaults, setDefaults] = useState(() => {
    const category = data.categories.find((item) => item.id === search.get('category'));
    const step = category?.minuteStep ?? coarsest(data);
    return openingTimes(data.zone, step, linked, Date.now(), hoursFor(data, category?.id ?? '', props.hours));
  });
  const choice = readChoice(search, defaults, data);
  const category = data.categories.find((item) => item.id === choice.category);
  const step = category?.minuteStep ?? coarsest(data);
  const [, setPassed] = useState(0);

  const start = instantOrNull(choice.startDay, choice.startTime, data.zone);
  const end = instantOrNull(choice.endDay, choice.endTime, data.zone);
  // Once the start passes it is over: said beside the field; a time still the default moves to the next step.
  useWhenPassed(start, () => {
    setPassed((count) => count + 1);
    if (!TIME_KEYS.every(([, key]) => choice[key] === defaults[key])) return;
    const next = openingTimes(data.zone, step, linked, Date.now(), hoursFor(data, choice.category, props.hours));
    setDefaults(next);
    if (TIME_KEYS.some(([name]) => search.has(name))) {
      const moved = new URLSearchParams(search);
      for (const [name, key] of TIME_KEYS) moved.set(name, next[key]);
      setSearch(moved);
    }
  });
  const errors: { start?: string; end?: string } = {};
  if (start === null) errors.start = t('app.equipment.find.incomplete');
  else if (Date.parse(start) < Date.now()) errors.start = t('app.equipment.find.over');
  if (end === null) errors.end = t('app.equipment.find.incomplete');
  else if (start !== null && Date.parse(end) <= Date.parse(start)) errors.end = t('app.equipment.find.endBeforeStart');
  const query =
    start !== null && end !== null && !errors.start && !errors.end
      ? {
          start,
          end,
          ...(choice.category ? { category: choice.category } : {}),
          ...(choice.site ? { site: choice.site } : {}),
          ...(choice.amount ? { amount: Number(choice.amount) } : {}),
          ...(choice.name ? { name: choice.name } : {}),
          all: choice.all,
        }
      : null;
  const asked = query === null ? null : JSON.stringify(query);

  const change = (next: Partial<Choice>) => {
    const merged = { ...choice, ...next };
    const moved = next.startDay !== undefined || next.startTime !== undefined;
    const times = moved ? startMoved(choice, { day: merged.startDay, time: merged.startTime }, data.zone) : null;
    setSearch(addressOf(times ? { ...merged, endDay: times.endDay, endTime: times.endTime } : merged));
  };

  const bookable = (item: FoundItem) =>
    item.issues.length === 0 ||
    (data.can.forOthers && item.qualification_required && item.issues.every((issue) => issue.code === REFUSED));

  const found = usePaged<FoundItem>(
    async (cursor, signal) => {
      if (asked === null) return { items: [], next_cursor: null };
      const sent = JSON.parse(asked) as NonNullable<typeof query>;
      const ask = (free: boolean, from: string | null) =>
        unwrap(
          products.GET('/v1/plugins/products/equipment/find', {
            params: {
              query: {
                start: sent.start,
                end: sent.end,
                free,
                ...(sent.category ? { category: sent.category } : {}),
                ...(sent.site ? { site: sent.site } : {}),
                ...(sent.amount ? { amount: sent.amount } : {}),
                ...(sent.name ? { q: sent.name } : {}),
                ...(from ? { cursor: from } : {}),
                limit: PAGE,
              },
            },
            signal,
          }),
        );
      // The server's `free` leaves out what is refused to the caller, also an item desk staff book for someone
      // qualified: they ask for everything and keep what they may book, reading on until a page is full, as it would.
      const read = async (free: boolean, from: string | null): Promise<FoundPage> => {
        if (!free || !data.can.forOthers) return ask(free, from);
        const kept: FoundItem[] = [];
        let next = from;
        for (let pages = 0; pages < MAX_PAGES; pages += 1) {
          const page = await ask(false, next);
          kept.push(...page.items.filter(bookable));
          next = page.next_cursor ?? null;
          if (next === null || kept.length >= PAGE) break;
        }
        return { items: kept, next_cursor: next };
      };
      // The first page may fall back to everything: its cursor tells the pages after it.
      const marked = (free: boolean, page: FoundPage): FoundPage => ({
        items: page.items,
        next_cursor: page.next_cursor ? `${free ? FREE : ALL}${page.next_cursor}` : null,
      });
      if (cursor !== null) {
        const free = cursor.startsWith(FREE);
        return marked(free, await read(free, cursor.slice((free ? FREE : ALL).length)));
      }
      const page = await read(!sent.all, null);
      const none = !sent.all && page.items.length === 0 && !page.next_cursor;
      return none ? marked(false, await ask(false, null)) : marked(!sent.all, page);
    },
    [products, asked],
  );
  /** Nothing is free: what shows is everything. */
  const fellBack = !choice.all && found.items !== undefined && !found.items.some(bookable);

  useBookingChanged(found.again);

  // The server's clock says it is over though the browser's doesn't yet: said as the field's own sentence.
  const over = saysOver(found.problem);
  if (over && !errors.start) errors.start = t('app.equipment.find.over');

  const [booking, setBooking] = useState<Opening | null>(null);
  const [done, setDone] = useState<{ booking: Booking; name: string; series?: SeriesMade | undefined } | null>(null);
  const opened =
    booking?.described ?? (booking && query ? { start: query.start, end: query.end, amount: query.amount ?? 1 } : null);

  // A description's answer comes after reads: it writes the address as it is then.
  const latest = useRef({ choice, setSearch });
  latest.current = { choice, setSearch };
  const write = (next: Partial<Choice>): Choice => {
    const merged = { ...latest.current.choice, ...next };
    latest.current.setSearch(addressOf(merged));
    return merged;
  };

  return (
    <>
      <Describe
        data={data}
        workspace={props.workspace}
        write={write}
        onStart={() => {
          setDone(null);
          setBooking(null);
        }}
        onOpen={setBooking}
      />
      <FindForm
        data={data}
        choice={choice}
        step={step}
        errors={errors}
        when={start !== null && end !== null ? shortSpan(tag, data.zone, start, end) : null}
        onChange={change}
      />
      {done && (
        <Box sx={{ mt: 2 }}>
          <Booked {...done} />
        </Box>
      )}
      {query !== null && !over && (
        <Box sx={{ mt: { xs: 2, md: 3 } }}>
          {found.loading && !found.items && !found.problem ? (
            <Waiting />
          ) : (
            <Loaded loading={false} problem={found.problem} reload={found.again} kept={found.items !== undefined}>
              {fellBack && found.items && found.items.length > 0 && (
                <Box sx={{ mb: 2 }}>
                  <Notice kind="info">{t('app.equipment.find.nothingFree')}</Notice>
                </Box>
              )}
              <FoundList
                data={data}
                items={found.items ?? []}
                organization={props.organization}
                bookable={bookable}
                filtered={Boolean(choice.name || choice.category || choice.site || choice.amount)}
                onClear={() => change({ name: '', category: '', site: '', amount: '' })}
                onBook={(found) =>
                  setBooking({
                    item: {
                      id: found.resource_id,
                      name: found.name,
                      category: found.category_id,
                      capacity: found.capacity,
                    },
                    look: { image: found.image ?? null, path: found.path },
                    left: found.left,
                  })
                }
              />
              <ShowMore more={found.more} loading={found.loading} onMore={found.showMore} />
              {!choice.all && !fellBack && (
                <Typography variant="body2" sx={{ mt: 3, color: 'text.secondary' }}>
                  {t('app.equipment.find.onlyFreeLine')}
                </Typography>
              )}
            </Loaded>
          )}
        </Box>
      )}
      {booking && opened && (
        <BookDialog
          data={data}
          item={booking.item}
          {...(booking.look ? { look: booking.look } : {})}
          start={opened.start}
          end={opened.end}
          amount={opened.amount}
          {...(booking.left === undefined ? {} : { left: booking.left })}
          {...(booking.described?.note ? { note: booking.described.note } : {})}
          {...(booking.described?.intro ? { intro: booking.described.intro } : {})}
          onBooked={(made, series) => {
            setDone({ booking: made, name: booking.item.name, series });
            setBooking(null);
            found.reload();
          }}
          onRefused={found.reload}
          onClose={() => setBooking(null)}
        />
      )}
    </>
  );
}

/** Why a described booking of `resource` isn't checked at all, as Find & book's own list would leave it out; or null. */
function whyNot(
  t: Translator['t'],
  tag: string,
  data: EquipmentData,
  resource: Schemas['ResourceOut'],
  start: string,
  end: string,
): string | null {
  if (!data.categories.some((one) => one.id === resource.resource_type_id)) return t('app.equipment.book.noCategory');
  // An item retired before the booking's last day isn't offered (§3.15).
  const lastDay = localOf(new Date(Date.parse(end) - 1).toISOString(), data.zone).day;
  const until = resource.active_until ?? null;
  if (until !== null && until < lastDay) {
    return t('app.equipment.item.retired', { date: formatDay(nextDay(until), tag) });
  }
  if (Date.parse(start) < Date.now()) return t('app.equipment.find.over');
  if (Date.parse(end) <= Date.parse(start)) return t('app.equipment.find.endBeforeStart');
  return null;
}

/**
 * "Describe it" (§10) and, under it, why a draft opened nothing. `write` puts a draft's time, the item's category and
 * how many into the page's address, merged with what it holds then; `onOpen` opens the dialog once its dry run allows.
 * Only the latest draft counts. An item the AI named that the person can't book (the plugin's `unknown_id`: it isn't
 * among theirs, for want of a qualification or as it isn't in the catalogue) is said in Equipment's words, not types.
 */
function Describe(props: {
  data: EquipmentData;
  workspace: string;
  write(next: Partial<Choice>): Choice;
  /** A draft came: the page's "Booked" line and any dialog go. */
  onStart(): void;
  onOpen(opening: Opening): void;
}) {
  const { t, tag, translator } = useI18n();
  const { library, products, ai } = useClients();
  const { data } = props;
  const aiStatus = useApi((signal) => unwrap(ai.GET('/v1/plugins/ai/status', { signal })), [ai]);
  // A refusal's lines are put into words as they're drawn: the plugins' texts can come after it.
  const [said, setSaid] = useState<(string | Problem)[]>([]);
  const asking = useRef(0);
  const latest = useRef(props);
  latest.current = props;

  const drafted = async ({ draft, labels }: AiProposeOut) => {
    if (!draft) return;
    asking.current += 1;
    const asked = asking.current;
    const stale = () => asked !== asking.current;
    setSaid([]);
    latest.current.onStart();
    const from = localOf(draft.start, data.zone);
    const to = localOf(draft.end, data.zone);
    const times = { startDay: from.day, startTime: from.time, endDay: to.day, endTime: to.time };
    // What of the description is left out: the dates after a repeat's first, the items after the first.
    const notes = draft.rule ? [t('app.equipment.find.describeFirstDates')] : [];
    const named = [...new Set(draft.resources.map((one) => one.resource_id))];
    const first = named[0];
    if (first === undefined) {
      latest.current.write(times);
      setSaid([...notes, t('app.equipment.find.describeNoItem')]);
      return;
    }
    const refused = (name: string, reason: string | Problem) =>
      setSaid([...notes, t('app.equipment.find.describeRefused', { name }), reason]);
    let resource: Schemas['ResourceOut'];
    try {
      resource = await unwrap(library.GET('/v1/resources/{resource_id}', { params: { path: { resource_id: first } } }));
    } catch (error) {
      if (stale()) return;
      latest.current.write(times);
      const found = problemOf(error);
      // The draft's own name for it, else "This item": never a sentence without its subject.
      const label = labels?.resources[first] || t('app.equipment.find.describeThisItem');
      if (!found.handled) refused(label, found.problem);
      return;
    }
    if (stale()) return;
    const { name } = resource;
    const capacity = Number(resource.capacity);
    const category = data.categories.find((one) => one.id === resource.resource_type_id);
    const wanted = draft.resources.find((one) => one.resource_id === first)?.amount;
    // How many is the description's, else none: an earlier search's number and name don't carry over to it.
    const written = latest.current.write({
      ...times,
      ...(category ? { category: category.id } : {}),
      amount: capacity > 1 && wanted ? String(Math.max(1, Math.round(wanted))) : '',
      name: '',
    });
    if (named.length > 1) notes.unshift(t('app.equipment.find.describeFirstItem', { name }));
    const start = instantOf(times.startDay, times.startTime, data.zone);
    const end = instantOf(times.endDay, times.endTime, data.zone);
    const reason = whyNot(t, tag, data, resource, start, end);
    if (reason !== null || !category) {
      refused(name, reason ?? t('app.equipment.book.noCategory'));
      return;
    }
    const activeUntil = resource.active_until ?? null;
    const item: BookItem = { id: resource.id, name, category: category.id, capacity, activeUntil };
    // How many the description says (now the address's too), else one.
    const amount = written.amount ? Number(written.amount) : 1;
    const note = draft.description ?? '';
    let problem: Problem | null;
    try {
      problem = await checkFirst({ library, products }, data, category, { item, start, end, amount, note });
    } catch (error) {
      if (stale()) return;
      const found = problemOf(error);
      if (!found.handled) refused(name, found.problem);
      return;
    }
    if (stale()) return;
    if (problem) {
      refused(name, problem);
      return;
    }
    latest.current.onOpen({
      item,
      described: { start, end, amount, ...(note ? { note } : {}), ...(notes.length ? { intro: notes.join(' ') } : {}) },
    });
  };

  if (aiStatus.data?.booking !== true) return null;
  const lines = said.flatMap((one) => (typeof one === 'string' ? [one] : translator.formatProblem(one).split('\n')));
  return (
    <Box sx={{ mb: 2 }}>
      <BookIt
        workspace={props.workspace}
        label={t('app.equipment.find.describeLabel')}
        placeholder={t('app.equipment.find.describePlaceholder')}
        unclear={(reason) => (reason === 'unknown_id' ? t('app.equipment.find.describeUnknown') : undefined)}
        onDraft={(answer) => void drafted(answer)}
      />
      {/* There from the start: a live region that comes with its text isn't always read out. */}
      <div role="status">
        {lines.map((line, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the lines are said anew as a whole; two may be alike.
          <Typography key={index} sx={{ mb: 0.5 }}>
            {line}
          </Typography>
        ))}
      </div>
    </Box>
  );
}

/**
 * Find & book (M10 spec §6.3), Equipment's home: a time, a category, a site and how many; the items by category with
 * what is free of each then, or the sentences a booking of it would be refused or warned with; and "Book".
 *
 * - The time is picked in Equipment's zone. It starts at the next full step from now (the category's `minuteStep`;
 *   without a category, the coarsest), for an hour; a link's `?date=` of another day starts at 09:00 that day. The
 *   opening hours aren't read for it: at a closed time the list says so, item by item.
 * - A time that is over, or an end not after the start, is said beside the field and asks nothing; so is a start the
 *   server says is over (its clock ahead of the browser's). While the page stays open, a start that passes is said
 *   over then; one still the default (nobody picked another) moves to the next step instead.
 * - Every choice is kept in the address (`date`, `from`, `until`, `to`, `category`, `site`, `amount`, `all`), so a
 *   reload or a shared link shows the same list.
 * - "Only what is free" is on at first; when nothing is free then, the list shows everything with its reasons.
 * - Desk staff keep "Book" on an item refused to them only for their own missing qualification: they book it for
 *   someone who has it (`BookDialog` then requires "For"). The server's "only what is free" leaves such items out, so
 *   for desk staff the page asks for everything and keeps what they may book itself.
 */
import type { Booking, Problem, Translator } from '@open-scheduler/core';
import { useEffect, useId, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { unwrap } from '../../api/problems';
import type { components } from '../../api/products-schema';
import { useImages } from '../../api/use-images';
import { usePaged } from '../../api/use-paged';
import { useI18n } from '../../i18n/provider';
import { MAX_PAGES } from '../../reads/pages';
import { useClients } from '../../session/session';
import { Loaded, ShowMore } from '../../ui/loaded';
import { Page } from '../../ui/page';
import type { BuiltinPageProps } from '../builtin';
import { instantOf, localOf } from '../times';
import { BookDialog, InEquipmentZone } from './book';
import { type EquipmentData, linkedDay, useEquipment } from './data';

type FoundItem = components['schemas']['FoundItem'];
type FoundPage = components['schemas']['FoundPage'];

const PAGE = 20;
const HOUR_MS = 3_600_000;
const DAY_MINUTES = 1440;
/** Where a link to another day starts. */
const LINKED_START = '09:00';
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const REFUSED = 'booking.refused';

interface Choice {
  startDay: string;
  startTime: string;
  endDay: string;
  endTime: string;
  /** A category's id, or '' for all. */
  category: string;
  /** A site's id, or '' for all. */
  site: string;
  /** How many, or '' for a booking's usual amount. */
  amount: string;
  /** Whether everything shows, not only what is free. */
  all: boolean;
}

const pad = (value: number) => String(value).padStart(2, '0');
const clock = (minutes: number) => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;

function nextDay(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

/** The start and end a page opens with, for steps of `step` minutes; `linked`: a day a link names. */
export function openingTimes(zone: string, step: number, linked: string | null, now: number) {
  const today = localOf(new Date(now).toISOString(), zone);
  let start: string;
  if (linked && linked !== today.day) {
    start = instantOf(linked, LINKED_START, zone);
  } else {
    const [hours = 0, minutes = 0] = today.time.split(':').map(Number);
    const next = (Math.floor((hours * 60 + minutes) / step) + 1) * step;
    start =
      next >= DAY_MINUTES
        ? instantOf(nextDay(today.day), clock(next - DAY_MINUTES), zone)
        : instantOf(today.day, clock(next), zone);
  }
  const from = localOf(start, zone);
  const to = localOf(new Date(Date.parse(start) + HOUR_MS).toISOString(), zone);
  return { startDay: from.day, startTime: from.time, endDay: to.day, endTime: to.time };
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

/** The coarsest step of the categories, in minutes. */
const coarsest = (data: EquipmentData) => Math.max(1, ...data.categories.map((item) => item.minuteStep));

export function FindPage(props: BuiltinPageProps) {
  const equipment = useEquipment(props.workspace);
  return (
    <Page title={props.title}>
      <Loaded loading={equipment.loading && !equipment.data} problem={equipment.problem} reload={equipment.reload}>
        {equipment.data && (
          <InEquipmentZone zone={equipment.data.zone}>
            <Finder data={equipment.data} organization={props.organization} />
          </InEquipmentZone>
        )}
      </Loaded>
    </Page>
  );
}

function Finder(props: { data: EquipmentData; organization: string }) {
  const { t } = useI18n();
  const { products } = useClients();
  const { data } = props;
  const [search, setSearch] = useSearchParams();
  const [linked] = useState(() => linkedDay(`?${search.toString()}`));
  const [defaults, setDefaults] = useState(() => {
    const category = data.categories.find((item) => item.id === search.get('category'));
    const step = category?.minuteStep ?? coarsest(data);
    return openingTimes(data.zone, step, linked, Date.now());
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
    const next = openingTimes(data.zone, step, linked, Date.now());
    setDefaults(next);
    if (TIME_KEYS.some(([name]) => search.has(name))) {
      const moved = new URLSearchParams(search);
      for (const [name, key] of TIME_KEYS) moved.set(name, next[key]);
      setSearch(moved, { replace: true });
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
          all: choice.all,
        }
      : null;
  const asked = query === null ? null : JSON.stringify(query);

  const change = (next: Partial<Choice>) => {
    const merged = { ...choice, ...next };
    // The end follows the start, keeping the length.
    if ((next.startDay !== undefined || next.startTime !== undefined) && start !== null && end !== null) {
      const moved = instantOrNull(merged.startDay, merged.startTime, data.zone);
      if (moved !== null && Date.parse(end) > Date.parse(start)) {
        const to = localOf(new Date(Date.parse(moved) + Date.parse(end) - Date.parse(start)).toISOString(), data.zone);
        merged.endDay = to.day;
        merged.endTime = to.time;
      }
    }
    setSearch(addressOf(merged), { replace: true });
  };

  const bookable = (item: FoundItem) =>
    item.issues.length === 0 ||
    (data.can.desk && item.qualification_required && item.issues.every((issue) => issue.code === REFUSED));

  const freeOnly = useRef(true); // what the pages after the first ask: the first may fall back to everything
  const [fellBack, setFellBack] = useState(false);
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
        if (!free || !data.can.desk) return ask(free, from);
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
      if (cursor !== null) return read(freeOnly.current, cursor);
      let free = !sent.all;
      let page = await read(free, null);
      if (free && page.items.length === 0 && page.next_cursor === null) {
        free = false;
        page = await ask(false, null);
      }
      if (!signal.aborted) {
        freeOnly.current = free;
        setFellBack(!sent.all && !free);
      }
      return page;
    },
    [products, asked],
  );

  // The server's clock says it is over though the browser's doesn't yet: said as the field's own sentence.
  const over = saysOver(found.problem);
  if (over && !errors.start) errors.start = t('app.equipment.find.over');

  const [booking, setBooking] = useState<FoundItem | null>(null);
  const [done, setDone] = useState<Booking | null>(null);
  const [doneName, setDoneName] = useState('');
  const status = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (done) status.current?.focus();
  }, [done]);

  return (
    <>
      <FindForm data={data} choice={choice} step={step} errors={errors} onChange={change} />
      {done && (
        <p className="list-note equipment-done" role="status" tabIndex={-1} ref={status}>
          {t(done.status === 'requested' ? 'app.equipment.find.requested' : 'app.equipment.find.booked', {
            name: doneName,
          })}{' '}
          <Link to={`/o/${encodeURIComponent(props.organization)}/bookings/${encodeURIComponent(done.id)}`}>
            {t('app.equipment.find.open')}
          </Link>
        </p>
      )}
      {query !== null && !over && (
        <Loaded loading={found.loading && !found.items} problem={found.problem} reload={found.reload}>
          {!choice.all && !fellBack && <p className="field-hint">{t('app.equipment.find.onlyFreeLine')}</p>}
          {fellBack && <p className="field-hint">{t('app.equipment.find.nothingFree')}</p>}
          <FoundList
            data={data}
            items={found.items ?? []}
            organization={props.organization}
            bookable={bookable}
            onBook={setBooking}
          />
          <ShowMore more={found.more} loading={found.loading} onMore={found.showMore} />
        </Loaded>
      )}
      {booking && query && (
        <BookDialog
          data={data}
          item={{
            id: booking.resource_id,
            name: booking.name,
            category: booking.category_id,
            capacity: booking.capacity,
          }}
          start={query.start}
          end={query.end}
          amount={query.amount ?? 1}
          left={booking.left}
          onBooked={(made) => {
            setDoneName(booking.name);
            setDone(made);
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

function FindForm(props: {
  data: EquipmentData;
  choice: Choice;
  step: number;
  errors: { start?: string; end?: string };
  onChange(next: Partial<Choice>): void;
}) {
  const { t } = useI18n();
  const { choice, errors, onChange } = props;
  const id = useId();
  const seconds = props.step * 60;
  return (
    <search className="equipment-find" aria-label={t('app.equipment.find.search')}>
      <div className="equipment-find-times">
        <TimeInput
          label={t('app.equipment.find.startDay')}
          type="date"
          value={choice.startDay}
          error={errors.start}
          errorId={`${id}-start`}
          onChange={(value) => onChange({ startDay: value })}
        />
        <TimeInput
          label={t('app.equipment.find.startTime')}
          type="time"
          step={seconds}
          value={choice.startTime}
          error={errors.start}
          errorId={`${id}-start`}
          showError
          onChange={(value) => onChange({ startTime: value })}
        />
        <TimeInput
          label={t('app.equipment.find.endDay')}
          type="date"
          value={choice.endDay}
          error={errors.end}
          errorId={`${id}-end`}
          onChange={(value) => onChange({ endDay: value })}
        />
        <TimeInput
          label={t('app.equipment.find.endTime')}
          type="time"
          step={seconds}
          value={choice.endTime}
          error={errors.end}
          errorId={`${id}-end`}
          showError
          onChange={(value) => onChange({ endTime: value })}
        />
      </div>
      <div className="equipment-find-filters">
        <div className="field">
          <label htmlFor={`${id}-category`}>{t('app.equipment.find.category')}</label>
          <select
            id={`${id}-category`}
            value={choice.category}
            onChange={(event) => onChange({ category: event.target.value })}
          >
            <option value="">{t('app.equipment.find.allCategories')}</option>
            {props.data.categories.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </div>
        {props.data.sites.length > 0 && (
          <div className="field">
            <label htmlFor={`${id}-site`}>{t('app.equipment.find.site')}</label>
            <select id={`${id}-site`} value={choice.site} onChange={(event) => onChange({ site: event.target.value })}>
              <option value="">{t('app.equipment.find.allSites')}</option>
              {props.data.sites.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="field">
          <label htmlFor={`${id}-amount`}>{t('app.equipment.find.amount')}</label>
          <p id={`${id}-amount-hint`} className="field-hint">
            {t('app.equipment.find.amountHint')}
          </p>
          <input
            id={`${id}-amount`}
            type="number"
            inputMode="numeric"
            min={1}
            step={1}
            value={choice.amount}
            aria-describedby={`${id}-amount-hint`}
            onChange={(event) => onChange({ amount: event.target.value })}
          />
        </div>
      </div>
      <label className="equipment-find-switch">
        <input
          type="checkbox"
          role="switch"
          aria-checked={!choice.all}
          checked={!choice.all}
          onChange={(event) => onChange({ all: !event.currentTarget.checked })}
        />{' '}
        {t('app.equipment.find.onlyFree')}
      </label>
    </search>
  );
}

/** A day or a time of the search, with what is wrong with it beside it (`showError`: this one says it). */
function TimeInput(props: {
  label: string;
  type: 'date' | 'time';
  value: string;
  step?: number;
  error: string | undefined;
  errorId: string;
  showError?: boolean;
  onChange(value: string): void;
}) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{props.label}</label>
      <input
        id={id}
        type={props.type}
        value={props.value}
        step={props.step}
        aria-invalid={props.error ? true : undefined}
        aria-describedby={props.error ? props.errorId : undefined}
        onChange={(event) => props.onChange(event.target.value)}
      />
      {props.error && props.showError && (
        <p id={props.errorId} className="field-error">
          {props.error}
        </p>
      )}
    </div>
  );
}

function FoundList(props: {
  data: EquipmentData;
  items: FoundItem[];
  organization: string;
  bookable(item: FoundItem): boolean;
  onBook(item: FoundItem): void;
}) {
  const { t } = useI18n();
  const groups: { category: string; items: FoundItem[] }[] = [];
  for (const item of props.items) {
    const last = groups.at(-1);
    if (last && last.category === item.category_id) last.items.push(item);
    else groups.push({ category: item.category_id, items: [item] });
  }
  return (
    <section className="equipment-found" aria-label={t('app.equipment.find.items')}>
      {props.items.length === 0 && <p>{t('app.equipment.find.none')}</p>}
      {groups.map((group) => (
        <CategoryGroup
          // A category can come twice when a page ends in it: a run is known by its first item.
          key={group.items[0]?.resource_id}
          name={props.data.categories.find((item) => item.id === group.category)?.name ?? ''}
          items={group.items}
          organization={props.organization}
          desk={props.data.can.desk}
          bookable={props.bookable}
          onBook={props.onBook}
        />
      ))}
    </section>
  );
}

function CategoryGroup(props: {
  name: string;
  items: FoundItem[];
  organization: string;
  desk: boolean;
  bookable(item: FoundItem): boolean;
  onBook(item: FoundItem): void;
}) {
  const { t } = useI18n();
  const id = useId();
  return (
    <div className="equipment-found-group">
      <h2 id={id}>{props.name}</h2>
      <ul aria-labelledby={id} className="equipment-found-items">
        {props.items.map((item) => (
          <li key={item.resource_id} className="equipment-item">
            {item.image && <Picture file={item.image} />}
            <div className="equipment-item-text">
              <Link
                className="equipment-item-name"
                to={`/o/${encodeURIComponent(props.organization)}/r/${encodeURIComponent(item.resource_id)}`}
              >
                {item.name}
              </Link>
              {item.path.length > 0 && <span className="equipment-item-place">{item.path.join(' › ')}</span>}
              <Availability item={item} desk={props.desk} t={t} />
            </div>
            {props.bookable(item) && (
              <button type="button" className="button" onClick={() => props.onBook(item)}>
                {t('app.equipment.find.book')}
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * "Free", "2 of 5 free", or the sentences a booking of it then would draw. A rule's refusal (`booking.refused`) of an
 * item that needs a qualification is the qualification's (§6.2), as `bookable` reads it too: it says what is needed,
 * to desk staff that they book it for someone who has it.
 */
function Availability(props: { item: FoundItem; desk: boolean; t: Translator['t'] }) {
  const { item, t } = props;
  const text = (issue: FoundItem['issues'][number]) =>
    item.qualification_required && issue.code === REFUSED
      ? t(props.desk ? 'app.equipment.book.forNeeded' : 'app.equipment.item.needsQualification')
      : t(issue.code, issue.params);
  if (item.issues.length === 0) {
    return (
      <span className="equipment-item-free">
        {item.capacity > 1
          ? t('app.equipment.find.someFree', { left: item.left, capacity: item.capacity })
          : t('app.equipment.find.free')}
      </span>
    );
  }
  return (
    <span className="equipment-item-issues">
      {item.issues.map((issue, index) => (
        // Two issues can share a code (two bookings in the way).
        // biome-ignore lint/suspicious/noArrayIndexKey: the list is the server's, read anew as a whole.
        <span key={`${index}-${issue.code}`} className="equipment-item-issue">
          {text(issue)}
        </span>
      ))}
    </span>
  );
}

/** An item's picture, decorative beside its name. */
function Picture(props: { file: string }) {
  const { library } = useClients();
  const picture = useImages(library);
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void picture(props.file).then((found) => {
      if (live) setUrl(found);
    });
    return () => {
      live = false;
    };
  }, [picture, props.file]);
  if (!url) return <span className="equipment-item-picture" aria-hidden="true" />;
  return <img className="equipment-item-picture" src={url} alt="" />;
}

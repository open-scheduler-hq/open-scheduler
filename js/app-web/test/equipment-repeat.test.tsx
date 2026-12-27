/**
 * Booking an item again and again (M10 spec §6.3): "Repeat" and "Until" in Equipment's own form for a time within one
 * day; how many times that is and which of them aren't possible, as the server's dry run says; booking the others; and
 * what the page says afterwards.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePlugins } from '../src/plugins/load';
import { BookDialog, type SeriesMade } from '../src/products/equipment/book';
import { Booked } from '../src/products/equipment/booked';
import { useEquipment } from '../src/products/equipment/data';
import { daysText } from '../src/products/equipment/repeat';
import { EquipmentWords } from '../src/products/equipment/words';
import { page as onePage } from './admin';
import { choose, chosen, dayOf, mouse, setDay, setTime } from './controls';
import {
  BOOKING_TYPES,
  BORROWER,
  DESK,
  ENGINE_WORDS,
  EQUIPMENT_WORKSPACE,
  EQUIPMENT_ZONE,
  equipmentBooking,
  equipmentWorld,
  isDryRun,
  PEOPLE_FOUND,
  rejected,
  seriesWrite,
} from './equipment';
import { type FakeRequest, type Handler, json, refused } from './fake-api';
import { renderTree } from './render';
import { expectAsks } from './ways-out';

const ZONE = process.env.TZ;
/** A Monday, 10:07 in Berlin. */
const NOW = new Date('2027-03-15T09:07:00Z');
/** The Monday after, 10:00 to 11:00 in Berlin. */
const START = '2027-03-22T09:00:00.000Z';
const END = '2027-03-22T10:00:00.000Z';

const MICROSCOPE = { id: 'r-microscope', name: 'Microscope', category: 'rt-instrument', capacity: 1 };

const booked = vi.fn();
const refusedNow = vi.fn();

interface Asked {
  start?: string;
  end?: string;
  editTimes?: boolean;
}

function Harness(props: Asked) {
  const state = useEquipment(EQUIPMENT_WORKSPACE);
  const plugins = usePlugins('a');
  const [open, setOpen] = useState(true);
  if (!state.data || !plugins.ready || !open) return null;
  return (
    <EquipmentWords>
      <BookDialog
        data={state.data}
        item={MICROSCOPE}
        start={props.start ?? START}
        end={props.end ?? END}
        amount={1}
        {...(props.editTimes ? { editTimes: true } : {})}
        onBooked={(booking, series) => {
          booked(booking.id, series);
          setOpen(false);
        }}
        onRefused={refusedNow}
        onClose={() => setOpen(false)}
      />
    </EquipmentWords>
  );
}

/** The microscope's Mondays at 10:00 in Berlin from March 22 on (the clocks change on March 28). */
const MONDAYS = [
  '2027-03-22T09:00:00Z',
  ...['03-29', '04-05', '04-12', '04-19', '04-26', '05-03', '05-10', '05-17'].map((day) => `2027-${day}T08:00:00Z`),
];
const TAKEN = { resource_name: 'Microscope', start: START, end: END };
const taken = (start: string | undefined) => rejected(start ?? '', 'booking.conflict', TAKEN, 409);

async function open(
  options: Asked & {
    held?: string[];
    language?: 'en' | 'de';
    answer?: Handler;
    /** The instruments' rules. */
    rules?: unknown[];
    more?: Record<string, Handler>;
  } = {},
) {
  const api = equipmentWorld({
    held: options.held ?? BORROWER,
    ...(options.language ? { language: options.language } : {}),
    more: {
      'POST /api/v1/bookings': () => json(equipmentBooking(), 201),
      'POST /api/v1/series': options.answer ?? (() => json(seriesWrite(MONDAYS), 201)),
      'GET /api/app/v1/organization/people': () => json({ items: PEOPLE_FOUND, next_cursor: null }),
      ...(options.rules
        ? {
            'GET /api/v1/booking-types': () =>
              onePage(
                BOOKING_TYPES.map((type) => (type.id === 'bt-instrument' ? { ...type, rules: options.rules } : type)),
              ),
          }
        : {}),
      ...options.more,
    } as Record<string, Handler>,
  });
  const { start, end, editTimes } = options;
  const view = renderTree(
    '/o/a/equipment',
    api,
    <Harness {...(start ? { start } : {})} {...(end ? { end } : {})} {...(editTimes ? { editTimes } : {})} />,
  );
  const dialog = await screen.findByRole('dialog');
  const posts = (path: string) =>
    api.requests.filter((request) => request.method === 'POST' && request.path === `/api/v1/${path}`);
  const asked = () => posts('series').filter(isDryRun);
  const sent = () => posts('series').filter((request) => !isDryRun(request));
  return { ...view, api, dialog, form: within(dialog), posts, asked, sent };
}

const field = (name: string) => screen.getByLabelText(name) as HTMLElement;
const repeat = () => screen.queryByLabelText('Repeat');
const rule = (request: FakeRequest | undefined) => (request?.body as { rule?: string } | undefined)?.rule;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  booked.mockClear();
  refusedNow.mockClear();
});
afterEach(() => {
  process.env.TZ = ZONE;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('“Repeat” in the booking dialog', () => {
  it('doesn’t repeat until one says so, and then asks until when, from eight weeks on', async () => {
    process.env.TZ = 'America/Los_Angeles';
    const { posts, asked, dialog } = await open();
    expect(chosen(field('Repeat'))).toBe('Doesn’t repeat');
    expect(screen.queryByLabelText('Until')).toBeNull();
    await waitFor(() => expect(posts('bookings')).toHaveLength(1));
    expect(asked()).toHaveLength(0);
    await choose(field('Repeat'), 'Every week');
    expect(dayOf(field('Until'))).toBe('2027-05-17');
    await waitFor(() => expect(asked()).toHaveLength(1));
    expect(asked()[0]?.body).toEqual({
      booking_type_id: 'bt-instrument',
      start: START,
      end: END,
      resources: [{ resource_id: 'r-microscope' }],
      rule: 'FREQ=WEEKLY;UNTIL=20270517;BYDAY=MO',
      on_conflict: 'skip',
    });
    expect(posts('bookings')).toHaveLength(1);
    expect(dialog.textContent).not.toMatch(ENGINE_WORDS);
    await choose(field('Repeat'), 'Doesn’t repeat');
    expect(screen.queryByLabelText('Until')).toBeNull();
  });

  it('is chosen and typed with a mouse too', async () => {
    mouse();
    const { asked } = await open();
    await choose(field('Repeat'), 'Every two weeks');
    await setDay(screen.getByRole('group', { name: /^Until/ }), '2027-04-30');
    await waitFor(() => expect(rule(asked().at(-1))).toBe('FREQ=WEEKLY;UNTIL=20270430;INTERVAL=2;BYDAY=MO'));
  });

  it.each([
    ['Every day', 'FREQ=DAILY;UNTIL=20270517'],
    ['Every weekday', 'FREQ=WEEKLY;UNTIL=20270517;BYDAY=MO,TU,WE,TH,FR'],
    ['Every two weeks', 'FREQ=WEEKLY;UNTIL=20270517;INTERVAL=2;BYDAY=MO'],
    ['Every month', 'FREQ=MONTHLY;UNTIL=20270517;BYMONTHDAY=22'],
  ])('“%s” is the rule %s', async (choice, text) => {
    const { asked } = await open();
    await choose(field('Repeat'), choice);
    await waitFor(() => expect(rule(asked().at(-1))).toBe(text));
  });

  it('has the weekday of Equipment’s zone, not the browser’s', async () => {
    process.env.TZ = 'America/Los_Angeles';
    // Tuesday 00:30 in Berlin, still Monday in Los Angeles and in UTC.
    const { asked } = await open({ start: '2027-03-22T23:30:00Z', end: '2027-03-23T00:30:00Z' });
    await choose(field('Repeat'), 'Every week');
    await waitFor(() => expect(rule(asked()[0])).toBe('FREQ=WEEKLY;UNTIL=20270518;BYDAY=TU'));
  });

  it('is offered for a time that ends at midnight, and not for one over several days', async () => {
    const late = await open({ start: '2027-03-22T21:00:00Z', end: '2027-03-22T23:00:00Z' }); // 22:00 to 24:00
    expect(repeat()).toBeTruthy();
    late.unmount();
    await open({ start: START, end: '2027-03-23T10:00:00Z' });
    expect(repeat()).toBeNull();
  });

  it('proposes no day later than one may book ahead, and isn’t offered where that is the day itself', async () => {
    const ahead = (max: string, more: object = {}) => ({ kind: 'notice', min: null, max, ...more });
    const some = await open({ rules: [ahead('P40D')] });
    await choose(field('Repeat'), 'Every week');
    expect(dayOf(field('Until'))).toBe('2027-04-24'); // 40 days from March 15, 10:07: 10:00 still is
    some.unmount();
    // The item's own limit counts in place of its category's; another item's doesn't, nor does one that only warns.
    const own = await open({
      rules: [
        ahead('P7D'),
        ahead('P30D', { resource_ids: ['r-microscope'] }),
        ahead('P8D', { resource_ids: ['r-other'] }),
      ],
    });
    await choose(field('Repeat'), 'Every week');
    expect(dayOf(field('Until'))).toBe('2027-04-14');
    own.unmount();
    const warned = await open({ rules: [ahead('P8D', { on_violation: 'warn' })] });
    await choose(field('Repeat'), 'Every week');
    expect(dayOf(field('Until'))).toBe('2027-05-17');
    warned.unmount();
    await open({ rules: [ahead('P7D')] }); // March 22 is the last day
    expect(repeat()).toBeNull();
  });

  it('follows a day picked in the dialog, until one picks the last day oneself', async () => {
    const { asked } = await open({ editTimes: true });
    await choose(field('Repeat'), 'Every week');
    await setDay(field('Day'), '2027-03-24');
    expect(dayOf(field('Until'))).toBe('2027-05-19');
    await waitFor(() => expect(rule(asked().at(-1))).toBe('FREQ=WEEKLY;UNTIL=20270519;BYDAY=WE'));
    await setDay(field('Until'), '2027-04-30');
    await setDay(field('Day'), '2027-03-25');
    expect(dayOf(field('Until'))).toBe('2027-04-30');
    await waitFor(() => expect(rule(asked().at(-1))).toBe('FREQ=WEEKLY;UNTIL=20270430;BYDAY=TH'));
    await setTime(field('From'), '14:00');
    await waitFor(() => expect(asked().at(-1)?.body).toMatchObject({ start: '2027-03-25T13:00:00.000Z' }));
  });

  it('says a last day before the first beside its field, and asks and sends nothing', async () => {
    const { form, asked, sent } = await open();
    await choose(field('Repeat'), 'Every week');
    await waitFor(() => expect(asked()).toHaveLength(1));
    await setDay(field('Until'), '2027-03-19');
    expect(await form.findByText('The last date can’t be before the first.')).toBeTruthy();
    fireEvent.click(form.getByRole('button', { name: 'Book' }));
    expect(form.getAllByText('The last date can’t be before the first.')).toHaveLength(1);
    expect(asked()).toHaveLength(1);
    expect(sent()).toHaveLength(0);
  });
});

describe('an empty “Until”', () => {
  it.each([
    ['en', 'Repeat', 'Every week', 'Until', 'Book', 'Pick the last day.'],
    ['de', 'Wiederholen', 'Jede Woche', 'Wiederholen bis', 'Buchen', 'Wählen Sie den letzten Tag.'],
  ] as const)('is said beside it, and nothing is sent (%s)', async (language, list, choice, until, button, text) => {
    const { form, asked, sent } = await open({ language });
    await choose(field(list), choice);
    await waitFor(() => expect(asked()).toHaveLength(1));
    await setDay(field(until), '');
    fireEvent.click(form.getByRole('button', { name: button }));
    await waitFor(() => expect(field(until).closest('.field')?.textContent).toContain(text));
    expect(form.getAllByText(text)).toHaveLength(1);
    expect(sent()).toHaveLength(0);
    await setDay(field(until), '2027-04-30');
    fireEvent.click(form.getByRole('button', { name: button }));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(rule(sent()[0])).toContain('UNTIL=20270430');
  });
});

describe('a day the choice doesn’t have', () => {
  /** Saturday, March 20, 10:00 to 11:00 in Berlin; the clocks change on March 28. */
  const SATURDAY = { start: '2027-03-20T09:00:00.000Z', end: '2027-03-20T10:00:00.000Z' };
  const hint = () => document.getElementById(field('Repeat').getAttribute('aria-describedby') ?? '')?.textContent ?? '';
  const choices = () =>
    within(field('Repeat'))
      .getAllByRole('option')
      .map((option) => option.textContent);

  it('“Every weekday” from a Saturday begins on the Monday after, and says so', async () => {
    const { dialog, asked, sent, form } = await open(SATURDAY);
    expect(dialog.textContent).toContain('Mar 20, 2027');
    expect(hint()).toBe('');
    await choose(field('Repeat'), 'Every weekday');
    expect(hint()).toBe('Monday to Friday only. The first time is Monday, March 22.');
    expect(dialog.textContent).toContain('Mar 22, 2027, 10:00');
    expect(dialog.textContent).not.toContain('Mar 20, 2027');
    expect(dayOf(field('Until'))).toBe('2027-05-17');
    const body = { start: START, end: END, rule: 'FREQ=WEEKLY;UNTIL=20270517;BYDAY=MO,TU,WE,TH,FR' };
    await waitFor(() => expect(asked().at(-1)?.body).toMatchObject(body));
    await form.findByText(/^It’s free all/);
    fireEvent.click(form.getByRole('button', { name: 'Book' }));
    await waitFor(() => expect(sent()[0]?.body).toMatchObject(body));
  });

  it('goes back to the day picked with another choice, and says nothing of a day it has', async () => {
    const { dialog, asked } = await open({ ...SATURDAY, editTimes: true });
    await choose(field('Repeat'), 'Every weekday');
    expect(hint()).toMatch(/Monday, March 22/);
    expect(dayOf(field('Day'))).toBe('2027-03-20'); // the person's own choice stays
    await choose(field('Repeat'), 'Every week');
    expect(hint()).toBe('');
    await waitFor(() => expect(asked().at(-1)?.body).toMatchObject(SATURDAY));
    expect(rule(asked().at(-1))).toBe('FREQ=WEEKLY;UNTIL=20270515;BYDAY=SA');
    await choose(field('Repeat'), 'Every weekday');
    await setDay(field('Day'), '2027-03-21');
    expect(hint()).toMatch(/Monday, March 22/);
    await setDay(field('Day'), '2027-03-23');
    expect(hint()).toBe('');
    expect(dialog.textContent).not.toMatch(ENGINE_WORDS);
  });

  it('says a last day on that weekend at “Until”, and asks and sends nothing', async () => {
    const { form, asked, sent } = await open(SATURDAY);
    await choose(field('Repeat'), 'Every weekday');
    await waitFor(() => expect(asked()).toHaveLength(1));
    await setDay(field('Until'), '2027-03-21');
    expect(await form.findByText('The last date can’t be before the first.')).toBeTruthy();
    fireEvent.click(form.getByRole('button', { name: 'Book' }));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 500)));
    expect(asked()).toHaveLength(1);
    expect(sent()).toHaveLength(0);
  });

  it('isn’t offered where that Monday is too far ahead', async () => {
    const some = await open({ ...SATURDAY, rules: [{ kind: 'notice', min: null, max: 'P6D' }] }); // up to Sunday
    expect(choices()).toEqual(['Doesn’t repeat', 'Every day', 'Every week', 'Every two weeks', 'Every month']);
    some.unmount();
    // Chosen before the day moved to where it isn't offered: it doesn't repeat then.
    const { form } = await open({ editTimes: true, rules: [{ kind: 'notice', min: null, max: 'P12D' }] }); // Mar 27
    await choose(field('Repeat'), 'Every weekday');
    expect(screen.getByLabelText('Until')).toBeTruthy();
    await setDay(field('Day'), '2027-03-20');
    expect(chosen(field('Repeat'))).toBe('Every weekday');
    await setDay(field('Day'), '2027-03-26');
    expect(chosen(field('Repeat'))).toBe('Every weekday');
    await setDay(field('Day'), '2027-03-27');
    expect(repeat()).toBeNull();
    expect(form.queryByLabelText('Until')).toBeNull();
  });

  it('“Every month” on a day some months haven’t says that they are left out', async () => {
    const at = (day: string) => ({ start: `2027-${day}T08:00:00.000Z`, end: `2027-${day}T09:00:00.000Z` });
    const last = await open(at('03-31'));
    await choose(field('Repeat'), 'Every month');
    expect(hint()).toBe('Months without a 31st are left out.'); // April, before May 26
    await setDay(field('Until'), '2027-04-29');
    expect(hint()).toBe('');
    await choose(field('Repeat'), 'Every week');
    expect(hint()).toBe('');
    last.unmount();
    await open(at('03-30'));
    await choose(field('Repeat'), 'Every month');
    expect(hint()).toBe(''); // April and May have a 30th
    await setDay(field('Until'), '2028-03-30');
    expect(hint()).toBe('Months without a 30th are left out.');
    await setDay(field('Until'), '');
    expect(hint()).toBe('');
  });

  it('says both in German', async () => {
    const weekend = await open({ ...SATURDAY, language: 'de' });
    const said = () =>
      document.getElementById(field('Wiederholen').getAttribute('aria-describedby') ?? '')?.textContent;
    await choose(field('Wiederholen'), 'Montag bis Freitag');
    expect(said()).toBe('Nur Montag bis Freitag. Erster Termin: Montag, 22. März.');
    weekend.unmount();
    await open({ start: '2027-03-31T08:00:00Z', end: '2027-03-31T09:00:00Z', language: 'de' });
    await choose(field('Wiederholen'), 'Jeden Monat');
    expect(said()).toBe('Monate ohne einen 31. werden ausgelassen.');
  });
});

describe('what the dialog says of the times', () => {
  const answers = (starts: string[], skipped: ReturnType<typeof rejected>[], status?: 'requested') => () =>
    json(seriesWrite(starts, { skipped, ...(status ? { status } : {}) }), 201);
  const said = async (dialog: HTMLElement) => {
    const status = within(dialog).getByRole('status');
    await waitFor(() => expect(status.getAttribute('aria-busy')).toBeNull());
    await waitFor(() => expect(status.textContent).not.toMatch(/Checking|geprüft/));
    return [...status.querySelectorAll('.MuiAlert-message > div, .MuiAlert-message')].at(0)?.textContent ?? '';
  };

  it('says how many times it is and that all are free, and books them', async () => {
    const { form, dialog, sent, posts } = await open();
    await choose(field('Repeat'), 'Every week');
    expect(await form.findByText('It’s free all 9 times, the last on May 17, 2027.')).toBeTruthy();
    expect(await said(dialog)).toContain('all 9 times');
    fireEvent.click(form.getByRole('button', { name: 'Book' }));
    await waitFor(() => expect(booked).toHaveBeenCalledTimes(1));
    expect(booked).toHaveBeenCalledWith('b-1', { id: 's-1', times: 9 });
    expect(sent()[0]?.body).toMatchObject({ rule: 'FREQ=WEEKLY;UNTIL=20270517;BYDAY=MO', on_conflict: 'fail' });
    expect(posts('bookings').every(isDryRun)).toBe(true);
  });

  it('says which aren’t free, a month once, and books the others', async () => {
    const free = MONDAYS.filter((_, index) => ![1, 2, 3].includes(index));
    const { form, sent } = await open({
      answer: answers(free, [taken(MONDAYS[1]), taken(MONDAYS[2]), taken(MONDAYS[3])]),
    });
    await choose(field('Repeat'), 'Every week');
    expect(await form.findByText('3 of 9 aren’t free: Mar 29, Apr 5, 12')).toBeTruthy();
    fireEvent.click(await form.findByRole('button', { name: 'Book the other 6' }));
    await waitFor(() => expect(booked).toHaveBeenCalledWith('b-1', { id: 's-1', times: 6, left: 'Mar 29, Apr 5, 12' }));
    expect(sent()[0]?.body).toMatchObject({ on_conflict: 'skip' });
  });

  it('says which were left out as it was booked, also one that somebody took meanwhile', async () => {
    const { form } = await open({
      answer: (request) => {
        const left = isDryRun(request) ? [1, 2, 3] : [1, 2, 3, 6];
        const free = MONDAYS.filter((_, index) => !left.includes(index));
        return json(seriesWrite(free, { skipped: left.map((index) => taken(MONDAYS[index])) }), 201);
      },
    });
    await choose(field('Repeat'), 'Every week');
    fireEvent.click(await form.findByRole('button', { name: 'Book the other 6' }));
    const series = { id: 's-1', times: 5, left: 'Mar 29, Apr 5, 12, May 3' };
    await waitFor(() => expect(booked).toHaveBeenCalledWith('b-1', series));
  });

  it('keeps the offer and its lines while a note is typed, and sends the note with it', async () => {
    const free = MONDAYS.filter((_, index) => ![1, 2, 3].includes(index));
    const { form, dialog, asked, sent } = await open({
      held: DESK,
      answer: answers(free, [taken(MONDAYS[1]), taken(MONDAYS[2]), taken(MONDAYS[3])]),
    });
    await choose(field('Repeat'), 'Every week');
    await form.findByRole('button', { name: 'Book the other 6' });
    fireEvent.change(form.getByLabelText('Note'), { target: { value: 'W' } });
    const status = within(dialog)
      .getByText(/aren’t free/)
      .closest('[role="status"]') as HTMLElement;
    expect(status.textContent).toBe('3 of 9 aren’t free: Mar 29, Apr 5, 12');
    expect(status.getAttribute('aria-busy')).toBeNull();
    await act(async () => new Promise((resolve) => setTimeout(resolve, 500)));
    expect(asked()).toHaveLength(1);
    fireEvent.change(form.getByLabelText('Note'), { target: { value: 'Weekly' } });
    fireEvent.click(form.getByRole('button', { name: 'Book the other 6' }));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]?.body).toMatchObject({ on_conflict: 'skip', description: 'Weekly' });
  });

  it('says closed days, and any other reason, apart', async () => {
    const closed = (start: string | undefined) =>
      rejected(start ?? '', 'booking.outside_working_time', { ...TAKEN, scope: 'entire' });
    const far = (start: string | undefined) => rejected(start ?? '', 'booking.too_far_ahead', { max: 'P40D' });
    const { form } = await open({
      answer: answers(MONDAYS.slice(3, 7), [
        taken(MONDAYS[0]),
        closed(MONDAYS[1]),
        closed(MONDAYS[2]),
        far(MONDAYS[7]),
        far(MONDAYS[8]),
      ]),
    });
    await choose(field('Repeat'), 'Every week');
    expect(await form.findByText('1 of 9 isn’t free: Mar 22')).toBeTruthy();
    expect(form.getByText('2 of 9 aren’t within the opening hours: Mar 29, Apr 5')).toBeTruthy();
    expect(
      form.getByText(
        'This booking starts too far ahead: book at most 40 days ahead. This applies to 2 of 9 times: May 10, 17',
      ),
    ).toBeTruthy();
    expect(form.getByRole('button', { name: 'Book the other 4' })).toBeTruthy();
  });

  it('names eight days at most, and how many more there are', async () => {
    const days = Array.from({ length: 11 }, (_, index) => `2027-04-${String(index + 10)}T08:00:00Z`);
    const { form } = await open({ answer: answers([MONDAYS[0] ?? ''], days.map(taken)) });
    await choose(field('Repeat'), 'Every day');
    expect(await form.findByText('11 of 12 aren’t free: Apr 10, 11, 12, 13, 14, 15, 16, 17 and 3 more')).toBeTruthy();
    expect(form.getByRole('button', { name: 'Book the other one' })).toBeTruthy();
  });

  it('says that none is free, and lets the server say so again', async () => {
    const none = () => refused(409, 'series.rejected', { params: { count: 9 }, occurrences: MONDAYS.map(taken) });
    const { form } = await open({ answer: none });
    await choose(field('Repeat'), 'Every week');
    expect(await form.findByText('None of the 9 times is free.')).toBeTruthy();
    fireEvent.click(form.getByRole('button', { name: 'Book' }));
    expect(await form.findByText('9 of the times aren’t possible, so nothing was booked.')).toBeTruthy();
    expect(booked).not.toHaveBeenCalled();
  });

  it('says that it needs approval, with how many times, and asks for the others', async () => {
    const all = await open({ answer: answers(MONDAYS, [], 'requested') });
    await choose(field('Repeat'), 'Every week');
    expect(await all.form.findByText('That’s 9 times, the last on May 17, 2027.')).toBeTruthy();
    expect(all.form.getByText('This needs approval: you’ll hear when it’s decided.')).toBeTruthy();
    expect(all.form.getByRole('button', { name: 'Request' })).toBeTruthy();
    all.unmount();
    const some = await open({ answer: answers(MONDAYS.slice(1), [taken(MONDAYS[0])], 'requested') });
    await choose(field('Repeat'), 'Every week');
    expect(await some.form.findByRole('button', { name: 'Request the other 8' })).toBeTruthy();
  });

  it('says a warning of the times once', async () => {
    const write = seriesWrite(MONDAYS);
    for (const each of write.bookings)
      each.warnings = [{ code: 'booking.too_soon', params: { min: 'P1D' }, overridden: false }];
    const { form } = await open({ answer: () => json(write, 201) });
    await choose(field('Repeat'), 'Every week');
    expect(await form.findAllByText('This booking starts too soon: book at least 1 day ahead.')).toHaveLength(1);
  });

  it('says it when somebody was quicker, checks again, and offers the others: all that was entered stays', async () => {
    let meanwhile = false;
    const { form, asked, sent, dialog } = await open({
      answer: (request) => {
        const whole = (request.body as { on_conflict: string }).on_conflict === 'fail';
        if (!isDryRun(request) && whole) {
          meanwhile = true;
          return refused(409, 'series.rejected', { params: { count: 1 }, occurrences: [taken(MONDAYS[2])] });
        }
        if (!meanwhile) return json(seriesWrite(MONDAYS), 201);
        const left = MONDAYS.filter((start) => start !== MONDAYS[2]);
        return json(seriesWrite(left, { skipped: [taken(MONDAYS[2])] }), 201);
      },
    });
    await choose(field('Repeat'), 'Every week');
    fireEvent.change(form.getByLabelText('Note'), { target: { value: 'Course' } });
    await form.findByText('It’s free all 9 times, the last on May 17, 2027.');
    fireEvent.click(form.getByRole('button', { name: 'Book' }));
    expect(await form.findByText('One of the times isn’t possible, so nothing was booked.')).toBeTruthy();
    expect(refusedNow).toHaveBeenCalledTimes(1);
    expect(await form.findByRole('button', { name: 'Book the other 8' })).toBeTruthy();
    expect(form.getByText('1 of 9 isn’t free: Apr 5')).toBeTruthy();
    expect(asked()).toHaveLength(2);
    await expectAsks(dialog);
    fireEvent.click(form.getByRole('button', { name: 'Book the other 8' }));
    await waitFor(() => expect(booked).toHaveBeenCalledTimes(1));
    expect(sent().map((request) => request.body)).toEqual([
      expect.objectContaining({ on_conflict: 'fail', description: 'Course' }),
      expect.objectContaining({ on_conflict: 'skip', description: 'Course' }),
    ]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says a limit of the server at “Until”', async () => {
    const { form } = await open({
      answer: () =>
        refused(422, 'validation_failed', {
          errors: [{ code: 'series.too_long', path: ['rule'], params: { max_occurrences: 500, max_years: 3 } }],
        }),
    });
    await choose(field('Repeat'), 'Every day');
    const text = 'A booking can repeat at most 500 times, within 3 years. Choose an earlier last day.';
    expect(await form.findByText(text)).toBeTruthy();
    fireEvent.click(form.getByRole('button', { name: 'Book' }));
    await waitFor(() => expect(form.getAllByText(text)).toHaveLength(2));
    expect(field('Until').closest('.field')?.textContent).toContain(text);
  });

  it('asks desk staff without the qualification for whom it is, and books it for them', async () => {
    const missing = () =>
      refused(409, 'series.rejected', {
        params: { count: 9 },
        occurrences: MONDAYS.map((start) => rejected(start, 'products.not_qualified', { resource_id: 'r-microscope' })),
      });
    const { form, sent } = await open({
      held: DESK,
      answer: (request) =>
        (request.body as { booked_for?: string }).booked_for ? json(seriesWrite(MONDAYS), 201) : missing(),
    });
    await choose(field('Repeat'), 'Every week');
    expect(await form.findByText(/You aren’t qualified for it yourself/)).toBeTruthy();
    const search = screen.getByRole('combobox', { name: 'For' });
    search.focus();
    fireEvent.change(search, { target: { value: 'Bo' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Bob' }));
    await form.findByText('It’s free all 9 times, the last on May 17, 2027.');
    fireEvent.click(form.getByRole('button', { name: 'Book' }));
    await waitFor(() => expect(sent()[0]?.body).toMatchObject({ booked_for: 'u-bob' }));
  });

  it('is in German, formally', async () => {
    const free = MONDAYS.filter((_, index) => ![1, 2, 3].includes(index));
    const { form, dialog } = await open({
      language: 'de',
      answer: answers(free, [taken(MONDAYS[1]), taken(MONDAYS[2]), taken(MONDAYS[3])]),
    });
    await choose(field('Wiederholen'), 'Jede Woche');
    expect(dayOf(field('Wiederholen bis'))).toBe('2027-05-17');
    expect(await form.findByText('3 von 9 Terminen sind nicht frei: 29. März, 5., 12. Apr.')).toBeTruthy();
    expect(form.getByRole('button', { name: 'Die anderen 6 buchen' })).toBeTruthy();
    expect(dialog.textContent).not.toMatch(ENGINE_WORDS);
  });
});

describe('the days in a line', () => {
  const days = ['2027-01-12T09:00:00Z', '2027-01-19T09:00:00Z', '2027-01-26T09:00:00Z', '2027-02-02T09:00:00Z'];

  it('names each month once, as the language orders them', () => {
    expect(daysText(days, EQUIPMENT_ZONE, 'en')).toBe('Jan 12, 19, 26, Feb 2');
    expect(daysText(days, EQUIPMENT_ZONE, 'en-GB')).toBe('12, 19, 26 Jan, 2 Feb');
    expect(daysText(days, EQUIPMENT_ZONE, 'de')).toBe('12., 19., 26. Jan., 2. Feb.');
  });

  it('is in the zone given, and has the year once they are a year apart', () => {
    expect(daysText(['2027-01-12T23:30:00Z'], EQUIPMENT_ZONE, 'en')).toBe('Jan 13');
    expect(daysText([days[0] ?? '', '2028-01-11T09:00:00Z'], EQUIPMENT_ZONE, 'en')).toBe('Jan 12, 2027, Jan 11, 2028');
  });
});

describe('what the page says afterwards', () => {
  const note = async (series: SeriesMade, status: 'confirmed' | 'requested', language?: 'de') => {
    renderTree(
      '/o/a/equipment',
      equipmentWorld(language ? { language } : {}),
      <Booked organization="a" booking={equipmentBooking({ status })} name="Microscope" series={series} />,
    );
    const found = await screen.findByRole('status');
    return { text: found.textContent, link: within(found).getByRole('link') };
  };

  it('says how many were booked, and links to the series’ page', async () => {
    const { text, link } = await note({ id: 's-1', times: 6 }, 'confirmed');
    expect(text).toContain('Booked 6 times: Microscope.');
    expect(link.textContent).toBe('Open the series');
    expect(link.getAttribute('href')).toBe('/o/a/series/s-1');
  });

  it('says which were left out', async () => {
    const { text } = await note({ id: 's-1', times: 5, left: 'Mar 29, Apr 5' }, 'confirmed');
    expect(text).toContain('Booked 5 times: Microscope.');
    expect(text).toContain('Left out: Mar 29, Apr 5');
  });

  it('says that they wait for approval', async () => {
    const { text } = await note({ id: 's-1', times: 9 }, 'requested');
    expect(text).toContain('Requested 9 times: Microscope. You’ll hear when it’s decided.');
  });

  it('says it in German', async () => {
    const { text, link } = await note({ id: 's-1', times: 8, left: '29. März' }, 'confirmed', 'de');
    expect(text).toContain('8-mal gebucht: Microscope.');
    expect(text).toContain('Ausgelassen: 29. März');
    expect(link.textContent).toBe('Serie öffnen');
  });
});

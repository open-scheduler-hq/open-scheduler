/**
 * A category's and an item's settings in Equipment's Settings (M10 spec §6.2, §3.7): the notice and length limits
 * through the plugin's routes, which keep every other rule (the page never sends a booking type's rules through the
 * core); the step, approval and hand-over through the core's booking type; the qualification check and its mark; the
 * limits per person and per group, a quota each; own opening hours; an item's own limits, which leave another item's
 * alone.
 */
import type { Schemas } from '@open-scheduler/core';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { components } from '../src/api/products-schema';
import { forbiddenIn } from '../src/products/equipment/admin-words';
import { quotaOut, sent } from './admin';
import { choose, chosen, mouse, setTime } from './controls';
import {
  ADMIN,
  CATALOGUE,
  EQUIPMENT_STATE,
  EQUIPMENT_WORKSPACE,
  INSTRUMENTS,
  ITEMS,
  OUTAGE,
  QUALIFICATIONS,
} from './equipment';
import { adminWorld, OUTSIDE, pageText, RETIRED, resourcesAnswer } from './equipment-admin';
import { type FakeRequest, type Handler, json, refused } from './fake-api';
import { chips, groupsAnswer, pickGroup } from './groups';
import { renderApp } from './render';

vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => () => <div data-testid={name} />;
  return { Timeline: view('timeline'), BookingList: view('list'), BookingForm: view('form'), Balances: view('b') };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div data-testid="calendar" /> }));

type BookingTypeOut = Schemas['BookingTypeOut'];
type Rule = BookingTypeOut['rules'][number];
type QuotaOut = Schemas['QuotaOut'];
type OwnHours = components['schemas']['OwnHoursOut'];

const QUALIFIED = { kind: 'plugin', name: 'products.qualified' } as Rule;
/** A rule set in Advanced, which none of Settings' forms shows. */
const ADVANCED = { kind: 'concurrent', max: 2, scope: 'workspace', on_violation: 'warn' } as Rule;
/** The retired microscope's own notice: at least two hours ahead. */
const OLD_OWN = { kind: 'notice', min: 'PT2H', resource_ids: ['r-old'] } as Rule;
const RULES: Rule[] = [
  { kind: 'duration', min: 'PT1H', max: 'P2D' } as Rule,
  { kind: 'notice', min: 'P1D', max: 'P60D' } as Rule,
  { kind: 'working_time', scope: 'endpoints' } as Rule,
  QUALIFIED,
  ADVANCED,
  OLD_OWN,
];
const TYPE: BookingTypeOut = { ...INSTRUMENTS, rules: RULES };
const NINE_TO_FIVE = [{ start: '09:00', end: '17:00' }];
const WEEKS = [{ from: null, days: { mon: NINE_TO_FIVE, tue: NINE_TO_FIVE } }];
const PLUGIN = '/api/v1/plugins/products/equipment';

type Kind = 'notice' | 'duration';
type SentBounds = { min: string | null; max: string | null };
/** A rule's fields the fake plugin reads, whatever its kind. */
type Loose = { kind: string; min?: string | null; max?: string | null; resource_ids?: string[]; on_violation?: string };
const KINDS: readonly Kind[] = ['notice', 'duration'];
const loose = (rule: Rule) => rule as Loose;
const isOurs = (rule: Rule) => rule.kind === 'notice' || rule.kind === 'duration';
const isLimited = (rule: Rule) => isOurs(rule) && Boolean(loose(rule).resource_ids?.length);

/**
 * As the plugin: the category's rule of each kind, the first without items that refuses, given the bounds sent (or
 * gone, for null); every other rule kept; the check back.
 */
function putCategoryRules(rules: readonly Rule[], body: Record<Kind, SentBounds | null>): Rule[] {
  const placed = new Set<string>();
  const made: Rule[] = [];
  for (const rule of rules) {
    const found = loose(rule);
    if (!isOurs(rule) || isLimited(rule) || (found.on_violation ?? 'reject') !== 'reject' || placed.has(rule.kind)) {
      made.push(rule);
      continue;
    }
    placed.add(rule.kind);
    const bounds = body[rule.kind as Kind];
    if (bounds) made.push({ ...rule, min: bounds.min, max: bounds.max } as Rule);
  }
  for (const kind of KINDS) {
    const bounds = body[kind];
    if (!placed.has(kind) && bounds) made.push({ kind, min: bounds.min, max: bounds.max } as Rule);
  }
  const checked = made.some((rule) => rule.kind === 'plugin' && rule.name === 'products.qualified');
  return checked ? made : [...made, QUALIFIED];
}

/**
 * As the plugin: `item` out of the limited rules that refuse it was in (one that only warns stays), into one of the
 * same bounds that refuses, or a new one.
 */
function putItemRules(rules: readonly Rule[], item: string, body: Record<Kind, SentBounds | null>): Rule[] {
  const made = rules.flatMap((rule) => {
    const ids = loose(rule).resource_ids ?? [];
    if (!isLimited(rule) || !ids.includes(item) || (loose(rule).on_violation ?? 'reject') !== 'reject') return [rule];
    const left = ids.filter((id) => id !== item);
    return left.length > 0 ? [{ ...rule, resource_ids: left } as Rule] : [];
  });
  for (const kind of KINDS) {
    const bounds = body[kind];
    if (!bounds) continue;
    const at = made.findIndex((rule) => {
      const found = loose(rule);
      return (
        isLimited(rule) &&
        rule.kind === kind &&
        (found.min ?? null) === bounds.min &&
        (found.max ?? null) === bounds.max &&
        (found.on_violation ?? 'reject') === 'reject'
      );
    });
    const shared = made[at];
    if (shared) made[at] = { ...shared, resource_ids: [...(loose(shared).resource_ids ?? []), item] } as Rule;
    else made.push({ kind, min: bounds.min, max: bounds.max, resource_ids: [item] } as Rule);
  }
  return made;
}

/** Equipment for an admin, whose Instruments' booking type, quotas, own hours and items change as they are written. */
function world(
  options: {
    type?: Partial<BookingTypeOut>;
    quotas?: QuotaOut[];
    language?: 'en' | 'de';
    more?: Record<string, Handler>;
  } = {},
) {
  let type: BookingTypeOut = { ...TYPE, ...options.type };
  let quotas = [...(options.quotas ?? [])];
  const state = structuredClone({ ...EQUIPMENT_STATE, can: [CATALOGUE, QUALIFICATIONS, OUTAGE] });
  const resources = [
    ...ITEMS,
    { ...RETIRED, calendar_id: 'c-old' },
    OUTSIDE,
    { ...RETIRED, id: 'r-scope', name: 'Scope', active_until: null },
  ];
  /** An item's calendar, as the plugin sets it with its own opening hours. */
  const placeCalendar = (id: string, calendar: string | null) => {
    const at = resources.findIndex((resource) => resource.id === id);
    const found = resources[at];
    if (found) resources[at] = { ...found, calendar_id: calendar };
  };
  const own = new Map<string, OwnHours>();
  const hours = (id: string): OwnHours => own.get(id) ?? { own: false, calendar_id: 'c-hours', weeks: WEEKS };
  const putHours = (request: FakeRequest, id: string) => {
    const made = { own: true, calendar_id: `c-${id}`, weeks: (request.body as { weeks: OwnHours['weeks'] }).weeks };
    own.set(id, made);
    return json({ calendar_id: made.calendar_id, weeks: made.weeks });
  };
  const deleteHours = (id: string) => {
    own.delete(id);
    return new Response(null, { status: 204 });
  };
  return adminWorld({
    language: options.language,
    more: {
      'GET /api/v1/plugins/products/equipment': () => json(state),
      'GET /api/v1/resources': resourcesAnswer(resources),
      'GET /api/v1/booking-types/{booking_type_id}': () => json(type),
      'PATCH /api/v1/booking-types/{booking_type_id}': (request) => {
        type = { ...type, ...(request.body as Partial<BookingTypeOut>) };
        return json(type);
      },
      'PUT /api/v1/plugins/products/equipment/categories/{resource_type_id}/rules': (request) => {
        type = { ...type, rules: putCategoryRules(type.rules, request.body as Record<Kind, SentBounds | null>) };
        return json(type);
      },
      'PUT /api/v1/plugins/products/equipment/items/{resource_id}/rules': (request) => {
        const body = request.body as Record<Kind, SentBounds | null>;
        type = { ...type, rules: putItemRules(type.rules, request.params.resource_id ?? '', body) };
        return json(type);
      },
      'PATCH /api/v1/plugins/products/equipment/categories/{resource_type_id}': (request) => {
        const category = state.categories.find((item) => item.resource_type_id === request.params.resource_type_id);
        if (category) Object.assign(category, request.body);
        return json({ ...category, name: 'Instruments' });
      },
      'GET /api/v1/quotas': () => json({ items: quotas, next_cursor: null }),
      'POST /api/v1/quotas': (request) => {
        const made = quotaOut({ ...(request.body as QuotaOut), id: 'q-new' });
        quotas = [...quotas, made];
        return json(made, 201);
      },
      'PATCH /api/v1/quotas/{quota_id}': (request) => {
        quotas = quotas.map((quota) =>
          quota.id === request.params.quota_id ? { ...quota, ...(request.body as Partial<QuotaOut>) } : quota,
        );
        return json(quotas.find((quota) => quota.id === request.params.quota_id));
      },
      'DELETE /api/v1/quotas/{quota_id}': (request) => {
        quotas = quotas.filter((quota) => quota.id !== request.params.quota_id);
        return new Response(null, { status: 204 });
      },
      'GET /api/v1/plugins/products/equipment/categories/{resource_type_id}/hours': (request) =>
        json(hours(request.params.resource_type_id ?? '')),
      'PUT /api/v1/plugins/products/equipment/categories/{resource_type_id}/hours': (request) =>
        putHours(request, request.params.resource_type_id ?? ''),
      'DELETE /api/v1/plugins/products/equipment/categories/{resource_type_id}/hours': (request) =>
        deleteHours(request.params.resource_type_id ?? ''),
      'GET /api/v1/plugins/products/equipment/items/{resource_id}/hours': (request) =>
        json(hours(request.params.resource_id ?? '')),
      'PUT /api/v1/plugins/products/equipment/items/{resource_id}/hours': (request) => {
        const id = request.params.resource_id ?? '';
        placeCalendar(id, `c-${id}`);
        return putHours(request, id);
      },
      'DELETE /api/v1/plugins/products/equipment/items/{resource_id}/hours': (request) => {
        const id = request.params.resource_id ?? '';
        placeCalendar(id, null);
        return deleteHours(id);
      },
      ...options.more,
    },
  });
}

const loaded = () => waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull());
const section = async (name: string) =>
  within((await screen.findByRole('heading', { level: 2, name })).closest('section') as HTMLElement);
const writes = (api: ReturnType<typeof world>) =>
  api.requests.filter((request) => request.method !== 'GET').map((request) => [request.method, request.path]);
const save = (part: ReturnType<typeof within>) => fireEvent.click(part.getByRole('button', { name: 'Save' }));
/** A read whose answer doesn't come: the page goes on with what it has. */
const unanswered: Handler = () => new Promise<Response>(() => undefined);

const MAX_ZERO = 'A maximum must be 1 or more; leave it empty for no limit.';
const OWN_HINT = 'An empty number means no limit on that side for this item, even if its category has one.';

/** A kind's group: "How far ahead" or "How long". */
const kindOf = (part: ReturnType<typeof within>, kind: string) => within(part.getByRole('group', { name: kind }));

/** A bound's group: `kind` "How far ahead" or "How long", `which` "At least" or "At most". */
const groupOf = (part: ReturnType<typeof within>, kind: string, which: string) =>
  kindOf(part, kind).getByRole('group', { name: which });

/** A bound's number and unit: `kind` "How far ahead" or "How long", `which` "At least" or "At most". */
function bound(part: ReturnType<typeof within>, kind: string, which: string) {
  const found = within(groupOf(part, kind, which));
  return {
    number: found.getByLabelText('Number') as HTMLInputElement,
    unit: found.getByLabelText('Unit') as HTMLSelectElement,
  };
}

/** A kind's choice of an item's: "Same as its category" or "Its own". */
const choice = (part: ReturnType<typeof within>, kind: string, name: string) =>
  kindOf(part, kind).getByRole('radio', { name }) as HTMLInputElement;

async function open(path: string, api = world()) {
  const view = renderApp(`/o/a/equipment/settings${path}`, api);
  await screen.findByRole('heading', { level: 1 });
  await loaded();
  return { api, view };
}

beforeEach(() => window.localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('a category’s limits', () => {
  it('reads P2D as 2 days, and writes 2 days as P2D', async () => {
    const { api } = await open('?category=rt-instrument');
    const limits = await section('Booking limits');
    const longest = bound(limits, 'How long', 'At most');
    expect([longest.number.value, longest.unit.value]).toEqual(['2', 'days']);
    const soonest = bound(limits, 'How far ahead', 'At least');
    expect([soonest.number.value, soonest.unit.value]).toEqual(['1', 'days']);
    fireEvent.change(soonest.number, { target: { value: '2' } });
    save(limits);
    expect(await limits.findByText('Saved.')).toBeTruthy();
    expect(
      sent(api.requests, 'PUT', `${PLUGIN}/categories/rt-instrument/rules`).map((request) => request.body),
    ).toEqual([{ notice: { min: 'P2D', max: 'P60D' }, duration: { min: 'PT1H', max: 'P2D' } }]);
  });

  it('with a mouse, takes a unit, a step and a hand-over from their lists', async () => {
    mouse();
    const { api } = await open('?category=rt-instrument');
    const limits = await section('Booking limits');
    const longest = groupOf(limits, 'How long', 'At most');
    const unit = within(longest).getByRole('combobox', { name: 'Unit' });
    expect(chosen(unit)).toBe('days');
    fireEvent.change(within(longest).getByLabelText('Number'), { target: { value: '3' } });
    await choose(unit, 'weeks');
    save(limits);
    expect(await limits.findByText('Saved.')).toBeTruthy();
    expect(sent(api.requests, 'PUT', `${PLUGIN}/categories/rt-instrument/rules`).map((r) => r.body)).toEqual([
      { notice: { min: 'P1D', max: 'P60D' }, duration: { min: 'PT1H', max: 'P3W' } },
    ]);
    const bookings = await section('Bookings');
    await choose(bookings.getByRole('combobox', { name: 'Times in steps of' }), '15 minutes');
    await choose(bookings.getByRole('combobox', { name: 'Hand-over' }), 'By the borrower');
    save(bookings);
    expect(await bookings.findByText('Saved.')).toBeTruthy();
    expect(sent(api.requests, 'PATCH', '/api/v1/booking-types/bt-instrument').map((r) => r.body)).toEqual([
      { minute_step: 15, handover: 'self' },
    ]);
  });

  it('keeps a rule set in Advanced: the page never sends rules through the core', async () => {
    const { api } = await open('?category=rt-instrument');
    const limits = await section('Booking limits');
    fireEvent.change(bound(limits, 'How long', 'At least').number, { target: { value: '' } });
    fireEvent.change(bound(limits, 'How long', 'At most').number, { target: { value: '' } });
    save(limits);
    expect(await limits.findByText('Saved.')).toBeTruthy();
    expect(sent(api.requests, 'PUT', `${PLUGIN}/categories/rt-instrument/rules`)[0]?.body).toEqual({
      notice: { min: 'P1D', max: 'P60D' },
      duration: null,
    });
    const bookings = await section('Bookings');
    fireEvent.change(bookings.getByLabelText('Hand-over'), { target: { value: 'self' } });
    save(bookings);
    expect(await bookings.findByText('Saved.')).toBeTruthy();
    const patches = sent(api.requests, 'PATCH', '/api/v1/booking-types/bt-instrument');
    expect(patches.map((request) => request.body)).toEqual([{ handover: 'self' }]);
    // What the server keeps: the rule from Advanced, the item's own and the check.
    const read = await (await fetchType(api)).json();
    expect(read.rules).toEqual(expect.arrayContaining([ADVANCED, OLD_OWN, QUALIFIED]));
  });

  it('says a whole number is needed', async () => {
    const { api } = await open('?category=rt-instrument');
    const limits = await section('Booking limits');
    const soonest = bound(limits, 'How far ahead', 'At least');
    fireEvent.change(soonest.number, { target: { value: '1.5' } });
    save(limits);
    expect(await limits.findByText('Whole numbers only.')).toBeTruthy();
    expect(writes(api)).toEqual([]);
  });

  it('reads the first of each kind that refuses, and names the others set in Advanced, which stay', async () => {
    const warns = { kind: 'duration', max: 'P1D', on_violation: 'warn' } as Rule;
    const second = { kind: 'notice', max: 'P90D' } as Rule;
    const { api } = await open('?category=rt-instrument', world({ type: { rules: [warns, ...RULES, second] } }));
    const limits = await section('Booking limits');
    const longest = bound(limits, 'How long', 'At most');
    expect([longest.number.value, longest.unit.value]).toEqual(['2', 'days']);
    expect(bound(limits, 'How long', 'At least').number.value).toBe('1');
    expect(bound(limits, 'How far ahead', 'At most').number.value).toBe('60');
    expect(
      kindOf(limits, 'How long').getByText('Also set in Advanced, kept as it is: at most 1 day (a warning only).'),
    ).toBeTruthy();
    expect(
      kindOf(limits, 'How far ahead').getByText('Also set in Advanced, kept as it is: at most 90 days.'),
    ).toBeTruthy();
    fireEvent.change(longest.number, { target: { value: '3' } });
    save(limits);
    expect(await limits.findByText('Saved.')).toBeTruthy();
    expect(sent(api.requests, 'PUT', `${PLUGIN}/categories/rt-instrument/rules`).map((r) => r.body)).toEqual([
      { notice: { min: 'P1D', max: 'P60D' }, duration: { min: 'PT1H', max: 'P3D' } },
    ]);
    const read = await (await fetchType(api)).json();
    expect(read.rules).toEqual(expect.arrayContaining([warns, second]));
  });

  it('sends a stored year as it is stored, not as 12 months', async () => {
    const rules = [{ kind: 'duration', min: 'PT1H', max: 'P2D' } as Rule, { kind: 'notice', max: 'P1Y' } as Rule];
    const { api } = await open('?category=rt-instrument', world({ type: { rules: [...rules, QUALIFIED] } }));
    const limits = await section('Booking limits');
    const latest = bound(limits, 'How far ahead', 'At most');
    expect([latest.number.value, latest.unit.value]).toEqual(['12', 'months']);
    save(limits);
    expect(await limits.findByText('Nothing changed.')).toBeTruthy();
    expect(writes(api)).toEqual([]);
    fireEvent.change(bound(limits, 'How long', 'At most').number, { target: { value: '3' } });
    save(limits);
    expect(await limits.findByText('Saved.')).toBeTruthy();
    expect(sent(api.requests, 'PUT', `${PLUGIN}/categories/rt-instrument/rules`).map((r) => r.body)).toEqual([
      { notice: { min: null, max: 'P1Y' }, duration: { min: 'PT1H', max: 'P3D' } },
    ]);
  });

  it('wants a maximum of at least 1, and a minimum of 0 or more', async () => {
    const { api } = await open('?category=rt-instrument');
    const limits = await section('Booking limits');
    const longest = bound(limits, 'How long', 'At most');
    expect([longest.number.min, bound(limits, 'How long', 'At least').number.min]).toEqual(['1', '0']);
    fireEvent.change(longest.number, { target: { value: '0' } });
    save(limits);
    expect(await limits.findByText(MAX_ZERO)).toBeTruthy();
    expect(groupOf(limits, 'How long', 'At most').getAttribute('aria-invalid')).toBe('true');
    expect(writes(api)).toEqual([]);
  });

  it('says the server’s refusal of a maximum of zero at the maximum', async () => {
    await open(
      '?category=rt-instrument',
      world({
        more: {
          'PUT /api/v1/plugins/products/equipment/categories/{resource_type_id}/rules': () =>
            refused(422, 'validation_failed', {
              errors: [{ path: ['body', 'notice', 'max'], code: 'value.invalid', params: { reason: 'zero' } }],
            }),
        },
      }),
    );
    const limits = await section('Booking limits');
    fireEvent.change(bound(limits, 'How far ahead', 'At most').number, { target: { value: '90' } });
    save(limits);
    expect(await limits.findByText(MAX_ZERO)).toBeTruthy();
    const latest = groupOf(limits, 'How far ahead', 'At most');
    expect([latest.getAttribute('aria-invalid'), latest.textContent?.includes(MAX_ZERO)]).toEqual(['true', true]);
  });

  it('says what the plugin refuses', async () => {
    await open(
      '?category=rt-instrument',
      world({
        more: {
          'PUT /api/v1/plugins/products/equipment/categories/{resource_type_id}/rules': () =>
            refused(409, 'products.rules_full', { params: { max: 20 } }),
        },
      }),
    );
    const limits = await section('Booking limits');
    fireEvent.change(bound(limits, 'How far ahead', 'At most').number, { target: { value: '90' } });
    save(limits);
    expect(
      await limits.findByText(
        'This category holds the most booking rules it can (20): give items the same limits as others, or remove some.',
      ),
    ).toBeTruthy();
  });
});

/** Reads the category's booking type as the fake server keeps it. */
function fetchType(api: ReturnType<typeof world>) {
  return api.fetch('http://localhost/api/v1/booking-types/bt-instrument');
}

describe('a category’s bookings', () => {
  it('keeps a stored step that isn’t one of the offered ones', async () => {
    const { api } = await open('?category=rt-instrument', world({ type: { minute_step: 20 } }));
    const bookings = await section('Bookings');
    const step = bookings.getByLabelText('Times in steps of') as HTMLSelectElement;
    expect(step.value).toBe('20');
    expect([...step.options].map((option) => option.textContent)).toEqual([
      '5 minutes',
      '10 minutes',
      '15 minutes',
      '20 minutes',
      '30 minutes',
      '60 minutes',
    ]);
    fireEvent.change(bookings.getByLabelText('Hand-over'), { target: { value: 'none' } });
    save(bookings);
    expect(await bookings.findByText('Saved.')).toBeTruthy();
    expect(sent(api.requests, 'PATCH', '/api/v1/booking-types/bt-instrument').map((r) => r.body)).toEqual([
      { handover: 'none' },
    ]);
  });

  it('changes the step', async () => {
    const { api } = await open('?category=rt-instrument');
    const bookings = await section('Bookings');
    fireEvent.change(bookings.getByLabelText('Times in steps of'), { target: { value: '15' } });
    save(bookings);
    expect(await bookings.findByText('Saved.')).toBeTruthy();
    expect(sent(api.requests, 'PATCH', '/api/v1/booking-types/bt-instrument').map((r) => r.body)).toEqual([
      { minute_step: 15 },
    ]);
  });

  it('says that waiting requests stay waiting when approval is turned off, and keeps the approval steps', async () => {
    const { api } = await open('?category=rt-instrument');
    const bookings = await section('Bookings');
    const waiting = 'Requests waiting now stay waiting: approve or decline them as before.';
    expect(bookings.queryByText(waiting)).toBeNull();
    fireEvent.click(bookings.getByRole('checkbox', { name: 'Bookings need approval' }));
    expect(bookings.getByText(waiting)).toBeTruthy();
    save(bookings);
    expect(await bookings.findByText('Saved.')).toBeTruthy();
    expect(sent(api.requests, 'PATCH', '/api/v1/booking-types/bt-instrument').map((r) => r.body)).toEqual([
      { approval: 'none' },
    ]);
  });

  it('takes back what was just saved, before it is read again', async () => {
    const { api } = await open('?category=rt-instrument');
    api.route('GET /api/v1/booking-types/{booking_type_id}', unanswered);
    const bookings = await section('Bookings');
    const approval = () => bookings.getByRole('checkbox', { name: 'Bookings need approval' });
    fireEvent.click(approval());
    save(bookings);
    expect(await bookings.findByText('Saved.')).toBeTruthy();
    fireEvent.click(approval());
    save(bookings);
    await waitFor(() =>
      expect(sent(api.requests, 'PATCH', '/api/v1/booking-types/bt-instrument').map((r) => r.body)).toEqual([
        { approval: 'none' },
        { approval: 'required' },
      ]),
    );
  });

  it('says nothing changed without sending', async () => {
    const { api } = await open('?category=rt-instrument');
    const bookings = await section('Bookings');
    save(bookings);
    expect(await bookings.findByText('Nothing changed.')).toBeTruthy();
    expect(writes(api)).toEqual([]);
  });
});

describe('a category’s qualifications', () => {
  it('unmarks what was just marked, before it is read again', async () => {
    const { api } = await open('?category=rt-instrument');
    api.route('GET /api/v1/plugins/products/equipment', unanswered);
    const part = await section('Qualifications');
    const mark = () => part.getByRole('checkbox', { name: 'Every item needs a qualification' });
    fireEvent.click(mark());
    save(part);
    expect(await part.findByText('Saved.')).toBeTruthy();
    fireEvent.click(mark());
    save(part);
    await waitFor(() =>
      expect(sent(api.requests, 'PATCH', `${PLUGIN}/categories/rt-instrument`).map((r) => r.body)).toEqual([
        { qualification_required: false },
        { qualification_required: true },
      ]),
    );
  });

  it('says when they aren’t checked, and checks them again with the limits as they are', async () => {
    const { api } = await open(
      '?category=rt-instrument',
      world({ type: { rules: RULES.filter((rule) => rule !== QUALIFIED) } }),
    );
    const part = await section('Qualifications');
    expect(part.getByText('Qualifications aren’t checked for this category.')).toBeTruthy();
    fireEvent.click(part.getByRole('button', { name: 'Check them again' }));
    expect(await part.findByText('Qualifications are checked again.')).toBeTruthy();
    expect(sent(api.requests, 'PUT', `${PLUGIN}/categories/rt-instrument/rules`).map((r) => r.body)).toEqual([
      { notice: { min: 'P1D', max: 'P60D' }, duration: { min: 'PT1H', max: 'P2D' } },
    ]);
    await waitFor(() => expect(part.queryByText('Qualifications aren’t checked for this category.')).toBeNull());
  });

  it('are checked again once the limits are saved, before they are read again: no button to send the old ones', async () => {
    const { api } = await open(
      '?category=rt-instrument',
      world({ type: { rules: RULES.filter((rule) => rule !== QUALIFIED) } }),
    );
    api.route('GET /api/v1/booking-types/{booking_type_id}', unanswered);
    const part = await section('Qualifications');
    expect(part.getByRole('button', { name: 'Check them again' })).toBeTruthy();
    const limits = await section('Booking limits');
    fireEvent.change(bound(limits, 'How long', 'At most').number, { target: { value: '3' } });
    save(limits);
    expect(await limits.findByText('Saved.')).toBeTruthy();
    expect(part.queryByRole('button', { name: 'Check them again' })).toBeNull();
  });

  it('says nothing of the check while it is there', async () => {
    await open('?category=rt-instrument');
    const part = await section('Qualifications');
    expect(part.queryByText('Qualifications aren’t checked for this category.')).toBeNull();
  });

  it('marks every item as needing one, through the plugin', async () => {
    const { api } = await open('?category=rt-instrument');
    const part = await section('Qualifications');
    const box = part.getByRole('checkbox', { name: 'Every item needs a qualification' }) as HTMLInputElement;
    expect(box.checked).toBe(true);
    fireEvent.click(box);
    save(part);
    expect(await part.findByText('Saved.')).toBeTruthy();
    expect(sent(api.requests, 'PATCH', `${PLUGIN}/categories/rt-instrument`).map((r) => r.body)).toEqual([
      { qualification_required: false },
    ]);
  });
});

describe('a category’s limit per person', () => {
  const limit = async () => section('Limit per person');

  it('is made, changed and removed after one question', async () => {
    const { api } = await open('?category=rt-instrument');
    let part = await limit();
    fireEvent.change(part.getByLabelText('Hours one person may book'), { target: { value: '10' } });
    fireEvent.change(part.getByLabelText('Per'), { target: { value: 'week' } });
    save(part);
    expect(await part.findByText('Saved.')).toBeTruthy();
    expect(sent(api.requests, 'POST', '/api/v1/quotas').map((r) => r.body)).toEqual([
      {
        workspace_id: EQUIPMENT_WORKSPACE,
        name: 'Instruments per person',
        booking_type_ids: ['bt-instrument'],
        unit: 'hours',
        per: 'user',
        period: 'week',
        allowance: 10,
        on_exceed: 'reject',
      },
    ]);
    part = await limit();
    await waitFor(() =>
      expect((part.getByLabelText('Hours one person may book') as HTMLInputElement).value).toBe('10'),
    );
    fireEvent.change(part.getByLabelText('Hours one person may book'), { target: { value: '20' } });
    fireEvent.change(part.getByLabelText('Per'), { target: { value: 'month' } });
    save(part);
    await waitFor(() => expect(sent(api.requests, 'PATCH', '/api/v1/quotas/q-new')).toHaveLength(1));
    expect(sent(api.requests, 'PATCH', '/api/v1/quotas/q-new')[0]?.body).toEqual({ allowance: 20, period: 'month' });
    part = await limit();
    await waitFor(() =>
      expect((part.getByLabelText('Hours one person may book') as HTMLInputElement).value).toBe('20'),
    );
    fireEvent.change(part.getByLabelText('Hours one person may book'), { target: { value: '' } });
    save(part);
    const dialog = within(await screen.findByRole('dialog', { name: 'Remove the limit?' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Remove the limit' }));
    await waitFor(() => expect(sent(api.requests, 'DELETE', '/api/v1/quotas/q-new')).toHaveLength(1));
  });

  it('with a mouse, is made for a month, picked from its list', async () => {
    mouse();
    const { api } = await open('?category=rt-instrument');
    const part = await limit();
    fireEvent.change(part.getByLabelText('Hours one person may book'), { target: { value: '10' } });
    await choose(part.getByRole('combobox', { name: 'Per' }), 'Month');
    save(part);
    expect(await part.findByText('Saved.')).toBeTruthy();
    expect(sent(api.requests, 'POST', '/api/v1/quotas').map((r) => r.body)).toEqual([
      expect.objectContaining({ allowance: 10, period: 'month' }),
    ]);
  });

  it('is changed, not made twice, when it is saved again before it is read', async () => {
    const { api } = await open('?category=rt-instrument');
    api.route('GET /api/v1/quotas', unanswered);
    const part = await limit();
    const type = (hours: string) =>
      fireEvent.change(part.getByLabelText('Hours one person may book'), { target: { value: hours } });
    type('10');
    save(part);
    expect(await part.findByText('Saved.')).toBeTruthy();
    type('20');
    save(part);
    await waitFor(() => expect(writes(api)).toHaveLength(2));
    expect(writes(api)).toEqual([
      ['POST', '/api/v1/quotas'],
      ['PATCH', '/api/v1/quotas/q-new'],
    ]);
  });

  it('is made once after one was removed, though the read of the removal ends while it is sent', async () => {
    const stored = quotaOut({
      id: 'q-hours',
      name: 'Instruments per person',
      booking_type_ids: ['bt-instrument'],
      workspace_id: EQUIPMENT_WORKSPACE,
      unit: 'hours',
      period: 'week',
      allowance: 8,
    });
    const { api } = await open('?category=rt-instrument', world({ quotas: [stored] }));
    const reads: ((answer: Response) => void)[] = [];
    api.route('GET /api/v1/quotas', () => new Promise<Response>((resolve) => reads.push(resolve)));
    let made = () => {};
    api.route('POST /api/v1/quotas', (request) => {
      const quota = quotaOut({ ...(request.body as QuotaOut), id: 'q-new' });
      return new Promise<Response>((resolve) => {
        made = () => resolve(json(quota, 201));
      });
    });
    api.route('PATCH /api/v1/quotas/{quota_id}', (request) =>
      json({ ...stored, ...(request.body as Partial<QuotaOut>), id: 'q-new' }),
    );
    const part = await limit();
    const type = (hours: string) =>
      fireEvent.change(part.getByLabelText('Hours one person may book'), { target: { value: hours } });
    type('');
    save(part);
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove the limit' }));
    expect(await part.findByText('The limit is removed.')).toBeTruthy();
    await waitFor(() => expect(reads).toHaveLength(1));
    type('10');
    save(part);
    await waitFor(() => expect(sent(api.requests, 'POST', '/api/v1/quotas')).toHaveLength(1));
    await act(async () => reads[0]?.(json({ items: [], next_cursor: null })));
    made();
    expect(await part.findByText('Saved.')).toBeTruthy();
    type('20');
    save(part);
    await waitFor(() => expect(writes(api)).toHaveLength(3));
    expect(writes(api)).toEqual([
      ['DELETE', '/api/v1/quotas/q-hours'],
      ['POST', '/api/v1/quotas'],
      ['PATCH', '/api/v1/quotas/q-new'],
    ]);
  });

  it('keeps the limit when the question is answered no', async () => {
    const stored = quotaOut({
      id: 'q-hours',
      name: 'Instruments per person',
      booking_type_ids: ['bt-instrument'],
      workspace_id: EQUIPMENT_WORKSPACE,
      unit: 'hours',
      period: 'month',
      allowance: 8,
    });
    const { api } = await open('?category=rt-instrument', world({ quotas: [stored] }));
    const part = await limit();
    expect((part.getByLabelText('Hours one person may book') as HTMLInputElement).value).toBe('8');
    fireEvent.change(part.getByLabelText('Hours one person may book'), { target: { value: '' } });
    save(part);
    const dialog = within(await screen.findByRole('dialog', { name: 'Remove the limit?' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes(api)).toEqual([]);
  });

  it('isn’t one counted in days, or one counting other categories too', async () => {
    const others = [
      quotaOut({ id: 'q-days', name: 'Days', booking_type_ids: ['bt-instrument'], unit: 'days', allowance: 3 }),
      quotaOut({
        id: 'q-both',
        name: 'Both',
        booking_type_ids: ['bt-instrument', 'bt-loan'],
        unit: 'hours',
        period: 'week',
        allowance: 4,
      }),
    ];
    await open('?category=rt-instrument', world({ quotas: others }));
    const part = await limit();
    expect((part.getByLabelText('Hours one person may book') as HTMLInputElement).value).toBe('');
  });

  it('isn’t one that only warns, or one per item: a new one is made beside them', async () => {
    const shaped = {
      booking_type_ids: ['bt-instrument'],
      workspace_id: EQUIPMENT_WORKSPACE,
      unit: 'hours' as const,
      period: 'week' as const,
    };
    const others = [
      quotaOut({ ...shaped, id: 'q-warn', name: 'Warned', allowance: 5, on_exceed: 'warn' }),
      quotaOut({ ...shaped, id: 'q-item', name: 'Per item', allowance: 6, per: 'resource' }),
    ];
    const { api } = await open('?category=rt-instrument', world({ quotas: others }));
    const part = await limit();
    const hours = part.getByLabelText('Hours one person may book') as HTMLInputElement;
    expect(hours.value).toBe('');
    fireEvent.change(hours, { target: { value: '7' } });
    save(part);
    expect(await part.findByText('Saved.')).toBeTruthy();
    expect(sent(api.requests, 'POST', '/api/v1/quotas')).toHaveLength(1);
    expect(sent(api.requests, 'PATCH', '/api/v1/quotas/q-warn')).toEqual([]);
  });

  it('shows the hours a week and the hours a month, where Advanced has set both', async () => {
    const week = quotaOut({
      id: 'q-week',
      name: 'Week',
      booking_type_ids: ['bt-instrument'],
      workspace_id: EQUIPMENT_WORKSPACE,
      unit: 'hours',
      per: 'user',
      period: 'week',
      allowance: 8,
    });
    const month = quotaOut({ ...week, id: 'q-month', name: 'Month', period: 'month', allowance: 20 });
    await open('?category=rt-instrument', world({ quotas: [week, month] }));
    const part = await section('Limit per person');
    await waitFor(() => expect(part.getAllByLabelText('Hours one person may book')).toHaveLength(2));
    const shown = part.getAllByLabelText('Hours one person may book') as HTMLInputElement[];
    expect(shown.map((field) => field.value)).toEqual(['8', '20']);
    expect(part.queryByRole('button', { name: 'Add another limit' })).toBeNull();
  });

  it('wants a number of hours above 0', async () => {
    const { api } = await open('?category=rt-instrument');
    const part = await limit();
    fireEvent.change(part.getByLabelText('Hours one person may book'), { target: { value: '0' } });
    save(part);
    expect(await part.findByText('Enter a number of hours greater than 0.')).toBeTruthy();
    expect(writes(api)).toEqual([]);
  });
});

describe('a category’s limit per group', () => {
  const limit = async () => section('Limit per group');
  const part = () => screen.getByRole('region', { name: 'Limit per group' });
  const groups = { 'GET /api/v1/principals': groupsAnswer };
  const STORED = quotaOut({
    id: 'q-group',
    name: 'Instruments per group',
    booking_type_ids: ['bt-instrument'],
    workspace_id: EQUIPMENT_WORKSPACE,
    unit: 'hours',
    per: 'group',
    group_ids: ['g-chem'],
    period: 'week',
    allowance: 40,
  });
  const HOURS = 'Hours one group may book together';

  it('is made, changed and removed beside the one per person, which stays', async () => {
    const person = quotaOut({
      ...STORED,
      id: 'q-person',
      name: 'Instruments per person',
      per: 'user',
      group_ids: [],
      allowance: 8,
    });
    const { api } = await open('?category=rt-instrument', world({ quotas: [person], more: groups }));
    let form = await limit();
    expect((form.getByLabelText(HOURS) as HTMLInputElement).value).toBe('');
    await pickGroup(part(), 'chem', 'Chemistry');
    fireEvent.change(form.getByLabelText(HOURS), { target: { value: '40' } });
    save(form);
    expect(await form.findByText('Saved.')).toBeTruthy();
    expect(sent(api.requests, 'POST', '/api/v1/quotas').map((r) => r.body)).toEqual([
      {
        workspace_id: EQUIPMENT_WORKSPACE,
        name: 'Instruments per group',
        booking_type_ids: ['bt-instrument'],
        unit: 'hours',
        per: 'group',
        group_ids: ['g-chem'],
        period: 'week',
        allowance: 40,
        on_exceed: 'reject',
      },
    ]);
    form = await limit();
    await waitFor(() => expect(chips(part())).toEqual(['Chemistry']));
    await pickGroup(part(), 'phy', 'Physics');
    save(form);
    await waitFor(() => expect(sent(api.requests, 'PATCH', '/api/v1/quotas/q-new')).toHaveLength(1));
    expect(sent(api.requests, 'PATCH', '/api/v1/quotas/q-new')[0]?.body).toEqual({ group_ids: ['g-chem', 'g-phys'] });
    form = await limit();
    await waitFor(() => expect(chips(part())).toEqual(['Chemistry', 'Physics']));
    fireEvent.change(form.getByLabelText(HOURS), { target: { value: '' } });
    save(form);
    const dialog = within(await screen.findByRole('dialog', { name: 'Remove the limit?' }));
    expect(dialog.getByText(/Then these groups can book Instruments/)).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Remove the limit' }));
    await waitFor(() => expect(sent(api.requests, 'DELETE', '/api/v1/quotas/q-new')).toHaveLength(1));
    const persons = await section('Limit per person');
    expect((persons.getByLabelText('Hours one person may book') as HTMLInputElement).value).toBe('8');
    expect(writes(api).filter(([, path]) => path?.endsWith('q-person'))).toEqual([]);
  });

  it('wants a group, and hours above 0, before anything is sent', async () => {
    const { api } = await open('?category=rt-instrument', world({ more: groups }));
    const form = await limit();
    fireEvent.change(form.getByLabelText(HOURS), { target: { value: '40' } });
    save(form);
    expect(await form.findByText('Choose at least one group.')).toBeTruthy();
    await pickGroup(part(), 'chem', 'Chemistry');
    fireEvent.change(form.getByLabelText(HOURS), { target: { value: '' } });
    save(form);
    expect(await form.findByText('Enter a number of hours greater than 0.')).toBeTruthy();
    expect(writes(api)).toEqual([]);
  });

  it('says where there is no group yet, and where to make one', async () => {
    const none = {
      'GET /api/v1/me': () => json({ user: { id: 'u-alice', groups: [] }, tenant_admin: true, permissions: ADMIN }),
      'GET /api/v1/principals': () => json([]),
      'GET /api/app/v1/organization/groups': () => json({ items: [] }),
    };
    await open('?category=rt-instrument', world({ more: none }));
    const form = await limit();
    const link = await form.findByRole('link', { name: 'Make one under Groups' });
    expect(link.getAttribute('href')).toBe('/o/a/admin/groups');
  });

  it('asks before the way to the groups drops what was entered on the page, in this form or in another', async () => {
    const none = {
      'GET /api/v1/me': () => json({ user: { id: 'u-alice', groups: [] }, tenant_admin: true, permissions: ADMIN }),
      'GET /api/v1/principals': () => json([]),
      'GET /api/app/v1/organization/groups': () => json({ items: [] }),
    };
    await open('?category=rt-instrument', world({ more: none }));
    const persons = await section('Limit per person');
    const link = async () => (await limit()).findByRole('link', { name: 'Make one under Groups' });
    const asked = () => screen.queryByRole('dialog', { name: 'Discard your changes?' });
    const typed = async () => ((await limit()).getByLabelText(HOURS) as HTMLInputElement).value;

    fireEvent.change((await limit()).getByLabelText(HOURS), { target: { value: '40' } });
    fireEvent.click(await link());
    await waitFor(() => expect(asked()).not.toBeNull());
    expect(within(asked() as HTMLElement).getByText('What you entered on this page isn’t saved.')).toBeTruthy();
    fireEvent.click(within(asked() as HTMLElement).getByRole('button', { name: 'Keep editing' }));
    await waitFor(() => expect(asked()).toBeNull());
    expect(await typed()).toBe('40');
    // A tab of its own drops nothing. (happy-dom would open it.)
    const apart = await link();
    apart.addEventListener('click', (event) => event.preventDefault(), { once: true });
    fireEvent.click(apart, { metaKey: true });
    expect(asked()).toBeNull();

    // What is saved is safe; what another form holds isn't.
    fireEvent.change(persons.getByLabelText('Hours one person may book'), { target: { value: '10' } });
    save(persons);
    await waitFor(async () => expect((await section('Limit per person')).getByText('Saved.')).toBeTruthy());
    fireEvent.change((await limit()).getByLabelText(HOURS), { target: { value: '' } });
    save(await limit());
    expect(await (await limit()).findByText('Nothing changed.')).toBeTruthy();
    const rules = await section('Bookings');
    fireEvent.click(rules.getAllByRole('checkbox')[0] as HTMLElement);
    await act(async () => new Promise((resolve) => setTimeout(resolve, 5)));
    fireEvent.click(await link());
    await waitFor(() => expect(asked()).not.toBeNull());
    fireEvent.click(within(asked() as HTMLElement).getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Limit per group' })).toBeNull());
    expect(await screen.findByRole('heading', { level: 1, name: 'Groups' })).toBeTruthy();
  });

  it('leaves for the groups at once while nothing was entered, or it was sent off', async () => {
    const none = {
      'GET /api/v1/me': () => json({ user: { id: 'u-alice', groups: [] }, tenant_admin: true, permissions: ADMIN }),
      'GET /api/v1/principals': () => json([]),
      'GET /api/app/v1/organization/groups': () => json({ items: [] }),
    };
    await open('?category=rt-instrument', world({ more: none }));
    for (const value of ['40', '']) fireEvent.change((await limit()).getByLabelText(HOURS), { target: { value } });
    save(await limit());
    expect(await (await limit()).findByText('Nothing changed.')).toBeTruthy();
    // Looking for a group that isn't there enters nothing: it's the usual way to the link.
    await userEvent.setup().type((await limit()).getByRole('combobox', { name: 'Groups' }), 'Stu');
    fireEvent.click(await (await limit()).findByRole('link', { name: 'Make one under Groups' }));
    expect(screen.queryByRole('dialog', { name: 'Discard your changes?' })).toBeNull();
    expect(await screen.findByRole('heading', { level: 1, name: 'Groups' })).toBeTruthy();
  });

  it('says that one without groups limits nobody', async () => {
    await open('?category=rt-instrument', world({ quotas: [quotaOut({ ...STORED, group_ids: [] })], more: groups }));
    const form = await limit();
    expect(await form.findByText('No groups: limits nobody')).toBeTruthy();
    expect(chips(part())).toEqual([]);
  });

  /** One of several limits, by its place in the section. */
  const nth = async (number: number) => within(await screen.findByRole('form', { name: `Limit per group ${number}` }));
  const SECOND = quotaOut({
    ...STORED,
    id: 'q-second',
    name: 'Instruments per group 2',
    group_ids: ['g-phys'],
    allowance: 20,
    created_at: '2026-02-01T00:00:00Z',
  });

  it('shows every one of them, each changed and removed by itself', async () => {
    // As the server may give them: the later one first.
    const { api } = await open('?category=rt-instrument', world({ quotas: [SECOND, STORED], more: groups }));
    const hours = async (number: number) => (await nth(number)).getByLabelText(HOURS) as HTMLInputElement;
    expect([(await hours(1)).value, (await hours(2)).value]).toEqual(['40', '20']);
    await waitFor(() => expect(chips(part())).toEqual(['Chemistry', 'Physics']));
    fireEvent.change(await hours(2), { target: { value: '25' } });
    save(await nth(2));
    await waitFor(() => expect(sent(api.requests, 'PATCH', '/api/v1/quotas/q-second')).toHaveLength(1));
    expect(sent(api.requests, 'PATCH', '/api/v1/quotas/q-second')[0]?.body).toEqual({ allowance: 25 });
    expect(await within(part()).findByText('Saved.')).toBeTruthy();
    fireEvent.change(await hours(1), { target: { value: '' } });
    save(await nth(1));
    const dialog = within(await screen.findByRole('dialog', { name: 'Remove the limit?' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Remove the limit' }));
    expect(await within(part()).findByText('The limit is removed.')).toBeTruthy();
    expect(writes(api)).toEqual([
      ['PATCH', '/api/v1/quotas/q-second'],
      ['DELETE', '/api/v1/quotas/q-group'],
    ]);
    // The other one was there before, and stays: alone, it needs no number.
    const left = within(screen.getByRole('form', { name: 'Limit per group' }));
    expect((left.getByLabelText(HOURS) as HTMLInputElement).value).toBe('25');
    await waitFor(() => expect(chips(part())).toEqual(['Physics']));
  });

  it('gets another one in a dialog, for other groups', async () => {
    const { api } = await open('?category=rt-instrument', world({ quotas: [STORED], more: groups }));
    await limit();
    fireEvent.click(await within(part()).findByRole('button', { name: 'Add another limit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Another limit per group' });
    const send = () => fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    send();
    expect(await within(dialog).findByText('Choose at least one group.')).toBeTruthy();
    expect(within(dialog).getByText('Enter a number of hours greater than 0.')).toBeTruthy();
    expect(writes(api)).toEqual([]);
    await pickGroup(dialog, 'phy', 'Physics');
    fireEvent.change(within(dialog).getByLabelText(HOURS), { target: { value: '20' } });
    send();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await within(part()).findByText('Saved.')).toBeTruthy();
    expect(sent(api.requests, 'POST', '/api/v1/quotas').map((request) => request.body)).toEqual([
      expect.objectContaining({
        name: 'Instruments per group 2',
        group_ids: ['g-phys'],
        allowance: 20,
        period: 'week',
      }),
    ]);
    expect(((await nth(2)).getByLabelText(HOURS) as HTMLInputElement).value).toBe('20');
  });

  it('offers another one only beside a first', async () => {
    await open('?category=rt-instrument', world({ more: groups }));
    const form = await limit();
    expect(form.getByLabelText(HOURS)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add another limit' })).toBeNull();
  });
});

describe('own opening hours', () => {
  it('gives a category its own, then the general ones again', async () => {
    const { api } = await open('?category=rt-instrument');
    let part = await section('Opening hours');
    fireEvent.click(part.getByRole('radio', { name: 'Its own opening hours' }));
    expect(within(part.getByRole('group', { name: 'Sunday' })).getByText('Closed.')).toBeTruthy();
    save(part);
    expect(await part.findByText('Saved.')).toBeTruthy();
    expect(sent(api.requests, 'PUT', `${PLUGIN}/categories/rt-instrument/hours`).map((r) => r.body)).toEqual([
      { weeks: WEEKS },
    ]);
    part = await section('Opening hours');
    await waitFor(() =>
      expect((part.getByRole('radio', { name: 'Its own opening hours' }) as HTMLInputElement).checked).toBe(true),
    );
    fireEvent.click(part.getByRole('radio', { name: 'The general opening hours' }));
    save(part);
    await waitFor(() =>
      expect(sent(api.requests, 'DELETE', `${PLUGIN}/categories/rt-instrument/hours`)).toHaveLength(1),
    );
  });

  it('gives a category the general ones again before its own are read', async () => {
    const { api } = await open('?category=rt-instrument');
    api.route('GET /api/v1/plugins/products/equipment/categories/{resource_type_id}/hours', unanswered);
    const part = await section('Opening hours');
    fireEvent.click(part.getByRole('radio', { name: 'Its own opening hours' }));
    save(part);
    expect(await part.findByText('Saved.')).toBeTruthy();
    fireEvent.click(part.getByRole('radio', { name: 'The general opening hours' }));
    save(part);
    await waitFor(() => expect(writes(api)).toHaveLength(2));
    expect(writes(api)).toEqual([
      ['PUT', `${PLUGIN}/categories/rt-instrument/hours`],
      ['DELETE', `${PLUGIN}/categories/rt-instrument/hours`],
    ]);
    // And its own again, which are gone by now.
    await waitFor(() => expect(part.getByText('Saved.')).toBeTruthy());
    fireEvent.click(part.getByRole('radio', { name: 'Its own opening hours' }));
    save(part);
    await waitFor(() => expect(writes(api)).toHaveLength(3));
    expect(writes(api)[2]).toEqual(['PUT', `${PLUGIN}/categories/rt-instrument/hours`]);
  });

  it('gives an item its own', async () => {
    const { api } = await open('?item=r-microscope');
    const part = await section('Opening hours');
    expect((part.getByRole('radio', { name: 'Its category’s opening hours' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(part.getByRole('radio', { name: 'Its own opening hours' }));
    fireEvent.change(within(part.getByRole('group', { name: 'Monday' })).getByLabelText('End'), {
      target: { value: '12:00' },
    });
    save(part);
    expect(await part.findByText('Saved.')).toBeTruthy();
    expect(sent(api.requests, 'PUT', `${PLUGIN}/items/r-microscope/hours`).map((r) => r.body)).toEqual([
      { weeks: [{ from: null, days: { mon: [{ start: '09:00', end: '12:00' }], tue: NINE_TO_FIVE } }] },
    ]);
  });
});

describe('an item’s settings, with a mouse', () => {
  it('open from the category’s list, take an end typed key by key and a unit from its list', async () => {
    mouse();
    vi.spyOn(window.navigator, 'languages', 'get').mockReturnValue(['en-GB']); // 24 hours, to type a time
    const { api, view } = await open('?category=rt-instrument');
    const items = await section('Items with their own limits or hours');
    await choose(items.getByRole('combobox', { name: 'Item' }), 'Microscope');
    fireEvent.click(items.getByRole('button', { name: 'Open its settings' }));
    await waitFor(() => expect(view.location()).toBe('/o/a/equipment/settings?item=r-microscope'));

    const hours = await section('Opening hours');
    fireEvent.click(await hours.findByRole('radio', { name: 'Its own opening hours' }));
    await setTime(within(hours.getByRole('group', { name: 'Monday' })).getByLabelText('End'), '12:00');
    save(hours);
    expect(await hours.findByText('Saved.')).toBeTruthy();
    expect(sent(api.requests, 'PUT', `${PLUGIN}/items/r-microscope/hours`).map((r) => r.body)).toEqual([
      { weeks: [{ from: null, days: { mon: [{ start: '09:00', end: '12:00' }], tue: NINE_TO_FIVE } }] },
    ]);

    const limits = await section('Booking limits');
    fireEvent.click(choice(limits, 'How long', 'Its own'));
    const longest = within(groupOf(limits, 'How long', 'At most'));
    await choose(longest.getByRole('combobox', { name: 'Unit' }), 'weeks');
    save(limits);
    expect(await limits.findByText('Saved.')).toBeTruthy();
    expect(sent(api.requests, 'PUT', `${PLUGIN}/items/r-microscope/rules`).map((r) => r.body)).toEqual([
      { notice: null, duration: { min: 'PT1H', max: 'P2W' } },
    ]);
  });
});

describe('a category’s items with their own', () => {
  it('lists them, and opens another item’s settings', async () => {
    const { view } = await open('?category=rt-instrument');
    const part = await section('Items with their own limits or hours');
    const old = part.getByRole('link', { name: 'Old microscope' }).closest('li') as HTMLElement;
    expect(old.textContent).toContain('own limits');
    expect(old.textContent).toContain('own opening hours');
    expect(part.queryByRole('link', { name: 'Microscope' })).toBeNull();
    fireEvent.change(part.getByLabelText('Item'), { target: { value: 'r-microscope' } });
    fireEvent.click(part.getByRole('button', { name: 'Open its settings' }));
    await waitFor(() => expect(view.location()).toBe('/o/a/equipment/settings?item=r-microscope'));
  });

  it('lists an item given its own opening hours on its page, back at the category', async () => {
    const { view } = await open('?item=r-microscope');
    const hours = await section('Opening hours');
    fireEvent.click(hours.getByRole('radio', { name: 'Its own opening hours' }));
    save(hours);
    expect(await hours.findByText('Saved.')).toBeTruthy();
    fireEvent.click(screen.getByRole('link', { name: 'Back to Instruments' }));
    await waitFor(() => expect(view.location()).toBe('/o/a/equipment/settings?category=rt-instrument'));
    const part = await section('Items with their own limits or hours');
    const microscope = (await part.findByRole('link', { name: 'Microscope' })).closest('li') as HTMLElement;
    expect(microscope.textContent).toContain('own opening hours');
    expect(microscope.textContent).not.toContain('own limits');
  });

  it('lists an item given its own limits on its page, back at the category', async () => {
    const { view } = await open('?item=r-microscope');
    const limits = await section('Booking limits');
    fireEvent.click(choice(limits, 'How long', 'Its own'));
    fireEvent.change(bound(limits, 'How long', 'At most').number, { target: { value: '3' } });
    save(limits);
    expect(await limits.findByText('Saved.')).toBeTruthy();
    fireEvent.click(screen.getByRole('link', { name: 'Back to Instruments' }));
    await waitFor(() => expect(view.location()).toBe('/o/a/equipment/settings?category=rt-instrument'));
    const part = await section('Items with their own limits or hours');
    const microscope = (await part.findByRole('link', { name: 'Microscope' })).closest('li') as HTMLElement;
    expect(microscope.textContent).toContain('own limits');
  });
});

describe('an item’s own limits', () => {
  it('follow its category until a kind gets its own, prefilled from the category’s, not another item’s', async () => {
    const { api } = await open('?item=r-microscope');
    const limits = await section('Booking limits');
    expect(choice(limits, 'How far ahead', 'Same as its category').checked).toBe(true);
    expect(choice(limits, 'How long', 'Same as its category').checked).toBe(true);
    expect(bound(limits, 'How far ahead', 'At least').number.disabled).toBe(true);
    expect(limits.queryByText(OWN_HINT)).toBeNull();
    fireEvent.click(choice(limits, 'How far ahead', 'Its own'));
    expect(limits.getByText(OWN_HINT)).toBeTruthy();
    const soonest = bound(limits, 'How far ahead', 'At least');
    const latest = bound(limits, 'How far ahead', 'At most');
    expect([soonest.number.value, soonest.unit.value, soonest.number.disabled]).toEqual(['1', 'days', false]);
    expect([latest.number.value, latest.unit.value]).toEqual(['60', 'days']);
    expect(bound(limits, 'How long', 'At least').number.disabled).toBe(true);
    fireEvent.change(soonest.number, { target: { value: '2' } });
    fireEvent.change(latest.number, { target: { value: '' } });
    save(limits);
    expect(await limits.findByText('Saved.')).toBeTruthy();
    // Its length stays its category's; its notice has no most: nothing else is written.
    expect(writes(api)).toEqual([['PUT', `${PLUGIN}/items/r-microscope/rules`]]);
    expect(sent(api.requests, 'PUT', `${PLUGIN}/items/r-microscope/rules`)[0]?.body).toEqual({
      notice: { min: 'P2D', max: null },
      duration: null,
    });
    // What is stored shows: saved again as it is, nothing is sent.
    expect(choice(limits, 'How far ahead', 'Its own').checked).toBe(true);
    expect(choice(limits, 'How long', 'Same as its category').checked).toBe(true);
    expect(bound(limits, 'How far ahead', 'At least').number.value).toBe('2');
    expect(bound(limits, 'How far ahead', 'At most').number.value).toBe('');
    save(limits);
    expect(await limits.findByText('Nothing changed.')).toBeTruthy();
    expect(sent(api.requests, 'PUT', `${PLUGIN}/items/r-microscope/rules`)).toHaveLength(1);
  });

  it('show its own, and a kind back to "Same as its category" sends none', async () => {
    const { api } = await open('?item=r-old');
    const limits = await section('Booking limits');
    expect(choice(limits, 'How far ahead', 'Its own').checked).toBe(true);
    expect(choice(limits, 'How long', 'Same as its category').checked).toBe(true);
    const soonest = bound(limits, 'How far ahead', 'At least');
    expect([soonest.number.value, soonest.unit.value]).toEqual(['2', 'hours']);
    // A bound its own rule leaves open is open: the rule replaces the category's.
    expect(bound(limits, 'How far ahead', 'At most').number.value).toBe('');
    fireEvent.click(choice(limits, 'How far ahead', 'Same as its category'));
    const category = bound(limits, 'How far ahead', 'At least');
    expect([category.number.value, category.unit.value, category.number.disabled]).toEqual(['1', 'days', true]);
    save(limits);
    expect(await limits.findByText('Saved.')).toBeTruthy();
    expect(sent(api.requests, 'PUT', `${PLUGIN}/items/r-old/rules`).map((r) => r.body)).toEqual([
      { notice: null, duration: null },
    ]);
    expect(choice(limits, 'How far ahead', 'Same as its category').checked).toBe(true);
    const read = await (await fetchType(api)).json();
    expect(read.rules).not.toContainEqual(OLD_OWN);
  });

  it('want a bound for a kind of its own', async () => {
    const { api } = await open('?item=r-microscope');
    const limits = await section('Booking limits');
    fireEvent.click(choice(limits, 'How long', 'Its own'));
    fireEvent.change(bound(limits, 'How long', 'At least').number, { target: { value: '' } });
    fireEvent.change(bound(limits, 'How long', 'At most').number, { target: { value: '' } });
    save(limits);
    expect(
      await limits.findByText('Give at least a minimum or a maximum, or choose “Same as its category”.'),
    ).toBeTruthy();
    expect(limits.getByRole('group', { name: 'How long' }).getAttribute('aria-invalid')).toBe('true');
    expect(writes(api)).toEqual([]);
  });

  it('want a maximum of at least 1', async () => {
    const { api } = await open('?item=r-microscope');
    const limits = await section('Booking limits');
    fireEvent.click(choice(limits, 'How long', 'Its own'));
    const longest = bound(limits, 'How long', 'At most');
    expect(longest.number.min).toBe('1');
    fireEvent.change(longest.number, { target: { value: '0' } });
    save(limits);
    expect(await limits.findByText(MAX_ZERO)).toBeTruthy();
    expect(writes(api)).toEqual([]);
  });

  it('send a stored year as it is stored', async () => {
    const year = { kind: 'notice', max: 'P1Y', resource_ids: ['r-old'] } as Rule;
    const { api } = await open(
      '?item=r-old',
      world({ type: { rules: [...RULES.filter((r) => r !== OLD_OWN), year] } }),
    );
    const limits = await section('Booking limits');
    expect([bound(limits, 'How far ahead', 'At most').number.value]).toEqual(['12']);
    save(limits);
    expect(await limits.findByText('Nothing changed.')).toBeTruthy();
    fireEvent.click(choice(limits, 'How long', 'Its own'));
    save(limits);
    expect(await limits.findByText('Saved.')).toBeTruthy();
    expect(sent(api.requests, 'PUT', `${PLUGIN}/items/r-old/rules`).map((r) => r.body)).toEqual([
      { notice: { min: null, max: 'P1Y' }, duration: { min: 'PT1H', max: 'P2D' } },
    ]);
  });

  it('show the category’s that refuses, not one that only warns', async () => {
    const warns = { kind: 'duration', max: 'P1D', on_violation: 'warn' } as Rule;
    await open('?item=r-microscope', world({ type: { rules: [warns, ...RULES] } }));
    const limits = await section('Booking limits');
    const longest = bound(limits, 'How long', 'At most');
    expect([longest.number.value, longest.unit.value]).toEqual(['2', 'days']);
  });

  it('say when the category holds the most rules it can', async () => {
    await open(
      '?item=r-microscope',
      world({
        more: {
          'PUT /api/v1/plugins/products/equipment/items/{resource_id}/rules': () =>
            refused(409, 'products.rules_full', { params: { max: 20 } }),
        },
      }),
    );
    const limits = await section('Booking limits');
    fireEvent.click(choice(limits, 'How long', 'Its own'));
    fireEvent.change(bound(limits, 'How long', 'At most').number, { target: { value: '3' } });
    save(limits);
    expect(
      await limits.findByText(
        'This category holds the most booking rules it can (20): give items the same limits as others, or remove some.',
      ),
    ).toBeTruthy();
  });

  it('say a warning set on it in Advanced applies in place of its category’s, and leave that kind to Advanced', async () => {
    const warned = { kind: 'duration', max: 'PT1H', resource_ids: ['r-microscope'], on_violation: 'warn' } as Rule;
    const { api } = await open('?item=r-microscope', world({ type: { rules: [...RULES, warned] } }));
    const limits = await section('Booking limits');
    const length = within(limits.getByRole('group', { name: 'How long' }));
    expect(
      length.getByText(
        'A warning set in Advanced applies to this item in place of its category’s limit: at most 1 hour. Change it there.',
      ),
    ).toBeTruthy();
    expect(choice(limits, 'How long', 'Same as its category').disabled).toBe(true);
    expect(choice(limits, 'How long', 'Its own').disabled).toBe(true);
    fireEvent.click(choice(limits, 'How far ahead', 'Its own'));
    save(limits);
    expect(await limits.findByText('Saved.')).toBeTruthy();
    const [body] = sent(api.requests, 'PUT', `${PLUGIN}/items/r-microscope/rules`).map((r) => r.body);
    expect(body).toMatchObject({ duration: null });
    expect((body as { notice: unknown }).notice).not.toBeNull();
    // The warning stays, and the item is among the category's items with limits of their own.
    const read = await (await fetchType(api)).json();
    expect(read.rules).toContainEqual(warned);
  });

  it('name the item or the category in the page’s heading, over the way back', async () => {
    const { view } = await open('?item=r-old');
    const heading = () => screen.getByRole('heading', { level: 1 });
    await waitFor(() => expect(heading().textContent).toBe('Rules and opening hours of Old microscope'));
    await waitFor(() => expect(document.title).toBe('Rules and opening hours of Old microscope · Open Scheduler'));
    fireEvent.click(screen.getByRole('link', { name: 'Back to Instruments' }));
    await waitFor(() => expect(heading().textContent).toBe('Rules and opening hours of Instruments'));
    // Another view of the page: the focus is at its start, not lost with the link.
    expect(document.activeElement).toBe(heading());
    fireEvent.click(screen.getByRole('link', { name: 'Back to Settings' }));
    await waitFor(() => expect(heading().textContent).toBe('Settings'));
    expect(document.activeElement).toBe(heading());
    expect(view.location()).toBe('/o/a/equipment/settings');
  });

  it('say when there is no such item or category', async () => {
    await open('?item=r-nothing');
    expect(await screen.findByText('There’s no such item.')).toBeTruthy();
  });
});

describe('an unknown category', () => {
  it('is said', async () => {
    await open('?category=rt-nothing');
    expect(await screen.findByText('There’s no such category.')).toBeTruthy();
  });
});

describe('the words', () => {
  it.each([
    ['?category=rt-instrument', 'en'],
    ['?category=rt-instrument', 'de'],
    ['?item=r-old', 'en'],
    ['?item=r-old', 'de'],
  ] as const)('are Equipment’s on %s (%s)', async (path, language) => {
    renderApp(`/o/a/equipment/settings${path}`, world({ language }));
    await screen.findByRole('heading', { level: 2, name: language === 'en' ? 'Booking limits' : 'Buchungsgrenzen' });
    await loaded();
    await waitFor(() => expect(screen.getAllByRole('radio').length).toBeGreaterThan(0));
    expect(forbiddenIn(pageText(document.body), language)).toEqual([]);
  });
});

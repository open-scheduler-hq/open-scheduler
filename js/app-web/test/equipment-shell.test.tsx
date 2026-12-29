/**
 * Equipment & rooms' place in the app (M10 spec §2.4, §6.3, §9): its builtin pages, its words over the elements' and
 * the library's, what its pages read together, the links that open Find & book on a day, and its times in its zone.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, TYPE } from '@formatjs/icu-messageformat-parser';
import { createRegistry, createTranslator, pluginMessages } from '@open-scheduler/core';
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useI18n } from '../src/i18n/provider';
import { forbiddenIn } from '../src/products/equipment/admin-words';
import { linkedDay, useEquipment } from '../src/products/equipment/data';
import { equipmentRegistry, equipmentWords } from '../src/products/equipment/words';
import { ShellProvider } from '../src/products/shell-data';
import { instantOf, localOf } from '../src/products/times';
import { ProductWords } from '../src/products/words';
import { page as onePage } from './admin';
import { appMessages } from './app-texts';
import {
  ADMIN,
  BORROWER,
  DESK,
  ENGINE_WORDS,
  EQUIPMENT_WORKSPACE,
  equipmentWorld,
  HANDS_OVER,
  INSTRUMENTS,
  LOANS,
  MAINTENANCE,
  ROOMS,
} from './equipment';
import { renderApp, renderTree } from './render';

vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => () => <div data-testid={name} />;
  return { Timeline: view('timeline'), BookingList: view('list'), BookingForm: view('form'), Balances: view('b') };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div data-testid="calendar" /> }));

const CORE = Object.fromEntries(
  (['en', 'de'] as const).map((language) => [
    language,
    JSON.parse(readFileSync(join(import.meta.dirname, `../../core/src/i18n/${language}.json`), 'utf8')) as Record<
      string,
      string
    >,
  ]),
) as Record<'en' | 'de', Record<string, string>>;

type Element = ReturnType<typeof parse>[number];

/** What a message shows: its literal text in every branch, an argument a space; never an argument's name or keys. */
function shownOf(elements: Element[]): string {
  return elements
    .map((element) => {
      if (element.type === TYPE.literal) return element.value;
      if ('options' in element)
        return Object.values(element.options)
          .map((option) => shownOf(option.value))
          .join(' ');
      if ('children' in element) return shownOf(element.children);
      return ' ';
    })
    .join('');
}

function argumentsOf(elements: Element[], into = new Set<string>()): Set<string> {
  for (const element of elements) {
    if ('value' in element && element.type !== 0 && typeof element.value === 'string') into.add(element.value);
    if ('options' in element) for (const option of Object.values(element.options)) argumentsOf(option.value, into);
    if ('children' in element) argumentsOf(element.children, into);
  }
  return into;
}

beforeEach(() => window.localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('the builtin pages', () => {
  it.each([
    ['/o/a/equipment', 'Find & book'],
    ['/o/a/equipment/bookings', 'My bookings'],
    ['/o/a/equipment/desk', 'Today at the desk'],
  ])('draws %s', async (path, title) => {
    renderApp(path, equipmentWorld({ held: DESK }));
    expect(await screen.findByRole('heading', { level: 1, name: title })).toBeTruthy();
  });

  it('shows no “Today at the desk” to a borrower, and the page isn’t theirs', async () => {
    const app = renderApp('/o/a/equipment', equipmentWorld({ held: BORROWER }));
    const nav = await screen.findByRole('navigation', { name: 'Navigation' });
    expect(await within(nav).findByRole('link', { name: 'Find & book' })).toBeTruthy();
    expect(within(nav).getByRole('link', { name: 'My bookings' })).toBeTruthy();
    expect(within(nav).queryByRole('link', { name: 'Today at the desk' })).toBeNull();
    app.unmount();
    renderApp('/o/a/equipment/desk', equipmentWorld({ held: BORROWER }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeTruthy();
  });

  it('shows “Today at the desk” to desk staff', async () => {
    renderApp('/o/a/equipment', equipmentWorld({ held: DESK }));
    const nav = await screen.findByRole('navigation', { name: 'Navigation' });
    expect(await within(nav).findByRole('link', { name: 'Today at the desk' })).toBeTruthy();
  });

  it('opens Find & book for a link to a day', async () => {
    const app = renderApp(`/o/a/w/${EQUIPMENT_WORKSPACE}?view=timeline&date=2027-01-11`, equipmentWorld());
    await waitFor(() => expect(app.location()).toBe('/o/a/equipment?date=2027-01-11'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Find & book' })).toBeTruthy();
  });

  it('draws in German', async () => {
    renderApp('/o/a/equipment/desk', equipmentWorld({ held: DESK, language: 'de' }));
    expect(await screen.findByRole('heading', { level: 1 })).toBeTruthy();
  });
});

describe('linkedDay', () => {
  it.each([
    ['?date=2027-01-11', '2027-01-11'],
    ['?view=timeline&date=2027-03-28', '2027-03-28'],
    ['', null],
    ['?date=11.01.2027', null],
    ['?date=2027-02-30', null],
    ['?date=2027-1-1', null],
  ])('reads %s as %s', (search, day) => {
    expect(linkedDay(search)).toBe(day);
  });
});

describe('Equipment’s words', () => {
  const server = { names: new Set<string>(), messages: {} } as unknown as Parameters<typeof pluginMessages>[1];

  it('go over the registry’s own, which still gives everything else, also what is added later', () => {
    const base = createRegistry();
    const forked = equipmentRegistry(base);
    base.add('toolbarActions', { id: 'x', plugin: 'demo', label: 'X', run: () => undefined });
    expect(forked.list('toolbarActions').map((item) => item.id)).toEqual(['x']);
    for (const [language, text] of [
      ['en', 'Items'],
      ['de', 'Gegenstände'],
    ] as const) {
      const translator = createTranslator(language, { messages: pluginMessages(forked, server, language) });
      expect(translator.t('ui.form.resources')).toBe(text);
    }
    expect(equipmentRegistry(base)).toBe(forked); // the same one each time, so the elements don't start over
  });

  it.each(['en', 'de'] as const)('replace existing %s texts, with arguments those have', (language) => {
    const words = equipmentWords(language);
    expect(Object.keys(words).length).toBeGreaterThan(15);
    for (const [code, text] of Object.entries(words)) {
      const original = { ...CORE[language], ...appMessages[language] }[code];
      expect(original, code).toBeDefined();
      const known = argumentsOf(parse(original ?? ''));
      expect(
        [...argumentsOf(parse(text))].filter((name) => !known.has(name)),
        code,
      ).toEqual([]);
    }
  });

  it('have the same codes in both languages', () => {
    expect(Object.keys(equipmentWords('de')).sort()).toEqual(Object.keys(equipmentWords('en')).sort());
  });

  it.each(['en', 'de'] as const)('and its %s texts never use the engine’s', (language) => {
    const texts = Object.entries(appMessages[language]).filter(([key]) => key.startsWith('app.equipment.'));
    expect(texts.length).toBeGreaterThan(15);
    // An ICU argument's name (`{resource_name}`) isn't shown.
    const found = texts.filter(([, text]) => ENGINE_WORDS.test(text.replace(/\{\w+(, \w+)*/g, '')));
    expect(found).toEqual([]);
  });

  it.each(['en', 'de'] as const)('leave no refusal of a series saying an engine word in %s', (language) => {
    // Equipment books an item or a room again and again: each `series.*` code, as the Equipment registry gives it.
    const said: Record<string, string> = Object.assign(
      {},
      CORE[language],
      ...pluginMessages(equipmentRegistry(createRegistry()), server, language),
    );
    const codes = Object.keys(CORE.en).filter((code) => code.startsWith('series.'));
    expect(codes.length).toBeGreaterThan(5);
    const found = codes.flatMap((code) => {
      const words = forbiddenIn(shownOf(parse(said[code] ?? '')), language);
      return words.length > 0 ? [`${code}: ${words.join(', ')}`] : [];
    });
    expect(found).toEqual([]);
  });

  it('say "Einweisung" in German, as the plugin’s own texts do', () => {
    const texts = Object.entries(appMessages.de).filter(([key]) => key.startsWith('app.equipment.'));
    expect(texts.filter(([, text]) => /qualifikation/i.test(text))).toEqual([]);
  });

  it('are what a booking of Equipment says on its own page', async () => {
    renderTree(
      '/o/a/equipment',
      equipmentWorld(),
      <ShellProvider organization="a">
        <ProductWords workspace={EQUIPMENT_WORKSPACE}>
          <Said code="app.booking.resources" />
        </ProductWords>
      </ShellProvider>,
    );
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Item'));
  });
});

function Said(props: { code: string }) {
  const { t } = useI18n();
  return <output>{t(props.code)}</output>;
}

function Probe() {
  const equipment = useEquipment(EQUIPMENT_WORKSPACE);
  return <output>{equipment.data ? JSON.stringify(equipment.data) : 'reading'}</output>;
}

describe('useEquipment', () => {
  const read = async () => {
    await waitFor(() => expect(screen.getByRole('status').textContent).not.toBe('reading'));
    return JSON.parse(screen.getByRole('status').textContent ?? '');
  };

  it('reads the zone, the categories with their types’ steps, the sites and what the person may do', async () => {
    renderTree('/o/a/equipment', equipmentWorld({ held: DESK }), <Probe />);
    const categories = [
      {
        id: 'rt-instrument',
        name: 'Instruments',
        bookingType: 'bt-instrument',
        preset: 'instrument',
        minuteStep: 30,
        handover: 'staff',
        qualificationRequired: true,
        approval: true,
        archived: false,
        ahead: [],
        fieldDefs: [],
        calendarId: null,
      },
      {
        id: 'rt-loan',
        name: 'Loan items',
        bookingType: 'bt-loan',
        preset: 'loan',
        minuteStep: 30,
        handover: 'staff',
        qualificationRequired: false,
        approval: false,
        archived: false,
        ahead: [],
        fieldDefs: [],
        calendarId: null,
      },
      {
        id: 'rt-room',
        name: 'Meeting rooms',
        bookingType: 'bt-room',
        preset: 'room',
        minuteStep: 15,
        handover: 'none',
        qualificationRequired: false,
        approval: false,
        archived: false,
        ahead: [],
        fieldDefs: [],
        calendarId: null,
      },
    ];
    expect(await read()).toEqual({
      zone: 'Europe/Berlin',
      categories,
      allCategories: categories,
      sites: [
        { id: 'n-main', label: 'Main' },
        { id: 'n-north', label: 'North' },
      ],
      maintenanceType: 'bt-maintenance',
      places: { 'r-microscope': ['Main', 'Lab'], 'r-laptop': ['Main'], 'r-ada': [] },
      requiredItems: ['r-laptop'],
      can: { desk: true, forOthers: true, outage: true, admin: false },
    });
  });

  it('leaves out a category whose way of booking is archived or a prototype: nothing books it', async () => {
    const world = equipmentWorld({
      held: DESK,
      more: {
        'GET /api/v1/booking-types': () =>
          onePage([INSTRUMENTS, { ...LOANS, archived: true }, { ...ROOMS, prototype: true }, MAINTENANCE]),
      },
    });
    renderTree('/o/a/equipment', world, <Probe />);
    const data = await read();
    expect(data.categories.map((category: { id: string }) => category.id)).toEqual(['rt-instrument']);
    // The admin's pages still show them, as archived.
    expect(
      data.allCategories.map((category: { id: string; archived: boolean }) => [category.id, category.archived]),
    ).toEqual([
      ['rt-instrument', false],
      ['rt-loan', true],
      ['rt-room', true],
    ]);
  });

  it('lets a borrower do nothing of it, and an admin all', async () => {
    const borrower = renderTree('/o/a/equipment', equipmentWorld({ held: BORROWER }), <Probe />);
    expect((await read()).can).toEqual({ desk: false, forOthers: false, outage: false, admin: false });
    borrower.unmount();
    renderTree('/o/a/equipment', equipmentWorld({ held: ADMIN }), <Probe />);
    expect((await read()).can).toEqual({ desk: true, forOthers: true, outage: true, admin: true });
  });

  it.each([
    ['only hands items over', HANDS_OVER, { desk: true, forOthers: false }],
    ['only books for others', [...BORROWER, 'booking.book_any'], { desk: false, forOthers: false }],
    ['does both', [...HANDS_OVER, 'booking.book_any'], { desk: true, forOthers: true }],
  ])('lets someone who %s offer that much', async (_, held, can) => {
    renderTree('/o/a/equipment', equipmentWorld({ held }), <Probe />);
    expect((await read()).can).toEqual({ ...can, outage: false, admin: false });
  });
});

describe('times in Equipment’s zone', () => {
  const BERLIN = 'Europe/Berlin';
  const NY = 'America/New_York';
  const ZONE = process.env.TZ;

  beforeEach(() => {
    process.env.TZ = 'Asia/Tokyo'; // the browser's zone never shows through
  });

  afterEach(() => {
    process.env.TZ = ZONE;
  });

  it.each([
    ['2027-01-11', '09:00', BERLIN, '2027-01-11T08:00:00.000Z'],
    ['2027-07-12', '09:00', BERLIN, '2027-07-12T07:00:00.000Z'],
    ['2027-01-11', '00:00', NY, '2027-01-11T05:00:00.000Z'],
    // The hour Berlin skips: 02:30 is read as 03:00, the next time that exists.
    ['2027-03-28', '02:30', BERLIN, '2027-03-28T01:00:00.000Z'],
    ['2027-03-28', '02:00', BERLIN, '2027-03-28T01:00:00.000Z'],
    ['2027-03-28', '03:00', BERLIN, '2027-03-28T01:00:00.000Z'],
    ['2027-03-14', '02:15', NY, '2027-03-14T07:00:00.000Z'],
    // A time that happens twice: the first.
    ['2027-10-31', '02:30', BERLIN, '2027-10-31T00:30:00.000Z'],
  ])('reads %s %s in %s as %s', (day, time, zone, instant) => {
    expect(instantOf(day, time, zone)).toBe(instant);
  });

  it.each([
    ['2027-01-11T08:00:00.000Z', BERLIN, { day: '2027-01-11', time: '09:00' }],
    ['2027-03-28T01:00:00Z', BERLIN, { day: '2027-03-28', time: '03:00' }],
    ['2027-10-31T01:30:00Z', BERLIN, { day: '2027-10-31', time: '02:30' }],
    ['2027-01-11T04:59:00Z', NY, { day: '2027-01-10', time: '23:59' }],
  ])('shows %s in %s as %o', (instant, zone, local) => {
    expect(localOf(instant, zone)).toEqual(local);
  });

  it('refuses what isn’t a day or a time', () => {
    expect(() => instantOf('11.01.2027', '09:00', BERLIN)).toThrow();
    expect(() => instantOf('2027-01-11', '9 am', BERLIN)).toThrow();
    expect(() => instantOf('2027-01-11', '24:00', BERLIN)).toThrow();
  });
});

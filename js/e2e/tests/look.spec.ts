/**
 * The elements' look (M11 spec §4): corners, the height and edges of controls, the text on the accent and the bars'
 * look are optional `--os-*` properties. A page that sets none sees what it saw before they came: the values below
 * were read from the elements then. Set on an element's tag, each reaches its parts, and a form a view opens takes its
 * view's, the colours too.
 */
import { expect, type Locator, type Page, test } from '@playwright/test';
import { box, open, openForm, openPage, sheet, THIS_WEEK } from './helpers';

const CALENDAR_WEEK = 'view=week&date=2026-12-14&resources=';
const BALANCES_DAY = 'date=2026-02-01';

/**
 * What `target` or a pseudo-element of it shows, once nothing on it moves: `corner | border | ground | text`, then its
 * least height where it has one. Colours are `#rrggbbaa`, whatever notation the stylesheet mixed them in.
 */
function part(target: Locator, pseudo?: string): Promise<string> {
  return target.first().evaluate(async (element, pseudo) => {
    await Promise.allSettled(element.getAnimations({ subtree: true }).map((animation) => animation.finished));
    const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const hex = (color: string): string => {
      if (!canvas) throw new Error('no canvas');
      canvas.clearRect(0, 0, 1, 1);
      canvas.fillStyle = color;
      canvas.fillRect(0, 0, 1, 1);
      return `#${[...canvas.getImageData(0, 0, 1, 1).data].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
    };
    const style = getComputedStyle(element, pseudo);
    const border = `${style.borderTopWidth} ${style.borderTopStyle} ${hex(style.borderTopColor)}`;
    const least = ['auto', '0px'].includes(style.minHeight) ? [] : [style.minHeight];
    return [style.borderTopLeftRadius, border, hex(style.backgroundColor), hex(style.color), ...least].join(' | ');
  }, pseudo);
}

/** A page's rule on an element's tag. */
async function dress(page: Page, element: string, look: Record<string, string>): Promise<void> {
  const lines = Object.entries(look).map(([name, value]) => `${name}: ${value};`);
  await page.addStyleTag({ content: `${element} { ${lines.join(' ')} }` });
}

async function setTheme(page: Page, element: string, theme: string): Promise<void> {
  await page.locator(element).evaluate((node, value) => node.setAttribute('theme', value), theme);
}

/** Opens one of the demo's other pages, signed in as Alice, and shows its element in `theme`. */
async function openAs(page: Page, path: string, element: string, ready: string, theme: string): Promise<void> {
  await openPage(page, path, `locale=en&${path.endsWith('calendar') ? CALENDAR_WEEK : BALANCES_DAY}`, 'Alice', element);
  await expect(page.locator(`${element} ${ready}`).first()).toBeVisible();
  await setTheme(page, element, theme);
}

const timeline = (page: Page, inner: string) => page.locator(`os-timeline ${inner}`);

/** The first row's height, as the browser lays it out. */
const rowHeight = async (page: Page, element = 'os-timeline') =>
  (await box(page.locator(`${element} .b-grid-row`).first())).height;

/** A bar of the workspace's own, at rest and hovered, the edge at its start, and the row it's in. */
async function barLook(page: Page) {
  const bar = timeline(page, '.b-sch-event-wrap:not(.b-released) .b-sch-event').first();
  await page.mouse.move(2, 2);
  const rest = await part(bar);
  const edge = await bar.evaluate((element) => getComputedStyle(element).boxShadow);
  const { x, height } = await box(bar);
  const room = Math.round((await box(bar.locator('.b-sch-event-content'))).x - x); // from the bar's start to its name
  await bar.hover();
  const hovered = await part(bar);
  await page.mouse.move(2, 2);
  return { rest, hovered, edge, room, height, row: await rowHeight(page) };
}

/** The timeline's toolbar and filter panel, a bar's menu and a dialog a plugin opens. */
async function controlsLook(page: Page) {
  const button = await part(timeline(page, '[name="today"]'));
  const picker = await part(timeline(page, '.os-controls select'));
  await timeline(page, '[name="filter"]').click();
  const panel = await part(timeline(page, '.os-filter-panel'));
  const group = await part(timeline(page, '.os-filter-panel fieldset'));
  const search = await part(timeline(page, '.os-filter-panel [type="search"]'));
  await page.keyboard.press('Escape');

  await timeline(page, '.b-sch-event').first().click({ button: 'right' });
  const menu = await part(timeline(page, '.b-menu'));
  await page.keyboard.press('Escape');

  await page.locator('os-timeline').evaluate((element) => {
    void (element as HTMLElement & { dialog(options: unknown): Promise<unknown> }).dialog({
      title: 'Name',
      body: document.createElement('input'),
      actions: [
        { id: 'back', text: 'Back' },
        { id: 'save', text: 'Save', primary: true },
      ],
    });
  });
  const looks = {
    button,
    picker,
    panel,
    group,
    search,
    menu,
    dialog: await part(timeline(page, '.os-dialog')),
    typed: await part(timeline(page, '.os-dialog-body input')),
    back: await part(timeline(page, '.os-dialog-action')),
    primary: await part(timeline(page, '.os-dialog-primary')),
  };
  await page.keyboard.press('Escape');
  await expect(timeline(page, '.os-dialog')).toHaveCount(0);
  return looks;
}

/** The booking form in `sheet`, with Bryntum's date field, which draws its border on a layer of its own. */
async function formLook(form: Locator) {
  const date = form.locator('.osf-date .b-field-inner');
  await form.page().mouse.move(2, 2);
  return {
    form: await part(form),
    text: await part(form.locator('[name="description"]')),
    choice: await part(form.locator('select')),
    list: await part(form.locator('.osf-list')),
    date: await part(date),
    dateBorder: (await part(date, '::before')).split(' | ')[1],
    save: await part(form.locator('.osf-primary')),
    close: await part(form.locator('.osf-buttons button:not(.osf-primary)')),
  };
}

/** The list's row and its columns' filter fields, a calendar's entry in the week view, and a balance's card. */
async function otherLooks(page: Page, theme: string, look: Record<string, string> = {}) {
  await openAs(page, '/demo/list', 'os-list', '.b-grid-row', theme);
  await dress(page, 'os-list', look);
  if (look['--os-row-height']) await expect.poll(() => rowHeight(page, 'os-list')).not.toBe(45);
  const filter = page.locator('os-list .b-filter-bar-field .b-field-inner');
  const list = {
    row: await rowHeight(page, 'os-list'),
    filter: await part(filter),
    filterBorder: (await part(filter, '::before')).split(' | ')[1],
  };
  await page.request.post('/demo/logout');

  await openAs(page, '/demo/calendar', 'os-calendar', '.b-cal-event-body', theme);
  await dress(page, 'os-calendar', look);
  const entry = page.locator('os-calendar .b-cal-event-body').first();
  await page.mouse.move(2, 2);
  const rest = await part(entry);
  const edge = await entry.evaluate((element) => getComputedStyle(element).borderInlineStartWidth);
  await entry.hover();
  const calendar = { rest, hovered: await part(entry), edge };
  await page.request.post('/demo/logout');

  await openAs(page, '/demo/balances', 'os-balances', '.osb-row', theme);
  await dress(page, 'os-balances', look);
  return { list, calendar, card: await part(page.locator('os-balances .osb-row')) };
}

/** What the elements showed before any of the properties came, in light and dark. */
const BEFORE = {
  light: {
    bar: {
      rest: '7px | 0px none #163b8dff | #e0e9fcff | #112d6aff',
      hovered: '7px | 0px none #163b8dff | #bed0f9ff | #112d6aff',
      edge: 'none',
      room: 4,
      height: 39,
      row: 60,
    },
    controls: {
      button: '6px | 1px solid #c4c4c4ff | #ffffffff | #1f1f1fff | 32px',
      picker: '6px | 1px solid #c4c4c4ff | #ffffffff | #1f1f1fff | 32px',
      panel: '6px | 1px solid #d0d7deff | #ffffffff | #1f1f1fff',
      group: '4px | 1px solid #d0d7deff | #00000000 | #1f1f1fff',
      search: '0px | 2px inset #767676ff | #ffffffff | #000000ff | 28px',
      menu: '8.4px | 0px none #1a1a1aff | #ffffffff | #1a1a1aff | 28px',
      dialog: '8px | 1px solid #c4c4c4ff | #ffffffff | #1f1f1fff',
      typed: '0px | 2px inset #767676ff | #ffffffff | #000000ff',
      back: '6px | 1px solid #c4c4c4ff | #ffffffff | #1f1f1fff | 32px',
      primary: '6px | 1px solid #1f6febff | #1f6febff | #ffffffff | 32px',
    },
    sheet: '8px | 1px solid #c4c4c4ff | #ffffffff | #1f1f1fff',
    form: {
      form: '0px | 0px none #1f1f1fff | #00000000 | #1f1f1fff',
      text: '4px | 1px solid #c4c4c4ff | #ffffffff | #1f1f1fff | 32px',
      choice: '4px | 1px solid #c4c4c4ff | #ffffffff | #1f1f1fff | 32px',
      list: '4px | 1px solid #c4c4c4ff | #00000000 | #1f1f1fff',
      date: '8.4px | 0px none #1e88e5ff | #ffffffff | #1e88e5ff',
      dateBorder: '1px solid #ccccccff',
      save: '4px | 1px solid #1f6febff | #1f6febff | #ffffffff | 32px',
      close: '4px | 1px solid #c4c4c4ff | #ffffffff | #1f1f1fff | 32px',
    },
    others: {
      list: {
        row: 45,
        filter: '8.4px | 0px none #1e88e5ff | #ffffffff | #1e88e5ff',
        filterBorder: '1px solid #ccccccff',
      },
      calendar: {
        rest: '5px | 0px none #112d6aff | #e9effdff | #112d6aff',
        hovered: '5px | 0px none #112d6aff | #d3e0fbff | #112d6aff',
        edge: '4px',
      },
      card: '6px | 1px solid #c4c4c4ff | #ffffffff | #1f1f1fff',
    },
  },
  dark: {
    bar: {
      rest: '7px | 0px none #7ca1f3ff | #202d48ff | #9db9f6ff',
      hovered: '7px | 0px none #7ca1f3ff | #213a71ff | #9db9f6ff',
      edge: 'none',
      room: 4,
      height: 39,
      row: 60,
    },
    controls: {
      button: '6px | 1px solid #4a4a4aff | #242424ff | #e8e8e8ff | 32px',
      picker: '6px | 1px solid #4a4a4aff | #242424ff | #e8e8e8ff | 32px',
      panel: '6px | 1px solid #3a3f45ff | #242424ff | #e8e8e8ff',
      group: '4px | 1px solid #3a3f45ff | #00000000 | #e8e8e8ff',
      search: '0px | 2px inset #858585ff | #3b3b3bff | #ffffffff | 28px',
      menu: '8.4px | 0px none #e8e8e8ff | #252525ff | #e8e8e8ff | 28px',
      dialog: '8px | 1px solid #4a4a4aff | #242424ff | #e8e8e8ff',
      typed: '0px | 2px inset #858585ff | #3b3b3bff | #ffffffff',
      back: '6px | 1px solid #4a4a4aff | #242424ff | #e8e8e8ff | 32px',
      primary: '6px | 1px solid #1f6febff | #1f6febff | #ffffffff | 32px',
    },
    sheet: '8px | 1px solid #4a4a4aff | #242424ff | #e8e8e8ff',
    form: {
      form: '0px | 0px none #e8e8e8ff | #1a1a1aff | #e8e8e8ff',
      text: '4px | 1px solid #4a4a4aff | #242424ff | #e8e8e8ff | 32px',
      choice: '4px | 1px solid #4a4a4aff | #242424ff | #e8e8e8ff | 32px',
      list: '4px | 1px solid #4a4a4aff | #00000000 | #e8e8e8ff',
      date: '8.4px | 0px none #1e88e5ff | #1a1a1aff | #1e88e5ff',
      dateBorder: '1px solid #474747ff',
      save: '4px | 1px solid #1f6febff | #1f6febff | #ffffffff | 32px',
      close: '4px | 1px solid #4a4a4aff | #242424ff | #e8e8e8ff | 32px',
    },
    others: {
      list: {
        row: 45,
        filter: '8.4px | 0px none #1e88e5ff | #1a1a1aff | #1e88e5ff',
        filterBorder: '1px solid #474747ff',
      },
      calendar: {
        rest: '5px | 0px none #9db9f6ff | #202633ff | #9db9f6ff',
        hovered: '5px | 0px none #9db9f6ff | #202d48ff | #9db9f6ff',
        edge: '4px',
      },
      card: '6px | 1px solid #4a4a4aff | #242424ff | #e8e8e8ff',
    },
  },
};

for (const theme of ['light', 'dark'] as const) {
  test(`a page that sets none of the look’s properties sees the elements as before, ${theme}`, async ({ page }) => {
    const { others, ...before } = BEFORE[theme];
    await open(page, THIS_WEEK);
    await setTheme(page, 'os-timeline', theme);
    const bar = await barLook(page);
    const controls = await controlsLook(page);
    const form = await openForm(page, timeline(page, '.b-sch-event').first());
    expect({ bar, controls, sheet: await part(sheet(page)), form: await formLook(form) }).toEqual(before);
    await page.request.post('/demo/logout');
    expect(await otherLooks(page, theme)).toEqual(others);
  });
}

/** Every property of the look, each with a value no part shows by itself. */
const LOOK = {
  '--os-radius': '3px',
  '--os-control-height': '40px',
  '--os-control-border': '#010203',
  '--os-field': '#fff8e1',
  '--os-accent-text': '#ffee00',
  '--os-row-height': '48px',
  '--os-bar-radius': '2px',
  '--os-bar-tint': '50%',
  '--os-bar-edge': '5px',
};

test('set on an element’s tag, each property of the look reaches its parts', async ({ page }) => {
  await open(page, THIS_WEEK);
  await dress(page, 'os-timeline', LOOK);
  await expect.poll(() => rowHeight(page)).toBe(48);
  const bar = await barLook(page);
  // Half the type's colour, and two thirds of it hovered; the bar is the row less its margins and its line.
  expect(bar).toEqual({
    rest: '2px | 0px none #163b8dff | #92b1f5ff | #112d6aff',
    hovered: '2px | 0px none #163b8dff | #6f98f2ff | #112d6aff',
    edge: expect.stringMatching(/ 5px 0px 0px 0px inset$/),
    room: 9,
    height: 27,
    row: 48,
  });
  expect(await controlsLook(page)).toEqual({
    button: '3px | 1px solid #010203ff | #ffffffff | #1f1f1fff | 40px',
    picker: '3px | 1px solid #010203ff | #fff8e1ff | #1f1f1fff | 40px',
    panel: '3px | 1px solid #d0d7deff | #ffffffff | #1f1f1fff',
    group: '3px | 1px solid #d0d7deff | #00000000 | #1f1f1fff',
    search: '3px | 1px solid #010203ff | #fff8e1ff | #1f1f1fff | 40px',
    menu: '3px | 0px none #1a1a1aff | #ffffffff | #1a1a1aff | 28px',
    dialog: '3px | 1px solid #c4c4c4ff | #ffffffff | #1f1f1fff',
    typed: '3px | 1px solid #010203ff | #fff8e1ff | #1f1f1fff | 40px',
    back: '3px | 1px solid #010203ff | #ffffffff | #1f1f1fff | 40px',
    primary: '3px | 1px solid #1f6febff | #1f6febff | #ffee00ff | 40px',
  });
  const form = await openForm(page, timeline(page, '.b-sch-event').first());
  expect(await part(sheet(page))).toBe('3px | 1px solid #c4c4c4ff | #ffffffff | #1f1f1fff');
  expect(await formLook(form)).toEqual({
    form: '0px | 0px none #1f1f1fff | #00000000 | #1f1f1fff',
    text: '3px | 1px solid #010203ff | #fff8e1ff | #1f1f1fff | 40px',
    choice: '3px | 1px solid #010203ff | #fff8e1ff | #1f1f1fff | 40px',
    list: '3px | 1px solid #010203ff | #fff8e1ff | #1f1f1fff',
    date: '3px | 0px none #1e88e5ff | #fff8e1ff | #1e88e5ff',
    dateBorder: '1px solid #010203ff',
    save: '3px | 1px solid #1f6febff | #1f6febff | #ffee00ff | 40px',
    close: '3px | 1px solid #010203ff | #ffffffff | #1f1f1fff | 40px',
  });
  for (const field of ['.osf-date .b-field-inner', '.osf-clock .b-field-inner'])
    expect((await box(form.locator(field).first())).height, field).toBe(40);
  await page.request.post('/demo/logout');

  expect(await otherLooks(page, 'light', LOOK)).toEqual({
    list: { row: 48, filter: '3px | 0px none #1e88e5ff | #fff8e1ff | #1e88e5ff', filterBorder: '1px solid #010203ff' },
    calendar: {
      rest: '2px | 0px none #112d6aff | #92b1f5ff | #112d6aff',
      hovered: '2px | 0px none #112d6aff | #6f98f2ff | #112d6aff',
      edge: '5px',
    },
    card: '3px | 1px solid #c4c4c4ff | #ffffffff | #1f1f1fff',
  });
});

/** The colours an element sets on itself, each with a value of the page's. */
const COLOURS = {
  '--os-background': '#101418',
  '--os-text': '#f0e0d0',
  '--os-text-muted': '#a09080',
  '--os-surface': '#182028',
  '--os-surface-hover': '#203040',
  '--os-line': '#405060',
  '--os-toolbar-background': '#0c1014',
  '--os-toolbar-line': '#304050',
  '--os-error-text': '#ff8080',
  '--os-warning-text': '#ffc060',
};

test('a form a timeline opens takes the timeline’s colours, and its light or dark', async ({ page }) => {
  await open(page, THIS_WEEK);
  // As a page does whose own switch, not the system, says dark: the system is light here.
  await setTheme(page, 'os-timeline', 'auto');
  await dress(page, 'os-timeline', { 'color-scheme': 'dark', ...COLOURS });
  const form = await openForm(page, timeline(page, '.b-sch-event').first());
  const taken = await form.evaluate((element, names) => {
    const style = getComputedStyle(element);
    return {
      scheme: style.colorScheme,
      colours: Object.fromEntries(names.map((name) => [name, style.getPropertyValue(name).trim()])),
    };
  }, Object.keys(COLOURS));
  expect(taken).toEqual({ scheme: 'dark', colours: COLOURS });
  expect(await formLook(form)).toMatchObject({
    form: '0px | 0px none #f0e0d0ff | #101418ff | #f0e0d0ff',
    text: '4px | 1px solid #405060ff | #182028ff | #f0e0d0ff | 32px',
    close: '4px | 1px solid #405060ff | #182028ff | #f0e0d0ff | 32px',
  });
});

test('rows follow --os-row-height as it changes, and are as high as before without it', async ({ page }) => {
  await page.addInitScript(() => {
    const style = document.createElement('style');
    style.id = 'rows';
    style.textContent = 'os-timeline, os-list { --os-row-height: 72px; }';
    document.addEventListener('DOMContentLoaded', () => document.head.append(style));
  });
  const say = (css: string) => page.locator('#rows').evaluate((style, text) => (style.textContent = text), css);
  await open(page, THIS_WEEK);
  expect(await rowHeight(page)).toBe(72); // from the first paint, not after a jump
  await say('os-timeline { --os-row-height: 3em; }'); // 14 px type
  await expect.poll(() => rowHeight(page)).toBe(42);
  // Out of sight a row has no height to measure; it's the same one after.
  await say('os-timeline { --os-row-height: 3em; display: none; }');
  await say('os-timeline { --os-row-height: 3em; }');
  await expect.poll(() => rowHeight(page)).toBe(42);
  await say('');
  await expect.poll(() => rowHeight(page)).toBe(60);

  await page.goto('/demo/list?locale=en');
  await expect(page.locator('os-list .b-grid-row').first()).toBeVisible();
  expect(await rowHeight(page, 'os-list')).toBe(72);
  await say('');
  await expect.poll(() => rowHeight(page, 'os-list')).toBe(45);
});

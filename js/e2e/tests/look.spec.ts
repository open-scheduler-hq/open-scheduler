/**
 * The elements' look (M11 spec §4): corners, the height and edges of controls, the text on the accent and the bars'
 * look are optional `--os-*` properties. A page that sets none sees what it saw before they came: the values below
 * were read from the elements then. Set on an element's tag, each reaches its parts, and a form a view opens takes its
 * view's, the colours too.
 *
 * In all three browsers (playwright.config.ts): each draws fields and lists of choices in a way of its own where a page
 * says nothing.
 */
import { expect, type Locator, type Page, test } from '@playwright/test';
import { booked, box, center, dressedFrom, open, openForm, openPage, sheet, THIS_WEEK } from './helpers';

/** The elements as the demo page has them, for what a page registers. */
const BUNDLE = '/elements/os-elements.js';
const CALENDAR_WEEK = 'view=week&date=2026-12-14&resources=';
const BALANCES_DAY = 'date=2026-02-01';

interface Which {
  /** A pseudo-element of the target instead of itself. */
  pseudo?: string;
  /** What the browser would draw in the target's place if nothing were said of it. */
  untouched?: boolean;
}

/**
 * What `target` or a pseudo-element of it shows, once nothing on it moves: `corner | border | ground | text`, then its
 * least height where it has one. Colours are `#rrggbbaa`, whatever notation the stylesheet mixed them in.
 */
function part(target: Locator, which: Which = {}): Promise<string> {
  return target.first().evaluate(async (found, { pseudo, untouched }) => {
    const element = untouched ? (found.cloneNode() as HTMLElement) : found;
    if (untouched) {
      (element as HTMLElement).style.all = 'revert';
      found.after(element);
    }
    // What is around it too: a colour is inherited, and WebKit starts a part's own change again once its parent's ends.
    const moving = () => {
      const found = element.getAnimations({ subtree: true });
      for (let at: Element | null = element; at; ) {
        const root = at.getRootNode();
        at = at.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
        found.push(...(at?.getAnimations() ?? []));
      }
      const ends = (animation: Animation) => animation.effect?.getComputedTiming().endTime !== Number.POSITIVE_INFINITY;
      return found.filter((animation) => animation.playState === 'running' && ends(animation));
    };
    // Until a frame passes with nothing moving: WebKit shows a change's last step a moment longer than the change runs.
    for (let still = false; !still; still = moving().length === 0) {
      await Promise.allSettled(moving().map((animation) => animation.finished));
      await new Promise(requestAnimationFrame);
    }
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
    const look = [style.borderTopLeftRadius, border, hex(style.backgroundColor), hex(style.color), ...least];
    if (untouched) element.remove();
    return look.join(' | ');
  }, which);
}

/** The ground alone. */
const ground = async (target: Locator) => (await part(target)).split(' | ')[2];

/** A control's padding, and its height in pixels: its least height is no more than that, as its text may need more. */
function size(target: Locator): Promise<string> {
  return target.first().evaluate((element) => {
    const height = Math.round(element.getBoundingClientRect().height * 10) / 10;
    return `${getComputedStyle(element).padding} | ${height}`;
  });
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

/** The first row's height, as the browser lays it out, to a hundredth: Firefox makes 59.99997 of 60 further down. */
const rowHeight = async (page: Page, element = 'os-timeline') =>
  Math.round((await box(page.locator(`${element} .b-grid-row`).first())).height * 100) / 100;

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
  const on = {
    cells: await ground(timeline(page, '.b-grid-cell')),
    heads: await ground(timeline(page, '.b-grid-header')),
  };
  return { rest, hovered, edge, room, height, row: await rowHeight(page), on };
}

/** The timeline's toolbar and filter panel, a bar's menu and a dialog a plugin opens. */
async function controlsLook(page: Page) {
  const today = timeline(page, '[name="today"]');
  const button = await part(today);
  const views = timeline(page, '.os-controls select');
  const picker = await part(views);
  await timeline(page, '[name="filter"]').click();
  const panel = await part(timeline(page, '.os-filter-panel'));
  const group = await part(timeline(page, '.os-filter-panel fieldset'));
  const searched = timeline(page, '.os-filter-panel [type="search"]');
  const search = await part(searched);
  const sizes = { button: await size(today), picker: await size(views), search: await size(searched) };
  const own = { search: await part(searched, { untouched: true }), typed: '' };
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
  const typed = timeline(page, '.os-dialog-body input');
  own.typed = await part(typed, { untouched: true });
  const looks = {
    button,
    picker,
    panel,
    group,
    search,
    menu,
    dialog: await part(timeline(page, '.os-dialog')),
    typed: await part(typed),
    back: await part(timeline(page, '.os-dialog-action')),
    primary: await part(timeline(page, '.os-dialog-primary')),
  };
  Object.assign(sizes, { back: await size(timeline(page, '.os-dialog-action')) });
  await page.keyboard.press('Escape');
  await expect(timeline(page, '.os-dialog')).toHaveCount(0);
  return { looks, sizes, own };
}

/** The booking form in `sheet`, with Bryntum's date field, which draws its border on a layer of its own. */
async function formLook(form: Locator) {
  const date = form.locator('.osf-date .b-field-inner');
  await form.page().mouse.move(2, 2);
  const looks = {
    form: await part(form),
    text: await part(form.locator('[name="description"]')),
    choice: await part(form.locator('select')),
    list: await part(form.locator('.osf-list')),
    date: await part(date),
    dateBorder: (await part(date, { pseudo: '::before' })).split(' | ')[1],
    save: await part(form.locator('.osf-primary')),
    close: await part(form.locator('.osf-buttons button:not(.osf-primary)')),
    dateHovered: '',
    name: await form
      .locator('.osf-field > span')
      .first()
      .evaluate((element) => `${getComputedStyle(element).fontSize} ${getComputedStyle(element).fontWeight}`),
    ticked: await form.evaluate((element) => getComputedStyle(element).accentColor),
  };
  const sizes = {
    choice: await size(form.locator('select')),
    date: await size(date),
    clock: await size(form.locator('.osf-clock .b-field-inner')),
    save: await size(form.locator('.osf-primary')),
  };
  await date.first().hover();
  const line = (await part(date, { pseudo: '::before' })).split(' | ')[1];
  looks.dateHovered = `${(await part(date)).split(' | ')[2]} in ${line}`;
  await form.page().mouse.move(2, 2);
  return { looks, sizes };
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
    filterBorder: (await part(filter, { pseudo: '::before' })).split(' | ')[1],
    even: await ground(page.locator('os-list .b-grid-row.b-even .b-grid-cell')),
    odd: await ground(page.locator('os-list .b-grid-row.b-odd .b-grid-cell')),
  };
  await page.request.post('/demo/logout');

  await openAs(page, '/demo/calendar', 'os-calendar', '.b-cal-event-body', theme);
  await dress(page, 'os-calendar', look);
  const entry = page.locator('os-calendar .b-cal-event-body').first();
  await page.mouse.move(2, 2);
  const rest = await part(entry);
  const edge = await entry.evaluate((element) => getComputedStyle(element).borderInlineStartWidth);
  await entry.hover();
  const calendar = {
    rest,
    hovered: await part(entry),
    edge,
    on: await ground(page.locator('os-calendar .b-day-view')),
  };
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
      on: { cells: '#ffffffff', heads: '#ffffffff' },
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
      dateHovered: '#ffffffff in 1px solid #999999ff',
      name: '14px 600',
      ticked: 'auto',
    },
    others: {
      list: {
        row: 45,
        filter: '8.4px | 0px none #1e88e5ff | #ffffffff | #1e88e5ff',
        filterBorder: '1px solid #ccccccff',
        even: '#ffffffff',
        odd: '#fafafaff',
      },
      calendar: {
        rest: '5px | 0px none #112d6aff | #e9effdff | #112d6aff',
        hovered: '5px | 0px none #112d6aff | #d3e0fbff | #112d6aff',
        edge: '4px',
        on: '#ffffffff',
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
      on: { cells: '#1a1a1aff', heads: '#1a1a1aff' },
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
      dateHovered: '#1a1a1aff in 1px solid #757575ff',
      name: '14px 600',
      ticked: 'auto',
    },
    others: {
      list: {
        row: 45,
        filter: '8.4px | 0px none #1e88e5ff | #1a1a1aff | #1e88e5ff',
        filterBorder: '1px solid #474747ff',
        even: '#1a1a1aff',
        odd: '#1e1e1eff',
      },
      calendar: {
        rest: '5px | 0px none #9db9f6ff | #202633ff | #9db9f6ff',
        hovered: '5px | 0px none #9db9f6ff | #202d48ff | #9db9f6ff',
        edge: '4px',
        on: '#1a1a1aff',
      },
      card: '6px | 1px solid #4a4a4aff | #242424ff | #e8e8e8ff',
    },
  },
};

/** The controls' padding and height then, light and dark. */
const SIZES = {
  button: '2px 12px | 32',
  picker: '2px 6px | 32',
  search: '1px 2px | 28',
  back: '4px 14px | 32',
  choice: '4px 8px | 32',
  date: '0px | 42.2',
  clock: '0px | 45.5',
  save: '4px 14px | 32',
};
/** As high as a line of the system's own font needs, which differs by a pixel from one system to the next. */
const BY_FONT = ['date', 'clock'];

for (const theme of ['light', 'dark'] as const) {
  test(`a page that sets none of the look’s properties sees the elements as before, ${theme}`, async ({
    page,
    browserName,
  }) => {
    const { others, ...before } = structuredClone(BEFORE[theme]);
    await open(page, THIS_WEEK);
    await setTheme(page, 'os-timeline', theme);
    const bar = await barLook(page);
    const controls = await controlsLook(page);
    const form = await openForm(page, timeline(page, '.b-sch-event').first());
    const fields = await formLook(form);
    const looks = { bar, controls: controls.looks, sheet: await part(sheet(page)), form: fields.looks };
    // Two fields are the browser's own; the table has Chromium's.
    const own = { search: `${controls.own.search} | 28px`, typed: controls.own.typed };
    if (browserName !== 'chromium') Object.assign(before.controls, own);
    // WebKit on a Mac keeps its own corners and height for a list of choices, whatever the elements say.
    const safaris = (look: string) => look.replace(/^\dpx/, '5px').replace(/32px$/, '18px');
    if (browserName === 'webkit' && process.platform === 'darwin') {
      before.controls.picker = safaris(before.controls.picker);
      before.form.choice = safaris(before.form.choice);
    }
    expect(looks).toEqual(before);
    expect(looks.controls).toMatchObject(own);
    const sizes: Record<string, string> = { ...controls.sizes, ...fields.sizes };
    // WebKit draws a list of choices as high as its own, and gives a search its own room.
    const its = browserName === 'webkit' ? ['picker', 'choice', 'search'] : [];
    for (const [name, then] of Object.entries(SIZES)) {
      if (its.includes(name)) continue;
      const [[room, height], [had, was]] = [(sizes[name] ?? '').split(' | '), then.split(' | ')];
      expect(room, name).toBe(had);
      expect(Math.abs(Number(height) - Number(was)), `${name}: ${height}`).toBeLessThanOrEqual(
        BY_FONT.includes(name) ? 1.5 : 0,
      );
    }
    for (const list of [timeline(page, '.os-controls select').first(), form.locator('select').first()])
      expect(await list.evaluate((element) => getComputedStyle(element).backgroundImage)).toBe('none');
    await page.request.post('/demo/logout');
    expect(await otherLooks(page, theme)).toEqual(others);
  });
}

/** Every property of the look, each with a value no part shows by itself. */
const LOOK = {
  '--os-radius': '3px',
  '--os-control-height': '40px',
  '--os-control-border': '#010203',
  '--os-button-border': '#040506',
  '--os-field': '#fff8e1',
  '--os-ground': '#f4fff4',
  '--os-accent': '#a000a0',
  '--os-accent-text': '#ffee00',
  '--os-label-size': '13px',
  '--os-label-weight': '500',
  '--os-row-height': '48px',
  '--os-bar-radius': '2px',
  '--os-bar-tint': '50%',
  '--os-bar-tint-hover': '30%',
  '--os-bar-edge': '5px',
};

test('set on an element’s tag, each property of the look reaches its parts', async ({ page }) => {
  await open(page, THIS_WEEK);
  await dress(page, 'os-timeline', LOOK);
  await expect.poll(() => rowHeight(page)).toBe(48);
  const bar = await barLook(page);
  // Half the type's colour, and less of it hovered; the bar is the row less its margins and its line.
  expect(bar).toEqual({
    rest: '2px | 0px none #163b8dff | #92b1f5ff | #112d6aff',
    hovered: '2px | 0px none #163b8dff | #bed0f9ff | #112d6aff',
    edge: expect.stringMatching(/ 5px 0px 0px 0px inset$/),
    room: 9,
    height: 27,
    row: 48,
    on: { cells: '#f4fff4ff', heads: '#f4fff4ff' },
  });
  const controls = await controlsLook(page);
  expect(controls.looks).toEqual({
    button: '3px | 1px solid #040506ff | #ffffffff | #1f1f1fff | 40px',
    picker: '3px | 1px solid #010203ff | #fff8e1ff | #1f1f1fff | 40px',
    panel: '3px | 1px solid #d0d7deff | #ffffffff | #1f1f1fff',
    group: '3px | 1px solid #d0d7deff | #00000000 | #1f1f1fff',
    search: '3px | 1px solid #010203ff | #fff8e1ff | #1f1f1fff | 40px',
    menu: '3px | 0px none #1a1a1aff | #ffffffff | #1a1a1aff | 28px',
    dialog: '3px | 1px solid #c4c4c4ff | #ffffffff | #1f1f1fff',
    typed: '3px | 1px solid #010203ff | #fff8e1ff | #1f1f1fff | 40px',
    back: '3px | 1px solid #040506ff | #ffffffff | #1f1f1fff | 40px',
    primary: '3px | 1px solid #1f6febff | #1f6febff | #ffee00ff | 40px',
  });
  expect(controls.sizes).toEqual({
    button: '2px 12px | 40',
    picker: '2px 28px 2px 11.6px | 40',
    search: '4px 11.6px | 40',
    back: '4px 14px | 40',
  });
  const form = await openForm(page, timeline(page, '.b-sch-event').first());
  expect(await part(sheet(page))).toBe('3px | 1px solid #c4c4c4ff | #ffffffff | #1f1f1fff');
  const fields = await formLook(form);
  expect(fields.looks).toEqual({
    form: '0px | 0px none #1f1f1fff | #00000000 | #1f1f1fff',
    text: '3px | 1px solid #010203ff | #fff8e1ff | #1f1f1fff | 40px',
    choice: '3px | 1px solid #010203ff | #fff8e1ff | #1f1f1fff | 40px',
    list: '3px | 1px solid #010203ff | #fff8e1ff | #1f1f1fff',
    date: '3px | 0px none #a000a0ff | #fff8e1ff | #a000a0ff',
    dateBorder: '1px solid #010203ff',
    save: '3px | 1px solid #1f6febff | #1f6febff | #ffee00ff | 40px',
    close: '3px | 1px solid #040506ff | #ffffffff | #1f1f1fff | 40px',
    dateHovered: '#fff8e1ff in 1px solid #010203ff',
    name: '13px 500',
    ticked: 'rgb(160, 0, 160)',
  });
  const heights = Object.entries(fields.sizes).map(([name, text]) => [name, text.split(' | ')[1]]);
  expect(Object.fromEntries(heights)).toEqual({ choice: '40', date: '40', clock: '40', save: '40' });
  expect(fields.sizes.choice).toBe('4px 28px 4px 11.6px | 40');
  // A list of choices has our arrow in the room it keeps free, and none of the browser's, in Safari too.
  const list = form.locator('select').first();
  const drawn = await list.evaluate((element) => {
    const { appearance, backgroundImage } = getComputedStyle(element);
    return { appearance, arrow: backgroundImage.split('linear-gradient').length - 1 };
  });
  expect(drawn).toEqual({ appearance: 'none', arrow: 2 });
  await page.request.post('/demo/logout');

  expect(await otherLooks(page, 'light', LOOK)).toEqual({
    list: {
      row: 48,
      filter: '3px | 0px none #a000a0ff | #fff8e1ff | #a000a0ff',
      filterBorder: '1px solid #010203ff',
      even: '#f4fff4ff',
      odd: '#eef8eeff', // 3% of the text's colour
    },
    calendar: {
      rest: '2px | 0px none #112d6aff | #92b1f5ff | #112d6aff',
      hovered: '2px | 0px none #112d6aff | #bed0f9ff | #112d6aff',
      edge: '5px',
      on: '#f4fff4ff',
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
  expect((await formLook(form)).looks).toMatchObject({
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

const bars = (page: Page) => timeline(page, '.b-sch-event-wrap:not(.b-released)');

/** Where the days' lines end and where the off-time's edges are, for the off-time all on screen, in whole pixels. */
async function shading(page: Page): Promise<{ lines: number[]; edges: number[] }> {
  await page.waitForTimeout(600);
  return page.locator('os-timeline').evaluate((element) => {
    const root = element.shadowRoot;
    const view = root?.querySelector('.b-grid-sub-grid-normal')?.getBoundingClientRect();
    if (!root || !view) throw new Error('no timeline');
    const boxes = (selector: string) =>
      [...root.querySelectorAll(selector)]
        .map((found) => found.getBoundingClientRect())
        .filter((found) => found.width > 0 && found.left >= view.left && found.right <= view.right);
    const unique = (places: number[]) => [...new Set(places.map(Math.round))].sort((a, b) => a - b);
    return {
      lines: unique(boxes('.b-column-line').map((found) => found.right)),
      edges: unique(boxes('.os-range-off').flatMap((found) => [found.left, found.right])),
    };
  });
}

test('with --os-day-step a month’s off-time starts and ends on a day’s line, and without it at its hours', async ({
  page,
}) => {
  const month = 'locale=en&view=month&date=2026-11-01'; // no public holiday, which a name covers
  await open(page, month);
  const nights = await shading(page);
  expect(nights.edges.filter((edge) => !nights.lines.includes(edge)).length).toBeGreaterThan(20);
  await dressedFrom(page, { '--os-day-step': '1' });
  await page.goto(`/?${month}`);
  await expect(timeline(page, '.os-range-off').first()).toBeAttached();
  const whole = await shading(page);
  expect(whole.edges.length).toBeGreaterThanOrEqual(6); // three weekends or more
  expect(whole.edges.filter((edge) => !whole.lines.includes(edge))).toEqual([]);
  // A week has room for the hours.
  await page.goto('/?locale=en&view=week&date=2026-11-02');
  await expect(timeline(page, '.os-range-off').first()).toBeAttached();
  const week = await shading(page);
  expect(week.edges.some((edge) => !week.lines.includes(edge))).toBe(true);
});

/** Once signed in: how wide the head's lowest row draws its cells in `view`, and the only bar, to a tenth of a pixel. */
async function widths(page: Page, view: string, look: Record<string, string> = {}) {
  await page.goto('/?locale=en&view=year&date=2026-12-16');
  await page.locator('os-timeline').evaluate((element, properties) => {
    for (const [name, value] of Object.entries(properties)) (element as HTMLElement).style.setProperty(name, value);
  }, look);
  if (view !== 'year') await timeline(page, '[name="view"]').selectOption(view);
  await expect(bars(page).first()).toBeAttached();
  await page.waitForTimeout(600); // the view stands still
  const cells = timeline(page, '.b-sch-header-row.b-lowest .b-sch-header-time-axis-cell');
  const drawn = await cells.evaluateAll((found) => found.map((cell) => cell.getBoundingClientRect().width));
  expect(drawn.length).toBeGreaterThan(2);
  const unlike = drawn.filter((width) => Math.abs(width - (drawn[1] ?? 0)) > 0.1);
  expect(unlike, `cells of one width in the ${view}`).toEqual([]);
  const tenths = (width: number) => Math.round(width * 10) / 10;
  return { cell: tenths(drawn[1] ?? 0), bar: tenths((await box(bars(page))).width) };
}

const AN_HOUR = [['2026-12-16T09:00:00Z', '2026-12-16T10:00:00Z']] as const;

// Without it, a bar of an hour is 6 px in both: Bryntum draws none narrower. A least width never makes a day narrower.
for (const [view, own, narrow] of [
  ['week', 100, 100],
  ['month', 40, 60],
] as const)
  test(`with --os-day-width the days of a ${view} are at least so wide, and an hour’s bar with them`, async ({
    page,
  }) => {
    await booked(page, AN_HOUR);
    await open(page, THIS_WEEK);
    expect(await widths(page, view)).toEqual({ cell: own, bar: 6 });
    expect(await widths(page, view, { '--os-day-width': '288px' })).toEqual({ cell: 288, bar: 12 });
    expect(await widths(page, view, { '--os-day-width': '60px' })).toEqual({ cell: narrow, bar: 6 });
  });

test('--os-day-width leaves a day and a year alone, and a page’s own rule holds from the first paint on', async ({
  page,
}) => {
  await booked(page, AN_HOUR);
  await open(page, THIS_WEEK);
  for (const view of ['day', 'year'])
    expect(await widths(page, view, { '--os-day-width': '288px' })).toEqual(await widths(page, view));
  await dressedFrom(page, { '--os-day-width': '288px' });
  await page.goto('/?locale=en&view=week&date=2026-12-16');
  await expect.poll(async () => Math.round((await box(bars(page))).width)).toBe(12);
});

test('with --os-bar-name-position: sticky a bar’s name stays in view as its start is scrolled away', async ({
  page,
}) => {
  await booked(page, [['2026-12-14T08:00:00Z', '2026-12-24T16:00:00Z']]);
  await open(page, THIS_WEEK);
  const name = bars(page).locator('.os-bar-name');
  const view = timeline(page, '.b-grid-sub-grid-normal').first();
  const scrollOn = (by: number) => view.evaluate((node, pixels) => node.scrollBy({ left: pixels }), by);
  const place = async () => {
    await page.waitForTimeout(300);
    const [start, text] = [(await box(view)).x, await name.boundingBox()];
    return text ? { left: text.x - start, right: text.x + text.width - start } : { left: 0, right: 0 };
  };
  await scrollOn(400);
  expect(await name.evaluate((element) => getComputedStyle(element).position)).toBe('static');
  expect((await place()).left).toBeLessThan(-200);
  await dressedFrom(page, { '--os-bar-name-position': 'sticky' });
  await page.goto(`/?${THIS_WEEK}`);
  await expect(name).toBeVisible();
  await scrollOn(400);
  const kept = await place();
  expect(kept.left).toBeGreaterThanOrEqual(0);
  expect(kept.left).toBeLessThan(12);
  // It goes with the bar's end, and never past it.
  await scrollOn(590);
  const [end, last] = [await box(bars(page)), await name.boundingBox()];
  if (last) expect(last.x + last.width).toBeLessThanOrEqual(end.x + end.width + 1);
});

test('with --os-bar-reach a narrow bar answers the pointer beside it, up to half way to the next bar', async ({
  page,
}) => {
  // Two hours side by side, and one alone the day after: 4 px each in a week, which Bryntum draws as 6.
  const hours = [
    ['2026-12-15T09:00:00Z', '2026-12-15T10:00:00Z'],
    ['2026-12-15T10:00:00Z', '2026-12-15T11:00:00Z'],
    ['2026-12-16T09:00:00Z', '2026-12-16T10:00:00Z'],
  ] as [string, string][];
  await booked(page, hours);
  await open(page, THIS_WEEK);
  const at = (index: number) => timeline(page, `.b-sch-event-wrap[data-event-id$="${index}"]`);
  await expect(at(2)).toBeVisible();
  const widths = async () => Promise.all([0, 1, 2].map(async (index) => (await box(at(index))).width));
  const drawn = await widths();
  /** The booking under the pointer `by` px beside a bar's middle: the last digit of its id. */
  const under = async (index: number, by: number) => {
    const { x, y } = await center(at(index));
    return page.locator('os-timeline').evaluate(
      (element, point) => {
        const found = element.shadowRoot?.elementFromPoint(point.x, point.y);
        return found?.closest<HTMLElement>('.b-sch-event-wrap')?.dataset.eventId?.slice(-1);
      },
      { x: x + by, y },
    );
  };
  expect([await under(2, 0), await under(2, 9), await under(2, -9)]).toEqual(['2', undefined, undefined]);

  await dressedFrom(page, { '--os-bar-reach': '24px' });
  await page.goto(`/?${THIS_WEEK}`);
  await expect(at(2)).toBeVisible();
  expect(await widths()).toEqual(drawn);
  expect([await under(2, 0), await under(2, 9), await under(2, -9)]).toEqual(['2', '2', '2']);
  expect([await under(2, 16), await under(2, -16)]).toEqual([undefined, undefined]);
  // Side by side, each has its own ground, and the free ground is on the far side of each.
  expect([await under(0, -9), await under(0, -2), await under(1, 2), await under(1, 9)]).toEqual(['0', '0', '1', '1']);
  const { x, y } = await center(at(2));
  await page.mouse.move(x + 9, y);
  await expect(timeline(page, '.b-sch-event-tooltip')).toContainText('Dec 16, 2026, 10:00');
  await page.mouse.move(0, 0);
  // Once the bar beside it has gone elsewhere, that ground is free, and the bar's.
  expect(await under(0, 9)).toBe('1');
  hours[1] = ['2026-12-18T09:00:00Z', '2026-12-18T10:00:00Z'];
  await page.locator('os-timeline').evaluate((element) => (element as unknown as { reload(): Promise<void> }).reload());
  await expect.poll(() => under(0, 9)).toBe('0');
});

test('the arrow of a list of choices stands in its own room, right to left too', async ({ page }) => {
  await dressedFrom(page, { '--os-control-height': '36px' });
  await open(page, THIS_WEEK);
  const form = await openForm(page, timeline(page, '.b-sch-event').first());
  const list = form.locator('select').first();
  const drawn = () =>
    list.evaluate((element) => {
      const { backgroundPosition, paddingLeft, paddingRight } = getComputedStyle(element);
      return { from: backgroundPosition, left: Number.parseFloat(paddingLeft), right: Number.parseFloat(paddingRight) };
    });
  const ltr = await drawn();
  expect(ltr.right).toBeGreaterThan(ltr.left);
  expect(ltr.from).toBe('calc(100% - 13px) 50%, calc(100% - 9px) 50%');
  await form.evaluate((element) => element.setAttribute('dir', 'rtl'));
  const rtl = await drawn();
  expect(rtl.left).toBeGreaterThan(rtl.right);
  expect(rtl.from).toBe('9px 50%, 13px 50%');
});

/** Gives the first rows' resources these names, in the server's answers. */
async function named(page: Page, names: readonly string[]): Promise<void> {
  await page.route(/\/timeline\?/, async (route) => {
    const response = await route.fetch();
    const answer = (await response.json()) as { resources: { name: string }[] };
    for (const [index, name] of names.entries()) {
      const resource = answer.resources[index];
      if (resource) resource.name = name;
    }
    await route.fulfill({ response, json: answer });
  });
}

/** Where a name stands: each of its lines, and how much of it is out of sight; and its row's height. */
const nameOf = (page: Page, name: string) =>
  timeline(page, '.b-grid-row')
    .filter({ hasText: name })
    .first()
    .evaluate((row, text) => {
      const cell = row.querySelector('.b-tree-cell-value') as HTMLElement;
      const own = cell.querySelector<HTMLElement>('.os-noted-name') ?? cell;
      const lines: string[] = [];
      const range = document.createRange();
      let top = Number.NaN;
      const walk = document.createTreeWalker(own, NodeFilter.SHOW_TEXT);
      const [outer, seen] = [row.getBoundingClientRect(), own.getBoundingClientRect()];
      for (let part = walk.nextNode() as Text | null; part; part = walk.nextNode() as Text | null) {
        for (let at = 0; at < part.length; at += 1) {
          range.setStart(part, at);
          range.setEnd(part, at + 1);
          const letter = range.getBoundingClientRect();
          if (letter.width === 0 || letter.top > seen.bottom - 2) continue;
          if (!(Math.abs(letter.top - top) < 4)) lines.push('');
          top = letter.top;
          lines.push((lines.pop() ?? '') + part.data[at]);
        }
      }
      range.selectNodeContents(own);
      const first = range.getClientRects()[0] as DOMRect;
      const note = cell.querySelector('.os-resource-note')?.getBoundingClientRect();
      return {
        lines: lines.map((line) => line.trim()),
        whole: own.scrollHeight <= own.clientHeight + 1 && own.scrollWidth <= own.clientWidth && text !== '',
        at: [first.left - outer.left, first.top - outer.top, first.width].map((value) => Math.round(value * 100) / 100),
        inRow: seen.top >= outer.top - 0.5 && (note ?? seen).bottom <= outer.bottom + 0.5,
        under: note ? note.top >= seen.bottom - 0.5 : undefined,
        row: Math.round(outer.height * 100) / 100,
      };
    }, name);

/** A plugin says something under every name. */
async function noted(page: Page, words = 'No longer offered'): Promise<void> {
  await page.evaluate(
    async ([bundle, words]) => {
      const { defaultRegistry: registry } = await import(bundle as string);
      registry.add('resourceNote', { id: 'ended', plugin: 'test', render: () => words });
    },
    [BUNDLE, words],
  );
  await expect(timeline(page, '.os-resource-note').first()).toBeVisible();
}

const LONG_NAMES = ['Conference room on the third floor', 'Rasterelektronenmikroskopvorbereitung', 'Ada'];

test('a long name takes two lines at the usual text size too, and one that fits stays where it was', async ({
  page,
}) => {
  const [room = '', word = '', short = ''] = LONG_NAMES;
  await named(page, LONG_NAMES);
  await open(page, THIS_WEEK);
  const [long, single] = [await nameOf(page, room), await nameOf(page, word)];
  expect(long).toMatchObject({ whole: true, inRow: true, row: 60 });
  expect(long.lines).toHaveLength(2);
  expect(long.lines.join(' ')).toBe(room); // between two words
  // A word longer than the column goes on at the end of a syllable.
  expect(single).toMatchObject({ whole: true, inRow: true, row: 60 });
  expect(single.lines).toHaveLength(2);
  expect(single.lines[0]).toMatch(/[a-z]{10}$/);
  expect(single.lines[1]).toMatch(/^[a-z]{4}/);
  // The same place as on the one line there was before.
  const fits = await nameOf(page, short);
  await page.locator('os-timeline').evaluate((element) => {
    for (const part of element.shadowRoot?.querySelectorAll<HTMLElement>('.b-tree-cell-value') ?? [])
      part.style.cssText = 'display: block; white-space: nowrap; line-height: inherit';
  });
  expect(await nameOf(page, short)).toEqual(fits);
  expect((await nameOf(page, room)).lines).toHaveLength(1); // so it was drawn the old way
});

test('a row too low for two lines keeps a long name on one', async ({ page }) => {
  const [room = ''] = LONG_NAMES;
  await named(page, LONG_NAMES);
  await dressedFrom(page, { '--os-row-height': '36px' });
  await open(page, THIS_WEEK);
  expect(await nameOf(page, room)).toMatchObject({ whole: false, inRow: true, row: 36 });
  // The page gives its rows more height, and then less again.
  await dress(page, 'os-timeline', { '--os-row-height': '60px' });
  await expect.poll(async () => (await nameOf(page, room)).whole).toBe(true);
  await dress(page, 'os-timeline', { '--os-row-height': '36px' });
  await expect.poll(async () => (await nameOf(page, room)).whole).toBe(false);
  expect((await nameOf(page, room)).inRow).toBe(true);
});

test('with a plugin’s words under it a name keeps one line, unless the row holds both', async ({ page }) => {
  const [room = '', , short = ''] = LONG_NAMES;
  await named(page, LONG_NAMES);
  await open(page, THIS_WEEK);
  await noted(page);
  const one = { whole: false, inRow: true, under: true, row: 60 };
  const two = { whole: true, inRow: true, under: true };
  // Lines as far apart as many pages set them: two of them and the words are more than 60 px.
  await dress(page, 'os-timeline', { 'line-height': '1.6' });
  await expect.poll(() => nameOf(page, room)).toMatchObject(one);
  expect(await nameOf(page, short)).toMatchObject(two);
  await dress(page, 'os-timeline', { '--os-row-height': '80px' });
  await expect.poll(() => nameOf(page, room)).toMatchObject({ ...two, row: 80 });
  await dress(page, 'os-timeline', { '--os-row-height': '60px' });
  await expect.poll(() => nameOf(page, room)).toMatchObject(one);
  // On a phone the words could take two lines themselves: the name, of three there, comes first.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(async () => (await box(timeline(page, '.b-grid-sub-grid-locked'))).width).toBe(120);
  await expect.poll(async () => (await nameOf(page, room)).lines.length).toBe(2);
  expect(await nameOf(page, room)).toMatchObject(one);
});

test('in a narrow column a long name takes its second line before the words under it do', async ({ page }) => {
  const [long, short] = ['Messraum Nord', 'Ada'] as const;
  await page.addInitScript(() => {
    // Sizes that chase each other are told as an error of the window's.
    const errors: string[] = [];
    Object.assign(window, { errors });
    window.addEventListener('error', (event) => errors.push(event.message));
  });
  await named(page, [long, short]);
  await page.setViewportSize({ width: 360, height: 800 });
  await open(page, THIS_WEEK);
  await noted(page, 'Nicht mehr angeboten');
  await expect.poll(() => nameOf(page, long)).toMatchObject({ whole: true, inRow: true, under: true, row: 60 });
  expect((await nameOf(page, long)).lines).toHaveLength(2);
  const words = (name: string) =>
    box(timeline(page, '.b-grid-row').filter({ hasText: name }).locator('.os-resource-note'));
  // Under a name of one line there is room for both of theirs.
  expect((await words(short)).height).toBeGreaterThan(1.8 * (await words(long)).height);
  // So it stays when the column gets wide, and narrow again.
  await page.setViewportSize({ width: 1440, height: 800 });
  await expect.poll(async () => (await nameOf(page, long)).lines.length).toBe(1);
  await page.setViewportSize({ width: 360, height: 800 });
  await expect.poll(async () => (await nameOf(page, long)).lines.length).toBe(2);
  expect(await nameOf(page, long)).toMatchObject({ whole: true, inRow: true, under: true });
  expect(await page.evaluate(() => (window as unknown as { errors: string[] }).errors)).toEqual([]);
});

test('whatever the width and the text’s size, what a plugin says under a long name lies in the row', async ({
  page,
}) => {
  const long = 'Seminar room in the old east wing';
  await named(page, [long]);
  await open(page, THIS_WEEK);
  await noted(page);
  for (const [text, row] of [
    [16, 60],
    [32, 120],
  ] as const) {
    await dress(page, 'os-timeline', { 'font-size': `${text}px` });
    for (const width of [1440, 700, 360]) {
      await page.setViewportSize({ width, height: 800 });
      await page.waitForTimeout(400);
      await expect
        .poll(() => nameOf(page, long), `${text} px at ${width}`)
        .toMatchObject({ inRow: true, under: true, row });
      const words = await box(timeline(page, '.os-resource-note').first());
      expect(words.height, `${text} px at ${width}`).toBeGreaterThan(0.7 * text);
    }
  }
});

test('rows hold a text that grows in the same moment as the element gets wide or narrow', async ({ page }) => {
  await open(page, THIS_WEEK);
  // As a page's own rule for a window's width does: both before the next frame.
  const both = (width: string, text: string) =>
    page.locator('os-timeline').evaluate(
      (element, [width, text]) => {
        element.style.width = width as string;
        element.style.fontSize = text as string;
      },
      [width, text],
    );
  await both('360px', '16px');
  await expect.poll(async () => (await box(timeline(page, '.b-grid-sub-grid-locked'))).width).toBe(120);
  expect(await rowHeight(page)).toBe(60);
  await both('', '32px');
  await expect.poll(() => rowHeight(page)).toBe(120);
  await both('360px', '16px');
  await expect.poll(() => rowHeight(page)).toBe(60);
});

test('a text twice as large gets rows and a name column that hold it; at its usual size nothing moves', async ({
  page,
}) => {
  const long = 'Alexander von Hohenberg-Lichtenfels';
  await named(page, [long]);
  await open(page, THIS_WEEK);
  const column = async () => (await box(timeline(page, '.b-grid-sub-grid-locked'))).width;
  const lines = () =>
    timeline(page, '.b-tree-cell-value')
      .filter({ hasText: long })
      .first()
      .evaluate((name) => Math.round(name.clientHeight / Number.parseFloat(getComputedStyle(name).lineHeight)));
  const sizes = async () => [await rowHeight(page), Math.round(await column())];
  expect(await sizes()).toEqual([60, 260]);
  await dress(page, 'os-timeline', { 'font-size': '16px' });
  await page.waitForTimeout(300);
  expect(await sizes()).toEqual([60, 260]);
  expect(await lines()).toBe(2);
  await dress(page, 'os-timeline', { 'font-size': '28px' });
  await expect.poll(sizes).toEqual([105, 455]);
  // No name but the long one is cut, at the end of its second line.
  const cut = await timeline(page, '.b-tree-cell-value').evaluateAll((all) =>
    all
      .filter((name) => name.scrollWidth > name.clientWidth + 1 || name.scrollHeight > name.clientHeight + 1)
      .map((name) => name.textContent),
  );
  expect(cut).toEqual([long]);
  expect(await lines()).toBe(2);
  // In a smaller element the column leaves the plan its room, a phone's too, and a name takes two lines there.
  await page.setViewportSize({ width: 800, height: 800 });
  const share = async () => (await column()) / (await box(page.locator('os-timeline'))).width;
  await expect.poll(share).toBeCloseTo(0.4, 2);
  await expect.poll(lines).toBe(2);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(share).toBeCloseTo(0.4, 2);
  await expect.poll(lines).toBe(2);
  expect(await rowHeight(page)).toBe(105);
  await dress(page, 'os-timeline', { 'font-size': '16px' });
  await expect.poll(sizes).toEqual([60, 120]);
});

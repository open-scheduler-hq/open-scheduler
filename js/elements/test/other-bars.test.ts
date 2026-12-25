/**
 * Another workspace's entries (M3 spec §4.7), on a timeline and in a calendar: faded, as secondary to the workspace's
 * own, yet their text reads at WCAG AA (4.5:1) against their fill, light and dark, whatever the type's color and
 * whatever lies under the entry (a row or a day, hovered, non-working time, a holiday, a blocked period, a request's
 * stripes). Only the fill fades: an opacity on the whole entry faded the text with it (dark green "Vacation" on a
 * dark green fill, about 3:1).
 *
 * happy-dom resolves neither `color-mix()` nor `light-dark()`, so the stylesheets' formulas are read as text and
 * worked out here as the browser does: mixing and compositing in sRGB, then WCAG's relative luminance. A change to a
 * formula or a value in styles.css, calendar.css or Bryntum's theme is measured again.
 *
 * The workspace's own entries are measured the same way, at rest (a bar, an all-day bar, a day view's block, a
 * request): their text reaches 4.5:1 too, in more of the type's color and bolder than another workspace's.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const resolve = createRequire(import.meta.url).resolve;
const read = (path: string | URL) => readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const CSS = read(new URL('../src/styles.css', import.meta.url));
const CALENDAR = read(new URL('../src/calendar/calendar.css', import.meta.url));
const THEME = read(resolve('@bryntum/scheduler-community/svalbard.css'));
const THIN = read(resolve('@bryntum/calendar-community/calendar.thin.css'));
const SCHEDULER = read(resolve('@bryntum/scheduler-community/scheduler.css'));

type Rgb = [number, number, number];
type Scheme = 'light' | 'dark';

/** The declarations of the rules in `sheet` whose selector list is exactly `selector`'s, a later one's winning. */
function declarations(selector: string, sheet = CSS): Map<string, string> {
  const wanted = selector.replace(/\s+/g, ' ').trim();
  const found = new Map<string, string>();
  let matched = false;
  for (const match of sheet.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if ((match[1] ?? '').replace(/\s+/g, ' ').trim() !== wanted) continue;
    matched = true;
    for (const line of (match[2] ?? '').split(';')) {
      const colon = line.indexOf(':');
      if (colon > 0)
        found.set(
          line.slice(0, colon).trim(),
          line
            .slice(colon + 1)
            .replace(/\s+/g, ' ')
            .trim(),
        );
    }
  }
  if (!matched) throw new Error(`no rule ${selector}`);
  return found;
}

const OTHER = declarations('.b-sch-event-wrap.os-other .b-sch-event, .b-sch-event.os-other');
const ENTRY = declarations('.b-cal-event-wrap.os-other .b-cal-event', CALENDAR);

function hex(text: string): Rgb {
  const digits = text.replace('#', '');
  const full = digits.length === 3 ? [...digits].map((digit) => digit + digit).join('') : digits;
  return [0, 2, 4].map((at) => Number.parseInt(full.slice(at, at + 2), 16)) as Rgb;
}

/** A grey `hsl(0 0% N%)`, or a hex color. */
function color(text: string): Rgb {
  const grey = /^hsl\(0 0% ([\d.]+)%\)$/.exec(text.trim());
  if (grey) return Array(3).fill((Number(grey[1]) / 100) * 255) as Rgb;
  return hex(text.trim());
}

/** `light-dark(a, b)`'s side for `scheme`. */
function side(text: string, scheme: Scheme): string {
  const pair = /light-dark\((.+?),\s*(hsl\([^)]*\)|#[0-9a-f]+|rgb\([^)]*\))\)/i.exec(text);
  if (!pair) throw new Error(`no light-dark() in ${text}`);
  return (scheme === 'light' ? pair[1] : pair[2]) ?? '';
}

/** `color-mix(in srgb, a p%, b)`: each channel `p` of a's and the rest of b's. */
const mix = (a: Rgb, share: number, b: Rgb): Rgb =>
  a.map((value, at) => value * share + (b[at] ?? 0) * (1 - share)) as Rgb;

/** `a` at `alpha` over `under`. */
const over = mix;

/** `rgb(r g b / a%)` laid over `under`. */
function overlay(text: string, under: Rgb): Rgb {
  const found = /rgb\((\d+) (\d+) (\d+) \/ (\d+)%\)/.exec(text);
  if (!found) throw new Error(`no rgb() in ${text}`);
  return over([Number(found[1]), Number(found[2]), Number(found[3])], Number(found[4]) / 100, under);
}

function luminance([r, g, b]: Rgb): number {
  const linear = (value: number) => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function contrast(a: Rgb, b: Rgb): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

/** A `:host` custom property's value, e.g. `--os-text`. */
function hostToken(name: string): string {
  const found = new RegExp(`${name}:\\s*([^;]+);`).exec(CSS);
  if (!found?.[1]) throw new Error(`no ${name}`);
  return found[1];
}

/** Bryntum's grey `--b-neutral-N` in `scheme`. */
function neutral(level: number, scheme: Scheme): Rgb {
  const found = new RegExp(`--b-neutral-${level}\\s*:\\s*(light-dark\\([^;]*\\));`).exec(THEME);
  if (!found?.[1]) throw new Error(`no --b-neutral-${level}`);
  return color(side(found[1], scheme));
}

/** What lies under a bar: rows from Bryntum's neutrals (plain, hovered, selected-grey), and our shading on them. */
function grounds(scheme: Scheme): Rgb[] {
  const rows = (scheme === 'light' ? ['#ffffff', '#f0f0f0', '#e6e6e6'] : ['#1a1a1a', '#272727', '#303030']).map(hex);
  const off = (row: Rgb) => overlay(side(declarations('.os-range-off').get('background') ?? '', scheme), row);
  const holiday = (row: Rgb) =>
    overlay(side(declarations('.os-range-holiday, .os-range-exception').get('background') ?? '', scheme), row);
  const blockedStripe = /light-dark\((rgb\([^)]*\)), (rgb\([^)]*\))\)/.exec(
    declarations('.os-range-blocked').get('background') ?? '',
  );
  const blocked = (row: Rgb) => overlay((scheme === 'light' ? blockedStripe?.[1] : blockedStripe?.[2]) ?? '', row);
  return rows.flatMap((row) => [row, off(row), holiday(off(row)), blocked(off(row))]);
}

/**
 * What lies under an entry in a calendar: a day (Bryntum's neutrals: a day, a day off in the month and the agenda, a
 * popup's), and a day off in the day and week views (a grey laid over the day).
 */
function days(scheme: Scheme): Rgb[] {
  const dayOff =
    /--b-day-view-non-working-day-background:\s*color-mix\(in srgb, var\(--b-neutral-(\d+)\), transparent (\d+)%\)/.exec(
      THIN,
    );
  if (!dayOff) throw new Error('no --b-day-view-non-working-day-background');
  const day = neutral(100, scheme);
  return [
    day,
    neutral(98, scheme),
    neutral(97, scheme),
    over(neutral(Number(dayOff[1]), scheme), 1 - Number(dayOff[2]) / 100, day),
  ];
}

/** A stripe's color in `scheme`, from the `background-image` of calendar.css's rule `selector`. */
function stripe(selector: string, scheme: Scheme): string {
  const pair = /light-dark\((rgb\([^)]*\)), (rgb\([^)]*\))\)/.exec(
    declarations(selector, CALENDAR).get('background-image') ?? '',
  );
  if (!pair) throw new Error(`no stripe in ${selector}`);
  return (scheme === 'light' ? pair[1] : pair[2]) ?? '';
}

/** The products' types' colors, Planning's project palette, and the extremes an admin may pick. */
const COLORS = [
  ...['#2563eb', '#16a34a', '#6b7280', '#0d9488', '#ea580c', '#dc2626', '#a16207', '#9333ea', '#7c3aed'],
  ...['#0ea5e9', '#f97316', '#22c55e', '#a855f7', '#ef4444', '#eab308', '#14b8a6', '#ec4899'],
  ...['#000000', '#ffffff', '#ff0000', '#00ff00', '#0000ff', '#ffff00', '#00ffff', '#ff00ff', '#808080'],
];

/** The fill and text of an entry `rule` draws for a type of `primary`, over `ground`, as the stylesheet says them. */
function bar(
  rule: Map<string, string>,
  primary: Rgb,
  ground: Rgb,
  scheme: Scheme,
  set: { tint?: number; opacity?: number } = {},
): { fill: Rgb; text: Rgb } {
  const background = rule.get('background-color') ?? '';
  const tint = /color-mix\(in srgb, var\(--b-primary\) var\(--os-other-tint, (\d+)%\), var\(--b-mix\)\)/.exec(
    background,
  );
  const fade = /var\(--os-other-opacity, ([\d.]+)\)/.exec(background);
  const themeMix = /--b-mix\s*:\s*(light-dark\([^;]*\));/.exec(THEME)?.[1] ?? '';
  if (!tint || !fade || !themeMix) throw new Error(`the fill isn't a faded tint: ${background}`);
  const tinted = mix(primary, (set.tint ?? Number(tint[1])) / 100, color(side(themeMix, scheme)));
  const text = /color-mix\(in srgb, var\(--b-primary\) (\d+)%, var\(--os-text\)\)/.exec(rule.get('color') ?? '');
  if (!text) throw new Error(`the text isn't the type's color in the element's: ${rule.get('color')}`);
  return {
    fill: over(tinted, set.opacity ?? Number(fade[1]), ground),
    text: mix(primary, Number(text[1]) / 100, color(side(hostToken('--os-text'), scheme))),
  };
}

type Reading = { primary: string; ground: Rgb; under?: string; ratio: number };
const worstOf = (readings: Reading[]) => readings.sort((a, b) => a.ratio - b.ratio)[0];

describe('another workspace’s bars', () => {
  it('fade their fill only: the bar itself keeps its opacity, so the text doesn’t fade with it', () => {
    expect(OTHER.has('opacity')).toBe(false);
    expect(OTHER.get('background-color')).toContain('var(--os-other-opacity, 0.6)');
    expect(OTHER.get('color')).toMatch(/^var\(--os-other-text-color, /);
    // A request keeps it too, another workspace's or the workspace's own: its stripes say it waits.
    expect(declarations('.b-sch-event-wrap.os-pending .b-sch-event, .b-sch-event.os-pending').has('opacity')).toBe(
      false,
    );
  });

  for (const scheme of ['light', 'dark'] as const) {
    it(`read at 4.5:1 or more in ${scheme} mode, for every type color on every ground`, () => {
      const worst = worstOf(
        COLORS.flatMap((primary) =>
          grounds(scheme).map((ground) => {
            const { fill, text } = bar(OTHER, hex(primary), ground, scheme);
            return { primary, ground, ratio: contrast(text, fill) };
          }),
        ),
      );
      expect(worst?.ratio, JSON.stringify(worst)).toBeGreaterThanOrEqual(4.5);
    });
  }

  it('read as well where a page fades them less and tints them more, up to the 22% the guide names', () => {
    for (const scheme of ['light', 'dark'] as const) {
      const worst = worstOf(
        COLORS.flatMap((primary) =>
          grounds(scheme).flatMap((ground) =>
            [0.6, 1].map((opacity) => {
              const { fill, text } = bar(OTHER, hex(primary), ground, scheme, { tint: 22, opacity });
              return { primary, ground, under: scheme, ratio: contrast(text, fill) };
            }),
          ),
        ),
      );
      expect(worst?.ratio, JSON.stringify(worst)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('stay secondary: a fainter fill than the workspace’s own bars, and text in normal weight', () => {
    const fade = /var\(--os-other-opacity, ([\d.]+)\)/.exec(OTHER.get('background-color') ?? '');
    expect(Number(fade?.[1])).toBeLessThan(1);
    expect(OTHER.get('font-weight')).toBe('400'); // the workspace's own (Bryntum's tonal style) are 600
  });
});

describe('another workspace’s entries in a calendar', () => {
  it('fade their fill only, in every view: neither the entry nor an all-day bar fades as a whole', () => {
    expect(CALENDAR).not.toMatch(/\.b-cal-event-wrap\.os-other\s*\{[^}]*opacity/);
    expect(ENTRY.has('opacity')).toBe(false);
    // Bryntum fades every all-day bar to 0.8 through this property; none of ours is (another workspace's fill is).
    const solidBar = declarations('.b-cal-event-bar-container .b-cal-event-wrap.b-solid-bar', THIN);
    expect(solidBar.get('opacity')).toBe('var(--b-calendar-solid-bar-opacity)');
    expect(declarations('.b-cal-event-wrap', CALENDAR).get('--b-calendar-solid-bar-opacity')).toBe('1');
    expect(ENTRY.get('background-color')).toContain('var(--os-other-opacity, 0.6)');
    expect(ENTRY.get('color')).toMatch(/^var\(--os-other-text-color, /);
    // The day and week views draw a block's body over the entry: it lets the fill through, hovered too.
    const body = declarations('.b-cal-event-wrap.os-other .b-cal-event-body', CALENDAR);
    expect(body.get('background')).toBe('transparent');
    expect(body.get('--b-day-view-event-hover-body-background')).toBe('transparent');
    // An all-day bar colors its lines itself: they take the entry's color (a busy or private one's too).
    const lines = declarations(
      '.b-cal-event-wrap:is(.os-busy, .os-private, .os-other) :is(.b-cal-event-desc, .b-event-time)',
      CALENDAR,
    );
    expect(lines.get('color')).toBe('inherit');
  });

  for (const scheme of ['light', 'dark'] as const) {
    it(`read at 4.5:1 or more in ${scheme} mode, on every day, hovered, and under a request’s stripes`, () => {
      const stripes = ['.b-cal-event-wrap.os-pending .b-cal-event', '.b-cal-event-wrap.os-tentative .b-cal-event'];
      // Hovered, an entry without a bar of its own (the month's) takes Bryntum's grey in place of the fill.
      const hover = /--b-calendar-intraday-event-hover-background:\s*var\(--b-neutral-(\d+)\)/.exec(THIN);
      const hovered = neutral(Number(hover?.[1]), scheme);
      const worst = worstOf(
        COLORS.flatMap((primary): Reading[] => [
          ...days(scheme).flatMap((ground) => {
            const { fill, text } = bar(ENTRY, hex(primary), ground, scheme);
            return [
              { primary, ground, ratio: contrast(text, fill) },
              ...stripes.map((under) => ({
                primary,
                ground,
                under,
                ratio: contrast(text, overlay(stripe(under, scheme), fill)),
              })),
            ];
          }),
          {
            primary,
            ground: hovered,
            under: 'hover',
            ratio: contrast(bar(ENTRY, hex(primary), hovered, scheme).text, hovered),
          },
        ]),
      );
      expect(worst?.ratio, JSON.stringify(worst)).toBeGreaterThanOrEqual(4.5);
    });
  }

  it('keep that contrast waiting or late: a request shows the light hatch, a late loan’s red stripes pass them by', () => {
    // Their block in the day and week views is transparent: the entry's light hatch shows through it, and the block's
    // own hatch, for the workspace's own, passes them by.
    expect(declarations(DAY_REQUEST, CALENDAR).has('background-image')).toBe(true);
    // Under the red stripes, their text would read at about 3.3:1.
    const late = declarations('.b-cal-event-wrap.os-other.os-overdue .b-cal-event', CALENDAR);
    expect(late.get('background-image')).toBe('none');
  });

  it('stay secondary: a fainter fill, edge and bullet, and text in normal weight', () => {
    const fade = /var\(--os-other-opacity, ([\d.]+)\)/.exec(ENTRY.get('background-color') ?? '');
    expect(Number(fade?.[1])).toBeLessThan(1);
    expect(ENTRY.get('font-weight')).toBe('400'); // the workspace's own are Bryntum's 500
    const body = declarations('.b-cal-event-wrap.os-other .b-cal-event-body', CALENDAR);
    expect(body.get('border-inline-start-color')).toContain('var(--os-other-opacity, 0.6)');
    expect(declarations('.b-cal-event-wrap.os-other .b-icon-circle', CALENDAR).get('opacity')).toBe(
      'var(--os-other-opacity, 0.6)',
    );
  });
});

/** The `--b-primary` share of Bryntum's shade `--b-primary-N` (a mix with `--b-mix`). */
function shade(level: number): number {
  const found = new RegExp(
    `--b-primary-${level}:\\s*color-mix\\(in srgb, var\\(--b-primary\\), var\\(--b-mix\\) (\\d+)%\\)`,
  ).exec(SCHEDULER);
  if (!found) throw new Error(`no --b-primary-${level}`);
  return 1 - Number(found[1]) / 100;
}

/** The shade a `.b-colorize` property of Calendar's is, as its `--b-primary` share. */
function calendarShade(property: string): number {
  const found = new RegExp(`${property}:\\s*var\\(--b-primary-(\\d+)\\)`).exec(THIN);
  if (!found) throw new Error(`no ${property}`);
  return shade(Number(found[1]));
}

/** The type's share in a text `color-mix(in srgb, var(--b-primary) N%, var(--b-opposite))`. */
function ownShare(value: string | undefined): number {
  const found = /^color-mix\(in srgb, var\(--b-primary\) (\d+)%, var\(--b-opposite\)\)$/.exec(value ?? '');
  if (!found) throw new Error(`the text isn't the type's color in black or white: ${value}`);
  return Number(found[1]) / 100;
}

/** The type's `share` in `--b-mix`, opaque: the workspace's own fills. */
const tint = (primary: Rgb, share: number, scheme: Scheme): Rgb =>
  mix(primary, share, color(side(/--b-mix\s*:\s*(light-dark\([^;]*\));/.exec(THEME)?.[1] ?? '', scheme)));

const opposite = (scheme: Scheme): Rgb =>
  color(side(/--b-opposite\s*:\s*(light-dark\([^;]*\));/.exec(THEME)?.[1] ?? '', scheme));

/** A request's hatch in the day and week views, on the block Bryntum draws over the entry. */
const DAY_REQUEST = '.b-day-view-day-container .b-cal-event-wrap.os-pending:not(.os-other) .b-cal-event-body';

/** The type's share in `scheme` of a fill `light-dark(color-mix(in srgb, var(--b-primary) N%, var(--b-mix)), …)`. */
function ownTint(value: string | undefined, scheme: Scheme): number {
  const part = 'color-mix\\(in srgb, var\\(--b-primary\\) (\\d+)%, var\\(--b-mix\\)\\)';
  const flat = (value ?? '').replace(/\(\s+/g, '(').replace(/\s+\)/g, ')');
  const found = new RegExp(`^light-dark\\(${part}, ${part}\\)$`).exec(flat);
  if (!found) throw new Error(`the fill isn't a tint in light and dark: ${value}`);
  return Number(scheme === 'light' ? found[1] : found[2]) / 100;
}

/** Our rules for the workspace's own bars and entries, read when a test needs them. */
const ownBar = () => declarations('.b-sch-event-wrap.b-style-tonal');
const ownEntry = () => declarations('.b-cal-event-wrap.b-colorize, .b-cal-event-wrap .b-colorize', CALENDAR);

describe('the workspace’s own entries', () => {
  it('color their text through the properties Bryntum reads, so its selected entries keep their own', () => {
    // A bar on a timeline (Bryntum's tonal style, on the wrap).
    expect(SCHEDULER).toMatch(
      /\.b-sch-event:where\(:not\(\.b-milestone\)\)[^{]*\{[^}]*color: var\(--b-sch-event-color\)/,
    );
    // An all-day bar's lines, and a block in the day and week views.
    const lines = declarations(
      '.b-cal-event-bar-container .b-solid-bar .b-event-time, .b-cal-event-bar-container .b-solid-bar .b-cal-event-desc, .b-cal-event-bar-container .b-solid-bar .b-icon',
      THIN,
    );
    expect(lines.get('color')).toBe('var(--b-calendar-solid-bar-color)');
    const block = declarations('.b-day-view-day-container .b-calendar-cell .b-cal-event', THIN);
    expect(block.get('color')).toBe('var(--b-day-view-event-color)');
    expect(ownShare(ownEntry().get('--b-calendar-solid-bar-color'))).toBe(
      ownShare(ownEntry().get('--b-day-view-event-color')),
    );
  });

  it('color a selected bar through the properties Bryntum reads for it', () => {
    const timeline = declarations('.b-sch-event-wrap.b-selected', SCHEDULER);
    expect(timeline.get('--b-sch-event-background')).toBe('var(--b-sch-event-selected-background)');
    const allDay = declarations('.b-cal-event-bar-container .b-cal-event-wrap.b-solid-bar.b-selected', THIN);
    expect(allDay.get('--b-calendar-solid-bar-background')).toBe('var(--b-calendar-solid-bar-selected-background)');
    const allDayText = declarations(
      '.b-cal-event-bar-container .b-cal-event-wrap.b-solid-bar.b-selected .b-cal-event, .b-cal-event-bar-container .b-cal-event-wrap.b-solid-bar.b-selected .b-cal-event-body',
      THIN,
    );
    expect(allDayText.get('--b-calendar-solid-bar-color')).toBe('var(--b-calendar-solid-bar-selected-color)');
    const block = declarations(
      ':is(.b-day-view-day-container .b-cal-event-wrap.b-selected:not(.b-dragging-item):hover, .b-day-view-day-container .b-cal-event-wrap.b-selected:not(.b-dragging-item)) .b-cal-event-body',
      THIN,
    );
    expect(block.get('background')).toBe('var(--b-day-view-event-selected-body-background)');
    expect(block.get('color')).toBe('var(--b-day-view-event-selected-color, var(--b-day-view-event-color))');
  });

  it('mark a request in the day and week views on its block, which Bryntum paints over the entry', () => {
    // A hatch on the entry lay under the block's opaque fill and never showed.
    const body = declarations('.b-day-view-day-container .b-calendar-cell .b-cal-event-body', THIN);
    expect(body.get('background')).toBe('var(--b-day-view-body-background)');
    // The other views' light hatch: it keeps the text's contrast (a dark one took it to about 3:1).
    expect(declarations(DAY_REQUEST, CALENDAR).get('background-image')).toContain('var(--os-pending-stripe, ');
    expect(CALENDAR).not.toContain('--os-pending-timed-stripe');
  });

  it('don’t fade an all-day bar as a whole (Bryntum’s 0.8 took its text to about 3:1)', () => {
    expect(declarations('.b-cal-event-wrap', CALENDAR).get('--b-calendar-solid-bar-opacity')).toBe('1');
  });

  for (const scheme of ['light', 'dark'] as const) {
    it(`read at 4.5:1 or more in ${scheme} mode, for every type color, at rest, waiting and selected`, () => {
      const [lightTonal, darkTonal] = (
        /--b-sch-event-tonal-background\s*:\s*light-dark\(color-mix\(in srgb, var\(--b-primary\), var\(--b-mix\) (\d+)%\), color-mix\(in srgb, var\(--b-primary\), var\(--b-mix\) (\d+)%\)\)/.exec(
          THEME,
        ) ?? []
      ).slice(1);
      if (!lightTonal || !darkTonal) throw new Error('no tonal background');
      const tonal = 1 - Number(scheme === 'light' ? lightTonal : darkTonal) / 100;
      const bar = ownBar();
      const entry = ownEntry();
      const request = stripeOf(
        declarations('.b-sch-event-wrap.os-pending .b-sch-event, .b-sch-event.os-pending'),
        scheme,
      );
      const block = calendarShade('--b-day-view-body-background');
      const cases: { under: string; share: number; text: string | undefined; stripe?: string }[] = [
        { under: 'a timeline’s bar', share: tonal, text: bar.get('--b-sch-event-color') },
        { under: 'a timeline’s request', share: tonal, text: bar.get('--b-sch-event-color'), stripe: request },
        {
          under: 'a timeline’s bar, selected',
          share: ownTint(bar.get('--b-sch-event-selected-background'), scheme),
          text: bar.get('--b-sch-event-color'),
        },
        {
          under: 'an all-day bar',
          share: calendarShade('--b-calendar-solid-bar-background'),
          text: entry.get('--b-calendar-solid-bar-color'),
        },
        {
          under: 'an all-day bar, selected',
          share: ownTint(entry.get('--b-calendar-solid-bar-selected-background'), scheme),
          text: entry.get('--b-calendar-solid-bar-selected-color'),
        },
        { under: 'a day view’s block', share: block, text: entry.get('--b-day-view-event-color') },
        {
          under: 'a day view’s block, hovered',
          share: calendarShade('--b-day-view-event-hover-body-background'),
          text: entry.get('--b-day-view-event-color'),
        },
        {
          under: 'a day view’s request',
          share: block,
          text: entry.get('--b-day-view-event-color'),
          stripe: stripeOf(declarations(DAY_REQUEST, CALENDAR), scheme),
        },
        {
          under: 'a day view’s block, selected',
          share: ownTint(entry.get('--b-day-view-event-selected-body-background'), scheme),
          text: entry.get('--b-day-view-event-selected-color'),
        },
      ];
      const worst = worstOf(
        COLORS.flatMap((primary) =>
          cases.map(({ under, share, text, stripe }) => {
            const fill = tint(hex(primary), share, scheme);
            const ground = stripe ? overlay(stripe, fill) : fill;
            const ink = mix(hex(primary), ownShare(text), opposite(scheme));
            return { primary, ground, under, ratio: contrast(ink, ground) };
          }),
        ),
      );
      expect(worst?.ratio, JSON.stringify(worst)).toBeGreaterThanOrEqual(4.5);
    });
  }

  // `--os-bar-tint` (M11 spec §4) sets how much of the type's color a page's bars carry, and 16% more hovered.
  it('are tinted by the page alike on a timeline and in a calendar, stronger under the pointer', () => {
    const fills = (rule: Map<string, string>) => ['--bar-fill', '--bar-fill-hover'].map((name) => rule.get(name));
    expect(fills(declarations('.b-style-tonal'))).toEqual([
      'color-mix(in srgb, var(--b-primary) var(--os-bar-tint), var(--b-mix))',
      'color-mix(in srgb, var(--b-primary) var(--os-bar-tint-hover, var(--bar-hover)), var(--b-mix))',
    ]);
    expect(declarations('.b-style-tonal').get('--bar-hover')).toBe('calc(var(--os-bar-tint) + 16%)');
    const entry = ':where(.b-cal-event-wrap).b-colorize, :where(.b-cal-event-wrap) .b-colorize';
    expect(fills(declarations(entry, CALENDAR))).toEqual(fills(declarations('.b-style-tonal')));
    expect(declarations(entry, CALENDAR).get('--bar-hover')).toBe(declarations('.b-style-tonal').get('--bar-hover'));
  });

  // The strongest a page may name in `--os-bar-tint` and `--os-bar-tint-hover` for names that read.
  for (const scheme of ['light', 'dark'] as const) {
    it(`read at 4.5:1 or more in ${scheme} mode on 38% of the type’s color, at rest and under the pointer`, () => {
      const share = ownShare(ownBar().get('--b-sch-event-color'));
      const worst = worstOf(
        COLORS.map((primary) => {
          const ground = tint(hex(primary), 0.38, scheme);
          return { primary, ground, ratio: contrast(mix(hex(primary), share, opposite(scheme)), ground) };
        }),
      );
      expect(worst?.ratio, JSON.stringify(worst)).toBeGreaterThanOrEqual(4.5);
    });

    it(`stand out from the ground in ${scheme} mode by the edge at their start, and a narrow bar by all of it`, () => {
      const slim = declarations('.b-sch-event-wrap.b-style-tonal.os-slim').get('--b-sch-event-background');
      const edge = /color-mix\(.+\)$/.exec(/--bar-edge: ([^;]+);/.exec(CSS.replace(/\s+/g, ' '))?.[1] ?? '')?.[0];
      expect(edge).toBe(slim);
      // An admin's black or white type is less than 3:1 from a black or white page; its name still reads.
      const worst = worstOf(
        COLORS.slice(0, 17).map((primary) => {
          const ground = neutral(100, scheme);
          return { primary, ground, ratio: contrast(mix(hex(primary), ownShare(edge), opposite(scheme)), ground) };
        }),
      );
      expect(worst?.ratio, JSON.stringify(worst)).toBeGreaterThanOrEqual(3);
    });
  }

  for (const scheme of ['light', 'dark'] as const) {
    it(`read at 4.5:1 or more in ${scheme} mode with the page’s own tint, up to the 22% the guide names`, () => {
      const request = stripeOf(
        declarations('.b-sch-event-wrap.os-pending .b-sch-event, .b-sch-event.os-pending'),
        scheme,
      );
      const share = ownShare(ownBar().get('--b-sch-event-color'));
      const worst = worstOf(
        COLORS.flatMap((primary) =>
          [0, 8, 16, 22].flatMap((percent) => {
            const ink = mix(hex(primary), share, opposite(scheme));
            const fill = tint(hex(primary), percent / 100, scheme);
            const hovered = tint(hex(primary), (percent + 16) / 100, scheme);
            const grounds = { rest: fill, waiting: overlay(request, fill), hovered };
            return Object.entries(grounds).map(([state, ground]) => {
              return { primary, ground, under: `${percent}% ${state}`, ratio: contrast(ink, ground) };
            });
          }),
        ),
      );
      expect(worst?.ratio, JSON.stringify(worst)).toBeGreaterThanOrEqual(4.5);
    });
  }

  // A late loan's red stripes lie on the entry itself in a calendar: an all-day bar's fill, at rest and selected, and
  // the day under an entry without a bar (the month's). The day and week views' block is opaque over the entry.
  for (const scheme of ['light', 'dark'] as const) {
    it(`read at 4.5:1 or more in ${scheme} mode when late, under the red stripes, for every type color`, () => {
      const red = stripeOf(declarations('.b-cal-event-wrap.os-overdue .b-cal-event', CALENDAR), scheme);
      // A late loan's own value of a property, else an own entry's, else Bryntum's.
      const late = lateEntry();
      const entry = ownEntry();
      const intraday = /--b-calendar-intraday-event-color:\s*([^;]+);/.exec(THIN)?.[1]?.trim();
      const own = (property: string) => late.get(property) ?? entry.get(property);
      const cases: { under: string; share: number | null; text: string | undefined }[] = [
        {
          under: 'an all-day bar',
          share: calendarShade('--b-calendar-solid-bar-background'),
          text: own('--b-calendar-solid-bar-color'),
        },
        {
          under: 'an all-day bar, selected',
          share: ownTint(own('--b-calendar-solid-bar-selected-background'), scheme),
          text: own('--b-calendar-solid-bar-selected-color'),
        },
        {
          under: 'the month’s entry',
          share: null,
          text: late.get('--b-calendar-intraday-event-color') ?? intraday,
        },
      ];
      const worst = worstOf(
        COLORS.flatMap((primary) =>
          cases.flatMap(({ under, share, text }) =>
            (share === null ? days(scheme) : [tint(hex(primary), share, scheme)]).map((fill) => {
              const ground = overlay(red, fill);
              return { primary, ground, under, ratio: contrast(lateInk(text, hex(primary), scheme), ground) };
            }),
          ),
        ),
      );
      expect(worst?.ratio, JSON.stringify(worst)).toBeGreaterThanOrEqual(4.5);
    });
  }

  it('stay stronger than another workspace’s: more of the type’s color in their text, and bolder', () => {
    const others = /var\(--b-primary\) (\d+)%/.exec(OTHER.get('color') ?? '');
    expect(ownShare(ownBar().get('--b-sch-event-color'))).toBeGreaterThan(Number(others?.[1]) / 100);
    expect(ownShare(ownEntry().get('--b-calendar-solid-bar-color'))).toBeGreaterThan(Number(others?.[1]) / 100);
    expect(SCHEDULER).toMatch(/\.b-style-tonal \{[^}]*--b-sch-event-font-weight: 600/); // others: 400
    expect(THIN).toMatch(/--b-calendar-solid-bar-font-weight: 500/); // others: 400
  });
});

describe('what a calendar writes beside its entries', () => {
  const quiet = declarations(':host(:not(.b-nothing))', CALENDAR);

  for (const scheme of ['light', 'dark'] as const) {
    it(`reads on every day, ${scheme}: the other months’ days, the hours, "2 more" and the weekend’s names`, () => {
      expect(quiet.size).toBe(6);
      for (const [name, value] of quiet) {
        const [, token] = /^var\((--os-[\w-]+)\)$/.exec(value) ?? [];
        const text = token ? hostToken(token) : value;
        for (const day of days(scheme)) {
          expect(contrast(color(side(text, scheme)), day), name).toBeGreaterThanOrEqual(4.5);
        }
        expect(THIN, name).toContain(`${name}:`); // Bryntum still has it
      }
    });
  }
});

/** A late loan's own text colors (calendar.css), if it sets them; otherwise an own entry's are its. */
function lateEntry(): Map<string, string> {
  const selector = '.b-cal-event-wrap.os-overdue.b-colorize, .b-cal-event-wrap.os-overdue .b-colorize';
  try {
    return declarations(selector, CALENDAR);
  } catch {
    return new Map();
  }
}

/**
 * A text color for the type `primary` in `scheme`: the type's color in black or white
 * (`color-mix(in srgb, var(--b-primary) N%, var(--b-opposite))`), Bryntum's shade `var(--b-primary-N)` (a mix with
 * `--b-opposite` below 50), or `var(--b-opposite)` itself.
 */
function lateInk(value: string | undefined, primary: Rgb, scheme: Scheme): Rgb {
  if (value === 'var(--b-opposite)') return opposite(scheme);
  const level = /^var\(--b-primary-(\d+)\)$/.exec(value ?? '');
  if (level) {
    const found = new RegExp(
      `--b-primary-${level[1]}:\\s*color-mix\\(in srgb, var\\(--b-primary\\), var\\(--b-opposite\\) (\\d+)%\\)`,
    ).exec(SCHEDULER);
    if (!found) throw new Error(`no --b-primary-${level[1]} mixed with --b-opposite`);
    return mix(primary, 1 - Number(found[1]) / 100, opposite(scheme));
  }
  return mix(primary, ownShare(value), opposite(scheme));
}

/** A stripe's color in `scheme`, from a rule's `background-image`. */
function stripeOf(rule: Map<string, string>, scheme: Scheme): string {
  const pair = /light-dark\((rgb\([^)]*\)), (rgb\([^)]*\))\)/.exec(rule.get('background-image') ?? '');
  if (!pair) throw new Error('no stripe');
  return (scheme === 'light' ? pair[1] : pair[2]) ?? '';
}

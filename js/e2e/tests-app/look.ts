/**
 * What every page of the app must be (every-page.spec.ts), measured in the page itself: how its texts, its fields'
 * edges and the ring around the focused control stand out from their ground, ids used twice, what sticks out of the
 * screen, and where Tab goes. Each finding is a line that names the part, so a failure says where to look. Over an
 * open dialog, Tab and the headings are the dialog's: the page behind it is hidden from both.
 */
import type { Page } from '@playwright/test';

/** Where Tab stopped. */
interface Stop {
  name: string;
  /** Its place on the page, whatever is scrolled. */
  box: { top: number; bottom: number; left: number; right: number };
  /** Part of a bar over the window's edge, or of a plan, which has an order of its own. */
  apart: boolean;
  /** One of a plan's own rows, bookings or days, not of the toolbar over them. */
  planned: boolean;
  /** What is wrong with it where it stands. */
  problems: string[];
}

interface Look {
  /** Ends what is still moving, and lets nothing fade from here on: a colour on its way is no colour. */
  still(): void;
  /** Texts below 4.5:1 (3:1 when large) and fields whose edge is below 3:1. */
  contrast(): string[];
  /** What a German browser wrote in its own language: days, months, holidays, countries, numbers. */
  german(): string[];
  /** Ids two parts of the page have. */
  twins(): string[];
  /** Parts beyond the window's sides, but for what scrolls in a box of its own. */
  tooWide(): string[];
  /** Tables without the room they need: one that scrolls sideways, or that breaks a short word in the middle. */
  squeezed(): string[];
  /** A dialog that scrolls itself, beside the part of it that is meant to: two scrollbars, and buttons that move. */
  twoScrolls(): string[];
  /** Null when the focus is on no control. */
  stop(): Stop | null;
  /** Has Tab begin at the page's beginning, or its end. */
  begin(forward: boolean): void;
  /** Has it go on after the plan it is in, or before it. */
  past(forward: boolean): void;
  /** The controls no stop since the beginning was on, but for what arrow keys reach inside a control. */
  missed(): string[];
}

declare global {
  interface Window {
    __osLook: Look;
  }
}

/** Puts the measures into every page of `page`; they run in the browser, so all they use is in here. */
export async function measured(page: Page): Promise<void> {
  await page.addInitScript(() => {
    /** The plans, which draw their own rows, bars and order. */
    const PLANS = 'os-timeline, os-calendar, os-list, os-gantt';
    const DISABLED = ':disabled, [aria-disabled="true"], .Mui-disabled';
    type Paint = { colours: string[]; alpha: number };
    type Rgb = [number, number, number];

    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('no canvas');
    const mixed = new Map<string, Rgb>();
    /** `paints` over each other on white, in the browser's own words for a colour. */
    const mix = (paints: { colour: string; alpha: number }[]): Rgb => {
      const key = paints.map(({ colour, alpha }) => `${colour}@${alpha}`).join('|');
      const known = mixed.get(key);
      if (known) return known;
      context.globalAlpha = 1;
      context.fillStyle = '#fff';
      context.fillRect(0, 0, 1, 1);
      for (const { colour, alpha } of paints) {
        context.globalAlpha = alpha;
        context.fillStyle = colour;
        context.fillRect(0, 0, 1, 1);
      }
      const [r = 0, g = 0, b = 0] = context.getImageData(0, 0, 1, 1).data;
      mixed.set(key, [r, g, b]);
      return [r, g, b];
    };
    const luminance = (rgb: Rgb) => {
      const [r = 0, g = 0, b = 0] = rgb.map((part) => {
        const value = part / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (one: Rgb, other: Rgb) => {
      const [low = 0, high = 0] = [luminance(one), luminance(other)].sort((a, b) => a - b);
      return (high + 0.05) / (low + 0.05);
    };
    const hex = (rgb: Rgb) => `#${rgb.map((part) => part.toString(16).padStart(2, '0')).join('')}`;

    /** The element around `element`, out of a shadow root too. */
    const around = (element: Element): Element | null => {
      if (element.assignedSlot) return element.assignedSlot;
      const root = element.parentElement ?? element.getRootNode();
      return root instanceof ShadowRoot ? root.host : root instanceof Element ? root : null;
    };
    const within = (element: Element, selector: string): Element | null => {
      for (let at: Element | null = element; at; at = around(at)) if (at.matches(selector)) return at;
      return null;
    };
    const elements = (root: Document | ShadowRoot = document): Element[] =>
      [...root.querySelectorAll('*')].flatMap((element) =>
        element.shadowRoot ? [element, ...elements(element.shadowRoot)] : [element],
      );

    const noFade = new CSSStyleSheet();
    noFade.replaceSync('*, ::before, ::after, ::placeholder { transition: none !important }');
    const still = () => {
      const roots = elements().flatMap((element) => element.shadowRoot ?? []);
      for (const root of [document, ...roots]) {
        if (!root.adoptedStyleSheets.includes(noFade)) root.adoptedStyleSheets.push(noFade);
        for (const moving of root.getAnimations()) {
          // An endless one has no end to go to.
          if (moving.effect?.getComputedTiming().endTime !== Number.POSITIVE_INFINITY) moving.finish();
        }
      }
    };

    /** What is painted behind the parts of the page, one scan long. */
    let grounds = new Map<Element, { paints: Paint[]; opacity: number }>();
    const COLOUR = /(?:rgba?|hsla?|color|oklch|oklab|lab|lch)\([^()]*\)/g;
    const groundOf = (element: Element | null): { paints: Paint[]; opacity: number } => {
      if (!element) return { paints: [], opacity: 1 };
      const known = grounds.get(element);
      if (known) return known;
      const behind = groundOf(around(element));
      const style = getComputedStyle(element);
      const opacity = behind.opacity * Number(style.opacity);
      const paints = [...behind.paints, { colours: [style.backgroundColor], alpha: opacity }];
      // The lines between a calendar's hours are a pixel high: what is written there is on the day.
      const lines = style.backgroundImage !== 'none' && within(element, 'os-calendar, .b-cal-event-wrap');
      const image = lines && lines.localName === 'os-calendar' ? null : style.backgroundImage.match(COLOUR);
      if (image) paints.push({ colours: [...new Set(image)], alpha: opacity });
      const found = { paints, opacity };
      grounds.set(element, found);
      return found;
    };
    /** `colour` on `ground`'s ground: the worst of a ground that runs from one colour to another. */
    const against = (colour: string, ground: Element | null, opacity = groundOf(ground).opacity) => {
      const { paints } = groundOf(ground);
      const kinds = Math.max(1, ...paints.map(({ colours }) => colours.length));
      const found = Array.from({ length: kinds }, (_, kind) => {
        const under = paints.map(({ colours, alpha }) => ({ colour: colours[kind] ?? colours[0] ?? '#fff', alpha }));
        const [back, front] = [mix(under), mix([...under, { colour, alpha: opacity }])];
        return { ratio: ratio(front, back), text: `${ratio(front, back).toFixed(2)}:1, ${hex(front)} on ${hex(back)}` };
      });
      return found.reduce((worst, each) => (each.ratio < worst.ratio ? each : worst));
    };

    const shown = (element: Element): boolean => {
      const { width, height } = element.getBoundingClientRect();
      // Words for screen readers alone are a pixel.
      return width > 1 && height > 1 && element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    };
    /** A part in a few words: its text or label, and what it is. */
    const named = (element: Element): string => {
      const text = element.getAttribute('aria-label') || element.textContent || element.getAttribute('name') || '';
      const kind = [...element.classList].find((name) => !name.startsWith('css-')) ?? '';
      return `"${text.replace(/\s+/g, ' ').trim().slice(0, 40)}" (${element.localName}${kind && `.${kind}`})`;
    };

    /** The text a part shows itself, its colour, and how much of it an empty field's hint has. */
    const textOf = (element: Element): { text: string; colour: string; share?: number } | null => {
      const style = getComputedStyle(element);
      if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
        if (['checkbox', 'radio', 'file', 'range', 'color', 'hidden'].includes(element.type)) return null;
        if (element.value) return { text: element.value, colour: style.webkitTextFillColor || style.color };
        const { placeholder } = element;
        // MUI shows a field's placeholder once its name has left the place.
        const { color, opacity } = getComputedStyle(element, '::placeholder');
        return placeholder && Number(opacity) > 0 ? { text: placeholder, colour: color, share: Number(opacity) } : null;
      }
      const own = [...element.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE);
      const text = own.map((node) => node.nodeValue?.trim()).join('');
      return text ? { text, colour: style.webkitTextFillColor || style.color } : null;
    };
    const isLarge = (element: Element) => {
      const { fontSize, fontWeight } = getComputedStyle(element);
      const size = Number.parseFloat(fontSize);
      return size >= 24 || (size >= 18.66 && Number(fontWeight) >= 700);
    };

    /** What Tab must reach, and the controls in which it stops once and the arrow keys go on. */
    const CONTROL = 'a[href], button, input:not([type="hidden"]), select, textarea, summary';
    const ONE_STOP =
      '[role="radiogroup"], [role="tablist"], [role="toolbar"], [role="grid"], [role="tree"], [role="group"]';
    let reached = new Set<Element>();
    /** Where Tab goes on from: each browser has a place of its own in mind when nothing has the focus. */
    const from = document.createElement('i');
    from.tabIndex = -1;
    const focused = () => {
      let active = document.activeElement;
      while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
      return active;
    };

    const GERMAN = [
      /\b(?:Januar|Februar|März|Mai|Juni|Juli|Oktober|Dezember|Mär|Okt|Dez|Uhr|Deutschland)\b/,
      /\b(?:Montag|Dienstag|Mittwoch|Donnerstag|Freitag|Samstag|Sonntag|Neujahr|Karfreitag|Ostermontag)\b|Weihnacht/,
      /\b\d+,\d{1,2}(?![\d,])/, // 1,5
      /(?<![\w.-])\d{1,2}\.\d{1,2}\.(?!\w)/, // 24.12., no version
    ];

    const FIELD = 'input:not([type="hidden"], [type="file"], [type="range"], [type="color"]), select, textarea';
    const BOX = '.MuiOutlinedInput-root, .MuiPickersOutlinedInput-root';
    /** What shows where a field is: its edge, a checkbox's drawing, a switch's track or thumb. */
    const edgeOf = (field: Element): { colour: string; ground: Element | null } | null => {
      if (field.matches('[type="checkbox"], [type="radio"]')) {
        const [track, thumb] = ['track', 'thumb'].map((part) =>
          field.closest('.MuiSwitch-root')?.querySelector(`.MuiSwitch-${part}`),
        );
        if (track && thumb) {
          // On, its thumb is what stands out; off, the track is, as the thumb is white.
          const on = (field as HTMLInputElement).checked ? thumb : track;
          return { colour: getComputedStyle(on).backgroundColor, ground: around(track) };
        }
        const drawn = field.parentElement?.querySelector('svg');
        // The browser's own checkbox keeps its own edge.
        return drawn ? { colour: getComputedStyle(drawn).color, ground: around(drawn) } : null;
      }
      const box = field.closest(BOX);
      const edge = box?.querySelector('fieldset') ?? field;
      const { borderTopWidth, borderTopStyle, borderTopColor } = getComputedStyle(edge);
      if (Number.parseFloat(borderTopWidth) === 0 || borderTopStyle === 'none') return null;
      return { colour: borderTopColor, ground: around(box ?? field) };
    };

    /**
     * The bars that stay over the window's top and bottom, looked for once on each way through the page. Those behind
     * a dialog cover nothing of it.
     */
    let over: Element[] = [];
    const bars = () =>
      elements().filter((element) => {
        if (!['fixed', 'sticky'].includes(getComputedStyle(element).position) || !shown(element)) return false;
        if (within(element, '[aria-hidden="true"]')) return false;
        const { left, right, height } = element.getBoundingClientRect();
        return left <= 0 && right >= document.documentElement.clientWidth && height < innerHeight / 3;
      });

    /** Whether an edge has the colour the theme gives every field that is not in use. */
    const isResting = (colour: string) => {
      const resting = getComputedStyle(document.documentElement).getPropertyValue('--mui-palette-control-border');
      return hex(mix([{ colour, alpha: 1 }])) === hex(mix([{ colour: resting, alpha: 1 }]));
    };

    /**
     * The ring's colour where the browser or the theme draws one for `element`: on it, on what is around it (a field's
     * box), or in a plan on what is in it (a booking, inside its place in the row).
     */
    const ringProblem = (element: Element): string | null => {
      const outward = [element];
      for (let at = around(element); at && outward.length < 4; at = around(at)) outward.push(at);
      const inside = within(element, PLANS) ? [...element.querySelectorAll('*')] : [];
      const found: string[] = [];
      for (const at of [...outward, ...inside]) {
        const style = getComputedStyle(at);
        const rings: { colour: string; ground: Element | null }[] = [];
        if (style.outlineStyle === 'auto') return null; // the browser's own, which it keeps visible
        // A request in a plan has a thin dashed line of its own.
        const least = at !== element && within(at, PLANS) ? 2 : 1;
        if (style.outlineStyle !== 'none' && Number.parseFloat(style.outlineWidth) >= least) {
          rings.push({
            colour: style.outlineColor,
            ground: Number.parseFloat(style.outlineOffset) < 0 ? at : around(at),
          });
        }
        const edges: string[] = at.matches('.Mui-focused, :focus') ? (style.boxShadow.match(COLOUR) ?? []) : [];
        const edge = at.matches(BOX) ? at.querySelector('fieldset') : null;
        if (edge && !isResting(getComputedStyle(edge).borderTopColor))
          edges.push(getComputedStyle(edge).borderTopColor);
        // Bryntum's fields draw their edge, twice as wide in use, before what they hold.
        const drawn = getComputedStyle(at, '::before');
        if (at.matches('.b-field-inner') && Number.parseFloat(drawn.borderTopWidth) >= 2) {
          edges.push(drawn.borderTopColor);
        }
        rings.push(...edges.map((colour) => ({ colour, ground: around(at) })));
        for (const { colour, ground } of rings) {
          const seen = against(colour, ground);
          if (seen.ratio >= 3) return null;
          found.push(seen.text);
        }
      }
      return found.length > 0 ? `its focus ring is ${found.join('; ')}` : 'shows no focus ring';
    };

    window.__osLook = {
      still,
      contrast() {
        still();
        grounds = new Map();
        const found = new Set<string>();
        for (const element of elements()) {
          if (!shown(element) || within(element, DISABLED)) continue;
          const said = textOf(element);
          if (said) {
            const seen = against(said.colour, element, groundOf(element).opacity * (said.share ?? 1));
            if (seen.ratio < (isLarge(element) ? 3 : 4.5)) found.add(`text ${named(element)}: ${seen.text}`);
          }
        }
        // A field may lie unseen over what is drawn for it.
        for (const field of elements().filter((element) => element.matches(FIELD))) {
          if (within(field, DISABLED) || !field.checkVisibility({ visibilityProperty: true })) continue;
          const edge = edgeOf(field);
          const seen = edge && against(edge.colour, edge.ground);
          if (seen && seen.ratio < 3) found.add(`edge of ${named(field)}: ${seen.text}`);
        }
        return [...found];
      },
      german() {
        const found = new Set<string>();
        for (const element of elements()) {
          if (!shown(element) || element.matches('style, script, option')) continue;
          const own = [...element.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE);
          const texts = [
            own.map((node) => node.nodeValue).join(' '),
            ...['aria-label', 'title', 'placeholder'].map((name) => element.getAttribute(name) ?? ''),
          ];
          for (const text of texts) {
            for (const written of GERMAN) {
              const [word] = written.exec(text) ?? [];
              if (word) found.add(`"${word}" in ${named(element)}`);
            }
          }
        }
        return [...found];
      },
      twins() {
        const seen = new Map<Node, Set<string>>();
        return elements().flatMap((element) => {
          if (!element.id) return [];
          const ids = seen.get(element.getRootNode()) ?? new Set();
          seen.set(element.getRootNode(), ids);
          if (ids.has(element.id)) return [`id "${element.id}" twice`];
          ids.add(element.id);
          return [];
        });
      },
      twoScrolls() {
        const found = new Set<string>();
        for (const body of document.querySelectorAll('.dialog-body')) {
          for (let at = body.parentElement; at && at !== document.body; at = at.parentElement) {
            const more = at.scrollHeight - at.clientHeight;
            if (more > 1 && ['auto', 'scroll'].includes(getComputedStyle(at).overflowY)) {
              found.add(`the dialog itself scrolls, by ${more} px`);
            }
          }
        }
        return [...found];
      },
      tooWide() {
        const width = document.documentElement.clientWidth;
        const found = document.documentElement.scrollWidth > width ? ['the page scrolls sideways'] : [];
        const scrolls = (element: Element) => ['auto', 'scroll'].includes(getComputedStyle(element).overflowX);
        const inBox = (element: Element): boolean => {
          for (let at = around(element); at && at !== document.documentElement; at = around(at)) {
            if (scrolls(at) || at.matches(PLANS)) return true;
          }
          return false;
        };
        for (const element of document.querySelectorAll('body *')) {
          const { left, right } = element.getBoundingClientRect();
          if ((left >= -1 && right <= width + 1) || !shown(element) || inBox(element)) continue;
          // Its parent says it already.
          const parent = element.parentElement?.getBoundingClientRect();
          if (parent && (parent.left < -1 || parent.right > width + 1)) continue;
          found.push(`${named(element)} is from ${Math.round(left)} to ${Math.round(right)} of ${width}`);
        }
        return found;
      },
      squeezed() {
        const found: string[] = [];
        for (const table of document.querySelectorAll('table')) {
          if (!shown(table)) continue;
          const name = table.getAttribute('aria-label') ?? table.querySelector('caption')?.textContent ?? '';
          for (let at = table.parentElement; at; at = at.parentElement) {
            const over = at.scrollWidth - at.clientWidth;
            if (over > 1 && ['auto', 'scroll'].includes(getComputedStyle(at).overflowX))
              found.push(`the table "${name}" scrolls sideways, by ${over} px`);
          }
          const texts = document.createTreeWalker(table, NodeFilter.SHOW_TEXT);
          for (let text = texts.nextNode(); text; text = texts.nextNode()) {
            if (!text.parentElement || !shown(text.parentElement)) continue;
            // A longer one may be hyphenated, and an address or an id breaks where it can.
            for (const word of (text.textContent ?? '').matchAll(/(?<![^\s(„“"])\p{L}{3,11}(?![^\s).,:;“”"])/gu)) {
              const range = document.createRange();
              range.setStart(text, word.index);
              range.setEnd(text, word.index + word[0].length);
              const lines = [...range.getClientRects()].filter((line) => line.width > 0).map((line) => line.top);
              if (lines.some((top) => top > (lines[0] ?? 0) + 2)) found.push(`"${word[0]}" is broken in "${name}"`);
            }
          }
        }
        return [...new Set(found)];
      },
      stop() {
        const active = focused();
        if (active !== from) from.remove();
        if (!active || active === document.body || active === document.documentElement) return null;
        reached.add(active);
        grounds = new Map();
        // A field is its whole box, not the line of text in it.
        const { top, bottom, left, right, height } = (active.closest(BOX) ?? active).getBoundingClientRect();
        const inBar = over.some((bar) => bar.contains(active));
        const problems: string[] = [];
        if (!inBar) {
          const edges = over.map((bar) => bar.getBoundingClientRect());
          // A dialog's fields scroll between its title and its buttons.
          const room = within(active, '.dialog-body')?.getBoundingClientRect();
          const head = Math.max(room?.top ?? 0, ...edges.filter((bar) => bar.top <= 0).map((bar) => bar.bottom));
          const foot = Math.min(
            room?.bottom ?? innerHeight,
            ...edges.filter((bar) => bar.bottom >= innerHeight).map((bar) => bar.top),
          );
          if (top < head - 0.5) problems.push(`${Math.round(head - top)} px of it are under the top`);
          // Higher than the room between the bars: its beginning is in sight.
          else if (bottom > foot + 0.5 && height <= foot - head) {
            problems.push(`${Math.round(bottom - foot)} px of it are under the bottom`);
          }
        }
        const ring = ringProblem(active);
        if (ring) problems.push(ring);
        // Its place whatever is scrolled: the page, and a line or a list in a box of its own.
        let [x, y] = [scrollX, scrollY];
        for (let at = around(active); at && at !== document.documentElement; at = around(at)) {
          x += at.scrollLeft;
          y += at.scrollTop;
        }
        return {
          name: named(active),
          box: { top: top + y, bottom: bottom + y, left: left + x, right: right + x },
          // A dialog's buttons stay in place too, whatever its fields scroll, and Tab comes to the main one first
          // (src/ui/actions.tsx).
          apart:
            inBar ||
            within(active, PLANS) !== null ||
            (within(active, '.dialog') !== null && within(active, '.dialog-body') === null),
          planned: within(active, '.os-root') !== null,
          problems,
        };
      },
      begin(forward) {
        reached = new Set();
        over = bars();
        if (forward) document.body.prepend(from);
        else document.body.append(from);
        from.focus({ preventScroll: true });
        scrollTo(0, 0);
      },
      past(forward) {
        const active = focused();
        const plan = active && within(active, '.os-root');
        if (forward) plan?.after(from);
        else plan?.before(from);
        from.focus({ preventScroll: true });
      },
      missed() {
        const found = elements().filter((element) => {
          if (!element.matches(CONTROL) || reached.has(element) || !shown(element)) return false;
          if (within(element, `${DISABLED}, ${PLANS}, [aria-hidden="true"], [inert]`)) return false;
          // One stop for the whole of a group, wherever in it; and a list's arrow is its field's.
          const group = within(element, `${ONE_STOP}, ${BOX}`);
          if (group && [...reached].some((stop) => group.contains(stop))) return false;
          const same = (stop: Element) => stop.getAttribute('name') === element.getAttribute('name');
          return !(element.matches('[type="radio"]') && [...reached].some(same));
        });
        return found.map((element) => named(element));
      },
    };
  });
}

/** Two stops one after the other in an order nobody reads in: back up in the same column, or back along the line. */
function backwards(from: Stop, to: Stop): boolean {
  if (from.apart || to.apart) return false;
  const [a, b] = [from.box, to.box];
  const above = b.bottom <= a.top + 1 && b.left < a.right;
  const shared = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  const sameLine = shared > Math.min(a.bottom - a.top, b.bottom - b.top) / 2;
  return above || (sameLine && b.right <= a.left + 1);
}

/** Longer lists are the same controls again. */
const STOPS = 90;
/** So are a plan's bookings and days. */
const PLANNED = 4;

/** What goes wrong on the way through the page's controls with `key`, from its beginning or its end. */
export async function tabbed(page: Page, key: string): Promise<string[]> {
  const stops: Stop[] = [];
  let all = false;
  let planned = 0;
  const forward = !key.includes('Shift');
  await page.evaluate((on) => {
    window.__osLook.still();
    window.__osLook.begin(on);
  }, forward);
  for (let count = 0; count < STOPS; count += 1) {
    if (planned === PLANNED) {
      // Bryntum gives a booking the focus once its row has slid there, a tenth of a second later. Tab pressed faster
      // than anybody does has left by then, and the booking would take the focus back.
      await page.waitForTimeout(300);
      await page.evaluate((on) => window.__osLook.past(on), forward);
    }
    await page.keyboard.press(key);
    // The app moves the page itself where the browser doesn't (shell/clear-field.ts), and a plan its rows: the stop is
    // looked at again until nothing is wrong with it, for as long as that may take.
    const stop = await page.evaluate(
      async (inPlan) => {
        const until = performance.now() + 600;
        let seen = window.__osLook.stop();
        while ((seen ? seen.problems.length > 0 : inPlan) && performance.now() < until) {
          await new Promise(requestAnimationFrame);
          seen = window.__osLook.stop();
        }
        return seen;
      },
      planned > 0 && planned < PLANNED,
    );
    planned = stop?.planned && planned < PLANNED ? planned + 1 : 0;
    if (!stop) {
      all = true;
      break;
    }
    const [first] = stops;
    all = first?.name === stop.name && first.box.top === stop.box.top && first.box.left === stop.box.left;
    if (all) break;
    stops.push(stop);
  }
  const found = stops.flatMap((stop) => stop.problems.map((problem) => `${key} to ${stop.name}: ${problem}`));
  if (stops.length === 0) found.push(`${key} reaches nothing`);
  if (all)
    found.push(...(await page.evaluate(() => window.__osLook.missed())).map((name) => `${key} never reaches ${name}`));
  const read = forward ? stops : [...stops].reverse();
  for (const [at, stop] of read.entries()) {
    const next = read[at + 1];
    if (next && backwards(stop, next)) found.push(`Tab goes back from ${stop.name} to ${next.name}`);
  }
  return found;
}

const CONTROL = /^\s*- (button|link|textbox|searchbox|combobox|checkbox|radio|switch|slider|spinbutton|tab)\b(.*)$/;

/**
 * Controls without a name, and headings that skip a level or aren't one `h1` first: from what a screen reader gets. In
 * an open dialog that is the dialog alone, whose title is of the second level; one that isn't modal leaves the page's.
 */
export async function structure(page: Page): Promise<string[]> {
  // A line with ": " in it stands in quotes, such as one that names "Booking link: Camera".
  const lines = (await page.locator('body').ariaSnapshot())
    .split('\n')
    .map((line) => line.replace(/^(\s*- )'((?:[^']|'')*)'/, (_, dash, said) => dash + said.replaceAll("''", "'")));
  const found = lines.flatMap((line, at) => {
    const [, role, rest = ''] = CONTROL.exec(line) ?? [];
    return role && !/^ ["/]/.test(rest) ? [`a ${role} without a name, after ${lines[at - 1]?.trim()}`] : [];
  });
  const levels = lines.flatMap((line) => {
    const [, name = '', level] = /^\s*- heading (".*"|)\s*\[level=(\d)\]/.exec(line) ?? [];
    return level ? [{ name, level: Number(level) }] : [];
  });
  const tops = levels.filter(({ level }) => level === 1).length;
  const dialog = lines.some((line) => /^\s*- dialog\b/.test(line));
  const beside = (await page.locator('[role="dialog"][aria-modal="false"]').count()) > 0;
  if (tops !== (dialog && !beside ? 0 : 1)) found.push(`${tops} headings of the first level`);
  for (const [at, { name, level }] of levels.entries()) {
    // The navigation's headings may come before the page's own first one.
    const before = levels[at - 1]?.level ?? 1;
    if (level > before + 1) found.push(`heading ${name} is of level ${level} after ${before}`);
  }
  // The filled button, beside the page's name, is at the end of its line: one looks for it at the same place everywhere.
  const early = await page.evaluate(() => {
    const buttons = [...document.querySelectorAll('[data-page-actions] :is(button, a)')];
    return buttons.slice(0, -1).find((one) => one.matches('.MuiButton-contained'))?.textContent ?? null;
  });
  if (early !== null) found.push(`the main button "${early}" is not the last beside the page's name`);
  // A row's name leads to it, in every list alike: in the look's own link, which is underlined under the pointer only.
  // A link among words needs its line: that's what tells it from them.
  const underlined = await page.evaluate(() =>
    [...document.querySelectorAll('table :is(td, th) a')]
      .filter((link) => getComputedStyle(link).textDecorationLine.includes('underline'))
      .filter((link) =>
        [...(link.parentNode?.childNodes ?? [])].every((part) => !(part instanceof Text) || !part.data.trim()),
      )
      .map((link) => link.textContent),
  );
  if (underlined.length > 0) found.push(`underlined in its table: "${underlined[0]}"`);
  return found;
}

/**
 * The text checks' tools (M5 spec §15.3): what an element shows, and which of it is bare (not one of our messages).
 * In the pseudo-locale `en-XA` each of our messages comes wrapped in `⟦…⟧`; names from the data, dates and numbers
 * come as they are, and Bryntum's own texts are left out by selector.
 */
import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { items } from './helpers';

export interface Found {
  readonly text: string;
  /** Where it shows: the element and up to two parents, as `tag[name].class`. */
  readonly where: string;
}

/**
 * Every visible text in the elements `host` matches, walking their open shadow roots (Bryntum's floats, menus and
 * tooltips, live in them too) and the elements in them: text, and the `aria-label`, `title` and `placeholder` a user
 * meets on our own markup (Bryntum's widgets, with their `b-` classes, label themselves from Bryntum's locale). Texts
 * inside an element that matches one of `skip` are left out.
 */
export async function visibleTexts(page: Page, host: string, skip: readonly string[]): Promise<Found[]> {
  return page.evaluate(
    ({ host, skip }) => {
      const found: { text: string; where: string }[] = [];
      const label = (element: Element) => {
        const name = element.getAttribute('name');
        const first = element.classList[0];
        return `${element.tagName.toLowerCase()}${name ? `[name="${name}"]` : ''}${first ? `.${first}` : ''}`;
      };
      /** The element's parent, or, at the top of a shadow root, its host. */
      const up = (node: Element): Element | null =>
        node.parentElement ?? ((node.getRootNode() as ShadowRoot).host as Element | undefined) ?? null;
      const where = (element: Element) => {
        const parts: string[] = [];
        for (let node: Element | null = element; node && parts.length < 3; node = up(node)) parts.unshift(label(node));
        return parts.join(' > ');
      };
      const shown = (element: Element): boolean => {
        // An option shows while its select does (its own box is empty).
        const box = element.closest('select') ?? element;
        return (
          box.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && box.getClientRects().length > 0
        );
      };
      /** Whether the element, or an element around it (through shadow roots), matches one of `skip`. */
      const skipped = (element: Element) => {
        for (let node: Element | null = element; node; node = up(node)) {
          if (skip.some((selector) => node?.matches(selector))) return true;
        }
        return false;
      };
      const walk = (root: ShadowRoot) => {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (node.nodeType === Node.TEXT_NODE) {
            const element = node.parentElement;
            // A long name on a narrow timeline stands in pieces between the places it may break at: read as one text.
            const pieces = element?.querySelector(':scope > .os-break') ? element : null;
            if (pieces && node !== pieces.firstChild) continue;
            const text = ((pieces ?? node).textContent ?? '').replace(/\s+/g, ' ').trim();
            if (!text || !element || element.closest('style, script') || skipped(element) || !shown(element)) continue;
            found.push({ text, where: where(element) });
            continue;
          }
          const element = node as Element;
          if (element.shadowRoot) walk(element.shadowRoot);
          if ([...element.classList].some((name) => name.startsWith('b-'))) continue;
          for (const attribute of ['aria-label', 'title', 'placeholder']) {
            const text = element.getAttribute(attribute)?.trim();
            if (text && !skipped(element) && shown(element))
              found.push({ text, where: `${where(element)} @${attribute}` });
          }
        }
      };
      for (const element of document.querySelectorAll(host)) if (element.shadowRoot) walk(element.shadowRoot);
      return found;
    },
    { host, skip },
  );
}

/** Dates and times as `en` writes them: month and weekday names, AM and PM. */
const DATE_WORDS =
  /\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?|Sun(?:day)?|Mon(?:day)?|Tue(?:s(?:day)?)?|Wed(?:nesday)?|Thu(?:r(?:s(?:day)?)?)?|Fri(?:day)?|Sat(?:urday)?|Su|Mo|Tu|We|Th|Fr|Sa|AM|PM)\b/g;

/** What's left of a text once the data's names are out: the longest first, so a name inside a longer one goes too. */
function withoutData(text: string, data: readonly string[]): string {
  let rest = text;
  for (const name of data) rest = rest.split(name).join(' ');
  return rest;
}

/**
 * The texts the pseudo-locale shows bare: what's left once our wrapped messages (innermost first), the data's names
 * and the dates are out still has a letter in it.
 */
export function bare(found: readonly Found[], data: readonly string[]): Found[] {
  return unique(
    found.filter(({ text }) => {
      let rest = text;
      while (/⟦[^⟦⟧]*⟧/.test(rest)) rest = rest.replace(/⟦[^⟦⟧]*⟧/g, ' ');
      rest = withoutData(rest, data).replace(DATE_WORDS, ' ');
      return /\p{L}/u.test(rest);
    }),
  );
}

const MESSAGES = new URL('../../core/src/i18n/', import.meta.url);

function catalog(language: 'en' | 'de'): Record<string, string> {
  return JSON.parse(readFileSync(new URL(`${language}.json`, MESSAGES), 'utf-8')) as Record<string, string>;
}

/**
 * Our English messages that German says otherwise: a whole one for those without parameters, and for the others
 * their runs of two words or more between the parameters.
 */
export function englishOnly(): { whole: Set<string>; runs: string[] } {
  const en = catalog('en');
  const de = catalog('de');
  const whole = new Set<string>();
  const runs: string[] = [];
  for (const [code, text] of Object.entries(en)) {
    if (de[code] === text || !/\p{L}/u.test(text)) continue;
    if (!text.includes('{')) {
      whole.add(text);
      continue;
    }
    if (/\{[^{}]*\{/.test(text)) continue; // plurals and selects: their branches aren't plain text
    for (const run of text.split(/\{[^{}]*\}/)) {
      const words = run.trim();
      if (words.split(/\s+/).filter((word) => /\p{L}/u.test(word)).length >= 2) runs.push(words);
    }
  }
  return { whole, runs };
}

/** The German page's texts that are one of our English messages, or hold a run of one. */
export function english(found: readonly Found[], data: readonly string[]): Found[] {
  const { whole, runs } = englishOnly();
  return unique(
    found.filter(({ text }) => {
      const rest = withoutData(text, data).trim();
      return whole.has(rest) || runs.some((run) => rest.includes(run));
    }),
  );
}

/** Each text at each place once, from the first step that met it. */
function unique(found: readonly Found[]): Found[] {
  const seen = new Set<string>();
  return found.filter((item) => {
    const key = `${item.text}\u0000${item.where.slice(item.where.indexOf(': ') + 2)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * The sample's names, as the user signed in on `page` reads them: workspaces and their trees' groups, resource types
 * (with their units) and booking types (with their fields' labels and choices, and categories), resources, calendars, bookings'
 * descriptions, fields and creators; longest first.
 */
export async function sampleData(page: Page): Promise<string[]> {
  const names = new Set<string>(['Alice', 'Bob', 'Chris', 'Dana']); // the demo's people, as "booked for" names them
  const take = (value: unknown, key = ''): void => {
    if (typeof value === 'string') {
      const keys = [
        'name',
        'label',
        'description',
        'title',
        'options',
        'fields',
        'value',
        'capacity_unit',
        'one', // a unit's singular and label, by language
        'other',
        'created_by',
        'category', // a booking type's (M8 spec §7.2): the filter panel's headings
      ];
      if (keys.includes(key)) names.add(value); // "Laptops (2 units)": the unit is the resource type's
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) take(item, key);
      return;
    }
    if (value && typeof value === 'object') {
      for (const [inner, item] of Object.entries(value)) take(item, key === 'fields' ? 'fields' : inner);
    }
  };
  const window = 'from=2026-10-01T00:00:00Z&to=2027-06-30T00:00:00Z&limit=500'; // a read spans 400 days at most
  for (const path of [
    'workspaces?limit=100',
    'resource-types?limit=100',
    'resources?limit=100',
    'calendars?limit=100',
  ]) {
    take(await items(page, path));
  }
  for (const workspace of await items<{ id: string; name: string }>(page, 'workspaces?limit=100')) {
    take(await items(page, `booking-types?workspace_id=${workspace.id}&limit=100`));
    const nodes = await page.request.get(`/scheduler/v1/workspaces/${workspace.id}/nodes`); // "Erlangen", "Lab A"
    take(await nodes.json());
    // The ranges' names: public holidays and the company's days off.
    for (const locale of ['en', 'de']) {
      const read = await page.request.get(
        `/scheduler/v1/workspaces/${workspace.id}/timeline?${window}&locale=${locale}`,
      );
      if (read.ok()) take(await read.json());
    }
    take(await items(page, `bookings?workspace_id=${workspace.id}&${window}`));
  }
  return [...names].filter((name) => name.trim()).sort((a, b) => b.length - a.length);
}

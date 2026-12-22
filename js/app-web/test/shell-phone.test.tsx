/**
 * The header on a phone (M10 spec §2.4): one line at 360 px, in light and dark alike (the rules below use no colour).
 * Approvals shows as an icon with its count and is named in words, as the bell is; the instance's name takes the room
 * left and ends in an ellipsis. The end-to-end run measures the height; here, the markup, the names and the rules.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NARROW_PX } from '../src/shell/narrow';
import { json } from './fake-api';
import { apiFor, renderApp, sessionOut, statusOut } from './render';

const CSS = readFileSync(join(import.meta.dirname, '..', 'src', 'styles', 'app.css'), 'utf8');
const LONG_NAME = 'Scheduling at the Institute for Applied Microscopy and Materials Research';

function narrowScreen(narrow: boolean) {
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (query: string) =>
      ({
        matches: narrow && query.includes(`max-width: ${NARROW_PX - 0.02}px`),
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }) as unknown as MediaQueryList,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  document.head.innerHTML = '';
});

const WORKSPACES = {
  items: [
    {
      id: 'w-1',
      name: 'Team',
      time_zone: 'Europe/Berlin',
      description: null,
      metadata: {},
      external_id: null,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    },
  ],
  next_cursor: null,
  actions: { 'w-1': ['book', 'approve'] },
};

/** An approver with `waiting` requests to decide and `unread` notices, in `language`. */
function approverApi(waiting: number, unread: number, language: 'en' | 'de' = 'en') {
  const session = sessionOut({ user: { ...sessionOut().user, locale: language } });
  return apiFor(session, statusOut({ instance_name: LONG_NAME }), {
    'GET /api/v1/workspaces': () => json(WORKSPACES),
    'GET /api/v1/notices/count': () => json({ unread }),
    'GET /api/v1/bookings': () =>
      json({
        items: Array.from({ length: waiting }, (_, i) => ({ id: `b-${i}`, series_id: null })),
        next_cursor: null,
      }),
    'GET /api/v1/series': () => json({ items: [], next_cursor: null }),
  });
}

const NAMES = {
  en: { approvals: 'Approvals, 3 waiting', bell: 'Notifications, 5 unread', menu: 'Menu', word: 'Approvals' },
  de: {
    approvals: 'Genehmigungen, 3 offen',
    bell: 'Benachrichtigungen, 5 ungelesen',
    menu: 'Menü',
    word: 'Genehmigungen',
  },
} as const;

describe('the header on a phone', () => {
  it.each(['en', 'de'] as const)(
    'shows approvals as an icon with its count, named in words, beside the bell (%s)',
    async (language) => {
      narrowScreen(true);
      renderApp('/o/a', approverApi(3, 5, language));
      const names = NAMES[language];
      const header = await screen.findByRole('banner');
      const approvals = await within(header).findByRole('link', { name: names.approvals });
      expect(approvals.getAttribute('href')).toBe('/o/a/approvals');
      expect(approvals.classList.contains('header-icon-link')).toBe(true);
      // Only the count is written: the word would not fit beside the bell on one line.
      expect(approvals.textContent).toBe('3');
      expect(approvals.textContent).not.toContain(names.word);
      expect(approvals.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
      const bell = await within(header).findByRole('link', { name: names.bell });
      expect(bell.textContent).toBe('5');
      expect(bell.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
      const menu = within(header).getByRole('button', { name: names.menu });
      // The one line: the name, Menu, approvals, the bell; the menu's own list (closed) under it.
      const brand = header.querySelector('.brand');
      expect(brand?.textContent).toBe(LONG_NAME);
      const line = [...header.children].filter((child) => !(child as HTMLElement).hidden);
      expect(line).toEqual([brand, menu, approvals, bell]);
    },
  );

  it('names approvals in words when nothing waits', async () => {
    narrowScreen(true);
    renderApp('/o/a', approverApi(0, 0));
    const header = await screen.findByRole('banner');
    const approvals = await within(header).findByRole('link', { name: 'Approvals' });
    expect(approvals.textContent).toBe('');
    expect(within(header).getByRole('link', { name: 'Notifications' }).textContent).toBe('');
  });

  it('writes the word on a wide screen, as before', async () => {
    narrowScreen(false);
    renderApp('/o/a', approverApi(3, 5));
    const approvals = await within(await screen.findByRole('banner')).findByRole('link', {
      name: 'Approvals, 3 waiting',
    });
    expect(approvals.textContent).toBe('Approvals3');
    expect(approvals.classList.contains('header-icon-link')).toBe(false);
    expect(approvals.querySelector('svg')).toBeNull();
  });
});

/** The style sheet's rules under the narrow breakpoint, as the browser reads them. */
function narrowRules(): CSSStyleRule[] {
  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.append(style);
  const media = [...(style.sheet?.cssRules ?? [])].filter(
    (rule): rule is CSSMediaRule => rule instanceof CSSMediaRule && rule.media.mediaText.includes('599.98px'),
  );
  return media.flatMap((rule) => [...rule.cssRules]).filter((rule) => rule instanceof CSSStyleRule);
}

/** The values `property` gets in `rules` whose selector list holds `selector` as one of its parts. */
function declared(rules: readonly CSSStyleRule[], selector: string, property: string): string[] {
  return rules
    .filter((rule) => rule.selectorText.split(',').some((part) => part.trim() === selector))
    .map((rule) => rule.style.getPropertyValue(property))
    .filter((value) => value !== '');
}

describe('the header’s rules on a phone', () => {
  it('lets the instance’s name give way and end in an ellipsis, and nothing else shrink', () => {
    const rules = narrowRules();
    expect(declared(rules, '.app-menu', 'order')).toEqual(['3']); // the menu's list opens on a line of its own
    expect(declared(rules, '.brand', 'min-width').join(' ')).toMatch(/^0(px)?$/);
    expect(declared(rules, '.brand', 'overflow')).toContain('hidden');
    expect(declared(rules, '.brand', 'text-overflow')).toContain('ellipsis');
    expect(declared(rules, '.brand', 'white-space')).toContain('nowrap');
    // A basis of 0: the name never pushes the buttons to a second line, it only takes what they leave.
    expect(
      declared(rules, '.brand', 'flex-basis')
        .concat(declared(rules, '.brand', 'flex'))
        .join(' '),
    ).toMatch(/(^|\s)0(px|%)?(\s|$)/);
    for (const selector of ['.menu-button', '.header-link', '.bell']) {
      expect(
        declared(rules, selector, 'flex-shrink')
          .concat(declared(rules, selector, 'flex'))
          .join(' '),
      ).toMatch(/none|(^|\s)0(\s|$)/);
    }
  });

  it('lets a long organization’s name break, and its list narrow, in the open menu', () => {
    const rules = narrowRules();
    expect(declared(rules, '.organization-name', 'overflow-wrap')).toContain('anywhere');
    expect(declared(rules, '.organization-switcher label', 'min-width').join(' ')).toMatch(/^0(px)?$/);
    expect(declared(rules, '.organization-switcher select', 'width')).toContain('100%');
  });

  it('gives an icon link a touch target as wide as it is tall', () => {
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.append(style);
    const rules = [...(style.sheet?.cssRules ?? [])].filter((rule) => rule instanceof CSSStyleRule);
    expect(declared(rules, '.app-header .header-icon-link', 'min-width')).toContain('var(--os-app-touch)');
    expect(declared(rules, '.app-header .bell', 'min-width')).toContain('var(--os-app-touch)');
  });
});

/**
 * The header on a phone (M10 spec §2.4, M11 spec §3): one line at 320 px. Approvals shows as an icon with its count and
 * is named in words, as the bell is; the instance's name takes the room left and ends in an ellipsis. The end-to-end
 * run measures it (phone-header.spec.ts); here, the parts, their names and what gives way.
 */
import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NARROW_PX } from '../src/shell/narrow';
import { json } from './fake-api';
import { mediaOf } from './pointer';
import { apiFor, renderApp, sessionOut, statusOut } from './render';

const LONG_NAME = 'Scheduling at the Institute for Applied Microscopy and Materials Research';

function narrowScreen(narrow: boolean) {
  vi.spyOn(window, 'matchMedia').mockImplementation(
    mediaOf((query) => narrow && query.includes(`max-width: ${NARROW_PX - 0.02}px`)),
  );
}

afterEach(() => {
  vi.restoreAllMocks();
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
  en: { approvals: 'Approvals, 3 waiting', bell: 'Notifications, 5 unread' },
  de: { approvals: 'Genehmigungen, 3 offen', bell: 'Benachrichtigungen, 5 ungelesen' },
} as const;

/** The name a screen reader says for a link or a button of the header. */
const named = (part: HTMLElement) => part.getAttribute('aria-label') ?? part.textContent;

describe('the header on a phone', () => {
  it.each(['en', 'de'] as const)(
    'shows approvals as an icon with its count, named in words, beside the bell (%s)',
    async (language) => {
      narrowScreen(true);
      renderApp('/o/a', approverApi(3, 5, language));
      const names = NAMES[language];
      const header = within(await screen.findByRole('banner'));
      const approvals = await header.findByRole('link', { name: names.approvals });
      expect(approvals.getAttribute('href')).toBe('/o/a/approvals');
      // Only the count is written: the word would not fit beside the bell on one line.
      expect(approvals.textContent).toBe('3');
      expect(approvals.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
      const bell = await header.findByRole('link', { name: names.bell });
      expect(bell.textContent).toBe('5');
      expect(bell.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
      // The one line: the name, approvals, the bell, the person's menu, and nothing else.
      const parts = [...screen.getByRole('banner').querySelectorAll<HTMLElement>('a, button')];
      expect(parts.map(named)).toEqual([LONG_NAME, names.approvals, names.bell, 'Alice']);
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
    expect(approvals.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
  });
});

describe('what gives way in the header on a phone', () => {
  it('is the instance’s name, which ends in an ellipsis, and nothing else', async () => {
    narrowScreen(true);
    renderApp('/o/a', approverApi(3, 5));
    const header = within(await screen.findByRole('banner'));
    const approvals = await header.findByRole('link', { name: NAMES.en.approvals });
    const name = getComputedStyle(header.getByText(LONG_NAME));
    expect([name.overflow, name.textOverflow, name.whiteSpace]).toEqual(['hidden', 'ellipsis', 'nowrap']);
    expect(getComputedStyle(header.getByRole('link', { name: LONG_NAME })).minWidth).toMatch(/^0(px)?$/);
    const bell = header.getByRole('link', { name: NAMES.en.bell });
    for (const part of [approvals, bell, header.getByRole('button', { name: 'Alice' })]) {
      expect(getComputedStyle(part).flexShrink, named(part) ?? '').toBe('0');
    }
  });

  it('lets a long organization’s name break in the person’s menu', async () => {
    narrowScreen(true);
    renderApp('/o/a', approverApi(0, 0));
    fireEvent.click(await screen.findByRole('button', { name: 'Alice' }));
    expect(getComputedStyle(within(await screen.findByRole('menu')).getByText('Acme')).overflowWrap).toBe('anywhere');
  });

  it('gives each icon a touch target as wide as it is tall', async () => {
    narrowScreen(true);
    renderApp('/o/a', approverApi(3, 5));
    const header = within(await screen.findByRole('banner'));
    const approvals = await header.findByRole('link', { name: NAMES.en.approvals });
    const bell = header.getByRole('link', { name: NAMES.en.bell });
    for (const part of [approvals, bell, header.getByRole('button', { name: 'Alice' })]) {
      const { width, height, minHeight } = getComputedStyle(part);
      expect(width, named(part) ?? '').toBe(height === 'auto' || height === '' ? minHeight : height);
      expect(width, named(part) ?? '').toMatch(/^\d+px$/);
    }
  });
});

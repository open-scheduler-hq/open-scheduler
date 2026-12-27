/**
 * A booking that repeats on My bookings, the organization's and Equipment's: it says so, and "Cancel booking" asks
 * which ones, only this one or all that are still to come. When somebody else changed a booking meanwhile, the list is
 * read again, so that the next try is about what it is now.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { booking, page, ROOM, series, VACATION, WORKSPACE } from './bookings';
import { EQUIPMENT_WORKSPACE, equipmentWorld } from './equipment';
import { type FakeRequest, type Handler, json, refused } from './fake-api';
import { apiFor, renderApp, sessionOut } from './render';

const ZONE = process.env.TZ;
const SERIES = '/api/v1/series/{series_id}';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-11T12:00:00Z') });
  process.env.TZ = 'Europe/Berlin';
});
afterEach(() => {
  vi.useRealTimers();
  process.env.TZ = ZONE;
});

/** Two Mondays of a series, and one booking alone. */
const DATES = [
  booking({ id: 'b-1', series_id: 's-1' }),
  booking({ id: 'b-2', series_id: 's-1', start: '2026-12-28T08:00:00Z', end: '2026-12-28T16:00:00Z' }),
  booking({ id: 'b-3', start: '2026-12-29T08:00:00Z', end: '2026-12-29T16:00:00Z' }),
];

/** The library's answers, where a cancelled booking stays so. */
function answers(more: Record<string, Handler> = {}, of: Record<string, unknown> = {}): Record<string, Handler> {
  const cancelled = new Set<string>();
  const now = () =>
    DATES.map((one) => ({ ...one, ...of, ...(cancelled.has(one.id) ? { status: 'cancelled', version: 4 } : {}) }));
  return {
    'GET /api/v1/bookings': (request) => {
      const items = request.query.get('overdue') === 'true' ? [] : now();
      const allowed = Object.fromEntries(items.map((one) => [one.id, one.status === 'cancelled' ? [] : ['cancel']]));
      return json(page(items, null, { users: [], allowed }));
    },
    'POST /api/v1/bookings/{booking_id}/cancel': (request) => {
      cancelled.add(request.params.booking_id ?? '');
      return json(now().find((one) => one.id === request.params.booking_id));
    },
    [`GET ${SERIES}`]: () => json(series({ allowed: ['cancel'], version: 7 })),
    [`POST ${SERIES}/cancel`]: () => {
      for (const one of DATES) if (one.series_id) cancelled.add(one.id);
      return json(series({ version: 8 }));
    },
    ...more,
  };
}

const IN_EQUIPMENT = { workspace_id: EQUIPMENT_WORKSPACE, booking_type_id: 'bt-room', booked_for: 'u-alice' };

const PAGES = {
  'the organization’s': {
    at: '/o/a/my',
    of: {},
    api: (more?: Record<string, Handler>) =>
      apiFor(sessionOut(), undefined, {
        'GET /api/v1/workspaces': () => json(page([WORKSPACE])),
        'GET /api/v1/notices/count': () => json({ unread: 0 }),
        'GET /api/v1/booking-types': () => json(page([VACATION])),
        'GET /api/v1/resources': () => json(page([ROOM])),
        'GET /api/v1/plugins/ai/proposals': () => json({ items: [] }),
        ...answers(more),
      }),
  },
  'Equipment’s': {
    at: '/o/a/equipment/bookings',
    of: IN_EQUIPMENT,
    api: (more?: Record<string, Handler>) =>
      equipmentWorld({
        more: answers(
          { 'GET /api/v1/plugins/products/equipment/qualifications/mine': () => json({ items: [] }), ...more },
          IN_EQUIPMENT,
        ),
      }),
  },
};

async function open(which: keyof typeof PAGES, more?: Record<string, Handler>) {
  const api = PAGES[which].api(more);
  renderApp(PAGES[which].at, api);
  await screen.findAllByRole('button', { name: 'Cancel booking' });
  const rows = () => within(screen.getByRole('main')).getAllByRole('listitem');
  const posts = () => api.requests.filter((request) => request.method === 'POST' && request.path.endsWith('/cancel'));
  const ask = async (index: number) => {
    fireEvent.click(within(rows()[index] as HTMLElement).getByRole('button', { name: 'Cancel booking' }));
    return within(await screen.findByRole('dialog', { name: 'Cancel booking' }));
  };
  return { api, rows, posts, ask };
}

describe.each(Object.keys(PAGES) as (keyof typeof PAGES)[])('on %s page', (which) => {
  it('each date of a series says that it repeats', async () => {
    const { rows } = await open(which);
    expect(rows().map((row) => within(row).queryByText('Repeats') !== null)).toEqual([true, true, false]);
  });

  it('cancels only this one', async () => {
    const { rows, posts, ask } = await open(which);
    const dialog = await ask(1);
    expect(await dialog.findByText('Every week on Monday, 4 times')).toBeTruthy();
    expect(dialog.getByText('This booking repeats. Which ones do you want to cancel?')).toBeTruthy();
    expect(dialog.getByText(/Dec 28, 2026/)).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Only this one' }));
    await waitFor(() => expect(within(rows()[1] as HTMLElement).getByText('Cancelled')).toBeTruthy());
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(posts().map((request) => request.path)).toEqual(['/api/v1/bookings/b-2/cancel']);
    expect(posts()[0]?.headers.get('If-Match')).toBe('"3"');
    expect(within(rows()[0] as HTMLElement).queryByText('Cancelled')).toBeNull();
  });

  it('cancels all that are still to come, says so, and shows them so', async () => {
    const { rows, posts, ask } = await open(which);
    const dialog = await ask(1);
    const all = dialog.getByRole('button', { name: 'All that are still to come' }) as HTMLButtonElement;
    await waitFor(() => expect(all.disabled).toBe(false));
    fireEvent.click(all);
    expect(await screen.findByText('All that were still to come are cancelled.')).toBeTruthy();
    await waitFor(() =>
      expect(rows().map((row) => within(row).queryByText('Cancelled') !== null)).toEqual([true, true, false]),
    );
    expect(posts().map((request: FakeRequest) => request.path)).toEqual(['/api/v1/series/s-1/cancel']);
    expect(posts()[0]?.headers.get('If-Match')).toBe('"7"');
  });

  it('keeps it, and asks a booking alone as before', async () => {
    const { rows, posts, ask } = await open(which);
    const dialog = await ask(0);
    fireEvent.click(dialog.getByRole('button', { name: 'Keep it' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const alone = within(rows()[2] as HTMLElement);
    fireEvent.click(alone.getByRole('button', { name: 'Cancel booking' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(posts()).toHaveLength(0);
    fireEvent.click(alone.getByRole('button', { name: 'Yes, cancel it' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
  });

  it.each([
    ['may not cancel the series', () => json(series({ allowed: [] }))],
    ['can’t read it', () => refused(403, 'forbidden')],
  ])('offers only this one to someone who %s', async (_, answer) => {
    const { ask } = await open(which, { [`GET ${SERIES}`]: answer });
    const dialog = await ask(0);
    await waitFor(() => expect(dialog.queryByRole('button', { name: 'All that are still to come' })).toBeNull());
    expect(dialog.getByRole('button', { name: 'Only this one' })).toBeTruthy();
  });

  it('says a refusal in the dialog, and cancels nothing', async () => {
    const { rows, ask } = await open(which, {
      'POST /api/v1/bookings/{booking_id}/cancel': () =>
        refused(409, 'booking.checked_out', { params: { resource_name: 'Room Ada' } }),
    });
    const dialog = await ask(0);
    fireEvent.click(dialog.getByRole('button', { name: 'Only this one' }));
    expect(await dialog.findByRole('alert')).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Keep it' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(rows().some((row) => within(row).queryByText('Cancelled'))).toBe(false);
  });

  /** Somebody else changed every booking (each ends later), and the series, after the page read them. */
  function changedMeanwhile() {
    const now = { version: 3, series: 7 };
    const say = (code: string) => (version: number) => (request: FakeRequest) =>
      request.headers.get('If-Match') === `"${version}"` ? undefined : refused(412, code);
    const later = (end: string) => new Date(Date.parse(end) + (now.version - 3) * 30 * 60_000).toISOString();
    const items = () => DATES.map((one) => ({ ...one, ...PAGES[which].of, end: later(one.end), version: now.version }));
    const more: Record<string, Handler> = {
      'GET /api/v1/bookings': (request) => {
        const found = request.query.get('overdue') === 'true' ? [] : items();
        const allowed = Object.fromEntries(found.map((one) => [one.id, ['cancel']]));
        return json(page(found, null, { users: [], allowed }));
      },
      'POST /api/v1/bookings/{booking_id}/cancel': (request) =>
        say('booking.stale')(now.version)(request) ??
        json({ ...items().find((one) => one.id === request.params.booking_id), status: 'cancelled', version: 9 }),
      [`GET ${SERIES}`]: () => json(series({ allowed: ['cancel'], version: now.series })),
      [`POST ${SERIES}/cancel`]: (request) =>
        say('series.stale')(now.series)(request) ?? json(series({ version: now.series + 1 })),
    };
    const change = () => {
      now.version += 1;
      now.series += 1;
    };
    return { more, change };
  }
  const SAID = 'This booking changed meanwhile. It now shows the latest state.';
  const texts = (rows: () => HTMLElement[]) => rows().map((row) => row.textContent);
  /** The list was read again: each row says when it ends now. */
  const readAgain = (rows: () => HTMLElement[], old: (string | null)[]) =>
    waitFor(() => {
      const now = texts(rows);
      expect(now).toHaveLength(3);
      expect(now.filter((text) => old.includes(text))).toEqual([]);
    });

  it('reads the list again after a stale answer, so that “Only this one” works then', async () => {
    const { more, change } = changedMeanwhile();
    const { rows, posts, ask } = await open(which, more);
    const old = texts(rows);
    change();
    const first = await ask(0);
    fireEvent.click(first.getByRole('button', { name: 'Only this one' }));
    const said = await screen.findByText(SAID);
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(said.closest('[tabindex="-1"]')).toBe(document.activeElement));
    await readAgain(rows, old);
    const again = await ask(0);
    fireEvent.click(again.getByRole('button', { name: 'Only this one' }));
    await waitFor(() => expect(within(rows()[0] as HTMLElement).getByText('Cancelled')).toBeTruthy());
    expect(posts().map((request) => request.headers.get('If-Match'))).toEqual(['"3"', '"4"']);
  });

  it('does the same for all that are still to come', async () => {
    const { more, change } = changedMeanwhile();
    const { rows, posts, ask } = await open(which, more);
    const all = async () => {
      const dialog = await ask(0);
      const button = dialog.getByRole('button', { name: 'All that are still to come' }) as HTMLButtonElement;
      await waitFor(() => expect(button.disabled).toBe(false));
      return button;
    };
    const old = texts(rows);
    const first = await all();
    change();
    fireEvent.click(first);
    expect(await screen.findByText(SAID)).toBeTruthy();
    await readAgain(rows, old);
    fireEvent.click(await all());
    expect(await screen.findByText('All that were still to come are cancelled.')).toBeTruthy();
    expect(posts().map((request) => request.headers.get('If-Match'))).toEqual(['"7"', '"8"']);
  });

  it('and for a booking alone', async () => {
    const { more, change } = changedMeanwhile();
    const { rows, posts } = await open(which, more);
    const old = texts(rows);
    change();
    const cancel = async () => {
      const row = within(rows()[2] as HTMLElement);
      fireEvent.click(row.getByRole('button', { name: 'Cancel booking' }));
      fireEvent.click(row.getByRole('button', { name: 'Yes, cancel it' }));
    };
    await cancel();
    expect(await screen.findByText(SAID)).toBeTruthy();
    await readAgain(rows, old);
    await cancel();
    await waitFor(() => expect(within(rows()[2] as HTMLElement).getByText('Cancelled')).toBeTruthy());
    expect(posts().map((request) => request.headers.get('If-Match'))).toEqual(['"3"', '"4"']);
  });
});

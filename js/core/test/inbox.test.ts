import { describe, expect, it } from 'vitest';
import { createApiClient } from '../src/api/client';
import { ProblemError } from '../src/api/problem';
import type { Booking } from '../src/api/types';
import { INBOX_LIMIT, readInbox } from '../src/views/inbox';
import { booking, fakeFetch, problem, WS } from './fixtures';

/** `count` requested bookings, numbered from `from`. */
function requests(from: number, count: number): Booking[] {
  return Array.from({ length: count }, (_, i) => {
    const n = from + i;
    return booking({ id: `0193a0a0-0000-7000-8000-${String(n).padStart(12, '0')}`, status: 'requested' });
  });
}

/** A server with `total` requests, answering pages by an offset cursor. */
function server(total: number) {
  const all = requests(0, total);
  return fakeFetch((request) => {
    const url = new URL(request.url);
    const limit = Number(url.searchParams.get('limit'));
    const at = Number(url.searchParams.get('cursor') ?? '0');
    const items = all.slice(at, at + limit);
    const next = at + limit < all.length ? String(at + limit) : null;
    const allowed = Object.fromEntries(items.map((item) => [item.id, ['approve', 'decline']]));
    const users = [{ id: `user-${at}`, display_name: `User ${at}` }];
    return Response.json({ items, next_cursor: next, allowed, users });
  });
}

function client(fetch: typeof globalThis.fetch) {
  return createApiClient({ baseUrl: 'https://example.test/scheduler/', fetch });
}

describe('readInbox', () => {
  it('asks for the workspace’s requests with their actions and names, 200 at a time', async () => {
    const fake = server(450);
    const inbox = await readInbox(client(fake.fetch), WS);
    expect(inbox.bookings).toHaveLength(450);
    expect(inbox.more).toBe(false);
    expect(fake.requests).toHaveLength(3);
    const first = new URL(fake.requests[0]?.url ?? '');
    expect(first.pathname).toBe('/scheduler/v1/bookings');
    expect(Object.fromEntries(first.searchParams)).toEqual({
      workspace_id: WS,
      status: 'requested',
      include: 'allowed,users',
      limit: '200',
    });
    expect(new URL(fake.requests[1]?.url ?? '').searchParams.get('cursor')).toBe('200');
  });

  it('reads the loans still out past their end instead, at any date (M8 part D 17a; final review I4)', async () => {
    const fake = server(3);
    const overdue = await readInbox(client(fake.fetch), WS, { overdue: true });
    expect(overdue.bookings).toHaveLength(3);
    expect(Object.fromEntries(new URL(fake.requests[0]?.url ?? '').searchParams)).toEqual({
      workspace_id: WS,
      overdue: 'true',
      include: 'allowed,users',
      limit: '200',
    });
  });

  it('merges what the user may do and the names across pages', async () => {
    const inbox = await readInbox(client(server(450).fetch), WS);
    expect(Object.keys(inbox.allowed)).toHaveLength(450);
    expect(inbox.users.map((user) => user.id)).toEqual(['user-0', 'user-200', 'user-400']);
  });

  it('stops at 1,000, and says there are more', async () => {
    const fake = server(1_234);
    const inbox = await readInbox(client(fake.fetch), WS);
    expect(INBOX_LIMIT).toBe(1_000);
    expect(inbox.bookings).toHaveLength(1_000);
    expect(inbox.more).toBe(true);
    expect(fake.requests).toHaveLength(5);
  });

  it('takes a smaller limit and page, and a last page that ends exactly at the limit has no more', async () => {
    const exact = await readInbox(client(server(10).fetch), WS, { limit: 10, page: 5 });
    expect([exact.bookings.length, exact.more]).toEqual([10, false]);
    const over = await readInbox(client(server(11).fetch), WS, { limit: 10, page: 4 });
    expect([over.bookings.length, over.more]).toEqual([10, true]);
  });

  it('throws the problem of a refused page, and a network failure as one', async () => {
    const refused = fakeFetch(() => Response.json(problem(403, 'forbidden'), { status: 403 }));
    await expect(readInbox(client(refused.fetch), WS)).rejects.toThrow(ProblemError);
    await expect(readInbox(client(refused.fetch), WS)).rejects.toMatchObject({ problem: { code: 'forbidden' } });
    const down = fakeFetch(() => {
      throw new TypeError('Failed to fetch');
    });
    await expect(readInbox(client(down.fetch), WS)).rejects.toMatchObject({ problem: { code: 'network.error' } });
  });

  it('dedupes a booking two pages list (a page boundary moved), keeping the later copy', async () => {
    const [a, b] = requests(0, 2) as [Booking, Booking];
    const pages = [
      { items: [a, b], next_cursor: 'x', allowed: { [a.id]: ['approve'], [b.id]: ['approve'] }, users: [] },
      { items: [{ ...b, version: 4 }], next_cursor: null, allowed: { [b.id]: ['decline'] }, users: [] },
    ];
    let call = 0;
    const fake = fakeFetch(() => Response.json(pages[call++]));
    const inbox = await readInbox(client(fake.fetch), WS);
    expect(inbox.bookings.map((item) => [item.id, item.version])).toEqual([
      [a.id, 3],
      [b.id, 4],
    ]);
    expect(inbox.allowed[b.id]).toEqual(['decline']);
  });
});

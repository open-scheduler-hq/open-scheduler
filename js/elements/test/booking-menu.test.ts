import { describe, expect, it, vi } from 'vitest';
import { bookingMenuEntries, type MenuHandlers, type MenuRecord } from '../src/views/booking-menu';

const words = (code: string) => `[${code}]`;

function record(overrides: Partial<MenuRecord> = {}): MenuRecord {
  return {
    status: 'requested',
    allowed: ['update', 'delete', 'cancel', 'approve'],
    inert: false,
    creating: false,
    ...overrides,
  };
}

function handlers(overrides: Partial<MenuHandlers> = {}): MenuHandlers {
  return { edit: vi.fn(), status: vi.fn(), plugins: [], ...overrides };
}

function shown(entries: ReturnType<typeof bookingMenuEntries>): string[] {
  return (entries ?? []).filter((entry) => !entry.hidden).map((entry) => entry.id);
}

describe('bookingMenuEntries', () => {
  it('gives no menu for a busy block, a private block or another workspace’s booking', () => {
    expect(bookingMenuEntries(record({ inert: true }), words, handlers())).toBeNull();
  });

  it('offers Edit, then Approve, Decline and Cancel for a request the user may decide, in the view’s words', () => {
    const entries = bookingMenuEntries(record(), words, handlers()) ?? [];
    expect(entries.map((entry) => [entry.id, entry.text, entry.weight, entry.hidden])).toEqual([
      ['editBooking', '[ui.edit]', 100, false],
      ['approveBooking', '[ui.approve]', 200, false],
      ['declineBooking', '[ui.decline]', 210, false],
      ['cancelBooking', '[ui.cancel_booking]', 220, false],
    ]);
    expect(entries.every((entry) => entry.icon?.startsWith('b-icon '))).toBe(true);
  });

  it('shows the stage a request waits at as a disabled first item (M8 part B, decision 29)', () => {
    const entries = bookingMenuEntries(record({ waiting: 'Waiting for: Team lead (1 of 2)' }), words, handlers()) ?? [];
    expect(entries[0]).toMatchObject({
      id: 'waitingFor',
      text: 'Waiting for: Team lead (1 of 2)',
      disabled: true,
      hidden: false,
    });
    expect(entries[0]?.weight).toBeLessThan(100);
    expect(entries.find((entry) => entry.id === 'approveBooking')?.text).toBe('[ui.approve]');
    expect(shown(bookingMenuEntries(record(), words, handlers()))).not.toContain('waitingFor');
  });

  it('offers Check out and Return only when the read allows them, after the status items (M8 part D)', () => {
    const status = vi.fn();
    const entries =
      bookingMenuEntries(record({ status: 'confirmed', allowed: ['check_out'] }), words, handlers({ status })) ?? [];
    expect(entries.filter((entry) => !entry.hidden).map((entry) => [entry.id, entry.text])).toEqual([
      ['checkOutBooking', '[ui.check_out]'],
    ]);
    entries.find((entry) => entry.id === 'checkOutBooking')?.onItem();
    expect(status).toHaveBeenCalledWith('check_out');
    expect(
      shown(bookingMenuEntries(record({ status: 'confirmed', allowed: ['return', 'update'] }), words, handlers())),
    ).toEqual(['editBooking', 'returnBooking']);
    // More than a day before its start, Check out waits (final review I5: the read's `allowed` doesn't age).
    const later = { start: new Date('2027-01-20T08:00:00Z'), now: new Date('2027-01-18T08:00:00Z') };
    expect(
      shown(bookingMenuEntries(record({ status: 'confirmed', allowed: ['check_out'], ...later }), words, handlers())),
    ).toEqual([]);
    expect(shown(bookingMenuEntries(record({ allowed: ['check_out'], creating: true }), words, handlers()))).toEqual(
      [],
    );
    expect(shown(bookingMenuEntries(record({ status: 'confirmed' }), words, handlers()))).not.toContain(
      'checkOutBooking',
    );
  });

  it('offers what the status allows and the user may do', () => {
    expect(shown(bookingMenuEntries(record({ status: 'confirmed' }), words, handlers()))).toEqual([
      'editBooking',
      'cancelBooking',
    ]);
    expect(shown(bookingMenuEntries(record({ allowed: ['cancel'] }), words, handlers()))).toEqual(['cancelBooking']);
    expect(shown(bookingMenuEntries(record({ allowed: 'nonsense' }), words, handlers()))).toEqual([]);
    expect(shown(bookingMenuEntries(record({ status: 'declined' }), words, handlers()))).toEqual(['editBooking']);
  });

  it('offers no status action on a booking being drawn', () => {
    expect(shown(bookingMenuEntries(record({ creating: true }), words, handlers()))).toEqual(['editBooking']);
  });

  it('adds the view’s own Delete when it has one, for a user who may delete a saved booking', () => {
    const remove = vi.fn();
    const entries = bookingMenuEntries(record(), words, handlers({ remove })) ?? [];
    expect(entries.at(-1)).toMatchObject({ id: 'deleteBooking', text: '[ui.delete]', weight: 500, hidden: false });
    expect(shown(bookingMenuEntries(record({ allowed: ['update'] }), words, handlers({ remove })))).toEqual([
      'editBooking',
    ]);
    expect(shown(bookingMenuEntries(record({ creating: true }), words, handlers({ remove })))).toEqual(['editBooking']);
    entries.at(-1)?.onItem();
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it('calls the handlers', () => {
    const given = handlers();
    const entries = bookingMenuEntries(record(), words, given) ?? [];
    for (const entry of entries) entry.onItem();
    expect(given.edit).toHaveBeenCalledTimes(1);
    expect(vi.mocked(given.status).mock.calls).toEqual([['approve'], ['decline'], ['cancel']]);
  });

  it('puts the plugins’ items last, the first after a separator', () => {
    const run = vi.fn();
    const plugins = [
      { text: 'Export', run },
      { text: 'Print', run },
    ];
    const entries = bookingMenuEntries(record(), words, handlers({ plugins })) ?? [];
    expect(entries.slice(-2).map((entry) => [entry.id, entry.text, entry.weight, entry.separator])).toEqual([
      ['osPlugin0', 'Export', 600, true],
      ['osPlugin1', 'Print', 601, false],
    ]);
    entries.at(-1)?.onItem();
    expect(run).toHaveBeenCalledTimes(1);
  });
});

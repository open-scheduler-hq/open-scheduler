/** The groups of the notification settings: every kind the app names is in one, in the order things happen. */
import { describe, expect, it } from 'vitest';
import en from '../src/i18n/en.json';
import { noticeGroups } from '../src/settings/notice-groups';

const PREFIX = 'app.notifications.kind.';
const NAMED = Object.keys(en)
  .filter((key) => key.startsWith(PREFIX))
  .map((key) => key.slice(PREFIX.length));
const of = (kinds: readonly string[]) => noticeGroups(kinds.map((kind) => ({ kind }))).map((group) => group.id);

describe('the groups of notices', () => {
  it('hold every kind the app has a name for, none of them among a plugin’s', () => {
    expect(NAMED.length).toBeGreaterThan(10);
    const groups = noticeGroups(NAMED.map((kind) => ({ kind })));
    expect(groups.map((group) => group.id)).toEqual(['approve', 'bookings', 'repeating', 'reminders']);
    expect(groups.flatMap((group) => group.kinds.map(({ kind }) => kind)).sort()).toEqual([...NAMED].sort());
  });

  it('order a booking’s notices as they happen, a repeating one’s the same way', () => {
    const [, bookings, repeating] = noticeGroups([...NAMED].sort().map((kind) => ({ kind })));
    const steps = ['booked_for_you', 'stage_approved', 'approved', 'declined', 'changed', 'cancelled', 'deleted'];
    expect(bookings?.kinds.map(({ kind }) => kind)).toEqual(steps.map((step) => `booking.${step}`));
    expect(repeating?.kinds.map(({ kind }) => kind)).toEqual(steps.map((step) => `series.${step}`));
  });

  it('put the products’ kinds where they belong, and a plugin’s last, in the server’s order', () => {
    const kinds = [
      'acme.b',
      'acme.a',
      'booking.overdue',
      'booking.requested',
      'products.equipment_return_due',
      'products.leave_waiting',
      'products.qualification_expiring',
      'products.qualifications_expiring',
    ];
    expect(noticeGroups(kinds.map((kind) => ({ kind }))).map((g) => [g.id, g.kinds.map(({ kind }) => kind)])).toEqual([
      ['approve', ['booking.requested', 'products.leave_waiting']],
      [
        'reminders',
        [
          'products.equipment_return_due',
          'booking.overdue',
          'products.qualification_expiring',
          'products.qualifications_expiring',
        ],
      ],
      ['others', ['acme.b', 'acme.a']],
    ]);
  });

  it('leave out a group without a kind', () => {
    expect(of(['series.changed'])).toEqual(['repeating']);
    expect(of([])).toEqual([]);
  });
});

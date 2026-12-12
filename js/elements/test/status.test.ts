import { createTranslator } from '@open-scheduler/core';
import { describe, expect, it } from 'vitest';
import {
  allowedOf,
  dialogTexts,
  EDIT_ITEM,
  ITEM_RIGHTS,
  MENU_ITEMS,
  STATUS_ACTIONS,
  statusItems,
  statusText,
} from '../src/status';

const EVERYTHING = ['update', 'delete', 'cancel', 'approve'] as const;

describe('statusItems', () => {
  it.each([
    ['requested', { approve: true, decline: true, cancel: true }],
    ['confirmed', { approve: false, decline: false, cancel: true }],
    ['declined', { approve: false, decline: false, cancel: false }],
    ['cancelled', { approve: false, decline: false, cancel: false }],
    [undefined, { approve: false, decline: false, cancel: false }],
    ['archived', { approve: false, decline: false, cancel: false }],
  ])('a %s booking offers %o to a user who may do everything', (status, offered) => {
    expect(statusItems(status, EVERYTHING)).toEqual(offered);
  });

  it.each([
    ['requested', ['cancel'], { approve: false, decline: false, cancel: true }],
    ['requested', ['approve'], { approve: true, decline: true, cancel: false }], // approve covers declining
    ['confirmed', ['approve'], { approve: false, decline: false, cancel: false }],
    ['requested', [], { approve: false, decline: false, cancel: false }],
  ] as const)('a %s booking offers a user allowed %o only %o', (status, allowed, offered) => {
    expect(statusItems(status, allowed)).toEqual(offered);
  });
});

describe('what the user may do with a bar', () => {
  it('reads the actions from the event, keeping only known ones', () => {
    expect(allowedOf(['update', 'fly', 'approve', 3])).toEqual(['update', 'approve']);
    expect(allowedOf(undefined)).toEqual([]);
    expect(allowedOf('update')).toEqual([]);
  });

  it('guards the Edit and Delete items', () => {
    expect(ITEM_RIGHTS).toEqual({ editBooking: 'update', deleteEvent: 'delete' });
    expect(EDIT_ITEM).toMatchObject({ id: 'editBooking', text: 'ui.edit', weight: 100 });
  });
});

describe('dialogTexts', () => {
  it.each([
    ['en', 'approve', 'Approve this booking?', 'Approve', 'Comment', 'Back'],
    ['en', 'decline', 'Decline this booking?', 'Decline', 'Comment', 'Back'],
    ['en', 'cancel', 'Cancel this booking?', 'Cancel booking', 'Comment', 'Back'],
    ['de', 'approve', 'Diese Buchung genehmigen?', 'Genehmigen', 'Kommentar', 'Zurück'],
    ['de', 'decline', 'Diese Buchung ablehnen?', 'Ablehnen', 'Kommentar', 'Zurück'],
    ['de', 'cancel', 'Diese Buchung stornieren?', 'Buchung stornieren', 'Kommentar', 'Zurück'],
    ['en', 'check_out', 'Check this booking out?', 'Check out', 'Comment', 'Back'],
    ['en', 'return', 'Take this booking back?', 'Return', 'Comment', 'Back'],
    ['de', 'check_out', 'Diese Buchung ausgeben?', 'Ausgeben', 'Kommentar', 'Zurück'],
    ['de', 'return', 'Diese Buchung zurücknehmen?', 'Zurücknehmen', 'Kommentar', 'Zurück'],
  ] as const)('%s, %s: asks "%s" and confirms with "%s"', (locale, action, title, confirm, comment, back) => {
    const { t } = createTranslator(locale);
    expect(dialogTexts(action, t)).toEqual({ title, confirm, comment, back });
  });
});

describe('MENU_ITEMS', () => {
  it('gives each action its own menu item, between Bryntum’s edit (100) and delete (500) items', () => {
    expect(STATUS_ACTIONS.map((action) => MENU_ITEMS[action].id)).toEqual([
      'approveBooking',
      'declineBooking',
      'cancelBooking',
    ]);
    for (const action of STATUS_ACTIONS) {
      const { weight, icon, text } = MENU_ITEMS[action];
      expect(weight).toBeGreaterThan(100);
      expect(weight).toBeLessThan(500);
      expect(icon).toMatch(/^b-icon b-icon-/);
      expect(createTranslator('de').t(text)).not.toBe(createTranslator('de').t('unknown'));
    }
  });
});

describe('statusText (M8 spec §3.5)', () => {
  it('says the stage a request waits at, else the status, in the list and the approvals inbox', () => {
    const { t } = createTranslator('en');
    expect(statusText('requested', { label: 'Team lead', index: 1, count: 2 }, t)).toBe(
      'Requested · Waiting for: Team lead (1 of 2)',
    );
    expect(statusText('requested', null, t)).toBe('Requested');
    expect(statusText('', null, t)).toBe('');
    expect(statusText('requested', { label: 'HR', index: 2, count: 2 }, createTranslator('de').t)).toContain(
      'Wartet auf: HR (2 von 2)',
    );
  });
});

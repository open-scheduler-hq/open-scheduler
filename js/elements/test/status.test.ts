import { createTranslator } from '@open-scheduler/core';
import { describe, expect, it } from 'vitest';
import { dialogTexts, MENU_ITEMS, STATUS_ACTIONS, statusItems } from '../src/status';

describe('statusItems', () => {
  it.each([
    ['requested', { approve: true, decline: true, cancel: true }],
    ['confirmed', { approve: false, decline: false, cancel: true }],
    ['declined', { approve: false, decline: false, cancel: false }],
    ['cancelled', { approve: false, decline: false, cancel: false }],
    [undefined, { approve: false, decline: false, cancel: false }],
    ['archived', { approve: false, decline: false, cancel: false }],
  ])('a %s booking offers %o', (status, offered) => {
    expect(statusItems(status)).toEqual(offered);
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

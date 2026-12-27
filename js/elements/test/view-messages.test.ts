// @vitest-environment happy-dom
import { createTranslator, type Warning } from '@open-scheduler/core';
import { expect, it } from 'vitest';
import { ViewMessages } from '../src/views/messages';

it('tells what the server warns of in one toast, and once what two resources are warned of alike', () => {
  const root = document.createElement('div').attachShadow({ mode: 'open' });
  const messages = new ViewMessages(document.createElement('div'), root, () =>
    createTranslator('en', { timeZone: 'UTC' }),
  );
  const limit = (max: number): Warning => ({
    code: 'booking.concurrent_limit',
    params: { max, at: '2026-12-14T00:00:00Z', scope: null },
    overridden: false,
  });
  messages.warned([limit(2), limit(2), limit(3)]);
  const shown = [2, 3].map((max) => `At most ${max} at once: that’s exceeded from Dec 14, 2026.`);
  expect(root.querySelector('.os-toast')?.textContent).toContain(shown.join('\n'));
  expect(root.textContent?.match(/At most 2/g)).toHaveLength(1);
});

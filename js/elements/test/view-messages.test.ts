// @vitest-environment happy-dom
import { createTranslator, type Problem, type Warning } from '@open-scheduler/core';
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

it('says a refusal in a toast, unless the page takes it on: then it is said once, by the page', () => {
  const root = document.createElement('div').attachShadow({ mode: 'open' });
  const element = document.createElement('div');
  const messages = new ViewMessages(element, root, () => createTranslator('en', { timeZone: 'UTC' }));
  const problem = { status: 409, code: 'booking.resource_not_in_workspace' } as unknown as Problem;
  const failure = { problem } as Parameters<ViewMessages['refused']>[0];
  const told: string[] = [];
  const toasts = () => root.querySelectorAll('.os-toast').length;
  for (const type of ['os-booking-rejected', 'os-error'] as const) {
    element.addEventListener(type, (event) => {
      told.push(event.detail.message);
      event.preventDefault();
    });
  }
  messages.refused(failure);
  messages.failed(problem);
  expect(told).toEqual(Array(2).fill('This resource isn’t part of this workspace.'));
  expect(toasts()).toBe(0);

  const other = new ViewMessages(document.createElement('div'), root, () => createTranslator('en'));
  other.refused(failure);
  expect(toasts()).toBe(1);
});

it('tells the page that a read worked, so that what it said of a failed one can go', () => {
  const root = document.createElement('div').attachShadow({ mode: 'open' });
  const element = document.createElement('div');
  const messages = new ViewMessages(element, root, () => createTranslator('en', { timeZone: 'UTC' }));
  const told: unknown[] = [];
  element.addEventListener('os-loaded', (event) => told.push(event.detail));
  messages.loaded();
  expect(told).toEqual([{}]);
  messages.back(); // nothing had failed
  messages.failed({ status: 0, code: 'network' } as unknown as Problem);
  messages.back(); // what it has may be out of date
  expect(told).toHaveLength(1);
  messages.loaded();
  messages.failed({ status: 0, code: 'network' } as unknown as Problem, true);
  messages.back();
  messages.back();
  expect(told).toHaveLength(3);
  // Out of date stays out of date, whatever else fails after it, until a read works.
  messages.failed({ status: 0, code: 'network' } as unknown as Problem);
  messages.failed({ status: 0, code: 'network' } as unknown as Problem, true);
  messages.back();
  expect(told).toHaveLength(3);
  messages.loaded();
  messages.failed({ status: 0, code: 'network' } as unknown as Problem, true);
  messages.back();
  expect(told).toHaveLength(5);
});

it('keeps the utilization’s failure apart: a read of the bookings doesn’t end it, only its own answer or its end', () => {
  const root = document.createElement('div').attachShadow({ mode: 'open' });
  const element = document.createElement('div');
  const messages = new ViewMessages(element, root, () => createTranslator('en', { timeZone: 'UTC' }));
  const told: string[] = [];
  for (const type of ['os-loaded', 'os-error']) element.addEventListener(type, () => told.push(type));
  const network = { status: 0, code: 'network' } as unknown as Problem;
  messages.stripOver(); // nothing had failed
  expect(told).toEqual([]);
  messages.stripFailed(network);
  messages.loaded();
  expect(told.splice(0)).toEqual(['os-error']);
  messages.stripOver();
  messages.stripOver();
  expect(told.splice(0)).toEqual(['os-loaded']);
  // With the bookings out of date, the strip's answer doesn't end what was said of those.
  messages.stripFailed(network);
  messages.failed(network);
  messages.stripOver();
  expect(told.splice(0)).toEqual(['os-error', 'os-error']);
  messages.loaded();
  expect(told.splice(0)).toEqual(['os-loaded']);
});

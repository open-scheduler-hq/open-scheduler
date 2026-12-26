/**
 * Back is held before the router hears of it (routing/hold-back.ts). Chromium tells the window's listeners in the order
 * they were added, capturing or not, so the app adds its own before the router's; happy-dom goes by the phase.
 */
import { waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

vi.mock('../src/App', () => ({ App: () => <p>the app</p> }));

it('listens before the router does', async () => {
  const added = vi.spyOn(window, 'addEventListener');
  document.body.innerHTML = '<div id="root"></div>';
  await import('../src/main');
  await waitFor(() => expect(document.body.textContent).toBe('the app'));
  const listeners = added.mock.calls.filter(([type]) => type === 'popstate').map(([, , how]) => how);
  // The hold's, a capturing one, then the router's: more than once, as React's strict mode mounts it twice.
  expect(listeners.length).toBeGreaterThan(1);
  expect(listeners.indexOf(true)).toBe(0);
  added.mockRestore();
});

import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { apiFor, renderApp, sessionOut } from './render';

describe('the app', () => {
  it('shows the not-found page for a path no route has, and focuses its heading', async () => {
    renderApp('/nope', apiFor(sessionOut()));
    const heading = await screen.findByRole('heading', { level: 1 });
    expect(heading.textContent).toMatch(/not found/i);
    await waitFor(() => expect(document.activeElement).toBe(heading));
    await waitFor(() => expect(document.title).toBe('Page not found · Open Scheduler'));
  });

  it('says so when the status cannot be read, and tries again', async () => {
    let up = false;
    const api = apiFor(sessionOut(), undefined, {
      'GET /api/app/v1/status': () => {
        if (!up) {
          up = true;
          throw new TypeError('Failed to fetch');
        }
        return new Response(
          JSON.stringify({
            setup_required: false,
            instance_name: 'Lab',
            sign_up: false,
            providers: [],
            smtp: false,
            locales: ['en'],
          }),
          { headers: { 'content-type': 'application/json' } },
        );
      },
    });
    renderApp('/nope', api);
    (await screen.findByRole('button', { name: 'Try again' })).click();
    expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeTruthy();
  });
});

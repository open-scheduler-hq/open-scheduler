import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { apiFor, renderApp, sessionOut, statusOut } from './render';

describe('the routes', () => {
  it('send every page to the setup screen until the installation is set up', async () => {
    for (const path of ['/', '/o/a', '/sign-in', '/settings/profile']) {
      const app = renderApp(path, apiFor(null, statusOut({ setup_required: true })));
      await waitFor(() => expect(app.location(), path).toBe('/setup'));
      app.unmount();
    }
    const app = renderApp('/setup', apiFor(null, statusOut({ setup_required: true })));
    await waitFor(() => expect(app.location()).toBe('/setup'));
  });

  it('send a signed-out person to sign in, coming back to the page with its query', async () => {
    const app = renderApp('/o/x/approvals?y=1', apiFor(null));
    await waitFor(() => expect(app.location()).toBe('/sign-in?next=%2Fo%2Fx%2Fapprovals%3Fy%3D1'));
  });

  it("send a scanned resource's permalink, signed out, to sign in and back", async () => {
    const app = renderApp('/o/x/r/r-1', apiFor(null));
    await waitFor(() => expect(app.location()).toBe('/sign-in?next=%2Fo%2Fx%2Fr%2Fr-1'));
  });

  it('send a signed-in person from the sign-in page to the start page, and that to the current organization', async () => {
    const app = renderApp('/sign-in', apiFor(sessionOut({ current_organization: 'b' })));
    await waitFor(() => expect(app.location()).toBe('/o/b'));
  });

  it('take the first organization when none is current, and the welcome page when there is none', async () => {
    const first = renderApp('/', apiFor(sessionOut({ current_organization: null })));
    await waitFor(() => expect(first.location()).toBe('/o/a'));
    first.unmount();
    const none = renderApp('/', apiFor(sessionOut({ organizations: [], current_organization: null })));
    await waitFor(() => expect(none.location()).toBe('/welcome'));
  });

  it("show the not-found page for an organization the session doesn't list, and for an unknown path", async () => {
    const other = renderApp('/o/zzz', apiFor(sessionOut()));
    expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeTruthy();
    await waitFor(() => expect(other.location()).toBe('/o/zzz'));
    other.unmount();
    renderApp('/nope', apiFor(sessionOut()));
    expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeTruthy();
  });

  it('open the profile for /settings', async () => {
    const app = renderApp('/settings', apiFor(sessionOut()));
    await waitFor(() => expect(app.location()).toBe('/settings/profile'));
  });

  it('show the page in the person’s language', async () => {
    renderApp('/nope', apiFor(sessionOut({ user: { ...sessionOut().user, locale: 'de-DE' } })));
    expect(await screen.findByRole('heading', { level: 1, name: 'Seite nicht gefunden' })).toBeTruthy();
    await waitFor(() => expect(document.documentElement.lang).toBe('de-DE')); // set in an effect, after the text
  });
});

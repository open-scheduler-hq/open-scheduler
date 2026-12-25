import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { apiFor, renderApp, sessionOut, statusOut } from './render';

/** The pages before signing in stand in one card that says whose installation this is (M11: the accepted look). */
describe('the pages before signing in', () => {
  it.each([
    '/sign-in',
    '/sign-in/second-factor',
    '/sign-in/link',
    '/sign-up',
    '/sign-up/check-email',
    '/forgot-password',
  ])('%s names the installation above its heading', async (path) => {
    renderApp(path, apiFor(null, statusOut({ instance_name: 'Acme planning', sign_up: true })));
    const heading = await screen.findByRole('heading', { level: 1 });
    const name = within(screen.getByRole('main')).getByText('Acme planning');
    expect(name.compareDocumentPosition(heading)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(document.activeElement).toBe(heading); // where a screen reader begins
  });

  it('the setup does too', async () => {
    renderApp('/setup', apiFor(null, statusOut({ instance_name: 'Acme planning', setup_required: true })));
    await screen.findByRole('heading', { level: 1 });
    expect(within(screen.getByRole('main')).getByText('Acme planning')).toBeTruthy();
  });

  it('a provider’s link has its text in the middle and no line under it, as a button has', async () => {
    renderApp('/sign-in', apiFor(null, statusOut({ providers: [{ slug: 'test-id', name: 'Test ID' }] })));
    const looks = getComputedStyle(await screen.findByRole('link', { name: 'Sign in with Test ID' }));
    expect(looks.display).toMatch(/flex$/); // for a finger it is taller than its text
    expect([looks.alignItems, looks.justifyContent, looks.textAlign]).toEqual(['center', 'center', 'center']);
    expect(looks.textDecoration).toBe('none');
  });

  it('a page of the signed-in doesn’t: its header says it', async () => {
    renderApp('/welcome', apiFor(sessionOut({ organizations: [], current_organization: null })));
    await screen.findByRole('heading', { level: 1 });
    expect(within(screen.getByRole('main')).queryByText('Open Scheduler')).toBeNull();
  });
});

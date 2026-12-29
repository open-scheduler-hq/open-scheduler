/**
 * The switch between light, dark and auto (M11 spec §3): a small button at the top right of every page, beside the
 * bell; on a phone it stands in the person's menu, where the header has no room for it, and the pages outside the frame
 * have it in the same corner at every width. mode.test.tsx has what it uses.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MODE_KEY } from '../src/theme/mode';
import { mouse } from './controls';
import { json } from './fake-api';
import { apiFor, renderApp, sessionOut, statusOut } from './render';
import { endSystem, lightSystem, refuseStorage, shown, systemTurns } from './scheme';

beforeEach(() => lightSystem());
afterEach(endSystem);

const signedIn = (language = 'en') =>
  apiFor(sessionOut({ user: { ...sessionOut().user, locale: language } }), undefined, {
    'GET /api/v1/workspaces': () => json({ items: [], next_cursor: null, actions: {} }),
    'GET /api/v1/notices/count': () => json({ unread: 0 }),
  });

/** The switch in the page's header, by its name. */
const button = async (name: string | RegExp = /^Appearance: /) =>
  within(await screen.findByRole('banner')).findByRole('button', { name });

/** Once the page is drawn: its heading takes the focus then. */
const page = () => screen.findByRole('heading', { level: 1 });

const choices = () =>
  screen
    .getAllByRole('menuitemradio')
    .map((item) => `${item.textContent}${item.getAttribute('aria-checked') === 'true' ? ' (chosen)' : ''}`);

const pick = async (name: string) => {
  fireEvent.click(await screen.findByRole('menuitemradio', { name }));
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
};

const picture = (element: HTMLElement) => element.querySelector('svg')?.innerHTML;

describe('the switch in the header', () => {
  it('opens three choices, Auto chosen at first', async () => {
    renderApp('/o/a', signedIn());
    fireEvent.click(await button('Appearance: Auto'));
    await screen.findByRole('menu', { name: 'Appearance: Auto' });
    expect(choices()).toEqual(['Light', 'Dark', 'Auto (chosen)']);
  });

  it('says so in German', async () => {
    renderApp('/o/a', signedIn('de'));
    fireEvent.click(await button('Darstellung: Automatisch'));
    await screen.findByRole('menu');
    expect(choices()).toEqual(['Hell', 'Dunkel', 'Automatisch (chosen)']);
  });

  it('changes the page, remembers it, and shows the choice in its name and its picture', async () => {
    renderApp('/o/a', signedIn());
    await page();
    const pictures = [picture(await button('Appearance: Auto'))];
    fireEvent.click(await button());
    await pick('Dark');
    expect(shown()).toBe('dark');
    expect(window.localStorage.getItem(MODE_KEY)).toBe('dark');
    const dark = await button('Appearance: Dark');
    pictures.push(picture(dark));
    expect(document.activeElement).toBe(dark); // the menu gave the focus back
    fireEvent.click(dark);
    await screen.findByRole('menu');
    expect(choices()).toEqual(['Light', 'Dark (chosen)', 'Auto']);
    await pick('Light');
    pictures.push(picture(await button('Appearance: Light')));
    expect(shown()).toBe('light');
    expect(new Set(pictures).size).toBe(3);
  });

  it('works by keys alone, starting at the choice made', async () => {
    renderApp('/o/a', signedIn());
    await page();
    (await button()).focus();
    const user = userEvent.setup();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Auto'));
    await user.keyboard('{ArrowUp}');
    expect(document.activeElement?.textContent).toBe('Dark');
    expect(shown()).toBe('light'); // moving chooses nothing yet
    await user.keyboard('{Enter}');
    await waitFor(() => expect(shown()).toBe('dark'));
  });

  it('says its name under the mouse, and its menu works with one', async () => {
    mouse();
    renderApp('/o/a', signedIn());
    await page();
    const user = userEvent.setup();
    await user.hover(await button('Appearance: Auto'));
    expect((await screen.findByRole('tooltip')).textContent).toBe('Appearance: Auto');
    await user.click(await button('Appearance: Auto'));
    await user.click(await screen.findByRole('menuitemradio', { name: 'Dark' }));
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(shown()).toBe('dark');
    expect(document.activeElement).toBe(await button('Appearance: Dark'));
  });

  it('follows the system with Auto, also where the storage holds what nobody knows', async () => {
    window.localStorage.setItem(MODE_KEY, 'purple');
    renderApp('/o/a', signedIn());
    await button('Appearance: Auto');
    systemTurns('dark');
    expect(shown()).toBe('dark');
    systemTurns('light');
    expect(shown()).toBe('light');
  });

  it('switches for this visit where the browser refuses its storage', async () => {
    refuseStorage();
    renderApp('/o/a', signedIn());
    fireEvent.click(await button());
    await pick('Dark');
    expect(shown()).toBe('dark');
  });

  it('is there on an account page and without an organization, too', async () => {
    const account = renderApp('/settings/profile', signedIn());
    await button();
    account.unmount();
    renderApp('/welcome', apiFor(sessionOut({ organizations: [], current_organization: null })));
    await button();
  });
});

describe('the switch on a phone', () => {
  beforeEach(() => lightSystem({ narrow: true }));

  it('stands in the person’s menu, not in the header', async () => {
    renderApp('/o/a', signedIn());
    const person = await screen.findByRole('button', { name: 'Alice' });
    expect(within(screen.getByRole('banner')).queryByRole('button', { name: /^Appearance/ })).toBeNull();
    fireEvent.click(person);
    const group = within(await screen.findByRole('menu')).getByRole('group', { name: 'Appearance' });
    expect(within(group).getAllByRole('menuitemradio')).toHaveLength(3);
    expect(choices()).toEqual(['Light', 'Dark', 'Auto (chosen)']);
    await pick('Dark');
    expect(shown()).toBe('dark');
  });

  it('is reached with the arrow keys among the menu’s other entries', async () => {
    renderApp('/o/a', signedIn());
    await page();
    (await screen.findByRole('button', { name: 'Alice' })).focus();
    const user = userEvent.setup();
    await user.keyboard('{Enter}');
    await screen.findByRole('menu');
    const passed: (string | null | undefined)[] = [];
    for (let step = 0; step < 12; step += 1) {
      passed.push(document.activeElement?.textContent);
      await user.keyboard('{ArrowDown}');
    }
    expect(passed).toEqual(expect.arrayContaining(['Account settings', 'Light', 'Dark', 'Auto', 'Sign out']));
  });
});

describe('the switch on the pages outside the frame', () => {
  const out = () => apiFor(null, statusOut({ sign_up: true }));
  const pages: [string, () => ReturnType<typeof apiFor>][] = [
    ['/setup', () => apiFor(null, statusOut({ setup_required: true }))],
    ['/sign-in', out],
    ['/sign-in/second-factor', out],
    ['/sign-in/link', out],
    ['/sign-up', out],
    ['/sign-up/check-email', out],
    ['/forgot-password', out],
    ['/reset-password', out],
    ['/verify-email', out],
    ['/invitation', out],
    ['/book', out],
    ['/visit', out],
    ['/nothing-here', signedIn],
    ['/o/not-mine', signedIn],
  ];

  for (const narrow of [false, true]) {
    it.each(pages)(`is there on %s, ${narrow ? 'on a phone too' : 'on a wide window'}`, async (path, api) => {
      lightSystem({ narrow });
      renderApp(path, api());
      expect(await page()).toBeTruthy();
      expect(screen.getAllByRole('banner')).toHaveLength(1);
      fireEvent.click(await button());
      await pick('Dark');
      expect(shown()).toBe('dark');
    });
  }

  it('is there when the app can’t reach its server', async () => {
    renderApp(
      '/sign-in',
      apiFor(null, undefined, { 'GET /api/app/v1/status': () => new Response(null, { status: 500 }) }),
    );
    expect(await screen.findByRole('alert')).toBeTruthy();
    await button();
  });
});

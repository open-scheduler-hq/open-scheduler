/**
 * The app's texts come a language at a time (src/i18n/texts.ts): what the page shows while they come, when the language
 * changes, and when they can't come. Each test has the app's modules to itself, so no language is here at its start.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Area } from '../src/routing/area';
import { me } from './account';
import { json, refused } from './fake-api';

/** A language's script, asked for by the app and let come, or fail, by the test. */
function held<Part>(area: Area<Part>) {
  const bring = area.bring;
  let waiting: { resolve(part: Part): void; reject(reason: unknown): void }[] = [];
  let asked = 0;
  vi.spyOn(area, 'bring').mockImplementation(() => {
    asked += 1;
    return new Promise<Part>((resolve, reject) => {
      waiting.push({ resolve, reject });
    });
  });
  const settle = (all: (one: (typeof waiting)[number]) => void) =>
    act(async () => {
      const now = waiting;
      waiting = [];
      for (const one of now) all(one);
    });
  return {
    asked: () => asked,
    async arrives() {
      const part = await bring();
      await settle((one) => one.resolve(part));
    },
    fails: () => settle((one) => one.reject(new TypeError('Failed to fetch dynamically imported module'))),
  };
}

let app: typeof import('./render');
let en: ReturnType<typeof held>;
let de: ReturnType<typeof held>;

beforeEach(async () => {
  vi.resetModules();
  const { TEXTS } = await import('../src/i18n/texts');
  en = held(TEXTS.en);
  de = held(TEXTS.de);
  app = await import('./render');
  vi.spyOn(window.navigator, 'languages', 'get').mockReturnValue(['en-US']);
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** The API for Alice, whose account is in `locale`; signed out until she signs in, when `out`. */
function world(locale: string | null, options: { out?: boolean } = {}) {
  const state = { locale, signedIn: !options.out, reachable: true };
  const session = () => {
    const found = app.sessionOut({ csrf_token: 'token-9' });
    return { ...found, user: { ...found.user, locale: state.locale } };
  };
  const api = app.apiFor(null, undefined, {
    'GET /api/app/v1/status': () => {
      if (!state.reachable) throw new TypeError('Failed to fetch');
      return json(app.statusOut());
    },
    'GET /api/app/v1/session': () => (state.signedIn ? json(session()) : refused(401, 'auth.required')),
    'POST /api/app/v1/auth/login': () => {
      state.signedIn = true;
      return json({ status: 'signed_in', csrf_token: 'token-9' });
    },
    'GET /api/app/v1/me': () => json(me({ locale: state.locale })),
    'PATCH /api/app/v1/me': (request) => {
      state.locale = (request.body as { locale: string }).locale;
      return json(me({ locale: state.locale }));
    },
  });
  const read = (path: string) => api.requests.filter((request) => request.path === `/api/app/v1/${path}`).length;
  return { api, state, read };
}

const title = (name: string) => screen.findByRole('heading', { level: 1, name });
const noTitle = () => expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
const loading = () => document.querySelector('main [aria-busy="true"]');
/** No message's code, whatever else is on the page. */
const noCode = () => expect(document.body.textContent).not.toMatch(/\bapp\.\w/);

/** The page's `reload`, watched. */
function reloads() {
  const reload = vi.fn();
  vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, reload });
  return reload;
}

describe('the texts of the page’s language', () => {
  it('are waited for: a loading page without a code, then the page', async () => {
    const { api, read } = world(null, { out: true });
    app.renderApp('/sign-in', api);
    await waitFor(() => expect(read('session')).toBe(1));
    expect(loading()).toBeTruthy();
    noTitle();
    noCode();
    await en.arrives();
    await title('Sign in');
    noCode();
    expect(de.asked()).toBe(0); // nobody reads German here
  });

  it('are the account’s: no English page first in an English browser', async () => {
    const { api } = world('de');
    app.renderApp('/settings/profile', api);
    await en.arrives();
    await waitFor(() => expect(de.asked()).toBeGreaterThan(0));
    noTitle();
    expect(loading()).toBeTruthy();
    await de.arrives();
    await title('Profil');
    expect(document.documentElement.lang).toBe('de');
  });

  it('are the account’s after signing in: the page to sign in stays until they are here', async () => {
    const { api } = world('de', { out: true });
    const page = app.renderApp('/sign-in?next=%2Fsettings%2Fprofile', api);
    await en.arrives();
    await title('Sign in');
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'alice@x.example' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'correct horse battery' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(de.asked()).toBeGreaterThan(0));
    expect(page.location()).toContain('/sign-in');
    await title('Sign in');
    await de.arrives();
    await title('Profil');
  });

  it('change with the person’s choice, once they are here', async () => {
    const { api } = world('en');
    app.renderApp('/settings/profile', api);
    await en.arrives();
    fireEvent.change(await screen.findByLabelText('Language'), { target: { value: 'de' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(de.asked()).toBeGreaterThan(0));
    await title('Profile');
    await de.arrives();
    await title('Profil');
    noCode();
  });
});

describe('texts that can’t come', () => {
  const FAILED = 'This page couldn’t be loaded';

  it('leave a page that says so and asks for them again', async () => {
    const { api, state } = world(null, { out: true });
    state.reachable = false;
    app.renderApp('/sign-in', api);
    await waitFor(() => expect(en.asked()).toBe(1));
    const reload = reloads();
    await en.fails();
    await title(FAILED);
    noCode();
    expect(screen.getByRole('button', { name: 'Appearance: Auto' })).toBeTruthy();

    // Still no connection: it says so again, and nothing is loaded anew.
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(en.asked()).toBe(2));
    await en.fails();
    await title(FAILED);
    expect(reload).not.toHaveBeenCalled();

    // One press brings the texts and what the start couldn't read.
    state.reachable = true;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(en.asked()).toBe(3));
    await en.arrives();
    await title('Sign in');
  });

  it('load the app anew when only they are gone: the server was updated since', async () => {
    const { api } = world(null, { out: true });
    app.renderApp('/sign-in', api);
    await waitFor(() => expect(en.asked()).toBe(1));
    const reload = reloads();
    await en.fails();
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(reload).not.toHaveBeenCalled(); // never by itself
    await waitFor(() => expect(en.asked()).toBe(2));
    await en.fails();
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  });

  it('leave the page in the language before, with a line that offers them again', async () => {
    const { api } = world('en');
    app.renderApp('/settings/profile', api);
    await en.arrives();
    fireEvent.change(await screen.findByLabelText('Language'), { target: { value: 'de' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(de.asked()).toBe(1));
    await de.fails(); // what the session waited for
    await waitFor(() => expect(de.asked()).toBe(2));
    await de.fails();
    const line = (await screen.findByText(/^Your language couldn’t be loaded/)).closest('[role="alert"]');
    await title('Profile');
    const name = screen.getByLabelText('Name');
    fireEvent.change(name, { target: { value: 'Alicia' } });
    fireEvent.click(within(line as HTMLElement).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(de.asked()).toBe(3));
    await de.arrives();
    await title('Profil');
    expect(name.isConnected).toBe(true); // the same field, with what was typed
    expect((name as HTMLInputElement).value).toBe('Alicia');
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

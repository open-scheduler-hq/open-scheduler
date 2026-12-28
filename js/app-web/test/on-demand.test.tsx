/** Pages whose script comes when they are opened: while it comes, when it can't come, and once it is here. */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InstanceAdminLayout } from '../src/admin/layout';
import { AccountLayout, SignedInLayout } from '../src/routing/guards';
import { pagesOf } from '../src/routing/on-demand';
import { NewVersion } from '../src/shell/new-version';
import { Page } from '../src/ui/page';
import { me } from './account';
import { json } from './fake-api';
import { apiFor, renderTree, sessionOut } from './render';

const AREA = {
  Settings: () => <Page title="Settings of the instance" />,
  Users: () => <Page title="All the users" />,
};

/** A script the test lets come (`arrives`) or fail (`fails`), each import by itself, in their order. */
function script() {
  const asked: { arrives(): void; is(answer: undefined): void; fails(): void }[] = [];
  const load = () =>
    new Promise<typeof AREA | undefined>((resolve, reject) => {
      asked.push({
        arrives: () => resolve(AREA),
        is: resolve,
        fails: () => reject(new TypeError('Failed to fetch dynamically imported module')),
      });
    });
  return { load, asked };
}

/** How often the server's status was asked for since `open`. */
let statusReads = 0;

/** The instance's administration, with two of its pages in `load`'s script. */
function open(
  load: () => Promise<typeof AREA | undefined>,
  status: () => Response | Promise<Response> = () => json(statusBody),
) {
  const area = pagesOf(load);
  const Settings = area((pages) => pages.Settings);
  const Users = area((pages) => pages.Users);
  statusReads = 0;
  const api = apiFor(sessionOut({ instance_admin: true }), undefined, {
    'GET /api/app/v1/me': () => json(me()),
    'GET /api/app/v1/status': () => {
      statusReads += 1;
      return statusReads === 1 ? json(statusBody) : status();
    },
  });
  return renderTree(
    '/admin/settings',
    api,
    <>
      <NewVersion />
      <Routes>
        <Route element={<SignedInLayout />}>
          <Route element={<AccountLayout />}>
            <Route path="/admin" element={<InstanceAdminLayout />}>
              <Route path="settings" element={<Settings />} />
              <Route path="users" element={<Users />} />
            </Route>
          </Route>
        </Route>
      </Routes>
    </>,
  );
}

const statusBody = {
  setup_required: false,
  instance_name: 'Open Scheduler',
  sign_up: false,
  providers: [],
  smtp: true,
  locales: ['en', 'de'],
};

const navigation = () => screen.findByRole('navigation', { name: 'Instance administration' });
const FAILED = 'This page couldn’t be loaded';

/** What the browser's own answer to a missing part of the app is, as Vite passes it on before the import settles. */
function preloadError() {
  const event = new Event('vite:preloadError', { cancelable: true });
  window.dispatchEvent(event);
  return event;
}

/** The page's `reload`, watched. */
function reloads() {
  const reload = vi.fn();
  vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, reload });
  return reload;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('a page whose script comes when it is opened', () => {
  it('leaves the frame standing while it comes, says it is loading, and takes the focus once it is here', async () => {
    const { load, asked } = script();
    open(load);
    const nav = await navigation();
    const main = await screen.findByRole('main');
    expect(main.textContent).toContain('Loading');
    expect(within(nav).getAllByRole('link')).toHaveLength(6);
    expect(screen.getByRole('banner')).toBeTruthy();

    asked[0]?.arrives();
    const heading = await screen.findByRole('heading', { level: 1, name: 'Settings of the instance' });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(await navigation()).toBe(nav); // the same one, never drawn anew
    expect(screen.getAllByRole('main')).toHaveLength(1);
  });

  it('is there at once for the area’s other pages', async () => {
    const { load, asked } = script();
    open(load);
    const nav = await navigation();
    await waitFor(() => expect(asked).toHaveLength(1));
    asked[0]?.arrives();
    await screen.findByRole('heading', { level: 1, name: 'Settings of the instance' });
    fireEvent.click(within(nav).getByRole('link', { name: 'Users' }));
    const heading = screen.getByRole('heading', { level: 1 }); // no loading in between
    expect(heading.textContent).toBe('All the users');
    expect(document.activeElement).toBe(heading);
    expect(asked).toHaveLength(1);
  });

  it('shows the page that is open by then, when the person goes on before it is here', async () => {
    const { load, asked } = script();
    open(load);
    const nav = await navigation();
    fireEvent.click(within(nav).getByRole('link', { name: 'Users' }));
    await waitFor(() => expect(asked).toHaveLength(1)); // one import for both
    asked[0]?.arrives();
    expect(await screen.findByRole('heading', { level: 1, name: 'All the users' })).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 1, name: 'Settings of the instance' })).toBeNull();
  });
});

describe('a page whose script can’t come', () => {
  it('says so with "Try again" inside the frame, which asks for it again', async () => {
    const { load, asked } = script();
    open(load);
    const nav = await navigation();
    await waitFor(() => expect(asked).toHaveLength(1));
    asked[0]?.fails();
    const heading = await screen.findByRole('heading', { level: 1, name: FAILED });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(screen.getByRole('alert').textContent).toContain('no connection');
    expect(await navigation()).toBe(nav);

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(asked).toHaveLength(2));
    asked[1]?.arrives();
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings of the instance' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: FAILED })).toBeNull();
  });

  it('asks again by itself when the person comes back to the area', async () => {
    const { load, asked } = script();
    open(load);
    const nav = await navigation();
    await waitFor(() => expect(asked).toHaveLength(1));
    asked[0]?.fails();
    await screen.findByRole('heading', { level: 1, name: FAILED });
    fireEvent.click(within(nav).getByRole('link', { name: 'Users' }));
    await waitFor(() => expect(asked).toHaveLength(2));
    asked[1]?.arrives();
    expect(await screen.findByRole('heading', { level: 1, name: 'All the users' })).toBeTruthy();
  });

  it('stays, without reloading, while the server can’t be reached', async () => {
    const { load, asked } = script();
    open(load, () => {
      throw new TypeError('Failed to fetch');
    });
    await waitFor(() => expect(asked).toHaveLength(1));
    const reload = reloads();
    asked[0]?.fails();
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(asked).toHaveLength(2));
    asked[1]?.fails();
    expect(await screen.findByRole('heading', { level: 1, name: FAILED })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
  });

  it('loads the app anew when only the script is gone: the server was updated since', async () => {
    const { load, asked } = script();
    open(load);
    await waitFor(() => expect(asked).toHaveLength(1));
    const reload = reloads();
    asked[0]?.fails();
    await screen.findByRole('heading', { level: 1, name: FAILED });
    expect(reload).not.toHaveBeenCalled(); // never by itself
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(asked).toHaveLength(2));
    asked[1]?.fails();
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  });

  it('leaves the next page alone, when the person has gone on before the server answers', async () => {
    const { load, asked } = script();
    let answer = () => {};
    const late = new Promise<Response>((resolve) => {
      answer = () => resolve(json(statusBody));
    });
    open(load, () => late);
    const nav = await navigation();
    await waitFor(() => expect(asked).toHaveLength(1));
    const reload = reloads();
    asked[0]?.fails();
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(asked).toHaveLength(2));
    asked[1]?.fails();
    await waitFor(() => expect(statusReads).toBe(2)); // asked whether the server is there, which takes its time
    fireEvent.click(within(nav).getByRole('link', { name: 'Users' }));
    await waitFor(() => expect(asked).toHaveLength(3));
    asked[2]?.arrives();
    await screen.findByRole('heading', { level: 1, name: 'All the users' });
    await act(async () => {
      answer();
      await late;
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(reload).not.toHaveBeenCalled(); // what they typed there would be gone
  });

  it('says it alone: the banner about a new version, which the app shows for its other parts, stays away', async () => {
    const { load, asked } = script();
    open(load);
    await waitFor(() => expect(asked).toHaveLength(1));
    const event = preloadError();
    expect(event.defaultPrevented).toBe(true); // no error in the console on top
    asked[0]?.is(undefined); // what the import gives then
    expect(await screen.findByRole('heading', { level: 1, name: FAILED })).toBeTruthy();
    expect(screen.queryByText(/A new version/)).toBeNull();

    // Another part of the app, later: the banner's to say again.
    preloadError();
    expect((await screen.findAllByText(/A new version/)).length).toBe(1);
  });
});

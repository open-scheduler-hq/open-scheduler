/** Rendering the app, or a tree of its parts, in a memory router over the fake API. */
import { createRegistry } from '@open-scheduler/core';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { type ReactNode, StrictMode } from 'react';
import {
  type Location,
  MemoryRouter,
  type NavigationType,
  useLocation,
  useNavigate,
  useNavigationType,
} from 'react-router';
import { App, AppProviders } from '../src/App';
import type { SessionOut, StatusOut } from '../src/api/types';
import type { PluginHost } from '../src/plugins/load';
import { fakeApi, type Handler, json, refused } from './fake-api';
// The pages that come when they are opened (routing/on-demand.tsx): read here already, so the first test that opens one
// waits for its script as long as any other does.
import '../src/admin/areas/instance';
import '../src/admin/areas/organization';
import '../src/admin/areas/scheduling';
import '../src/pages/shared';
import '../src/people/area';
import '../src/products/equipment/everyone';
import '../src/products/equipment/manage';
import '../src/products/gantt/everyone';
import '../src/products/leave/everyone';
import '../src/products/leave/manage';
import '../src/products/planning/everyone';
import '../src/products/planning/manage';
import '../src/settings/area';
import '../src/setup/start';
import '../src/visitors/area';

export function statusOut(overrides: Partial<StatusOut> = {}): StatusOut {
  return {
    setup_required: false,
    instance_name: 'Open Scheduler',
    sign_up: false,
    providers: [],
    smtp: true,
    locales: ['en', 'de'],
    ...overrides,
  };
}

export function sessionOut(overrides: Partial<SessionOut> = {}): SessionOut {
  return {
    user: {
      id: 'u-alice',
      email: 'alice@x.example',
      display_name: 'Alice',
      locale: 'en',
      time_zone: null,
      email_verified: true,
    },
    organizations: [
      { id: 'a', name: 'Acme' },
      { id: 'b', name: 'Beta' },
    ],
    current_organization: 'a',
    csrf_token: 'token-1',
    instance_admin: false,
    totp: false,
    second_factor_required: false,
    may_create_organization: false,
    ...overrides,
  };
}

/** The fake API of a person signed in with `session` (null: signed out), and the instance's `status`. */
export function apiFor(
  session: SessionOut | null,
  status: StatusOut = statusOut(),
  routes: Record<string, Handler> = {},
) {
  return fakeApi({
    'GET /api/app/v1/status': () => json(status),
    'GET /api/app/v1/session': () => (session ? json(session) : refused(401, 'auth.required')),
    'GET /api/v1/plugins': () => json([]),
    // The organization's products (M10): none, unless a test says otherwise.
    'GET /api/app/v1/products': () => json([]),
    // People's directory (M10 part B): as without the products plugin, unless a test says otherwise.
    'GET /api/v1/plugins/products/directory': () => refused(404, 'not_found'),
    // The library's "who am I": no organization's admin, unless a test says otherwise (part G). Never a 401: a test
    // that answers the session itself may pass no `session` here.
    'GET /api/v1/me': () =>
      json({ user: { id: session?.user.id ?? 'u-alice', display_name: '', groups: [] }, tenant_admin: false }),
    ...routes,
  });
}

/** Reports the router's location to `seen`, and its `navigate` to `steer`. */
function Probe(props: {
  seen(location: Location, how: NavigationType): void;
  steer(to: (path: string | number) => void): void;
}) {
  props.seen(useLocation(), useNavigationType());
  const navigate = useNavigate();
  props.steer((to) => (typeof to === 'number' ? navigate(to) : navigate(to)));
  return null;
}

/** Where the router is: `location()` as `path?query`, `current()` the whole location, `how()` how it got there. */
function tracker() {
  let current: Location | null = null;
  let navigation: NavigationType | null = null;
  let navigate: (path: string | number) => void = () => undefined;
  const visited: string[] = [];
  return {
    probe: (
      <Probe
        steer={(to) => {
          navigate = to;
        }}
        seen={(location, how) => {
          if (current?.key !== location.key) visited.push(`${location.pathname}${location.search}`);
          current = location;
          navigation = how;
        }}
      />
    ),
    visited: () => [...visited],
    /** Moves the router to `path`, as a link inside the app would, or by so many steps: `-1` is Back. */
    go: (path: string | number) => act(() => navigate(path)),
    location: () => (current ? `${current.pathname}${current.search}` : ''),
    current: () => current,
    how: () => navigation,
  };
}

/**
 * The whole app at `path`; `strict`: under React's StrictMode, as `main.tsx` renders it; `plugins`: a registry of the
 * test's own (by default a fresh one, so no test sees another's plugins) and how UI modules are imported.
 */
export function renderApp(
  path: string,
  api: ReturnType<typeof fakeApi>,
  options: { strict?: boolean; plugins?: PluginHost } = {},
) {
  const where = tracker();
  const tree = (
    <MemoryRouter initialEntries={[path]}>
      <App fetchImpl={api.fetch} plugins={options.plugins ?? { registry: createRegistry() }} />
      {where.probe}
    </MemoryRouter>
  );
  const result = render(options.strict ? <StrictMode>{tree}</StrictMode> : tree);
  return {
    ...result,
    location: where.location,
    current: where.current,
    how: where.how,
    visited: where.visited,
    go: where.go,
  };
}

/** The app's providers around `routes` (a test's own route tree), at `path`; `plugins` as `renderApp`'s. */
export function renderTree(
  path: string,
  api: ReturnType<typeof fakeApi>,
  routes: ReactNode,
  options: { plugins?: PluginHost } = {},
) {
  const where = tracker();
  const result = render(
    <MemoryRouter initialEntries={[path]}>
      <AppProviders fetchImpl={api.fetch} plugins={options.plugins ?? { registry: createRegistry() }}>
        {routes}
      </AppProviders>
      {where.probe}
    </MemoryRouter>,
  );
  return {
    ...result,
    location: where.location,
    current: where.current,
    how: where.how,
    visited: where.visited,
    go: where.go,
  };
}

/**
 * The page's own second headings, once it has one: the sidebar has some too, its groups' (`screen` alone would find
 * those first).
 */
export const pageHeadings = () => waitFor(() => within(screen.getByRole('main')).getAllByRole('heading', { level: 2 }));

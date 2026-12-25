/**
 * The products of a test plugin, "shelf" (Desks and Rooms), and the fake API of an organization that has them: for the
 * tests of the shell, the wizard and Admin → Products.
 */
import type { ProductStateOut } from '../src/api/types';
import { type Handler, json } from './fake-api';
import { apiFor, sessionOut } from './render';

export function workspaceOut(id: string, name: string, product: string | null = null) {
  return {
    id,
    name,
    time_zone: 'Europe/Berlin',
    description: null,
    metadata: {},
    external_id: null,
    product,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };
}

type Page = ProductStateOut['pages'][number];

export function page(
  id: string,
  label: string,
  permissions: string[] = [],
  delivery: Record<string, string> = {},
): Page {
  return { id, label, icon: 'grid', delivery: { kind: 'generic', view: 'list', ...delivery }, permissions };
}

export function productOut(id: string, name: string, overrides: Partial<ProductStateOut> = {}): ProductStateOut {
  return {
    id,
    plugin: 'shelf',
    name,
    description: `${name} for everyone`,
    pages: [page('home', `${name} home`)],
    home: 'home',
    added: true,
    enabled: true,
    workspace_id: `w-${id}`,
    ...overrides,
  };
}

export const DESKS = productOut('shelf.desks', 'Desks', {
  pages: [page('home', 'Desk board'), page('book', 'Book a desk'), page('manage', 'Manage desks', ['workspace.admin'])],
});
export const ROOMS = productOut('shelf.rooms', 'Rooms');

interface World {
  products?: ProductStateOut[];
  workspaces?: ReturnType<typeof workspaceOut>[];
  /** The person's permissions in each workspace. */
  held?: Record<string, string[]>;
  tenantAdmin?: boolean;
  workspaceAdmin?: boolean;
  more?: Record<string, Handler>;
  session?: ReturnType<typeof sessionOut>;
}

export function world(options: World = {}) {
  const products = options.products ?? [DESKS];
  const workspaces = options.workspaces ?? [
    ...products
      .filter((item) => item.workspace_id)
      .map((item) => workspaceOut(item.workspace_id ?? '', item.id, item.id)),
    workspaceOut('w-team', 'Team'),
  ];
  const held = options.held ?? {};
  return apiFor(options.session ?? sessionOut(), undefined, {
    'GET /api/app/v1/products': () => json(products),
    'GET /api/v1/workspaces': () =>
      json({
        items: workspaces,
        next_cursor: null,
        actions: Object.fromEntries(
          workspaces.map((item) => [item.id, options.workspaceAdmin ? ['book', 'admin'] : ['book']]),
        ),
      }),
    'GET /api/v1/workspaces/{workspace_id}': (request) =>
      json(workspaces.find((item) => item.id === request.params.workspace_id) ?? workspaces[0]),
    'GET /api/v1/me': (request) => {
      const workspace = request.query.get('workspace_id');
      return json({
        user: { id: 'u-alice', display_name: 'Alice', groups: [] },
        tenant_admin: options.tenantAdmin === true,
        permissions: workspace === null ? null : (held[workspace] ?? []),
      });
    },
    'GET /api/v1/notices/count': () => json({ unread: 0 }),
    'GET /api/app/v1/sample-organization': () =>
      json({ id: null, member: false, admins: [], may_create: true, offered: true, incomplete: false }),
    'GET /api/app/v1/organization/members': () => json({ items: [{ id: 'u-alice' }], next_cursor: null }),
    ...(options.more ?? {}),
  });
}

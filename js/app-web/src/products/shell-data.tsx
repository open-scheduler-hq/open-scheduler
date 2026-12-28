/**
 * What the organization's shell shows (M10 spec §2.4), read once per organization: the products it added, those the
 * person sees (switched on, with a workspace they may view) with the pages they may use, the other workspaces, and
 * what the person may do (approve, administer). The header, the sidebar, the phone bar and the product pages read it.
 *
 * A page shows when the person holds any of its `permissions` in the product's workspace (none listed: everyone who
 * may view it), from `GET /v1/me?workspace_id=`: a hint, since the server decides each request. A read that fails
 * shows no products: the workspaces stay reachable.
 */

import type { Workspace, WorkspaceAction } from '@open-scheduler/core';
import { createContext, type ReactNode, useContext, useLayoutEffect, useMemo, useState } from 'react';
import { useTenantAdmin } from '../admin/use-me';
import { unwrap } from '../api/problems';
import type { ProductPageOut, ProductStateOut } from '../api/types';
import { useApi } from '../api/use-api';
import { type Directory, readDirectory } from '../people/directory';
import { keyOrText, nameOf, usePlugins } from '../plugins/load';
import { useClients } from '../session/session';

export interface ShownProduct {
  readonly product: ProductStateOut;
  /** Its workspace's id. */
  readonly workspace: string;
  /** The pages the person may use, in the product's order. */
  readonly pages: readonly ProductPageOut[];
  /** Whether the person may book there for others: a hint, as the pages are. */
  readonly bookOthers: boolean;
}

export interface Shell {
  readonly organization: string;
  /** Whether the first reads are still running. */
  readonly loading: boolean;
  /** Whether the products' names are read (or can't be): until then they are their messages' codes, for nobody to see. */
  readonly named: boolean;
  /**
   * Whether each read has answered once, the directory's and the names' too: the navigation is known. A later read
   * changes nothing.
   */
  readonly settled: boolean;
  /** Every product the installation offers, and whether the organization added it. */
  readonly products: readonly ProductStateOut[];
  /** The products the person sees, with at least one page. */
  readonly shown: readonly ShownProduct[];
  /** The workspaces without a product that the person may view ("Other workspaces"). */
  readonly others: readonly Workspace[];
  /** The workspaces read, the products' too, and what the person may do in each: a first page of them. */
  readonly spaces: ReadonlyMap<string, { workspace: Workspace; actions: readonly WorkspaceAction[] }>;
  readonly approver: boolean;
  readonly workspaceAdmin: boolean;
  readonly tenantAdmin: boolean;
  /** People's directory answer (M10 spec §4.1): null while reading, without People's plugin, or when it fails. */
  readonly directory: Directory | null;
  reload(): void;
}

/** The pages of `pages` that `held` opens: any of a page's permissions, or none listed. */
export function visiblePages(pages: readonly ProductPageOut[], held: ReadonlySet<string>): ProductPageOut[] {
  return pages.filter((page) => page.permissions.length === 0 || page.permissions.some((name) => held.has(name)));
}

const ShellContext = createContext<Shell | null>(null);

/**
 * The name of the product a workspace holds (M10 spec §2.5), in `t`'s language (the server sends a message key), or
 * null for a workspace of its own. Empty while the names are still read.
 */
export function productName(
  t: (code: string) => string,
  shell: Shell | null,
  workspace: { product?: string | null },
): string | null {
  if (!workspace.product) return null;
  const found = shell?.products.find((product) => product.id === workspace.product);
  const key = found?.name ?? `${workspace.product}.name`;
  return shell?.named === false ? keyOrText(t, key) : nameOf(t, key, 'product');
}

/** The shell's data, on the pages of an organization and of the account; null where there is none to go to. */
export function useShell(): Shell | null {
  return useContext(ShellContext);
}

/** What is known of `organization` before anything is read. */
const unread = (organization: string): Shell => ({
  organization,
  loading: true,
  named: false,
  settled: false,
  products: [],
  shown: [],
  others: [],
  spaces: new Map(),
  approver: false,
  workspaceAdmin: false,
  tenantAdmin: false,
  directory: null,
  reload: () => undefined,
});

/** Reads the shell's data and hands it up; drawn anew for each organization. */
function ShellReader(props: { organization: string; onShell(shell: Shell): void }) {
  const { onShell } = props;
  const shell = useShellData(props.organization);
  useLayoutEffect(() => onShell(shell), [shell, onShell]);
  return null;
}

/**
 * The shell around `children`: `organization`'s, or none (null). It's read beside them, not around them, so that they
 * keep what they show when it changes: the recovery codes, there once, when the second factor lets the organization in.
 */
export function ShellProvider(props: { organization: string | null; children: ReactNode }) {
  const { organization } = props;
  const [read, setRead] = useState<Shell | null>(null);
  if (organization === null && read !== null) setRead(null); // back again, it is read anew
  const shell = useMemo(() => {
    if (organization === null) return null;
    return read?.organization === organization ? read : unread(organization);
  }, [organization, read]);
  return (
    <>
      {organization !== null && <ShellReader key={organization} organization={organization} onShell={setRead} />}
      <ShellContext.Provider value={shell}>{props.children}</ShellContext.Provider>
    </>
  );
}

function useShellData(organization: string): Shell {
  const { app, library, products } = useClients();
  const admin = useTenantAdmin(organization);
  const tenantAdmin = admin.admin === true;
  const { reread: adminAgain } = admin;
  // Still asked: a page that sends non-admins away waits (a failed question counts as no).
  const asking = admin.admin === null && admin.problem === null;
  const directory = useApi((signal) => readDirectory(products, signal), [products, organization]);
  const listed = useApi((signal) => unwrap(app.GET('/v1/products', { signal })), [app, organization]);
  const workspaces = useApi(
    (signal) =>
      unwrap(library.GET('/v1/workspaces', { params: { query: { include: 'actions', limit: 200 } }, signal })),
    [library, organization],
  );
  // The server names a product's workspace only to those who may view it: no need to find it among the workspaces
  // read here, which are a first page.
  const candidates = useMemo(
    () => (listed.data ?? []).filter((product) => product.added && product.enabled === true && product.workspace_id),
    [listed.data],
  );
  const held = useApi(
    async (signal) => {
      const found = new Map<string, ReadonlySet<string>>();
      await Promise.all(
        candidates.map(async (product) => {
          const workspace = product.workspace_id ?? '';
          try {
            const me = await unwrap(library.GET('/v1/me', { params: { query: { workspace_id: workspace } }, signal }));
            found.set(product.id, new Set(me.permissions ?? []));
          } catch {
            found.set(product.id, new Set()); // shows the pages everyone with the product has
          }
        }),
      );
      return found;
    },
    [library, candidates],
  );
  // Until every product's permissions are in: the pages a product shows decide where a page goes.
  const loading =
    asking || listed.loading || workspaces.loading || candidates.some((product) => held.data?.has(product.id) !== true);
  const texts = usePlugins(organization);
  const [named, setNamed] = useState(false);
  if (!named && (texts.ready || texts.failed)) setNamed(true);
  const [settled, setSettled] = useState(false);
  if (!settled && named && !loading && !directory.loading) setSettled(true);
  // What the reads hold, not the reads: those are new objects each time this is drawn, and the shell would be too.
  const { data: may } = held;
  const { data: all, reload: again } = listed;
  const { data: spaces, reload: spacesAgain } = workspaces;
  const { data: people, reload: peopleAgain } = directory;
  return useMemo<Shell>(() => {
    const permissions = may ?? new Map<string, ReadonlySet<string>>();
    const shown = candidates
      .map((product) => {
        const own = permissions.get(product.id) ?? new Set<string>();
        return {
          product,
          workspace: product.workspace_id ?? '',
          pages: visiblePages(product.pages, own),
          bookOthers: own.has('booking.book_any'),
        };
      })
      .filter((item) => item.pages.length > 0);
    const allowed = Object.values(spaces?.actions ?? {});
    return {
      organization,
      loading,
      named,
      settled,
      products: all ?? [],
      shown,
      others: (spaces?.items ?? []).filter((workspace) => !workspace.product),
      spaces: new Map(
        (spaces?.items ?? []).map((workspace) => [
          workspace.id,
          { workspace, actions: spaces?.actions?.[workspace.id] ?? [] },
        ]),
      ),
      approver: allowed.some((actions) => actions.includes('approve')),
      workspaceAdmin: allowed.some((actions) => actions.includes('admin')),
      tenantAdmin,
      directory: people ?? null,
      reload: () => {
        again();
        spacesAgain();
        peopleAgain();
        adminAgain();
      },
    };
  }, [
    organization,
    candidates,
    may,
    all,
    again,
    spaces,
    spacesAgain,
    people,
    peopleAgain,
    tenantAdmin,
    adminAgain,
    loading,
    named,
    settled,
  ]);
}

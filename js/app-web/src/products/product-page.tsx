/**
 * A product's pages (M10 spec §2.4) and the organization's landing.
 *
 * - `ProductRoute`: `/o/<org>/p/<product>/<page>` and the built-in bases (`/o/<org>/leave/<page>`): the page the
 *   person may use, drawn by its delivery (a generic page: the workspace page with its view fixed; an element: the
 *   plugin's custom element, once its UI loaded; while the plugins can't be read, it says so); anything else (an unknown
 *   or hidden page, a product switched off, a `builtin` page this version doesn't ship, an element that none of the
 *   plugins has) is the not-found page.
 * - `WorkspaceRoute`: `/o/<org>/w/<workspace>`; a product's workspace goes to the product's first page the person
 *   sees (a link to a day: the page that shows days), keeping the query, unless the link opens a booking or a proposal
 *   there: then the workspace page stays, with what it says once the person has acted, until their next visit.
 * - `Landing`: `/o/<org>`: the product used last, else the only or first one, else the workspaces.
 */
import { createElement, useEffect, useState } from 'react';
import { Navigate, useLocation, useNavigationType, useParams } from 'react-router';
import { useI18n } from '../i18n/provider';
import { NotFound } from '../pages/not-found';
import { WorkspacePage } from '../pages/pages';
import type { WorkspaceView } from '../pages/workspace-url';
import { WorkspacesPage } from '../pages/workspaces';
import { PluginsFailed } from '../plugins/failed';
import { nameOf, usePlugins } from '../plugins/load';
import { useSignedIn } from '../session/session';
import { LoadingPage } from '../ui/loading-page';
import { Page, PageTop } from '../ui/page';
import { BUILTIN_BASES, builtinProduct, DATED_PAGES, productBase, productPagePath } from './addresses';
import { PRODUCT_PARTS, useProductSoon } from './ahead';
import { Checklist } from './checklist';
import { EQUIPMENT_PAGES } from './equipment/pages';
import { GANTT_PAGES } from './gantt/pages';
import { LEAVE_PAGES } from './leave/pages';
import { PLANNING_PAGES } from './planning/pages';
import { browserStorage, readRememberedProduct, rememberProduct } from './remembered';
import { type ShownProduct, useShell } from './shell-data';

/** The pages the app ships for the built-in products, by the `page` of a `builtin` delivery. */
const BUILTIN_PAGES = new Map(
  Object.entries({ ...LEAVE_PAGES, ...EQUIPMENT_PAGES, ...PLANNING_PAGES, ...GANTT_PAGES }),
);

const GENERIC_VIEWS: readonly WorkspaceView[] = ['timeline', 'calendar', 'list'];

/** With the edges of the page that comes. */
const Loading = () => <LoadingPage />;

/** `base`: a built-in product's first segment (`leave`); without, the product is the address's `:product`. */
export function ProductRoute(props: { base?: string }) {
  const params = useParams();
  const { search } = useLocation();
  const shell = useShell();
  const org = params.org ?? '';
  const rest = params['*'] ?? '';
  const productId = props.base !== undefined ? (builtinProduct(props.base) ?? '') : (params.product ?? '');
  useProductSoon(productId);
  if (props.base === undefined && BUILTIN_BASES[productId]) {
    return <Navigate to={`${productBase(org, productId)}${rest ? `/${rest}` : ''}${search}`} replace />;
  }
  if (!shell || shell.loading) return <Loading />;
  const shown = shell.shown.find((item) => item.product.id === productId);
  if (!shown || rest.includes('/')) return <NotFound />;
  // The base opens the home page, or the first page the person sees when the home page isn't one of them.
  const pageId =
    rest !== '' ? rest : (shown.pages.find((item) => item.id === shown.product.home) ?? shown.pages[0])?.id;
  const page = shown.pages.find((item) => item.id === pageId);
  if (!page) return <NotFound />;
  return <ProductPage key={`${productId}\n${page.id}`} organization={org} shown={shown} pageId={page.id} />;
}

function ProductPage(props: { organization: string; shown: ShownProduct; pageId: string }) {
  const { t } = useI18n();
  const { session } = useSignedIn();
  const shell = useShell();
  const { shown, organization } = props;
  const page = shown.pages.find((item) => item.id === props.pageId);
  useEffect(() => {
    rememberProduct(browserStorage(), session.user.id, organization, shown.product.id);
  }, [session.user.id, organization, shown.product.id]);
  if (!page) return <NotFound />;
  const delivery = page.delivery as { kind?: unknown; view?: unknown; tag?: unknown; page?: unknown };
  const home = page.id === shown.product.home;
  const title = nameOf(t, page.label, 'page');
  const Builtin =
    delivery.kind === 'builtin' && typeof delivery.page === 'string' ? BUILTIN_PAGES.get(delivery.page) : undefined;
  // A page has its name and its words from its plugin's texts: it waits until those are read, or can't be.
  if (shell?.named === false) return <Loading />;
  let body = <NotFound />;
  if (delivery.kind === 'generic' && GENERIC_VIEWS.includes(delivery.view as WorkspaceView)) {
    body = <WorkspacePage workspace={shown.workspace} view={delivery.view as WorkspaceView} title={title} />;
  } else if (delivery.kind === 'element' && typeof delivery.tag === 'string') {
    body = <ElementPage organization={organization} workspace={shown.workspace} tag={delivery.tag} title={title} />;
  } else if (Builtin) {
    body = <Builtin organization={organization} workspace={shown.workspace} title={title} />;
  }
  return <PageTop.Provider value={home && <Checklist organization={organization} />}>{body}</PageTop.Provider>;
}

/**
 * A plugin's page: its custom element with the organization and the workspace, once the plugin's UI loaded. Whether
 * there is one, nobody knows before the plugins are read: when they can't be, it says that, with "Try again".
 */
function ElementPage(props: { organization: string; workspace: string; tag: string; title: string }) {
  const { t } = useI18n();
  const plugins = usePlugins(props.organization);
  if (plugins.failed) {
    return (
      <Page title={props.title}>
        <PluginsFailed text={t('app.plugins.pageFailed')} onRetry={plugins.retry} />
      </Page>
    );
  }
  if (!plugins.ready) return <Loading />;
  if (customElements.get(props.tag) === undefined) return <NotFound />;
  return (
    <Page title={props.title}>
      {createElement(props.tag, { organization: props.organization, workspace: props.workspace })}
    </Page>
  );
}

/** `/o/<org>/w/<workspace>`: a product's workspace goes to its product's page (M10 spec §2.4). */
export function WorkspaceRoute() {
  const { org = '', workspace = '' } = useParams();
  const { search } = useLocation();
  const how = useNavigationType();
  const { session } = useSignedIn();
  const shell = useShell();
  const query = new URLSearchParams(search);
  // Used last from here on, as one of its own pages would make it: the header goes on naming it on the next page.
  const product = shell?.shown.find((item) => item.workspace === workspace)?.product.id;
  useEffect(() => {
    if (product !== undefined) rememberProduct(browserStorage(), session.user.id, org, product);
  }, [session.user.id, org, product]);
  // The workspace whose page a link opened something on. Once the person has acted, the page drops the link's part from
  // the address (a replace) and says what was done, so it stays. Another workspace, or a link to this one, is a new
  // visit; a push that names a view is the page's own switch.
  const [opened, setOpened] = useState<string | null>(null);
  const linked = how === 'PUSH' && !query.has('view');
  const stays = query.has('proposal') || query.has('book') || (opened === workspace && !linked);
  const staying = stays ? workspace : null;
  if (opened !== staying) setOpened(staying);
  if (!stays && shell?.loading) return <Loading />;
  const shown = stays ? undefined : shell?.shown.find((item) => item.workspace === workspace);
  // Keyed: what one workspace's page says of something done there isn't another's.
  if (!shown) return <WorkspacePage key={workspace} />;
  const dated = query.has('date') ? DATED_PAGES[shown.product.id] : undefined;
  const first =
    shown.pages.find((page) => page.id === dated) ??
    shown.pages.find((page) => page.id === shown.product.home) ??
    shown.pages[0];
  if (!first) return <WorkspacePage key={workspace} />;
  query.delete('view'); // the product's page shows its own view
  const kept = query.toString();
  return <Navigate to={`${productPagePath(org, shown.product, first.id)}${kept ? `?${kept}` : ''}`} replace />;
}

/** `/o/<org>`: the product the person used last, else the only or the first one, else the workspaces. */
export function Landing() {
  const { org = '' } = useParams();
  const { session } = useSignedIn();
  const shell = useShell();
  // Most often the one used last, which is known before it is known which ones the person sees.
  useProductSoon(readRememberedProduct(browserStorage(), session.user.id, org, Object.keys(PRODUCT_PARTS)));
  if (!shell || shell.loading) return <Loading />;
  const ids = shell.shown.map((item) => item.product.id);
  const target = readRememberedProduct(browserStorage(), session.user.id, org, ids) ?? ids[0];
  if (target === undefined) return <WorkspacesPage />;
  return <Navigate to={productBase(org, target)} replace />;
}

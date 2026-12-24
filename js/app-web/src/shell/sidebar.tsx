/**
 * The organization's navigation (M10 spec §2.4). On a desktop, a sidebar: the current product's pages, a divider, then
 * the organization's pages the person may open (People, Locations, Products, Advanced, Organization admin) and the other
 * workspaces. On a
 * phone, a bar at the bottom with the product's first four pages, or three and "More", which opens the rest and the
 * organization's pages. The current product is the address's, else the one used last, else the first.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { Link, NavLink, useLocation } from 'react-router';
import { useI18n } from '../i18n/provider';
import { canWriteLocations } from '../people/directory';
import { keyOrText } from '../plugins/load';
import { productBase, productPagePath } from '../products/addresses';
import { browserStorage, readRememberedProduct } from '../products/remembered';
import { type Shell, type ShownProduct, useShell } from '../products/shell-data';
import { useOnNavigation } from '../routing/on-navigation';
import { useSignedIn } from '../session/session';

/** The product the address is in, else the one used last, else the first shown; null without one. */
export function useCurrentProduct(shell: Shell | null): ShownProduct | null {
  const { pathname } = useLocation();
  const { session } = useSignedIn();
  if (!shell || shell.shown.length === 0) return null;
  const inAddress = shell.shown.find((item) => {
    const base = productBase(shell.organization, item.product.id);
    return pathname === base || pathname.startsWith(`${base}/`);
  });
  if (inAddress) return inAddress;
  const ids = shell.shown.map((item) => item.product.id);
  const remembered = readRememberedProduct(browserStorage(), session.user.id, shell.organization, ids);
  return shell.shown.find((item) => item.product.id === remembered) ?? shell.shown[0] ?? null;
}

interface Entry {
  key: string;
  to: string;
  label: string;
  /** Whether only the exact address marks it current (a product's home, at its base). */
  end?: boolean;
}

function productEntries(organization: string, current: ShownProduct, t: (key: string) => string): Entry[] {
  return current.pages.map((page) => ({
    key: `page:${page.id}`,
    to: productPagePath(organization, current.product, page.id),
    label: keyOrText(t, page.label),
    end: page.id === current.product.home,
  }));
}

function organizationEntries(shell: Shell, t: (key: string) => string): Entry[] {
  const base = `/o/${encodeURIComponent(shell.organization)}`;
  const entries: Entry[] = [];
  if (shell.directory?.ready) {
    entries.push({ key: 'people', to: `${base}/people`, label: t('app.nav.people') });
    if (canWriteLocations(shell.directory)) {
      entries.push({ key: 'locations', to: `${base}/locations`, label: t('app.nav.locations') });
    }
  }
  if (shell.tenantAdmin) entries.push({ key: 'products', to: `${base}/admin/products`, label: t('app.nav.products') });
  if (shell.tenantAdmin || shell.workspaceAdmin) {
    entries.push({ key: 'advanced', to: `${base}/admin/advanced/workspaces`, label: t('app.nav.advanced') });
  }
  if (shell.tenantAdmin) {
    entries.push({ key: 'admin', to: `${base}/admin/organization`, label: t('app.nav.organizationAdmin') });
  }
  return entries;
}

function Entries(props: { entries: readonly Entry[] }) {
  return (
    <ul className="sidebar-list">
      {props.entries.map((entry) => (
        <li key={entry.key}>
          <NavLink to={entry.to} end={entry.end}>
            {entry.label}
          </NavLink>
        </li>
      ))}
    </ul>
  );
}

function OtherWorkspaces(props: { shell: Shell }) {
  const { t } = useI18n();
  const base = `/o/${encodeURIComponent(props.shell.organization)}`;
  if (props.shell.others.length === 0) return null;
  const heading = props.shell.shown.length > 0 ? t('app.nav.otherWorkspaces') : t('app.nav.workspaces');
  return (
    <div className="sidebar-group">
      <h2 id="sidebar-others" className="sidebar-heading">
        <Link to={`${base}/workspaces`}>{heading}</Link>
      </h2>
      <ul className="sidebar-list" aria-labelledby="sidebar-others">
        {props.shell.others.map((workspace) => (
          <li key={workspace.id}>
            <NavLink to={`${base}/w/${encodeURIComponent(workspace.id)}`}>{workspace.name}</NavLink>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Sidebar() {
  const { t } = useI18n();
  const shell = useShell();
  const current = useCurrentProduct(shell);
  if (!shell) return null;
  const pages = current ? productEntries(shell.organization, current, t) : [];
  const organization = organizationEntries(shell, t);
  if (pages.length === 0 && organization.length === 0 && shell.others.length === 0) return null;
  return (
    <nav className="sidebar" aria-label={t('app.nav.label')}>
      {current && (
        <div className="sidebar-group">
          <h2 className="sidebar-heading">{keyOrText(t, current.product.name)}</h2>
          <Entries entries={pages} />
        </div>
      )}
      {current && (organization.length > 0 || shell.others.length > 0) && <hr className="sidebar-divider" />}
      {organization.length > 0 && <Entries entries={organization} />}
      <OtherWorkspaces shell={shell} />
    </nav>
  );
}

/** How many of a product's pages the bar shows itself: four, or three and "More" when there are more. */
export const PHONE_PAGES = 4;

export function PhoneBar() {
  const { t } = useI18n();
  const shell = useShell();
  const current = useCurrentProduct(shell);
  const [open, setOpen] = useState(false);
  const sheet = useId();
  const more = useRef<HTMLButtonElement>(null);
  useOnNavigation(() => setOpen(false));
  useEffect(() => {
    if (!open) return;
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      more.current?.focus();
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [open]);
  if (!shell) return null;
  const pages = current ? productEntries(shell.organization, current, t) : [];
  const organization = organizationEntries(shell, t);
  const fits = pages.length <= PHONE_PAGES;
  const inBar = fits ? pages : pages.slice(0, PHONE_PAGES - 1);
  const rest = fits ? [] : pages.slice(PHONE_PAGES - 1);
  const hasMore = rest.length > 0 || organization.length > 0 || shell.others.length > 0;
  if (inBar.length === 0 && !hasMore) return null;
  return (
    <nav className="phone-bar" aria-label={t('app.nav.label')}>
      <ul className="phone-bar-list">
        {inBar.map((entry) => (
          <li key={entry.key}>
            <NavLink to={entry.to} end={entry.end}>
              {entry.label}
            </NavLink>
          </li>
        ))}
        {hasMore && (
          <li>
            <button
              ref={more}
              type="button"
              className="phone-bar-more"
              aria-expanded={open}
              aria-controls={sheet}
              onClick={() => setOpen((value) => !value)}
            >
              {t('app.nav.more')}
            </button>
          </li>
        )}
      </ul>
      <div id={sheet} className="phone-sheet" hidden={!open}>
        {rest.length > 0 && <Entries entries={rest} />}
        {organization.length > 0 && <Entries entries={organization} />}
        <OtherWorkspaces shell={shell} />
      </div>
    </nav>
  );
}

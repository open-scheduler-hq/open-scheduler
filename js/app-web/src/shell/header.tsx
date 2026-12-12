/**
 * The header (part F plan, Task 8): the instance's name, the organization, its workspaces, approvals, the person's
 * bookings, the bell and the person's menu. On an account page it names the session's current organization; without
 * one only the person's menu shows, and nothing is polled. Under 600 px all but the name and the bell fold behind
 * "Menu".
 */
import type { Workspace } from '@open-scheduler/core';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useTenantAdmin } from '../admin/use-me';
import { problemOf, unwrap } from '../api/problems';
import { useI18n } from '../i18n/provider';
import { useClients, useSession } from '../session/session';
import { ApprovalsLink, readApprovalsCount, useApprovalsChanged } from './approvals-count';
import { Bell, useNoticesRead } from './bell';
import { Disclosure, useOnNavigation } from './disclosure';
import { useNarrow } from './narrow';
import { OrganizationSwitcher } from './organization-switcher';
import { usePoll } from './poll';
import { UserMenu } from './user-menu';

export const POLL_EVERY = 60_000;

/** `organization`: the one the header names (null: none). */
export function Header(props: { organization: string | null }) {
  const { t } = useI18n();
  const { status } = useSession();
  const { library } = useClients();
  const organization = props.organization;
  const narrow = useNarrow();
  const [open, setOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [approver, setApprover] = useState(false);
  const [workspaceAdmin, setWorkspaceAdmin] = useState(false);
  const [unread, setUnread] = useState<number | null>(null);
  const [approvals, setApprovals] = useState<string | null>(null);
  const [nudge, setNudge] = useState(0);
  useNoticesRead(() => setNudge((value) => value + 1));
  useApprovalsChanged(() => setNudge((value) => value + 1));
  // Its own read (part G plan, decision 2): when it fails, only the link to the administration is missing. A
  // workspace's admins get the link too, from the first page of workspaces below (part H2 plan, decision 3).
  const admin = useTenantAdmin(organization).admin === true || workspaceAdmin;

  useOnNavigation(() => setOpen(false));

  useEffect(() => {
    if (!open) return;
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      menuButton.current?.focus();
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [open]);

  useEffect(() => {
    if (!organization) return;
    let current = true;
    unwrap(library.GET('/v1/workspaces', { params: { query: { include: 'actions', limit: 200 } } })).then(
      (page) => {
        if (!current) return;
        setWorkspaces(page.items);
        const allowed = Object.values(page.actions ?? {});
        setApprover(allowed.some((actions) => actions.includes('approve')));
        setWorkspaceAdmin(allowed.some((actions) => actions.includes('admin')));
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [library, organization]);

  usePoll(
    async () => {
      try {
        const [count, waiting] = await Promise.all([
          unwrap(library.GET('/v1/notices/count')),
          approver ? readApprovalsCount(library) : Promise.resolve(null),
        ]);
        setUnread(count.unread);
        setApprovals(waiting);
        return true;
      } catch (error) {
        return !problemOf(error).handled; // the session ended: stop
      }
    },
    { every: POLL_EVERY, enabled: organization !== null, key: `${organization}:${approver}:${nudge}` },
  );

  const base = organization ? `/o/${encodeURIComponent(organization)}` : null;
  return (
    <header className="app-header">
      <Link to="/" className="brand">
        {status.instance_name}
      </Link>
      {narrow && (
        <button
          ref={menuButton}
          type="button"
          className="menu-button"
          aria-expanded={open}
          aria-controls="app-menu"
          onClick={() => setOpen((value) => !value)}
        >
          {t('app.shell.menu')}
        </button>
      )}
      <nav id="app-menu" className="app-menu" aria-label={t('app.shell.navigation')} hidden={narrow && !open}>
        {organization && base && (
          <>
            <OrganizationSwitcher organization={organization} />
            <Disclosure label={t('app.shell.workspaces')} className="workspaces-menu">
              <ul className="menu-list">
                {workspaces.map((workspace) => (
                  <li key={workspace.id}>
                    <Link to={`${base}/w/${encodeURIComponent(workspace.id)}`}>{workspace.name}</Link>
                  </li>
                ))}
                <li>
                  <Link to={base}>{t('app.shell.allWorkspaces')}</Link>
                </li>
              </ul>
            </Disclosure>
            {approver && <ApprovalsLink organization={organization} count={approvals} />}
            <Link to={`${base}/my`} className="header-link">
              {t('app.shell.myBookings')}
            </Link>
          </>
        )}
        <UserMenu organization={organization} admin={admin} />
      </nav>
      {organization && <Bell organization={organization} unread={unread} />}
    </header>
  );
}

/**
 * Deleting a workspace: a dialog saying what goes with it, its "Delete" enabled only
 * once the workspace's name is typed exactly; afterwards the list says it's deleted (in the location's state: a
 * sentence, no secret).
 */
import type { Problem } from '@open-scheduler/core';
import { useId, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { problemOf, unwrap } from '../api/problems';
import type { WorkspaceOut } from '../api/types';
import { useI18n } from '../i18n/provider';
import { productName, useShell } from '../products/shell-data';
import { useClients } from '../session/session';
import { Dialog } from '../ui/dialog';
import { useAdminAccess } from './layout';

/** What the list reads from the location's state after a deletion. */
export interface DeletedState {
  deleted: string;
}

export function DeleteWorkspace(props: { workspace: WorkspaceOut; disabled?: boolean }) {
  const { t, translator } = useI18n();
  const { library } = useClients();
  const { org = '' } = useParams();
  const navigate = useNavigate();
  const access = useAdminAccess();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<Problem | null>(null);
  const { workspace } = props;
  const product = productName(t, useShell(), workspace);

  const remove = async () => {
    setBusy(true);
    setRefusal(null);
    try {
      await unwrap(
        library.DELETE('/v1/workspaces/{workspace_id}', { params: { path: { workspace_id: workspace.id } } }),
      );
    } catch (error) {
      const found = problemOf(error);
      setBusy(false);
      if (found.handled) return;
      if (found.problem.status !== 404) {
        setRefusal(found.problem);
        return;
      }
    }
    const state: DeletedState = { deleted: workspace.name };
    // Whom the person administers may have changed with it.
    access.reread();
    navigate(`/o/${org}/admin/advanced/workspaces`, { state });
  };

  if (product !== null) {
    // A product's workspace goes with the product's data (M10 spec §2.5): deleting it alone would leave the product
    // added without its workspace.
    return (
      <section className="admin-section" aria-labelledby={`${id}-heading`}>
        <h2 id={`${id}-heading`}>{t('app.adminWorkspaces.deleteHeading')}</h2>
        <p>
          {t('app.adminWorkspaces.productHolds', { name: product })}{' '}
          <Link to={`/o/${encodeURIComponent(org)}/admin/products`}>{t('app.adminWorkspaces.productWhere')}</Link>
        </p>
      </section>
    );
  }

  return (
    <section className="admin-section danger-zone" aria-labelledby={`${id}-heading`}>
      <h2 id={`${id}-heading`}>{t('app.adminWorkspaces.deleteHeading')}</h2>
      <button
        type="button"
        className="button danger"
        disabled={props.disabled}
        onClick={() => {
          setTyped('');
          setRefusal(null);
          setOpen(true);
        }}
      >
        {t('app.adminWorkspaces.delete')}
      </button>
      {open && (
        <Dialog title={t('app.adminWorkspaces.deleteTitle', { name: workspace.name })} onClose={() => setOpen(false)}>
          <p>{t('app.adminWorkspaces.deleteGoes')}</p>
          <div className="field">
            <label htmlFor={`${id}-name`}>{t('app.adminWorkspaces.typeName', { name: workspace.name })}</label>
            <input
              id={`${id}-name`}
              autoComplete="off"
              spellCheck={false}
              value={typed}
              onChange={(event) => setTyped(event.currentTarget.value)}
            />
          </div>
          {refusal && (
            <p className="notice problem" role="alert">
              {translator.formatProblem(refusal)}
            </p>
          )}
          <div className="form-actions">
            <button
              type="button"
              className="button danger"
              disabled={typed !== workspace.name || busy}
              onClick={() => void remove()}
            >
              {t('app.delete')}
            </button>
            <button type="button" className="button" onClick={() => setOpen(false)}>
              {t('app.cancel')}
            </button>
          </div>
        </Dialog>
      )}
    </section>
  );
}

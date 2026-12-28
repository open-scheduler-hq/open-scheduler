/**
 * The roles (`/o/<id>/admin/roles`): each with its preset and how many permissions it gives;
 * "Add missing preset roles" creates and catches up the six presets and says what changed; "New role", and a role's own
 * address (`…/roles/<role>`), open its dialog over the list (role.tsx).
 */
import Button from '@mui/material/Button';
import type { Problem } from '@open-scheduler/core';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { problemOf, unwrap } from '../api/problems';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useRouteDialog } from '../routing/dialog-address';
import { useClients } from '../session/session';
import { Actions } from '../ui/actions';
import { AddButton, useHolds } from '../ui/add-button';
import { useFocusRow } from '../ui/focus-row';
import { Loaded } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { Tag } from '../ui/tag';
import { Named } from './entry';
import { AdminList, Lead } from './list';
import { type RoleOut, readAdminNames, roleName } from './names';
import { refusalText, useRereadOnForbidden } from './refusal';
import { useRightsChanged } from './rights';
import { EditRole, NewRole } from './role';
import { StatusLine } from './status-line';

type Translate = (key: string, values?: Record<string, unknown>) => string;

/** A preset's name in the language shown. */
export function presetName(t: Translate, preset: string): string {
  return t(`app.roles.preset.${preset}`);
}

export function RolesPage() {
  const { t, translator } = useI18n();
  const clients = useClients();
  const { library } = clients;
  const dialog = useRouteDialog('role');
  const names = useApi((signal) => readAdminNames(clients, signal, { roles: true }), [clients]);
  useRereadOnForbidden(names.problem);
  const [note, setNote] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<Problem | null>(null);
  // What was said before the dialog is over: the same said again after it is news.
  useEffect(() => {
    if (dialog.value) setNote(null);
  }, [dialog.value]);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const focusRow = useFocusRow(names.data, statusLine);
  const rightsChanged = useRightsChanged();

  const addPresets = async () => {
    setNote(null);
    setRefusal(null);
    try {
      const roles = await unwrap(library.POST('/v1/roles/presets', {}));
      const shown = (role: RoleOut) => roleName(t, role, names.data?.roles ?? []);
      const added = roles.filter((role) => role.created).map(shown);
      const updated = roles.filter((role) => !role.created && role.gained.length > 0).map(shown);
      const parts = [
        ...(added.length > 0 ? [t('app.roles.presetsAdded', { names: added.join(', ') })] : []),
        ...(updated.length > 0 ? [t('app.roles.presetsUpdated', { names: updated.join(', ') })] : []),
      ];
      setNote(parts.length > 0 ? parts.join(' ') : t('app.roles.presetsCurrent'));
      if (updated.length > 0) rightsChanged();
      names.reload();
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setRefusal(found.problem);
    }
  };

  /** The list is read again, and the focus goes to the row of `id`, or to what the page says when it's gone. */
  const changed = (id: string) => {
    focusRow(id);
    names.reload();
  };

  const holds = useHolds(names.data?.roles);
  const add = <AddButton {...dialog.link('new')}>{t('app.roles.new')}</AddButton>;
  const presets = <Button onClick={() => void addPresets()}>{t('app.roles.presets')}</Button>;
  return (
    <Page
      title={t('app.admin.roles')}
      actions={
        holds && (
          <>
            {presets}
            {add}
          </>
        )
      }
    >
      <StatusLine ref={statusLine}>{note}</StatusLine>
      {refusal && (
        <Lead>
          <Notice kind="error">{refusalText(translator, refusal)}</Notice>
        </Lead>
      )}
      <Loaded loading={names.loading} problem={names.problem} reload={names.reload} kept={names.data !== undefined}>
        <AdminList<RoleOut>
          caption={t('app.admin.roles')}
          empty={t('app.roles.none')}
          start={
            <Actions>
              {add}
              {presets}
            </Actions>
          }
          rows={names.data?.roles ?? []}
          rowKey={(role) => role.id}
          columns={[
            {
              key: 'name',
              label: t('app.roles.name'),
              cell: (role) => (
                <Named>
                  <Link {...dialog.link(role.id)}>{roleName(t, role, names.data?.roles ?? [])}</Link>
                  {role.preset && <Tag>{t('app.roles.preset', { preset: presetName(t, role.preset) })}</Tag>}
                </Named>
              ),
            },
            { key: 'description', label: t('app.roles.description'), cell: (role) => role.description ?? '' },
            {
              key: 'permissions',
              label: t('app.roles.permissions'),
              cell: (role) => t('app.roles.count', { count: role.permissions.length }),
            },
          ]}
        />
      </Loaded>
      {dialog.value === 'new' && (
        <NewRole
          onClose={dialog.close}
          onMade={(role) => {
            setNote(t('app.roles.created', { name: role.name }));
            changed(role.id);
          }}
        />
      )}
      {dialog.value && dialog.value !== 'new' && (
        <EditRole
          key={dialog.value}
          id={dialog.value}
          roles={names.data?.roles ?? []}
          onClose={dialog.close}
          onSaved={(role) => {
            setNote(t(role ? 'app.admin.saved' : 'app.admin.unchanged'));
            if (role) changed(role.id);
          }}
          onDeleted={(name) => {
            setNote(t('app.roles.deleted', { name }));
            changed(dialog.value ?? '');
          }}
        />
      )}
    </Page>
  );
}

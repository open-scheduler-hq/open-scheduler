/**
 * The assignments (`/o/<id>/admin/assignments`): every role given, to whom and where, read
 * whole (the filter by `workspace_id` would need `workspace.admin` there) and filtered on the page by scope; "Add an
 * assignment" gives a role; removing asks first, and a refusal shows in its row.
 */
import Button from '@mui/material/Button';
import type { Problem } from '@open-scheduler/core';
import { useRef, useState } from 'react';
import { problemOf, unwrap } from '../api/problems';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { ConfirmButton } from '../ui/confirm-button';
import { SelectField } from '../ui/field';
import { Filters } from '../ui/filters';
import { Loaded } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { AddTo } from './add-to';
import { AssignmentForm } from './assignment-form';
import { AdminList, focusAfterRow, RowRefusal, rowIn, useFocusLater } from './list';
import { everyPage, PAGE, principalName, type RoleAssignmentOut, readAdminNames, roleName, scopeName } from './names';
import { refusalText, useRereadOnForbidden } from './refusal';
import { StatusLine } from './status-line';

/** The filter's value for assignments in the whole organization. */
export const WHOLE = 'organization';

/** Whether `assignment` is in the scope `filter` ('' everything, `WHOLE`, or a workspace's id). */
export function inScope(assignment: Pick<RoleAssignmentOut, 'workspace_id'>, filter: string): boolean {
  if (filter === '') return true;
  if (filter === WHOLE) return !assignment.workspace_id;
  return assignment.workspace_id === filter;
}

export function AssignmentsPage() {
  const { t, translator } = useI18n();
  const clients = useClients();
  const { library } = clients;
  const names = useApi(
    (signal) => readAdminNames(clients, signal, { members: true, groups: true, workspaces: true, roles: true }),
    [clients],
  );
  const list = useApi(
    (signal) =>
      everyPage<RoleAssignmentOut>((cursor) =>
        unwrap(
          library.GET('/v1/role-assignments', {
            params: { query: { limit: PAGE, ...(cursor ? { cursor } : {}) } },
            signal,
          }),
        ),
      ),
    [library],
  );
  useRereadOnForbidden(list.problem);
  const [filter, setFilter] = useState('');
  const [adding, setAdding] = useState(false);
  const [added, setAdded] = useState<RoleAssignmentOut[]>([]);
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  const [refusal, setRefusal] = useState<{ id: string; problem: Problem } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const listArea = useRef<HTMLDivElement>(null);
  const later = useFocusLater();

  const server = list.data?.items ?? [];
  const items = [...server, ...added.filter((item) => !server.some((other) => other.id === item.id))].filter(
    (item) => !removed.has(item.id),
  );
  const known = names.data;

  const reread = () => {
    setAdded([]);
    setRemoved(new Set());
    list.reload();
  };

  const remove = async (assignment: RoleAssignmentOut) => {
    setRefusal(null);
    setNote(null);
    const moveOn = focusAfterRow(rowIn(listArea.current, assignment.id), statusLine.current);
    try {
      await unwrap(
        library.DELETE('/v1/role-assignments/{role_assignment_id}', {
          params: { path: { role_assignment_id: assignment.id } },
        }),
      );
      setRemoved((before) => new Set([...before, assignment.id]));
      setNote(t('app.assignments.removed'));
      later(moveOn);
    } catch (error) {
      const found = problemOf(error);
      if (found.handled) return;
      if (found.problem.status === 404) {
        reread();
        return;
      }
      setRefusal({ id: assignment.id, problem: found.problem });
    }
  };

  return (
    <Page title={t('app.admin.assignments')}>
      <StatusLine ref={statusLine}>{note}</StatusLine>
      <Loaded
        loading={(list.loading && !list.data) || (names.loading && !names.data)}
        problem={list.problem ?? names.problem}
        reload={() => {
          reread();
          names.reload();
        }}
      >
        {known && (
          <>
            {adding && (
              <section aria-label={t('app.assignments.add')}>
                <AssignmentForm
                  names={known}
                  onCancel={() => setAdding(false)}
                  onAssigned={(assignment) => {
                    setAdded((before) => [...before, assignment]);
                    setAdding(false);
                    setNote(t('app.assignments.added'));
                  }}
                />
              </section>
            )}
            {(list.data?.cut || known.cut) && <Notice kind="warning">{t('app.admin.namesCut')}</Notice>}
            <AddTo
              none={items.length === 0}
              nothing={t('app.assignments.none')}
              start={
                !adding && (
                  <Button
                    variant="contained"
                    color="primary"
                    onClick={() => {
                      setAdding(true);
                      setNote(null);
                    }}
                  >
                    {t('app.assignments.add')}
                  </Button>
                )
              }
            >
              <Filters>
                <SelectField
                  name="scope"
                  label={t('app.assignments.show')}
                  value={filter}
                  onChange={setFilter}
                  options={[
                    { value: '', label: t('app.assignments.everything') },
                    { value: WHOLE, label: t('app.names.wholeOrganization') },
                    ...known.workspaces.map((workspace) => ({ value: workspace.id, label: workspace.name })),
                  ]}
                />
              </Filters>
              <div ref={listArea}>
                <AdminList<RoleAssignmentOut>
                  caption={t('app.admin.assignments')}
                  empty={filter ? t('app.assignments.noneHere') : t('app.assignments.none')}
                  rows={items.filter((item) => inScope(item, filter))}
                  rowKey={(item) => item.id}
                  columns={[
                    {
                      key: 'role',
                      label: t('app.assignments.role'),
                      cell: (item) => {
                        const role = known.role(item.role_id) ?? item.role;
                        return role ? roleName(t, role, known.roles) : t('app.names.formerRole');
                      },
                    },
                    {
                      key: 'who',
                      label: t('app.assignments.who'),
                      cell: (item) => principalName(t, known, item.principal),
                    },
                    {
                      key: 'where',
                      label: t('app.assignments.where'),
                      cell: (item) => scopeName(t, known, item.workspace_id),
                    },
                  ]}
                  actions={(item) => (
                    <>
                      <ConfirmButton
                        label={t('app.assignments.remove')}
                        confirm={t('app.assignments.removeConfirm')}
                        onConfirm={() => void remove(item)}
                      />
                      {refusal?.id === item.id && <RowRefusal>{refusalText(translator, refusal.problem)}</RowRefusal>}
                    </>
                  )}
                />
              </div>
            </AddTo>
          </>
        )}
      </Loaded>
    </Page>
  );
}

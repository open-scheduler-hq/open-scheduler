/**
 * A workspace's assignments (`…/workspaces/<id>/assignments`): the roles given in this
 * workspace (`GET /v1/role-assignments?workspace_id=`, every page), to whom; "Add an assignment" with the workspace
 * fixed; removing asks first, and a refusal shows in its row. The organization's admins may give a role to a group
 * and see groups by name; an admin of the workspace only can't read the organization's groups or members, so the
 * form offers a member or everyone, people are named from the people list and a group's assignment reads "A group".
 * A line under the heading says that roles given for the whole organization reach the workspace too, linking to the
 * organization's assignments for those who may open them. Without `admin` here the section says who can see it and
 * reads nothing.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import type { Problem } from '@open-scheduler/core';
import { useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { problemOf, unwrap } from '../api/problems';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { Actions } from '../ui/actions';
import { ConfirmButton } from '../ui/confirm-button';
import { Loaded } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { AssignmentForm } from './assignment-form';
import { Hint } from './hint';
import { useAdminAccess } from './layout';
import { AdminList, focusAfterRow, Lead, RowRefusal, rowIn, useFocusLater } from './list';
import { everyPage, PAGE, principalName, type RoleAssignmentOut, readAdminNames, roleName } from './names';
import { refusalText } from './refusal';
import { StatusLine } from './status-line';
import { useWorkspaceAdmin, WorkspaceSection } from './workspace-layout';

export function WorkspaceAssignmentsPage() {
  const { workspace, admin } = useWorkspaceAdmin();
  const { t } = useI18n();
  if (!admin) {
    return (
      <WorkspaceSection label="app.workspaceAdmin.assignments">
        <Notice kind="info">{t('app.workspaceAssignments.onlyAdmins')}</Notice>
      </WorkspaceSection>
    );
  }
  return <Assignments workspaceId={workspace.id} />;
}

function Assignments(props: { workspaceId: string }) {
  const { t, translator } = useI18n();
  const clients = useClients();
  const { library } = clients;
  const { scope } = useAdminAccess();
  const tenant = scope.tenant;
  const names = useApi(
    (signal) =>
      readAdminNames(
        clients,
        signal,
        tenant ? { members: true, groups: true, roles: true } : { people: true, roles: true },
      ),
    [clients, tenant],
  );
  const list = useApi(
    (signal) =>
      everyPage<RoleAssignmentOut>((cursor) =>
        unwrap(
          library.GET('/v1/role-assignments', {
            params: { query: { workspace_id: props.workspaceId, limit: PAGE, ...(cursor ? { cursor } : {}) } },
            signal,
          }),
        ),
      ),
    [library, props.workspaceId],
  );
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
    (item) => !removed.has(item.id) && item.workspace_id === props.workspaceId,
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
    <WorkspaceSection label="app.workspaceAdmin.assignments">
      <Lead>
        <OrganizationWide tenant={tenant} />
      </Lead>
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
            <Lead>
              {!adding && (
                <Actions>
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
                </Actions>
              )}
              {(list.data?.cut || known.cut) && <Notice kind="warning">{t('app.admin.namesCut')}</Notice>}
            </Lead>
            {adding && (
              <Box component="section" aria-label={t('app.assignments.add')} sx={{ mb: 3 }}>
                <AssignmentForm
                  names={known}
                  workspace={props.workspaceId}
                  groups={tenant}
                  onCancel={() => setAdding(false)}
                  onAssigned={(assignment) => {
                    setAdded((before) => [...before, assignment]);
                    setAdding(false);
                    setNote(t('app.assignments.added'));
                  }}
                />
              </Box>
            )}
            <div ref={listArea}>
              <AdminList<RoleAssignmentOut>
                caption={t('app.workspaceAdmin.assignments')}
                empty={t('app.workspaceAssignments.none')}
                rows={items}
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
          </>
        )}
      </Loaded>
    </WorkspaceSection>
  );
}

/** "Roles given for the whole organization reach this workspace too: …", linked for those who may open them. */
function OrganizationWide(props: { tenant: boolean }) {
  const { t } = useI18n();
  const { org = '' } = useParams();
  const marker = '\u0000';
  const [before = '', after = ''] = t('app.workspaceAssignments.organizationWide', { assignments: marker }).split(
    marker,
  );
  return (
    <Hint>
      {before}
      {props.tenant ? (
        <Link to={`/o/${encodeURIComponent(org)}/admin/assignments`}>{t('app.admin.assignments')}</Link>
      ) : (
        t('app.admin.assignments')
      )}
      {after}
    </Hint>
  );
}

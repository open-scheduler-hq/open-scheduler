/**
 * Projects (M10 spec §7.2), for everyone: the plan's projects with their client, status, days, budget and the hours
 * planned on them in the 13 weeks from this one (decision 9's planned hours: leave isn't taken off), the archived
 * ones apart; planners add one with New project. A product page has no sub-path, so its views are named in its query:
 * `?project=<id>` a project's page, `?project=new` the list with the form over it; without either, the list.
 */
import MuiLink from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import { type ReactNode, useRef, useState } from 'react';
import { Link } from 'react-router';
import { AdminList } from '../../admin/list';
import { formatDay } from '../../admin/numbers';
import { StatusLine } from '../../admin/status-line';
import { todayIn } from '../../admin/zoned';
import { unwrap } from '../../api/problems';
import { useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { type DialogAddress, useQueryDialog } from '../../routing/dialog-address';
import { useClients } from '../../session/session';
import { AddButton } from '../../ui/add-button';
import { Coloured } from '../../ui/coloured';
import { Empty } from '../../ui/empty';
import { useFocusRow } from '../../ui/focus-row';
import { Loaded } from '../../ui/loaded';
import { Page } from '../../ui/page';
import type { BuiltinPageProps } from '../builtin';
import { type PlanningData, type PlanningProject, usePlanning } from './data';
import { ProjectState } from './parts';
import { ProjectView } from './project';
import { AllProjects, datesText, ProjectDialog, projectsHref } from './project-form';
import { addDays, weekStartOf } from './weeks';

/** The list counts the hours planned in this week and the 12 after it. */
const WEEKS = 13;

export function ProjectsPage(props: BuiltinPageProps) {
  const plan = usePlanning(props.organization, props.workspace);
  const { t } = useI18n();
  const dialog = useQueryDialog('project');
  const listed = dialog.value === null || dialog.value === 'new';
  const add = plan.data?.can.plan && <AddButton {...dialog.link('new')}>{t('app.planning.projects.new')}</AddButton>;
  const project = listed ? undefined : plan.data?.projects.get(dialog.value ?? '');
  if (plan.data && project) {
    return (
      <ProjectView
        key={project.id}
        organization={props.organization}
        workspace={props.workspace}
        data={plan.data}
        project={project}
        problem={plan.problem}
        reload={plan.reload}
      />
    );
  }
  // Beside the title of the list alone; while the list is empty, the button stands in its place.
  const adds = listed && plan.data !== undefined && plan.data.projects.size > 0;
  return (
    <Page wide title={props.title} actions={adds ? add : undefined}>
      <Loaded loading={plan.loading} problem={plan.problem} reload={plan.reload} kept={plan.data !== undefined}>
        {plan.data &&
          (listed ? (
            <ProjectList {...props} data={plan.data} reload={plan.reload} dialog={dialog} add={add} />
          ) : (
            <>
              <AllProjects organization={props.organization} />
              {/* One just made isn't in the plan until that is read again. */}
              <Loaded loading={plan.loading} problem={null} reload={plan.reload}>
                <Empty title={t('app.planning.project.gone')} />
              </Loaded>
            </>
          ))}
      </Loaded>
    </Page>
  );
}

function ProjectList(props: {
  organization: string;
  data: PlanningData;
  reload(): void;
  dialog: DialogAddress;
  /** The planners' "New project". */
  add: ReactNode;
}) {
  const { t, tag } = useI18n();
  const { products } = useClients();
  const { data, dialog } = props;
  const [said, setSaid] = useState<ReactNode>(null);
  const line = useRef<HTMLParagraphElement>(null);
  const focusRow = useFocusRow(data, line);
  const from = weekStartOf(todayIn(data.zone), data.weekStart);
  const to = addDays(from, WEEKS * 7);
  const hours = useApi(
    async (signal) => {
      const found = await unwrap(
        products.GET('/v1/plugins/products/planning/hours', { params: { query: { from, to, step: 'week' } }, signal }),
      );
      const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
      return new Map(
        found.projects.map((each) => [each.project_id, { hours: sum(each.hours), tentative: sum(each.tentative) }]),
      );
    },
    [products, from, to, data],
  );
  const projects = [...data.projects.values()];
  const open = projects.filter((project) => !project.archived);
  const archived = projects.filter((project) => project.archived);

  const columns = [
    {
      key: 'name',
      label: t('app.planning.shared.project'),
      cell: (project: PlanningProject) => (
        <Coloured color={project.color}>
          <MuiLink
            component={Link}
            to={projectsHref(props.organization, `?project=${encodeURIComponent(project.id)}`)}
            sx={{ fontWeight: 550 }}
          >
            {project.name}
          </MuiLink>
        </Coloured>
      ),
    },
    {
      key: 'client',
      label: t('app.planning.shared.client'),
      cell: (project: PlanningProject) =>
        (project.clientId === null ? undefined : data.clients.get(project.clientId)?.name) ??
        t('app.planning.shared.noClient'),
    },
    {
      key: 'status',
      label: t('app.planning.project.status'),
      cell: (project: PlanningProject) => <ProjectState project={project} />,
    },
    {
      key: 'dates',
      label: t('app.planning.project.dates'),
      cell: (project: PlanningProject) => datesText(t, tag, project.start, project.end),
    },
    {
      key: 'budget',
      label: t('app.planning.shared.budget'),
      cell: (project: PlanningProject) =>
        project.budget === null
          ? t('app.planning.shared.noBudget')
          : project.budget.hours === null
            ? t('app.planning.projects.budgetElsewhere')
            : t('app.planning.shared.hours', { hours: project.budget.hours }),
    },
    {
      key: 'planned',
      label: t('app.planning.project.planned'),
      cell: (project: PlanningProject) => {
        // Empty until the hours are read: a failed read is said above the list.
        if (!hours.data) return '';
        const found = hours.data.get(project.id) ?? { hours: 0, tentative: 0 };
        return found.tentative > 0
          ? t('app.planning.projects.plannedTentative', found)
          : t('app.planning.shared.hours', { hours: found.hours });
      },
    },
  ];

  const form = dialog.value !== null && (
    <ProjectDialog
      data={data}
      reload={props.reload}
      onClose={dialog.close}
      onSaved={(note, project) => {
        setSaid(
          <>
            {note}{' '}
            <MuiLink
              component={Link}
              to={projectsHref(props.organization, `?project=${encodeURIComponent(project ?? '')}`)}
            >
              {t('app.planning.project.form.open')}
            </MuiLink>
          </>,
        );
        props.reload();
        if (project) focusRow(project);
      }}
    />
  );
  if (projects.length === 0) {
    return (
      <>
        <Empty title={t('app.planning.projects.empty')} action={props.add} />
        {form}
      </>
    );
  }
  return (
    <>
      <StatusLine ref={line}>{said}</StatusLine>
      <Typography sx={{ mb: 2, color: 'text.secondary', maxWidth: '44rem' }}>
        {t('app.planning.projects.plannedNote', {
          from: formatDay(from, tag),
          to: formatDay(addDays(to, -1), tag),
        })}{' '}
        {t('app.planning.project.counted')}
      </Typography>
      {/* The hours' read on its own: the projects show whether it is under way, failed or done. */}
      <Loaded loading={hours.loading && !hours.data} problem={hours.problem} reload={hours.reload}>
        {null}
      </Loaded>
      <AdminList
        rows={open}
        rowKey={(project) => project.id}
        columns={columns}
        caption={t('app.planning.projects.caption')}
        empty={t('app.planning.projects.allArchived')}
      />
      {archived.length > 0 && (
        <>
          <Typography variant="h2" sx={{ mt: 4, mb: 1.5 }}>
            {t('app.planning.projects.archived')}
          </Typography>
          <AdminList
            rows={archived}
            rowKey={(project) => project.id}
            columns={columns}
            caption={t('app.planning.projects.archived')}
            empty=""
          />
        </>
      )}
      {form}
    </>
  );
}

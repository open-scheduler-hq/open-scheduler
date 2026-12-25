/**
 * Projects (M10 spec §7.2), for everyone: the plan's projects with their client, status, days, budget and the hours
 * planned on them in the 13 weeks from this one (decision 9's planned hours: leave isn't taken off), the archived
 * ones apart; planners add one with New project. A product page has no sub-path, so its views are named in its query:
 * `?project=<id>` a project's page, `?project=new` the form; without either, the list. Back is the browser's back.
 */
import AddOutlined from '@mui/icons-material/AddOutlined';
import Button from '@mui/material/Button';
import MuiLink from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { AdminList } from '../../admin/list';
import { formatDay } from '../../admin/numbers';
import { todayIn } from '../../admin/zoned';
import { unwrap } from '../../api/problems';
import { useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { useClients } from '../../session/session';
import { Coloured } from '../../ui/coloured';
import { Empty } from '../../ui/empty';
import { Loaded } from '../../ui/loaded';
import { Page } from '../../ui/page';
import type { BuiltinPageProps } from '../builtin';
import { type PlanningProject, usePlanning } from './data';
import { ProjectState } from './parts';
import { ProjectView } from './project';
import { datesText, NewProject, type ProjectsViewProps, projectsHref } from './project-form';
import { addDays, weekStartOf } from './weeks';

/** The list counts the hours planned in this week and the 12 after it. */
const WEEKS = 13;

export function ProjectsPage(props: BuiltinPageProps) {
  const plan = usePlanning(props.organization, props.workspace);
  const [search] = useSearchParams();
  // Beside the title of the list alone; while the list is empty, the button stands in its place.
  const adds = search.get('project') === null && plan.data?.can.plan === true && plan.data.projects.size > 0;
  return (
    <Page wide title={props.title} actions={adds ? <AddProject organization={props.organization} /> : undefined}>
      <Loaded loading={plan.loading && !plan.data} problem={plan.problem} reload={plan.reload}>
        {plan.data && (
          <ProjectsView
            organization={props.organization}
            workspace={props.workspace}
            data={plan.data}
            reload={plan.reload}
            reloading={plan.loading}
          />
        )}
      </Loaded>
    </Page>
  );
}

/** The planners' way to the form of a new project. */
function AddProject(props: { organization: string }) {
  const { t } = useI18n();
  return (
    <Button
      component={Link}
      to={projectsHref(props.organization, '?project=new')}
      variant="contained"
      color="primary"
      startIcon={<AddOutlined />}
    >
      {t('app.planning.projects.new')}
    </Button>
  );
}

function ProjectsView(props: ProjectsViewProps) {
  const [search] = useSearchParams();
  // The project just made, until the plan is read again with it: its page waits rather than say it doesn't exist.
  const [making, setMaking] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a plan read anew ends the wait, with the project or not.
  useEffect(() => setMaking(null), [props.data]);
  const id = search.get('project');
  if (id === 'new') return <NewProject {...props} onMade={setMaking} />;
  if (id !== null) return <ProjectView {...props} id={id} waiting={making === id} />;
  return <ProjectList {...props} />;
}

function ProjectList(props: ProjectsViewProps) {
  const { t, tag } = useI18n();
  const { products } = useClients();
  const { data } = props;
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
      cell: (project: PlanningProject) => <ProjectState status={project.status} />,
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

  if (projects.length === 0) {
    return (
      <Empty
        title={t('app.planning.projects.empty')}
        action={data.can.plan && <AddProject organization={props.organization} />}
      />
    );
  }
  return (
    <>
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
    </>
  );
}

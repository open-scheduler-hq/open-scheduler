/**
 * A project's short form (M10 spec §7.2): its name, client, status, first and last days, budget in hours and color.
 * New project (`?project=new`, over the list) makes it in one write (`POST /planning/projects`: the plan's pattern
 * copied, its client's name and color, the budget, the dates); on a project's page a planner changes it, and only what
 * changed is sent. A new project takes its client's color unless another is chosen; an empty budget is none,
 * and emptying a project's budget removes it.
 *
 * A client the plan doesn't have yet is made here too: "New client…", the last choice, asks for its name, and it is
 * made when the project is sent, just before it. From then on it is one of the clients and the one chosen, so a project
 * that was refused and is sent again finds it there.
 */
import Box from '@mui/material/Box';
import { useState } from 'react';
import { formatDay } from '../../admin/numbers';
import { formProblem } from '../../admin/refusal';
import { unwrap } from '../../api/problems';
import type { components } from '../../api/products-schema';
import { type I18n, useI18n } from '../../i18n/provider';
import { useClients } from '../../session/session';
import { BackLink } from '../../ui/back-link';
import { DayField } from '../../ui/day-field';
import { Field, SelectField } from '../../ui/field';
import { FormDialog } from '../../ui/form-dialog';
import { Pair } from '../../ui/pair';
import { productBase } from '../addresses';
import { nextColor, type PlanningClient, type PlanningData, type PlanningProject, type ProjectStatus } from './data';
import { PLANNING } from './words';

type ProjectIn = components['schemas']['ProjectIn'];
type ProjectPatch = components['schemas']['ProjectPatch'];

/** What each of Projects' views gets. */
export interface ProjectsViewProps {
  organization: string;
  workspace: string;
  data: PlanningData;
  /** Read the plan again, after a project changed. */
  reload(): void;
  /** Whether the plan is being read again: a project just made isn't in `data` until it is. */
  reloading: boolean;
}

const STATUSES: readonly ProjectStatus[] = ['tentative', 'active', 'done'];

/** The choice of a client that is still to be made. */
const NEW_CLIENT = '+';

/** The color of the plan's pattern for projects, which one of no client takes. */
const PATTERN_COLOR = '#2563eb';

/** Projects (`?project=<id>`, `?project=new`, or the list without a query). */
export function projectsHref(organization: string, query = ''): string {
  return `${productBase(organization, PLANNING)}/projects${query}`;
}

/** A project's days in words: both, from its first, until its last, or none. */
export function datesText(t: I18n['t'], tag: string, start: string | null, end: string | null): string {
  if (start && end) {
    return t('app.planning.projects.datesBoth', { start: formatDay(start, tag), end: formatDay(end, tag) });
  }
  if (start) return t('app.planning.projects.datesFrom', { start: formatDay(start, tag) });
  if (end) return t('app.planning.projects.datesUntil', { end: formatDay(end, tag) });
  return t('app.planning.projects.noDates');
}

/** The way back above a project's views. */
export function AllProjects(props: { organization: string }) {
  const { t } = useI18n();
  return <BackLink to={projectsHref(props.organization)}>{t('app.planning.project.back')}</BackLink>;
}

const text = (form: FormData, name: string): string => String(form.get(name) ?? '').trim();

/** What a dialog did: what to say of it, and to which project; null when nothing changed. */
export type Saved = (note: string, project: string | null) => void;

/** A project in a dialog: a new one without `project`, for planners alone. */
export function ProjectDialog(props: {
  data: PlanningData;
  project?: PlanningProject;
  onSaved: Saved;
  onClose(): void;
  /** Read the plan again: a client was made, which stays also when its project is refused. */
  reload(): void;
}) {
  const { t } = useI18n();
  const { products } = useClients();
  const { data, project } = props;
  const [client, setClient] = useState(project?.clientId ?? '');
  /** The clients made here, which the plan in `data` may not have yet. */
  const [made, setMade] = useState<readonly PlanningClient[]>([]);
  const clients = [...data.clients.values(), ...made.filter((each) => !data.clients.has(each.id))];
  const newColor = nextColor(clients);
  // Null until one is chosen: a new project then takes its client's.
  const [color, setColor] = useState<string | null>(null);
  const clientColor = client === NEW_CLIENT ? newColor : clients.find((each) => each.id === client)?.color;
  const shownColor = color ?? project?.color.toLowerCase() ?? clientColor?.toLowerCase() ?? PATTERN_COLOR;
  const budgetBefore = project?.budget?.hours ?? null;

  const submit = async (form: FormData) => {
    const name = text(form, 'name');
    const status = text(form, 'status') as ProjectStatus;
    const start = text(form, 'start') || null;
    const end = text(form, 'end') || null;
    const typed = text(form, 'budget_hours');
    const clientName = text(form, 'client_name');
    const budget = typed === '' ? null : Number(typed);
    const refused = [
      ...(name ? [] : [{ path: ['name'], code: 'app.planning.project.form.nameNeeded' }]),
      ...(start && end && end < start ? [{ path: ['end'], code: 'app.planning.project.form.endBeforeStart' }] : []),
      ...(budget === null || (Number.isFinite(budget) && budget >= 0)
        ? []
        : [{ path: ['budget_hours'], code: 'app.planning.project.form.budgetInvalid' }]),
      ...(client !== NEW_CLIENT || clientName
        ? []
        : [{ path: ['client_name'], code: 'app.planning.settings.nameNeeded' }]),
    ];
    if (refused.length > 0) throw formProblem(refused);

    let clientId = client || null;
    if (client === NEW_CLIENT) {
      const body = { name: clientName, color: newColor };
      const added = await unwrap(products.POST('/v1/plugins/products/planning/clients', { body }));
      clientId = added.id;
      setMade((was) => [...was, { id: added.id, name: added.name, color: added.color }]);
      setClient(added.id);
      props.reload();
    }

    if (!project) {
      const body: ProjectIn = {
        name,
        status,
        ...(clientId ? { client_id: clientId } : {}),
        ...(start ? { start } : {}),
        ...(end ? { end } : {}),
        ...(budget === null ? {} : { budget_hours: budget }),
        ...(color === null ? {} : { color }),
      };
      const added = await unwrap(products.POST('/v1/plugins/products/planning/projects', { body }));
      props.onSaved(t('app.planning.project.form.added', { name: added.name }), added.booking_type_id);
      return;
    }

    const changes: ProjectPatch = {};
    if (name !== project.name) changes.name = name;
    if (color !== null && color !== project.color.toLowerCase()) changes.color = color;
    if (clientId !== project.clientId) changes.client_id = clientId;
    if (start !== project.start) changes.start = start;
    if (end !== project.end) changes.end = end;
    if (status !== project.status) changes.status = status;
    if (budget !== budgetBefore) changes.budget_hours = budget;
    if (Object.keys(changes).length === 0) {
      props.onSaved(t('app.admin.unchanged'), null);
      return;
    }
    await unwrap(
      products.PATCH('/v1/plugins/products/planning/projects/{booking_type_id}', {
        params: { path: { booking_type_id: project.id } },
        body: changes,
      }),
    );
    props.onSaved(t('app.admin.saved'), project.id);
  };

  return (
    <FormDialog
      title={project ? t('app.editNamed', { name: project.name }) : t('app.planning.projects.new')}
      onClose={props.onClose}
      onSubmit={submit}
      submit={t(project ? 'app.save' : 'app.planning.project.form.create')}
      gone={!data.can.plan && t('app.planning.project.form.onlyPlanners')}
      codeFields={{
        'products.project_name_taken': 'name',
        'products.not_a_client': 'client_id',
        'products.client_name_taken': 'client_name',
      }}
    >
      <Field
        name="name"
        label={t('app.planning.project.form.name')}
        required
        autoComplete="off"
        maxLength={200}
        defaultValue={project?.name}
      />
      <Pair>
        <Box sx={{ display: 'grid', gap: '18px' }}>
          <SelectField
            name="client_id"
            label={t('app.planning.shared.client')}
            options={[
              { value: '', label: t('app.planning.shared.noClient') },
              ...clients.map((each) => ({ value: each.id, label: each.name })),
              ...(data.can.plan ? [{ value: NEW_CLIENT, label: t('app.planning.project.form.newClient') }] : []),
            ]}
            value={client}
            onChange={setClient}
          />
          {client === NEW_CLIENT && (
            <Field
              name="client_name"
              label={t('app.planning.project.form.newClientName')}
              required
              autoComplete="off"
              maxLength={100}
            />
          )}
        </Box>
        <SelectField
          name="status"
          label={t('app.planning.project.status')}
          options={STATUSES.map((status) => ({ value: status, label: t(`app.planning.shared.status.${status}`) }))}
          defaultValue={project?.status ?? 'active'}
        />
        <DayField name="start" label={t('app.planning.project.form.start')} defaultValue={project?.start ?? ''} />
        <DayField name="end" label={t('app.planning.project.form.end')} defaultValue={project?.end ?? ''} />
        <Field
          name="budget_hours"
          type="number"
          inputMode="decimal"
          min="0"
          step="any"
          label={t('app.planning.project.form.budget')}
          hint={t('app.planning.project.form.budgetHint')}
          defaultValue={budgetBefore ?? ''}
        />
        <Field
          name="color"
          type="color"
          label={t('app.planning.project.form.color')}
          hint={project ? undefined : t('app.planning.project.form.colorHint')}
          value={shownColor}
          onChange={(event) => setColor(event.currentTarget.value.toLowerCase())}
        />
      </Pair>
    </FormDialog>
  );
}

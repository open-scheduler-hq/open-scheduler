/**
 * Settings (M10 spec §7.2), for planners: the plan's clients and the default allocation.
 *
 * Clients are the plugin's (§7.1): a name, which no other client of the plan has whatever its case, and a color a new
 * project of the client starts in. Renaming one renames it on its projects; deleting one leaves its projects without a
 * client; recoloring one recolors none of them. The default allocation is the hours a day a new project's allocations
 * take; projects made before keep theirs. Beside it, read-only, the hours of a working day: the first location's
 * working week sets them, under Locations, not here. Each section saves on its own and reads the plan again, so it
 * shows what is stored. `can.plan` hides the forms; the server decides, and a refusal is said as a sentence.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import { useState } from 'react';
import { RowActions } from '../../admin/list';
import { formProblem } from '../../admin/refusal';
import { problemOf, unwrap } from '../../api/problems';
import type { components } from '../../api/products-schema';
import { useI18n } from '../../i18n/provider';
import { Rows } from '../../reads/rows';
import { useClients } from '../../session/session';
import { Coloured } from '../../ui/coloured';
import { ConfirmButton } from '../../ui/confirm-button';
import { Empty } from '../../ui/empty';
import { Field } from '../../ui/field';
import { Form } from '../../ui/form';
import { Loaded } from '../../ui/loaded';
import { Notice } from '../../ui/notice';
import { Page } from '../../ui/page';
import { Pair } from '../../ui/pair';
import { COLUMN, COLUMN_GAP, SettingsColumns, THREE } from '../../ui/settings-columns';
import type { BuiltinPageProps } from '../builtin';
import { Section, useStatus } from '../parts/section';
import { type PlanningClient, type PlanningData, usePlanning } from './data';

type ClientPatch = components['schemas']['ClientPatch'];

const ONE = '/v1/plugins/products/planning/clients/{client_id}';

/** A name another client has, said at the name. */
const TAKEN = { 'products.client_name_taken': 'name' } as const;

/** The colors a new client is offered, one no client has before one that some has. */
const PALETTE = ['#0ea5e9', '#f97316', '#22c55e', '#a855f7', '#ef4444', '#eab308', '#14b8a6', '#ec4899'] as const;

/** The first of the palette no client has yet; the first one when every one is taken. */
export function nextColor(clients: Iterable<PlanningClient>): string {
  const taken = new Set([...clients].map((client) => client.color.toLowerCase()));
  return PALETTE.find((color) => !taken.has(color)) ?? PALETTE[0];
}

const notAdds = { shouldForwardProp: (name: string) => name !== 'adds' };

/** The clients; for who may add one, over two of a wide screen's three columns. */
const Clients = styled(
  'div',
  notAdds,
)<{ adds: boolean }>(({ adds }) => (adds ? { [THREE]: { gridColumn: 'span 2' } } : {}));

/** The list, and for who may add to it the form under it, in the second of those columns beside it. */
const ListAndForm = styled(
  'div',
  notAdds,
)<{ adds: boolean }>(({ adds }) => ({
  display: 'grid',
  gap: 20,
  '& > *': { minWidth: 0 },
  ...(adds
    ? { [THREE]: { gridTemplateColumns: `repeat(2, ${COLUMN})`, columnGap: COLUMN_GAP, alignItems: 'start' } }
    : {}),
}));

export function SettingsPage(props: BuiltinPageProps) {
  const { t } = useI18n();
  const plan = usePlanning(props.organization, props.workspace);
  const { data } = plan;
  return (
    <Page wide title={props.title}>
      <Loaded loading={plan.loading && !data} problem={data ? null : plan.problem} reload={plan.reload}>
        {data && (
          <>
            {!data.can.plan && (
              <Box sx={{ mb: 3, maxWidth: '36rem' }}>
                <Notice kind="info">{t('app.planning.settings.plannersOnly')}</Notice>
              </Box>
            )}
            <SettingsColumns>
              <Clients adds={data.can.plan}>
                <ClientsSection data={data} reload={plan.reload} />
              </Clients>
              <AllocationSection data={data} reload={plan.reload} />
            </SettingsColumns>
          </>
        )}
      </Loaded>
    </Page>
  );
}

const nameOf = (form: FormData) => {
  const name = String(form.get('name') ?? '').trim();
  if (!name) throw formProblem([{ path: ['name'], code: 'app.planning.settings.nameNeeded' }]);
  return name;
};
const colorOf = (form: FormData) => String(form.get('color') ?? '').toLowerCase();

function ClientsSection(props: { data: PlanningData; reload(): void }) {
  const { t, tag } = useI18n();
  const { products } = useClients();
  const status = useStatus();
  const [editing, setEditing] = useState<string | null>(null);
  const [added, setAdded] = useState(0);
  const { data } = props;
  const can = data.can.plan;
  const clients = [...data.clients.values()];
  const list = new Intl.ListFormat(tag, { type: 'conjunction' });
  const said = (code: string, params?: Record<string, unknown>) => t(`app.planning.settings.${code}`, params);

  const add = async (form: FormData) => {
    const name = nameOf(form);
    status.say(null);
    const made = await unwrap(
      products.POST('/v1/plugins/products/planning/clients', { body: { name, color: colorOf(form) } }),
    );
    setAdded((value) => value + 1);
    status.say(said('added', { name: made.name }));
    props.reload();
  };

  const save = async (client: PlanningClient, form: FormData) => {
    const name = nameOf(form);
    const color = colorOf(form);
    const body: ClientPatch = {};
    if (name !== client.name) body.name = name;
    if (color && color !== client.color.toLowerCase()) body.color = color;
    status.say(null);
    if (Object.keys(body).length > 0) {
      await unwrap(products.PATCH(ONE, { params: { path: { client_id: client.id } }, body }));
    }
    setEditing(null);
    status.say(said('saved', { name }), true);
    props.reload();
  };

  const remove = async (client: PlanningClient) => {
    status.say(null);
    try {
      await unwrap(products.DELETE(ONE, { params: { path: { client_id: client.id } } }));
    } catch (error) {
      // Gone already: what was asked for holds.
      if (problemOf(error).problem.status !== 404) {
        status.refuse(error);
        props.reload();
        return;
      }
    }
    status.say(said('deleted', { name: client.name }), true);
    props.reload();
  };

  return (
    <Section title={said('clients')} status={status}>
      <Typography sx={{ mb: 2, color: 'text.secondary', maxWidth: '44rem' }}>{said('clientsHint')}</Typography>
      <ListAndForm adds={can}>
        {clients.length === 0 ? (
          <Empty title={said('noClients')} />
        ) : (
          <Rows>
            {clients.map((client) => {
              const projects = data.projectsOfClient(client.id).map((project) => project.name);
              const names = list.format(projects);
              return (
                <li key={client.id}>
                  <Box sx={{ flex: '1 1 14rem', minWidth: 0 }}>
                    <Coloured color={client.color}>
                      <Typography component="span" variant="subtitle1" className="planning-client-name">
                        {client.name}
                      </Typography>
                    </Coloured>
                    <Typography
                      variant="body2"
                      component="span"
                      sx={{ display: 'block', color: 'text.secondary', overflowWrap: 'anywhere' }}
                    >
                      {projects.length > 0 ? said('projectsOf', { projects: names }) : said('noProjects')}
                    </Typography>
                  </Box>
                  {can && editing !== client.id && (
                    <RowActions name={client.name}>
                      <Button
                        key="edit"
                        aria-label={said('editClient', { name: client.name })}
                        onClick={() => setEditing(client.id)}
                      >
                        {said('edit')}
                      </Button>
                      <ConfirmButton
                        key="delete"
                        label={said('delete')}
                        confirm={said('deleteClient', { name: client.name })}
                        question={said('deleteQuestion', { count: projects.length, projects: names })}
                        onConfirm={() => void remove(client)}
                      />
                    </RowActions>
                  )}
                  {can && editing === client.id && (
                    <Box sx={{ flexBasis: '100%', pt: 0.5, pb: 1 }}>
                      <Form
                        label={said('editClient', { name: client.name })}
                        submit={t('app.save')}
                        codeFields={TAKEN}
                        onSubmit={(form) => save(client, form)}
                        actions={<Button onClick={() => setEditing(null)}>{t('app.cancel')}</Button>}
                      >
                        <Pair>
                          <Field name="name" label={said('name')} defaultValue={client.name} maxLength={100} required />
                          <Field
                            name="color"
                            type="color"
                            label={said('color')}
                            hint={said('colorHint')}
                            defaultValue={client.color.toLowerCase()}
                          />
                        </Pair>
                      </Form>
                    </Box>
                  )}
                </li>
              );
            })}
          </Rows>
        )}
        {can && (
          <Form key={added} label={said('addClient')} submit={said('addClient')} codeFields={TAKEN} onSubmit={add}>
            <Pair>
              <Field name="name" label={said('newClient')} maxLength={100} required />
              <Field name="color" type="color" label={said('color')} defaultValue={nextColor(clients)} />
            </Pair>
          </Form>
        )}
      </ListAndForm>
    </Section>
  );
}

function AllocationSection(props: { data: PlanningData; reload(): void }) {
  const { t } = useI18n();
  const { products } = useClients();
  const status = useStatus();
  const { data } = props;
  const said = (code: string, params?: Record<string, unknown>) => t(`app.planning.settings.${code}`, params);

  const save = async (form: FormData) => {
    const typed = String(form.get('default_allocation') ?? '')
      .trim()
      .replace(',', '.');
    const hours = Number(typed);
    if (typed === '' || !Number.isFinite(hours) || hours <= 0 || hours > 24) {
      throw formProblem([{ path: ['default_allocation'], code: 'app.planning.settings.allocationNeeded' }]);
    }
    status.say(null);
    await unwrap(products.PUT('/v1/plugins/products/planning/settings', { body: { default_allocation: hours } }));
    status.say(t('app.admin.saved'));
    props.reload();
  };

  return (
    <Section title={said('allocation')} status={status}>
      <Typography sx={{ mb: 2, color: 'text.secondary', maxWidth: '44rem' }}>
        {said('workingDay', { hours: data.hoursPerDay })}
      </Typography>
      {data.can.plan ? (
        <Form
          key={`${status.round} ${data.defaultAllocation}`}
          label={said('allocation')}
          submit={t('app.save')}
          onSubmit={save}
        >
          <Field
            name="default_allocation"
            type="number"
            inputMode="decimal"
            min={0}
            max={24}
            step="any"
            label={said('hoursPerDay')}
            hint={said('allocationHint')}
            defaultValue={data.defaultAllocation ?? ''}
            required
          />
        </Form>
      ) : (
        <Typography>
          {data.defaultAllocation === null
            ? said('allocationWholeDay')
            : said('allocationIs', { hours: data.defaultAllocation })}
        </Typography>
      )}
    </Section>
  );
}

/**
 * Plans (M12 spec §5.1): the plans the person may see with their owner, dates, next milestone, progress and how many
 * tasks are late, searched by name, the
 * archived ones on their own; planners add one with New plan, and a plan's managers change what it says of itself. A
 * product page has no sub-path, so its views are named in its query: `?plan=<id>` one plan, `?plan=new` the list with
 * the form over it (`&template=<id>`: with that template chosen); without either, the list. Without a plan, the list
 * offers the templates to start from.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import MuiLink from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import { useRef, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { AdminList } from '../../admin/list';
import { SearchBox } from '../../admin/search';
import { StatusLine } from '../../admin/status-line';
import { unwrap } from '../../api/problems';
import { usePaged } from '../../api/use-paged';
import { useI18n } from '../../i18n/provider';
import { useQueryDialog } from '../../routing/dialog-address';
import { useClients } from '../../session/session';
import { AddButton, useHolds } from '../../ui/add-button';
import { Coloured } from '../../ui/coloured';
import { Empty } from '../../ui/empty';
import { CheckboxField } from '../../ui/field';
import { Filters } from '../../ui/filters';
import { useFocusRow } from '../../ui/focus-row';
import { Loaded, ShowMore } from '../../ui/loaded';
import { Page } from '../../ui/page';
import { CLOSER } from '../../ui/table';
import { Tag } from '../../ui/tag';
import type { BuiltinPageProps } from '../builtin';
import { plansHref } from './addresses';
import { type GanttOut, type ListedPlan, PLANS, type Plan, useGantt } from './data';
import { NewPlanDialog } from './new-plan';
import { PlanView } from './plan';
import { PlanDialog } from './plan-form';
import { FirstTemplates } from './template-row';
import { percent, planDates, type Words, when } from './words';

/** The least width of the columns whose words must stay whole: less where the list is narrower, beside the navigation. */
const ROOM = { name: 'min(14rem, 22cqi)', dates: 'min(13rem, 15cqi)' };

export function PlansPage(props: BuiltinPageProps) {
  const gantt = useGantt(props.organization, props.workspace);
  const dialog = useQueryDialog('plan');
  if (gantt.data && dialog.value !== null && dialog.value !== 'new') {
    return (
      <PlanView
        key={dialog.value}
        planId={dialog.value}
        gantt={gantt.data}
        back={plansHref(props.organization)}
        title={props.title}
      />
    );
  }
  if (gantt.data) return <PlanList {...props} gantt={gantt.data} />;
  return (
    <Page title={props.title}>
      <Loaded loading={gantt.loading} problem={gantt.problem} reload={gantt.reload}>
        {null}
      </Loaded>
    </Page>
  );
}

function PlanList(props: BuiltinPageProps & { gantt: GanttOut }) {
  const { t, tag } = useI18n();
  const { products } = useClients();
  const { gantt, organization } = props;
  const dialog = useQueryDialog('plan', ['template']);
  const template = new URLSearchParams(useLocation().search).get('template');
  const [query, setQuery] = useState('');
  const [archived, setArchived] = useState(false);
  const [editing, setEditing] = useState<Plan | null>(null);
  // What a plan's page left to be said here: it was deleted, or left.
  const [said, setSaid] = useState<string | null>((useLocation().state as { said?: string } | null)?.said ?? null);
  const line = useRef<HTMLParagraphElement>(null);
  const paged = usePaged<ListedPlan>(
    (cursor, signal) =>
      unwrap(
        products.GET(PLANS, {
          params: { query: { archived, ...(query && { q: query }), ...(cursor !== null && { cursor }) } },
          signal,
        }),
      ),
    [products, organization, query, archived],
    (plan) => plan.id,
  );
  const focusRow = useFocusRow(paged.items, line);
  const narrowed = query !== '' || archived;
  const holds = useHolds(paged.items, narrowed);
  const add = gantt.can.make && <AddButton {...dialog.link('new')}>{t('app.gantt.plans.new')}</AddButton>;

  const words = (plan: Plan): Words => ({
    t,
    tag,
    unit: plan.unit,
    zone: plan.time_zone ?? gantt.time_zone,
    today: gantt.today,
  });

  const columns = [
    {
      key: 'name',
      label: t('app.gantt.plans.name'),
      room: ROOM.name,
      cell: (plan: ListedPlan) => (
        <>
          <Coloured color={plan.color}>
            <MuiLink component={Link} to={plansHref(organization, plan.id)} sx={{ fontWeight: 550 }}>
              {plan.name}
            </MuiLink>
          </Coloured>
          {plan.access === 'restricted' && (
            <>
              {' '}
              <Tag>{t('app.gantt.plans.restricted')}</Tag>
            </>
          )}
        </>
      ),
    },
    {
      key: 'owner',
      label: t('app.gantt.plans.owner'),
      cell: (plan: ListedPlan) => plan.owner_name ?? t('app.gantt.plans.noOwner'),
    },
    {
      key: 'dates',
      label: t('app.gantt.plans.dates'),
      room: ROOM.dates,
      cell: (plan: ListedPlan) => planDates(words(plan), plan),
    },
    {
      key: 'milestone',
      label: t('app.gantt.plans.nextMilestone'),
      cell: (plan: ListedPlan) =>
        plan.next_milestone && (
          <>
            {plan.next_milestone.name}{' '}
            <Typography component="span" variant="body2" color="text.secondary" sx={{ whiteSpace: 'nowrap' }}>
              {when(words(plan), plan.next_milestone.date)}
            </Typography>
          </>
        ),
    },
    {
      key: 'progress',
      label: t('app.gantt.plans.progress'),
      cell: (plan: ListedPlan) => (
        <>
          {percent(words(plan), plan.progress)}
          {plan.late > 0 && (
            <>
              {' '}
              <Tag tone="error">{t('app.gantt.plans.late', { count: plan.late })}</Tag>
            </>
          )}
        </>
      ),
    },
  ];
  const managed = paged.items?.some((plan) => plan.own_role === 'manager');

  // The plan as the list has it now: read again after a refusal, it brings the version to save with.
  const edited = editing && (paged.items?.find((plan) => plan.id === editing.id) ?? editing);

  return (
    <Page title={props.title} actions={holds ? add : undefined}>
      <StatusLine ref={line}>{said}</StatusLine>
      <Filters>
        <SearchBox label={t('app.gantt.plans.search')} onSearch={setQuery} />
        <CheckboxField
          name="archived"
          label={t('app.gantt.plans.showArchived')}
          checked={archived}
          onChange={setArchived}
        />
      </Filters>
      <Loaded loading={paged.loading && paged.items === undefined} problem={paged.problem} reload={paged.reload}>
        {paged.items &&
          (paged.items.length === 0 && !narrowed ? (
            <>
              <Empty
                title={t('app.gantt.plans.empty')}
                {...(gantt.can.make && { text: t('app.gantt.plans.emptyText') })}
                action={add}
              />
              {gantt.can.make && (
                <FirstTemplates workspace={gantt.workspace_id} startOf={(id) => dialog.link('new', { template: id })} />
              )}
            </>
          ) : (
            <Box sx={CLOSER}>
              <AdminList
                rows={paged.items}
                rowKey={(plan) => plan.id}
                columns={columns}
                caption={t(archived ? 'app.gantt.plans.archivedCaption' : 'app.gantt.plans.caption')}
                empty={t(query ? 'app.gantt.plans.noneFound' : 'app.gantt.plans.noneArchived')}
                {...(managed && {
                  actions: (plan: Plan) =>
                    plan.own_role === 'manager' && (
                      <Button
                        aria-haspopup="dialog"
                        aria-label={t('app.editNamed', { name: plan.name })}
                        onClick={() => setEditing(plan)}
                      >
                        {t('app.gantt.plans.edit')}
                      </Button>
                    ),
                })}
              />
            </Box>
          ))}
        <ShowMore more={paged.more} loading={paged.loading} onMore={paged.showMore} />
      </Loaded>
      {dialog.value === 'new' && (
        <NewPlanDialog organization={organization} gantt={gantt} template={template} onClose={dialog.close} />
      )}
      {edited && (
        <PlanDialog
          gantt={gantt}
          plan={edited}
          onClose={() => setEditing(null)}
          onRefused={paged.again}
          onSaved={(note) => {
            setSaid(note);
            // Its dates may have moved even where nothing else did.
            paged.again();
            focusRow(edited.id);
          }}
        />
      )}
    </Page>
  );
}

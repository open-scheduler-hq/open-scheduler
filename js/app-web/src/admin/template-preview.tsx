/**
 * What a template makes (M9 spec §3.5), from the facts `POST /v1/templates/describe` answers in
 * `preview`: the workspace, the resource types with their fields and counts, the tree to three levels, the booking
 * types with their approval, quotas and rules, the quotas, blocked periods, roles and sample bookings. The library
 * answers facts, never sentences: the words are the app's, plurals included. The core's rule kinds read as
 * sentences; a plugin's rule shows by its text `<kind>.name`, or else its kind's name, with its settings. A preset
 * role reads by its name in the page's language (`approver` → "Approver"). Lists key their items by place and name: a
 * template may repeat a name.
 */
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import { type ReactNode, useId } from 'react';
import type { PreviewNodeOut, PreviewRuleOut, TemplatePreviewOut } from '../api/types';
import { useI18n } from '../i18n/provider';
import { keyOrText } from '../plugins/load';
import { Hint } from '../ui/hint';
import { splitDuration } from './duration';
import { fieldTypeName } from './field-defs';

type T = ReturnType<typeof useI18n>['t'];

const CORE_KINDS = new Set(['notice', 'duration', 'working_time', 'overlap', 'concurrent', 'allowed_users']);
/** The preset roles, which `app.roles.preset.<id>` names. */
const PRESETS = new Set(['owner', 'admin', 'planner', 'approver', 'member', 'viewer']);

function duration(t: T, value: unknown): string | null {
  if (typeof value !== 'string' || !value) return null;
  const split = splitDuration(value);
  return split ? t(`app.preview.duration.${split.unit}`, { count: split.amount }) : value;
}

function bounded(t: T, kind: 'notice' | 'duration', settings: Record<string, unknown>): string {
  const min = duration(t, settings.min);
  const max = duration(t, settings.max);
  if (min && max) return t(`app.preview.rule.${kind}.both`, { min, max });
  if (max) return t(`app.preview.rule.${kind}.max`, { max });
  return t(`app.preview.rule.${kind}.min`, { min: min ?? '0' });
}

function names(value: unknown): string[] {
  return Array.isArray(value) ? value.map((item) => String(item)) : [];
}

/** A rule in words; `fieldName` names a resource field by its key. */
function ruleText(t: T, rule: PreviewRuleOut, fieldName: (key: string) => string): string {
  const settings = rule.settings;
  let text: string;
  if (!CORE_KINDS.has(rule.kind)) {
    const name = keyOrText(t, `${rule.kind}.name`, rule.kind);
    text = Object.keys(settings).length > 0 ? `${name}: ${JSON.stringify(settings)}` : name;
  } else if (rule.kind === 'notice' || rule.kind === 'duration') {
    text = bounded(t, rule.kind, settings);
  } else if (rule.kind === 'working_time') {
    const scope = settings.scope === 'endpoints' || settings.scope === 'some' ? settings.scope : 'entire';
    text = t(`app.preview.rule.working_time.${scope}`);
  } else if (rule.kind === 'overlap') {
    const types = names(settings.booking_types);
    text = types.length
      ? t('app.preview.rule.overlap.types', { types: types.join(', ') })
      : t('app.preview.rule.overlap.self');
  } else if (rule.kind === 'concurrent') {
    const max = Number(settings.max ?? 0);
    const scope = settings.scope;
    if (scope && typeof scope === 'object' && 'field' in scope) {
      text = t('app.preview.rule.concurrent.field', { max, field: fieldName(String(scope.field)) });
    } else {
      text = t(`app.preview.rule.concurrent.${scope === 'workspace' ? 'workspace' : 'group'}`, { max });
    }
  } else {
    const field = fieldName(String(settings.field ?? ''));
    text = t(`app.preview.rule.allowed_users${settings.if_empty === 'no_one' ? '.noOne' : ''}`, { field });
  }
  return rule.on_violation === 'warn' ? t('app.preview.rule.warns', { rule: text }) : text;
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A blocked period's start or end as the page's language words a date: a date alone as itself; a time as
 * its date in the workspace's zone, with the time of day unless it's midnight there. Null for anything else (a time
 * the preview couldn't read), which the page leaves out.
 */
function when(value: unknown, tag: string, zone: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  if (DATE_ONLY.test(value)) {
    const [year, month, day] = value.split('-').map(Number);
    const date = new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1));
    return new Intl.DateTimeFormat(tag, { dateStyle: 'medium', timeZone: 'UTC' }).format(date);
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  let timeZone = zone ?? 'UTC';
  try {
    new Intl.DateTimeFormat(tag, { timeZone });
  } catch {
    timeZone = 'UTC'; // not a zone: the template's checks say so
  }
  const clock = new Intl.DateTimeFormat('en', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const midnight = clock.format(date) === '00:00';
  return new Intl.DateTimeFormat(
    tag,
    midnight
      ? { dateStyle: 'medium', timeZone }
      : {
          dateStyle: 'medium',
          timeStyle: 'short',
          timeZone,
        },
  ).format(date);
}

function Nodes(props: { nodes: readonly PreviewNodeOut[]; more: number; label?: string }) {
  const { t } = useI18n();
  return (
    <ul aria-label={props.label}>
      {props.nodes.map((node, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a preview's nodes have no ids, and never move
        <li key={index}>
          <span>{node.label ?? node.resource}</span>
          {(node.children.length > 0 || node.more > 0) && <Nodes nodes={node.children} more={node.more} />}
        </li>
      ))}
      {props.more > 0 && <li>{t('app.preview.more', { count: props.more })}</li>}
    </ul>
  );
}

/** What a template makes, set apart from the form it stands in; its lists are short and close together. */
const Frame = styled('section')(({ theme }) => ({
  ...theme.unstable_sx({ border: '1px solid', borderColor: 'divider', borderRadius: '10px', px: 2, py: 1.5 }),
  overflowWrap: 'anywhere',
  '& p': { margin: '4px 0 0' },
  '& ul': { margin: '4px 0 0', paddingInlineStart: 20 },
  '& li': { marginTop: 4 },
}));

function Heading(props: { children: ReactNode }) {
  return (
    <Typography variant="subtitle1" component="h4" sx={{ mt: 1.5 }}>
      {props.children}
    </Typography>
  );
}

export function TemplatePreview(props: { preview: TemplatePreviewOut }) {
  const { t, tag } = useI18n();
  const id = useId();
  const { preview } = props;
  const fields = new Map(preview.resource_types.flatMap((kind) => kind.fields.map((field) => [field.key, field.name])));
  const fieldName = (key: string) => fields.get(key) ?? key;
  const { workspace } = preview;

  return (
    <Frame aria-labelledby={`${id}-heading`}>
      <Typography variant="h3" id={`${id}-heading`}>
        {t('app.preview.heading')}
      </Typography>
      <p>
        {workspace.time_zone
          ? t('app.preview.workspace', { name: workspace.name, zone: workspace.time_zone })
          : t('app.preview.workspaceNoZone', { name: workspace.name })}
      </p>
      {preview.resource_types.length > 0 && (
        <>
          <Heading>{t('app.preview.resourceTypes')}</Heading>
          <ul>
            {preview.resource_types.map((kind, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a template may repeat a name; its lists never move
              <li key={`${index}:${kind.name}`}>
                <span>{t('app.preview.resourceCount', { name: kind.name, count: kind.resources })}</span>
                {kind.fields.length > 0 && (
                  <Hint>
                    {t('app.preview.fields', {
                      fields: kind.fields
                        .map((field) =>
                          t(field.required ? 'app.preview.fieldRequired' : 'app.preview.field', {
                            name: field.name,
                            type: fieldTypeName(t, field.type),
                          }),
                        )
                        .join(', '),
                    })}
                  </Hint>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {preview.tree.length > 0 && (
        <>
          <Heading>{t('app.preview.tree')}</Heading>
          <Nodes nodes={preview.tree} more={0} label={t('app.preview.tree')} />
        </>
      )}
      {preview.booking_types.length > 0 && (
        <>
          <Heading>{t('app.preview.bookingTypes')}</Heading>
          <ul>
            {preview.booking_types.map((type, index) => {
              const approval = t('app.preview.approval', { count: type.approval_stages });
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: a template may repeat a name; its lists never move
                <li key={`${index}:${type.name}`}>
                  <span>{type.name}</span>
                  <Hint>
                    {type.quotas.length
                      ? t('app.preview.countedBy', { approval, quotas: type.quotas.join(', ') })
                      : approval}
                  </Hint>
                  {type.rules.length > 0 && (
                    <ul>
                      {type.rules.map((rule, index) => (
                        // biome-ignore lint/suspicious/noArrayIndexKey: a type's rules in the template's order
                        <li key={index}>{ruleText(t, rule, fieldName)}</li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {preview.quotas.length > 0 && (
        <>
          <Heading>{t('app.preview.quotas')}</Heading>
          <ul>
            {preview.quotas.map((quota, index) => {
              const values = {
                name: quota.name,
                allowance: String(quota.allowance ?? ''),
                unit: quota.unit ? t(`app.quotas.unit.${quota.unit}`) : '',
                per: quota.per ? t(`app.preview.per.${quota.per}`) : '',
                period: quota.period ? t(`app.quotas.period.${quota.period}`) : '',
              };
              const period = quota.period && quota.period !== 'none';
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: a template may repeat a name; its lists never move
                <li key={`${index}:${quota.name}`}>
                  {t(period ? 'app.preview.quota' : 'app.preview.quotaNoPeriod', values)}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {preview.blocked_periods.length > 0 && (
        <>
          <Heading>{t('app.preview.blockedPeriods')}</Heading>
          <ul>
            {preview.blocked_periods.map((block, index) => {
              const start = when(block.start, tag, workspace.time_zone);
              const end = when(block.end, tag, workspace.time_zone);
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: in the template's order
                <li key={index}>
                  {start && end ? t('app.preview.blockedPeriod', { name: block.name, start, end }) : block.name}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {preview.assignments.length > 0 && (
        <>
          <Heading>{t('app.preview.roles')}</Heading>
          <ul>
            {preview.assignments.map((grant, index) => {
              const kind = String(grant.principal?.kind ?? 'everyone');
              const whom = String(grant.principal?.id ?? '');
              const key =
                kind === 'group' ? 'app.preview.group' : kind === 'user' ? 'app.preview.user' : 'app.preview.everyone';
              const role = PRESETS.has(grant.role) ? t(`app.roles.preset.${grant.role}`) : grant.role;
              // biome-ignore lint/suspicious/noArrayIndexKey: in the template's order
              return <li key={index}>{t(key, { role, id: whom })}</li>;
            })}
          </ul>
        </>
      )}
      {preview.samples > 0 && <p>{t('app.preview.samples', { count: preview.samples })}</p>}
    </Frame>
  );
}

/**
 * A person's leave allowances on their page in People (M10 spec §5.2, §5.3): this leave year's and where it's from, and
 * the next one's when it differs. In a dialog, HR sets the person's own and adjusts a leave year by days, each with a
 * reason; they can go back to the location's; the person reads theirs. When the location's allowance changed, it applies
 * from the next leave year, and HR may give the difference now: an adjustment marked with the year and the new
 * allowance, so each change is suggested once, and a later one only by what it adds.
 */
import AddOutlined from '@mui/icons-material/AddOutlined';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Typography from '@mui/material/Typography';
import type { Schemas } from '@open-scheduler/core';
import { type ReactNode, useState } from 'react';
import { formatAmount, formatDay } from '../../admin/numbers';
import { formProblem } from '../../admin/refusal';
import { unwrap } from '../../api/problems';
import type { Person } from '../../api/types';
import { useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { useWorkspaceToday } from '../../pages/workspace-today';
import { readAll } from '../../reads/pages';
import { EntryText, Rows } from '../../reads/rows';
import { useClients, useSignedIn } from '../../session/session';
import { ConfirmButton } from '../../ui/confirm-button';
import { Field, SelectField } from '../../ui/field';
import { useFocusRow } from '../../ui/focus-row';
import { FormDialog } from '../../ui/form-dialog';
import { Hint } from '../../ui/hint';
import { Loaded } from '../../ui/loaded';
import { Notice } from '../../ui/notice';
import { Section, useStatus } from '../parts/section';
import { useShell } from '../shell-data';
import { type LeaveData, useLeave } from './data';
import { leaveYear } from './dates';
import { daysTyped, MOST_DAYS } from './settings-allowances';
import { LeaveWords } from './words';

type Grant = Schemas['QuotaGrantOut'];

/** The mark of an adjustment that gave a location's change early: `<the leave year's first day>:<the allowance>`. */
const DIFFERENCE = 'products.leave.difference';

/** Nothing where Leave isn't added, for former staff, and for anyone but HR and the person themself. */
export function LeaveAllowances(props: { person: Person; location: string | null }) {
  const { session } = useSignedIn();
  const leave = useShell()?.shown.find((item) => item.product.id === 'products.leave');
  const hr = leave?.pages.some((page) => page.id === 'settings') ?? false;
  const own = props.person.user_id !== null && props.person.user_id === session.user.id;
  if (!leave || props.person.former || !(hr || own)) return null;
  return (
    <LeaveWords>
      <Allowances {...props} workspace={leave.workspace} hr={hr} />
    </LeaveWords>
  );
}

type Allowance = NonNullable<ReturnType<typeof useAllowances>['data']>[number];

function useAllowances(person: string) {
  const { products } = useClients();
  return useApi(
    async (signal) =>
      (
        await unwrap(
          products.GET('/v1/plugins/products/leave/people/{person_id}/allowances', {
            params: { path: { person_id: person } },
            signal,
          }),
        )
      ).items,
    [products, person],
  );
}

function Allowances(props: { person: Person; location: string | null; workspace: string; hr: boolean }) {
  const { t } = useI18n();
  const status = useStatus();
  const leave = useLeave(props.workspace);
  const read = useAllowances(props.person.id);
  return (
    <Box sx={{ mt: 4 }}>
      <Section title={t('app.leave.allowances.title')} status={status}>
        <Loaded
          loading={(read.loading && !read.data) || (leave.loading && !leave.data)}
          problem={read.problem ?? leave.problem}
          reload={() => {
            read.reload();
            leave.reload();
          }}
        >
          {leave.data &&
            read.data?.map((allowance) => (
              <OneAllowance
                key={allowance.quota_id}
                {...props}
                allowance={allowance}
                data={leave.data as LeaveData}
                status={status}
                reload={read.reload}
              />
            ))}
        </Loaded>
      </Section>
    </Box>
  );
}

function OneAllowance(props: {
  person: Person;
  location: string | null;
  hr: boolean;
  allowance: Allowance;
  data: LeaveData;
  status: ReturnType<typeof useStatus>;
  reload(): void;
}) {
  const { t, tag } = useI18n();
  const { products, library } = useClients();
  const { person, allowance, status, hr } = props;
  const location = props.location ?? t('app.leave.allowances.theLocation');
  const quotaId = allowance.quota_id;
  const quota = props.data.quotas.find((item) => item.id === quotaId);
  const today = useWorkspaceToday(props.data.zone);
  const [open, setOpen] = useState<'set' | 'add' | 'give' | null>(null);
  const grants = useApi(
    async (signal) =>
      hr
        ? await readAll((cursor) =>
            unwrap(
              library.GET('/v1/quotas/{quota_id}/grants', {
                params: { path: { quota_id: quotaId }, query: { subject: person.id, ...(cursor ? { cursor } : {}) } },
                signal,
              }),
            ),
          )
        : [],
    [library, hr, quotaId, person.id],
  );
  const focusRow = useFocusRow(grants.data, status.line);
  if (!today) return null;
  const amount = (value: number) => formatAmount(value, tag);
  const years = [0, 1].map((offset) => leaveYear(today, quota?.year_start_month ?? 1, offset));
  const thisYear = years[0] as { first: string; last: string };
  const yearOptions = years.map((year, index) => ({
    value: String(index),
    label: t(`app.leave.allowances.${index === 0 ? 'thisYear' : 'nextYear'}`, {
      first: formatDay(year.first, tag),
      last: formatDay(year.last, tag),
    }),
  }));
  const chosen = (form: FormData, name: string) => years[Number(form.get(name))] ?? thisYear;
  const path = { person_id: person.id, quota_id: quotaId };

  const start = (what: typeof open) => {
    status.say(null);
    setOpen(what);
  };
  const read = () => {
    props.reload();
    grants.reload();
  };
  const attempt = async (run: () => Promise<unknown>) => {
    status.say(null);
    try {
      await run();
    } catch (error) {
      status.refuse(error);
      return;
    }
    status.say(t('app.admin.saved'), true);
    read();
  };

  const set = async (form: FormData) => {
    const days = daysTyped(form.get('amount'));
    if (days === null) throw formProblem([{ path: ['amount'], code: 'app.leave.settings.amountInvalid' }]);
    await unwrap(
      products.PUT('/v1/plugins/products/leave/people/{person_id}/allowances/{quota_id}', {
        params: { path },
        body: { amount: days, valid_from: chosen(form, 'year').first },
      }),
    );
    status.say(t('app.admin.saved'));
    read();
  };

  const mark = `${thisYear.first}:${allowance.default}`;
  const add = async (form: FormData) => {
    const typed = String(form.get('amount') ?? '').trim();
    const days = Number(typed);
    const note = String(form.get('note') ?? '').trim();
    const problems = [
      ...(typed === '' || !Number.isFinite(days) || days === 0 || Math.abs(days) > MOST_DAYS
        ? [{ path: ['amount'], code: 'app.leave.allowances.daysInvalid' }]
        : []),
      ...(note === '' ? [{ path: ['note'], code: 'app.leave.allowances.reasonMissing' }] : []),
    ];
    if (problems.length > 0) throw formProblem(problems);
    const year = open === 'give' ? thisYear : chosen(form, 'year');
    const made = await unwrap(
      library.POST('/v1/quotas/{quota_id}/grants', {
        params: { path: { quota_id: quotaId } },
        body: {
          subject: person.id,
          amount: days,
          note,
          valid_from: year.first,
          valid_until: year.last,
          ...(open === 'give' ? { metadata: { [DIFFERENCE]: mark } } : {}),
        },
      }),
    );
    status.say(t('app.admin.saved'));
    read();
    focusRow(made.id);
  };

  // What the location's allowance was when the difference was last given this year: only a change since then is offered,
  // however many days HR gave (fewer to somebody who works part-time).
  const given = [...(grants.data ?? [])]
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
    .map((grant) => String(grant.metadata?.[DIFFERENCE] ?? '').split(`${thisYear.first}:`))
    .find((parts) => parts.length === 2 && parts[0] === '')?.[1];
  const base = given === undefined ? allowance.current : Number(given);
  // Without a `difference`, the location's default isn't what this person has, or won't be.
  const difference =
    grants.data && allowance.difference !== null && allowance.default !== null && base !== null
      ? Number((allowance.default - base).toFixed(4))
      : 0;
  // Where there are several, a button and its dialog say which allowance they are about.
  const several = props.data.quotas.length > 1;
  const named = (what: string) =>
    several ? t('app.leave.allowances.named', { what, allowance: allowance.quota_name }) : what;
  const button = (what: 'set' | 'add' | 'give', label: string, icon?: ReactNode): ReactNode => (
    <Button startIcon={icon} aria-label={several ? named(label) : undefined} onClick={() => start(what)}>
      {label}
    </Button>
  );
  const current = () => {
    if (allowance.current === null) return t('app.leave.allowances.none');
    const shown = { amount: amount(allowance.current), location };
    if (allowance.source === 'location') return t('app.leave.allowances.fromLocation', shown);
    return t(`app.leave.allowances.${allowance.source === 'personal' ? 'own' : 'plain'}`, shown);
  };

  return (
    <Card component="article" sx={{ display: 'grid', gap: 2, p: 2.5, '& + &': { mt: 2 } }}>
      <div>
        <Typography variant="subtitle2" component="h3" sx={{ color: 'text.secondary' }}>
          {allowance.quota_name}
        </Typography>
        <Typography sx={{ fontSize: 18, fontWeight: 600 }}>{current()}</Typography>
        {allowance.next !== null && allowance.next_from && (
          <Typography variant="body2">
            {t('app.leave.allowances.next', {
              amount: amount(allowance.next),
              day: formatDay(allowance.next_from, tag),
            })}
          </Typography>
        )}
        <Hint>{t('app.leave.allowances.fullTime')}</Hint>
      </div>
      {hr && (
        <>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
            {button('set', t('app.leave.allowances.set'))}
            {(allowance.next_source ?? allowance.source) === 'personal' && (
              <ConfirmButton
                label={t('app.leave.allowances.back')}
                confirm={t('app.leave.allowances.backConfirm')}
                question={t('app.leave.allowances.backQuestion')}
                onConfirm={() =>
                  void attempt(() =>
                    unwrap(
                      products.DELETE('/v1/plugins/products/leave/people/{person_id}/allowances/{quota_id}', {
                        params: { path },
                      }),
                    ),
                  )
                }
              />
            )}
          </Box>
          {difference !== 0 && (
            <Notice kind="info">
              <Box sx={{ mb: 1 }}>
                {t('app.leave.allowances.difference', {
                  location,
                  default: amount(allowance.default ?? 0),
                  current: amount(base ?? 0),
                })}
              </Box>
              {button('give', t('app.leave.allowances.giveNow'))}
            </Notice>
          )}
          <Typography variant="subtitle1" component="h4" sx={{ mb: -1 }}>
            {t('app.leave.allowances.adjustments')}
          </Typography>
          <Loaded loading={grants.loading && !grants.data} problem={grants.problem} reload={grants.reload}>
            <Adjustments
              grants={grants.data ?? []}
              onDelete={(grant) =>
                void attempt(() =>
                  unwrap(library.DELETE('/v1/quota-grants/{grant_id}', { params: { path: { grant_id: grant.id } } })),
                )
              }
            />
          </Loaded>
          <div>{button('add', t('app.leave.allowances.add'), <AddOutlined />)}</div>
        </>
      )}
      {open === 'set' && (
        <FormDialog
          title={named(t('app.leave.allowances.ownOf', { name: person.name }))}
          submit={t('app.save')}
          onSubmit={set}
          onClose={() => setOpen(null)}
        >
          <Field
            name="amount"
            label={t('app.leave.allowances.amount')}
            type="number"
            min={0}
            max={MOST_DAYS}
            step="any"
            required
            defaultValue={allowance.current ?? allowance.default ?? ''}
          />
          <SelectField name="year" label={t('app.leave.allowances.from')} options={yearOptions} />
        </FormDialog>
      )}
      {(open === 'add' || open === 'give') && (
        <FormDialog
          title={named(t(open === 'give' ? 'app.leave.allowances.giveNow' : 'app.leave.allowances.add'))}
          submit={t('app.leave.allowances.addButton')}
          onSubmit={add}
          onClose={() => setOpen(null)}
        >
          {open === 'give' && <Typography>{t('app.leave.allowances.giveHint')}</Typography>}
          <Field
            name="amount"
            label={t('app.leave.allowances.days')}
            hint={t('app.leave.allowances.daysHint')}
            type="number"
            step="any"
            required
            defaultValue={open === 'give' ? difference : ''}
          />
          <Field
            name="note"
            label={t('app.leave.allowances.reason')}
            maxLength={2000}
            required
            defaultValue={open === 'give' ? t('app.leave.allowances.giveReason', { location }) : ''}
          />
          {open === 'add' && <SelectField name="year" label={t('app.leave.allowances.year')} options={yearOptions} />}
        </FormDialog>
      )}
    </Card>
  );
}

function Adjustments(props: { grants: readonly Grant[]; onDelete(grant: Grant): void }) {
  const { t, tag } = useI18n();
  if (props.grants.length === 0) return <Hint>{t('app.leave.allowances.noAdjustments')}</Hint>;
  const signed = new Intl.NumberFormat(tag, { maximumFractionDigits: 4, signDisplay: 'exceptZero' });
  return (
    <Rows>
      {[...props.grants]
        .sort((a, b) => b.valid_from.localeCompare(a.valid_from))
        .map((grant) => (
          <li key={grant.id} data-row={grant.id}>
            <EntryText>
              <Typography>
                <strong>{signed.format(grant.amount)}</strong>{' '}
                <span>{grant.carried_from ? t('app.leave.allowances.carried') : grant.note}</span>
              </Typography>
              <Hint>
                {grant.valid_until
                  ? t('app.leave.allowances.valid', {
                      from: formatDay(grant.valid_from, tag),
                      until: formatDay(grant.valid_until, tag),
                    })
                  : t('app.leave.allowances.validFrom', { from: formatDay(grant.valid_from, tag) })}
              </Hint>
            </EntryText>
            {!grant.carried_from && (
              <ConfirmButton
                label={t('app.delete')}
                confirm={t('app.leave.allowances.deleteConfirm')}
                onConfirm={() => props.onDelete(grant)}
              />
            )}
          </li>
        ))}
    </Rows>
  );
}

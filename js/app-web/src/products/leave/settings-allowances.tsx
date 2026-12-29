/**
 * The allowances per location in Leave's Settings (M10 spec §3.4, §5.3). Each write locks People's directory, so the
 * changed ones are sent one after another; a refusal leaves the saved ones saved and names the location that isn't.
 */
import Box from '@mui/material/Box';
import { useRef } from 'react';
import { formProblem } from '../../admin/refusal';
import { FRAMED } from '../../admin/rows';
import { ApiProblem, unwrap } from '../../api/problems';
import { useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { useClients } from '../../session/session';
import { Empty } from '../../ui/empty';
import { Field, FieldGroup } from '../../ui/field';
import { Form } from '../../ui/form';
import { Hint } from '../../ui/hint';
import { Loaded } from '../../ui/loaded';
import { Section, useStatus } from '../parts/section';
import type { LeaveData } from './data';

/** The server's largest allowance. */
export const MOST_DAYS = 1000;

/** The number typed in a field of days, or null for what the server would refuse. */
export function daysTyped(value: FormDataEntryValue | null): number | null {
  const text = String(value ?? '').trim();
  const amount = Number(text);
  return text !== '' && Number.isFinite(amount) && amount >= 0 && amount <= MOST_DAYS ? amount : null;
}

export function AllowancesSection(props: { data: LeaveData }) {
  const { t } = useI18n();
  const { products } = useClients();
  const { quotas } = props.data;
  const status = useStatus();
  /** What this form saved since the read began. */
  const saved = useRef(new Map<string, { amount: number }>());
  const read = useApi(
    async (signal) => {
      const earlier = new Set(saved.current.values());
      const [defaults, locations] = await Promise.all([
        unwrap(products.GET('/v1/plugins/products/leave/defaults', { signal })),
        unwrap(products.GET('/v1/plugins/products/locations', { signal })),
      ]);
      // What was saved while this was read may be missing in it.
      saved.current = new Map([...saved.current].filter(([, item]) => !earlier.has(item)));
      return {
        quotas: new Set(quotas.map((quota) => quota.id)),
        amounts: new Map(defaults.items.map((item) => [`${item.quota_id}.${item.location_id}`, item.amount])),
        locations: [...locations.items].sort((a, b) => a.position - b.position),
      };
    },
    // A leave type's new allowance has its days at every location already.
    [products, quotas.map((quota) => quota.id).join()],
  );
  /** Those whose days were read: a new one comes with its own, and until then a save leaves it alone. */
  const shown = quotas.filter((quota) => read.data?.quotas.has(quota.id));
  const stored = (name: string) => saved.current.get(name)?.amount ?? read.data?.amounts.get(name);

  const save = async (form: FormData) => {
    status.say(null);
    const wanted = shown.flatMap((quota) =>
      (read.data?.locations ?? []).map((location) => {
        const name = `${quota.id}.${location.id}`;
        return { quota, location, name, amount: daysTyped(form.get(name)) };
      }),
    );
    const wrong = wanted.filter((item) => item.amount === null);
    if (wrong.length > 0) {
      throw formProblem(
        wrong.map(({ quota, location }) => ({
          path: [quota.id, location.id],
          code: 'app.leave.settings.amountInvalid',
        })),
      );
    }
    const changed = wanted.filter((item) => item.amount !== stored(item.name));
    for (const { quota, location, name, amount } of changed) {
      try {
        await unwrap(
          products.PUT('/v1/plugins/products/leave/defaults/{quota_id}/{location_id}', {
            params: { path: { quota_id: quota.id, location_id: location.id } },
            body: { amount: amount ?? 0 },
          }),
        );
      } catch (error) {
        throw error instanceof ApiProblem ? atLocation(error, [quota.id, location.id]) : error;
      }
      saved.current.set(name, { amount: amount ?? 0 });
    }
    status.say(t(changed.length > 0 ? 'app.admin.saved' : 'app.admin.unchanged'));
  };

  return (
    <Section title={t('app.leave.settings.allowances')} status={status}>
      <Box sx={{ mb: 2 }}>
        <Hint>{t('app.leave.settings.allowancesHint')}</Hint>
      </Box>
      <Loaded loading={read.loading} problem={read.problem} reload={read.reload} kept={read.data !== undefined}>
        {read.data &&
          (read.data.locations.length === 0 ? (
            <Empty title={t('app.leave.settings.noLocations')} />
          ) : (
            <Form label={t('app.leave.settings.allowances')} submit={t('app.save')} onSubmit={save}>
              {shown.map((quota) => (
                <FieldGroup
                  key={quota.id}
                  name={quota.id}
                  legend={t('app.leave.settings.perYear', { name: quota.name })}
                  sx={FRAMED}
                >
                  {read.data?.locations.map((location) => (
                    <Field
                      key={location.id}
                      name={`${quota.id}.${location.id}`}
                      label={location.name}
                      type="number"
                      inputMode="decimal"
                      min={0}
                      max={MOST_DAYS}
                      step="any"
                      required
                      defaultValue={read.data?.amounts.get(`${quota.id}.${location.id}`) ?? quota.allowance ?? ''}
                    />
                  ))}
                </FieldGroup>
              ))}
            </Form>
          ))}
      </Loaded>
    </Section>
  );
}

/** A refusal of one location's allowance, said at that location. */
function atLocation(error: ApiProblem, path: string[]): ApiProblem {
  const { problem } = error;
  const items = problem.errors?.length ? problem.errors : [{ code: problem.code, params: problem.params }];
  return new ApiProblem({ ...problem, errors: items.map((item) => ({ ...item, path })) }, error.handled);
}

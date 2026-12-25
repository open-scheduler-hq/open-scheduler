/**
 * What the two AI screens share (M9 spec §2.10): the outcome of "Test", the use table, the docs link and the fields'
 * readings of a form.
 */
import type { Problem } from '@open-scheduler/core';
import { useI18n } from '../i18n/provider';
import { Empty } from '../ui/empty';
import { Hint } from '../ui/hint';
import { Notice } from '../ui/notice';
import { ListCell, ListRow, ListTable } from '../ui/table';
import { Lead } from './list';
import { refusalText } from './refusal';

const AI_DOCS = 'https://github.com/open-scheduler-hq/open-scheduler/blob/main/docs/ai.md';

/** What is sent to the provider, and where it is written down in full. */
export function AiIntro(props: { children: string }) {
  const { t } = useI18n();
  return (
    <Lead>
      <Hint>
        {props.children}{' '}
        <a href={AI_DOCS} target="_blank" rel="noreferrer">
          {t('app.ai.docs')}
        </a>
      </Hint>
    </Lead>
  );
}

export const PROVIDER_KINDS = ['anthropic', 'openai', 'openai_compatible'] as const;

/** A provider's name: ours for the built-in three, its own for one another package installs (M9 spec §2.1). */
export function providerLabel(t: (key: string) => string, kind: string): string {
  return (PROVIDER_KINDS as readonly string[]).includes(kind) ? t(`app.ai.provider.${kind}`) : kind;
}
export const FEATURES = ['setup', 'booking', 'mcp'] as const;

/** A form's text field, trimmed; empty is null. */
export function textOf(data: FormData, name: string): string | null {
  const value = String(data.get(name) ?? '').trim();
  return value === '' ? null : value;
}

/** A form's number field; empty is null. */
export function numberOf(data: FormData, name: string): number | null {
  const value = textOf(data, name);
  return value === null ? null : Number(value);
}

/** What "Test" answered: the model and how long it took, or the refusal with the provider's own words. */
export type Tested = { ok: true; model: string; latencyMs: number } | { ok: false; problem: Problem };

export function TestOutcome(props: { tested: Tested | null }) {
  const { t, translator } = useI18n();
  const { tested } = props;
  if (tested === null) return null;
  if (tested.ok) {
    return (
      <Notice kind="success" role="status">
        {t('app.ai.tested', { model: tested.model, ms: tested.latencyMs })}
      </Notice>
    );
  }
  const message = tested.problem.params?.message;
  return (
    <Notice kind="error">
      <div>{refusalText(translator, tested.problem)}</div>
      {typeof message === 'string' && message && <div>{t('app.ai.providerSaid', { message })}</div>}
    </Notice>
  );
}

export interface UseRow {
  key: string;
  /** The organization's name, for the instance's table. */
  organization?: string;
  month: string;
  feature: string;
  requests: number;
  input_tokens: number;
  output_tokens: number;
  errors: number;
}

const NUMBERS = ['requests', 'input_tokens', 'output_tokens', 'errors'] as const;

/** The use per month and feature (spec §2.7): the admin's own view of their bill, nothing charged by it. */
export function UseTable(props: { rows: readonly UseRow[]; byOrganization?: boolean }) {
  const { t, translator } = useI18n();
  const number = new Intl.NumberFormat(translator.locale);
  if (props.rows.length === 0) return <Empty title={t('app.ai.noUse')} />;
  return (
    <ListTable
      label={t('app.ai.use')}
      columns={[
        ...(props.byOrganization ? [t('app.ai.use.organization')] : []),
        t('app.ai.use.month'),
        t('app.ai.use.feature'),
        ...NUMBERS.map((key) => ({ label: t(`app.ai.use.${key}`), number: true })),
      ]}
    >
      {props.rows.map((row) => (
        <ListRow key={row.key}>
          {props.byOrganization && (
            <ListCell label={t('app.ai.use.organization')} rowHeader>
              {row.organization ?? t('app.ai.use.other')}
            </ListCell>
          )}
          <ListCell label={t('app.ai.use.month')}>{row.month}</ListCell>
          <ListCell label={t('app.ai.use.feature')}>{t(`app.ai.feature.${row.feature}`)}</ListCell>
          {NUMBERS.map((key) => (
            <ListCell key={key} label={t(`app.ai.use.${key}`)} number>
              {number.format(row[key])}
            </ListCell>
          ))}
        </ListRow>
      ))}
    </ListTable>
  );
}

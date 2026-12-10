/**
 * What the two AI screens share (M9 spec §2.10): the outcome of "Test", the use table, the docs link and the fields'
 * readings of a form.
 */
import type { Problem } from '@open-scheduler/core';
import { useI18n } from '../i18n/provider';
import { refusalText } from './refusal';

export const AI_DOCS = 'https://github.com/open-scheduler-hq/open-scheduler/blob/main/docs/ai.md';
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
      <p className="notice" role="status">
        {t('app.ai.tested', { model: tested.model, ms: tested.latencyMs })}
      </p>
    );
  }
  const message = tested.problem.params?.message;
  return (
    <div className="notice problem" role="alert">
      <p>{refusalText(translator, tested.problem)}</p>
      {typeof message === 'string' && message && <p>{t('app.ai.providerSaid', { message })}</p>}
    </div>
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
  if (props.rows.length === 0) return <p className="admin-empty">{t('app.ai.noUse')}</p>;
  return (
    <div className="admin-list wide">
      <table>
        <caption className="visually-hidden">{t('app.ai.use')}</caption>
        <thead>
          <tr>
            {props.byOrganization && <th scope="col">{t('app.ai.use.organization')}</th>}
            <th scope="col">{t('app.ai.use.month')}</th>
            <th scope="col">{t('app.ai.use.feature')}</th>
            {NUMBERS.map((key) => (
              <th key={key} scope="col" className="number">
                {t(`app.ai.use.${key}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {props.rows.map((row) => (
            <tr key={row.key}>
              {props.byOrganization && <th scope="row">{row.organization ?? t('app.ai.use.other')}</th>}
              <td data-label={t('app.ai.use.month')}>{row.month}</td>
              <td data-label={t('app.ai.use.feature')}>{t(`app.ai.feature.${row.feature}`)}</td>
              {NUMBERS.map((key) => (
                <td key={key} data-label={t(`app.ai.use.${key}`)} className="number">
                  {number.format(row[key])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

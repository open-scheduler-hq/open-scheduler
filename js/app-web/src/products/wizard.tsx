/**
 * A product's wizard (M10 spec §2.1, §8.1): its questions as fields named `answers.<key>` (so the server's 422 at
 * `answers.<key>` shows at the field), their defaults the organization's. Each kind has its control: a text, a
 * number, a choice (radio buttons for up to four, else a list), a time, a date, a month (by name), a list (one entry
 * per line). Adding sends the answers; the server takes the organization's basics itself. It stands in a dialog over
 * the products, which leads back to them; short answers stand side by side where there is room.
 */
import Button from '@mui/material/Button';
import { styled } from '@mui/material/styles';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ChoiceLine, ChoiceList } from '../admin/choices';
import { unwrap } from '../api/problems';
import type { ProductStateOut, WizardQuestionOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { PluginsFailed } from '../plugins/failed';
import { keyOrText, nameOf, usePlugins } from '../plugins/load';
import { useClients } from '../session/session';
import { DayField, TimeField } from '../ui/day-field';
import { Dialog } from '../ui/dialog';
import { Field, FieldGroup, SelectField, TextAreaField } from '../ui/field';
import { firstControl } from '../ui/focus';
import { Form } from '../ui/form';
import { Loaded } from '../ui/loaded';
import { useShell } from './shell-data';

/** Up to this many choices show as radio buttons. */
const RADIO_CHOICES = 4;

/** The answers the form holds: an empty field is left out (its default applies), a list is its non-empty lines. */
export function readAnswers(questions: readonly WizardQuestionOut[], data: FormData): Record<string, unknown> {
  const answers: Record<string, unknown> = {};
  for (const question of questions) {
    const raw = data.get(`answers.${question.key}`);
    const text = typeof raw === 'string' ? raw : '';
    if (question.kind === 'list') {
      answers[question.key] = text
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line !== '');
      continue;
    }
    if (text.trim() === '') continue;
    if (question.kind === 'number') answers[question.key] = Number(text);
    else if (question.kind === 'month') answers[question.key] = Number(text);
    else answers[question.key] = question.kind === 'text' ? text.trim() : text;
  }
  return answers;
}

function defaultText(question: WizardQuestionOut): string {
  const value: unknown = question.default;
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return value.map(String).join('\n');
  return String(value);
}

/** All of them in view, one chosen; the form is sent with it. */
function FewChoices(props: {
  name: string;
  label: string;
  hint: string | undefined;
  options: readonly { value: string; label: string }[];
  first: string;
}) {
  const [chosen, setChosen] = useState(props.first);
  return (
    <FieldGroup name={props.name} legend={props.label} hint={props.hint}>
      <ChoiceList>
        {props.options.map((option) => (
          <ChoiceLine
            key={option.value}
            kind="radio"
            name={props.name}
            value={option.value}
            label={option.label}
            checked={chosen === option.value}
            onChange={() => setChosen(option.value)}
          />
        ))}
      </ChoiceList>
    </FieldGroup>
  );
}

function QuestionField(props: { question: WizardQuestionOut }) {
  const { t, tag } = useI18n();
  const { question } = props;
  const name = `answers.${question.key}`;
  const label = keyOrText(t, question.label) || question.key;
  const hint = (question.help && keyOrText(t, question.help)) || undefined;
  const value = defaultText(question);
  const months = useMemo(() => {
    const format = new Intl.DateTimeFormat(tag, { month: 'long', timeZone: 'UTC' });
    return Array.from({ length: 12 }, (_, index) => ({
      value: String(index + 1),
      label: format.format(new Date(Date.UTC(2026, index, 1))),
    }));
  }, [tag]);
  switch (question.kind) {
    case 'number':
      return <Field name={name} label={label} hint={hint} type="number" step="any" defaultValue={value} />;
    case 'time':
      return <TimeField name={name} label={label} hint={hint} defaultValue={value} required={question.required} />;
    case 'date':
      return <DayField name={name} label={label} hint={hint} defaultValue={value} required={question.required} />;
    case 'month':
      return <SelectField name={name} label={label} hint={hint} options={months} defaultValue={value || '1'} />;
    case 'list':
      return (
        <TextAreaField name={name} label={label} hint={hint ?? t('app.wizard.oneEach')} defaultValue={value} rows={4} />
      );
    case 'choice': {
      const options = question.options.map((option) => ({
        value: option.value,
        label: keyOrText(t, option.label) || option.value,
      }));
      if (options.length > RADIO_CHOICES) {
        return <SelectField name={name} label={label} hint={hint} options={options} defaultValue={value} />;
      }
      return <FewChoices name={name} label={label} hint={hint} options={options} first={value} />;
    }
    default:
      return (
        <Field
          name={name}
          label={label}
          hint={hint}
          defaultValue={value}
          required={question.required}
          maxLength={200}
        />
      );
  }
}

/** Kinds with a short answer: two of them share a line. */
const SHORT: ReadonlySet<string> = new Set(['number', 'month', 'date', 'time']);

const Questions = styled('div')({
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(min(14rem, 100%), 1fr))',
  alignItems: 'start',
  gap: '18px 16px',
  '& > *': { minWidth: 0 },
  '& > [data-short="false"]': { gridColumn: '1 / -1' },
});

/**
 * The wizard of `product`; `onCancel` when it's left, `onAdded` once the organization has it: `open` is false for
 * someone who left while the answers were being sent, who is somewhere else by now.
 */
export function ProductWizard(props: { product: ProductStateOut; onAdded(open: boolean): void; onCancel(): void }) {
  const { t } = useI18n();
  const { app } = useClients();
  const { product } = props;
  const shell = useShell();
  const questions = useApi(
    (signal) =>
      unwrap(app.GET('/v1/products/{product_id}/wizard', { params: { path: { product_id: product.id } }, signal })),
    [app, product.id],
  );
  const open = useRef(false);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  const add = async (data: FormData) => {
    const answers = readAnswers(questions.data ?? [], data);
    await unwrap(
      app.POST('/v1/products/{product_id}', { params: { path: { product_id: product.id } }, body: { answers } }),
    );
    props.onAdded(open.current);
  };
  // The questions are the plugin's texts: without those there would only be fields nobody can name.
  const texts = usePlugins(shell?.organization ?? null);
  const nameless = !texts.ready && (questions.data ?? []).some((question) => keyOrText(t, question.label) === '');
  const failed = nameless && texts.failed;
  const loading = questions.loading || shell?.named === false || nameless;
  // The dialog opened without a field to give the focus to: the first one gets it when it's there.
  const content = useRef<HTMLDivElement>(null);
  const waits = loading || questions.problem !== null;
  useEffect(() => {
    if (!waits && content.current) firstControl(content.current)?.focus();
  }, [waits]);
  const name = nameOf(t, product.name, 'product');
  return (
    <Dialog title={t('app.products.addTitle', { name })} onClose={props.onCancel}>
      {failed ? (
        <PluginsFailed text={t('app.plugins.textsFailed')} onRetry={texts.retry} />
      ) : (
        <Loaded loading={loading} problem={questions.problem} reload={questions.reload}>
          <div ref={content}>
            <Form
              onSubmit={add}
              submit={t('app.products.add')}
              label={name}
              actions={<Button onClick={props.onCancel}>{t('app.cancel')}</Button>}
            >
              {(questions.data ?? []).length > 0 && (
                <Questions>
                  {(questions.data ?? []).map((question) => (
                    <div key={question.key} data-short={SHORT.has(question.kind)}>
                      <QuestionField question={question} />
                    </div>
                  ))}
                </Questions>
              )}
            </Form>
          </div>
        </Loaded>
      )}
    </Dialog>
  );
}

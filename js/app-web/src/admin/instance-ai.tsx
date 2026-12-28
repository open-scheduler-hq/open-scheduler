/**
 * The instance's AI (`/admin/ai`; M9 spec §2.4, §2.10): the provider, its key (write-only: "set, ends in …", replaced
 * by typing a new one, or removed), the model (a list when the provider gives one), the base URLs organizations may
 * choose, whether organizations may use the instance's key, the limits and the features; "Test"; the use per
 * organization. What the environment sets shows read-only and wins; private networks show as the operator set them.
 * Every write goes through the confirmation the server may ask for, as the email section's do.
 */
import Button from '@mui/material/Button';
import type { Problem } from '@open-scheduler/core';
import { useRef, useState } from 'react';
import { problemOf, unwrap } from '../api/problems';
import type { InstanceAiIn, InstanceAiOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { Facts } from '../reads/describe';
import { useClients } from '../session/session';
import { useConfirm } from '../settings/confirm';
import { Actions } from '../ui/actions';
import { ConfirmButton } from '../ui/confirm-button';
import { CheckboxField, Field, FieldGroup, SelectField, TextAreaField } from '../ui/field';
import { Form } from '../ui/form';
import { Loaded } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { AfterForm } from './after-form';
import { AiIntro, FEATURES, numberOf, providerLabel, type Tested, TestOutcome, textOf, UseTable } from './ai-parts';
import { ChoiceLine, ChoiceList } from './choices';
import { Lead, useFocusLater } from './list';
import { Part } from './part';
import { refusalText } from './refusal';
import { StatusLine } from './status-line';

/** The PUT's body from the form: what the environment sets is left out (it wins anyway), the key only when typed. */
export function instanceAiBody(data: FormData, fromEnvironment: readonly string[]): InstanceAiIn {
  const fixed = new Set(fromEnvironment);
  const body: InstanceAiIn = {
    remove_key: data.get('remove_key') === 'on',
    fallback: data.get('fallback') === 'on',
    ceiling: numberOf(data, 'ceiling'),
    throttle_booking: numberOf(data, 'throttle_booking'),
    throttle_setup: numberOf(data, 'throttle_setup'),
  };
  if (!fixed.has('provider')) body.provider = textOf(data, 'provider') as InstanceAiIn['provider'];
  if (!fixed.has('model')) body.model = textOf(data, 'model');
  if (!fixed.has('base_url')) body.base_url = textOf(data, 'base_url');
  if (!fixed.has('allowed_base_urls')) {
    body.allowed_base_urls = String(data.get('allowed_base_urls') ?? '')
      .split(/[\n,]/)
      .map((line) => line.trim())
      .filter(Boolean);
  }
  if (!fixed.has('features')) body.features = FEATURES.filter((feature) => data.get(`feature_${feature}`) === 'on');
  if (!fixed.has('share')) body.share = (textOf(data, 'share') as InstanceAiIn['share']) ?? null;
  const key = String(data.get('key') ?? '');
  if (key && !fixed.has('key')) body.key = key;
  return body;
}

export function InstanceAiPage() {
  const { t, translator } = useI18n();
  const { app } = useClients();
  const confirm = useConfirm();
  const state = useApi((signal) => unwrap(app.GET('/v1/instance/ai', { signal })), [app]);
  const models = useApi((signal) => unwrap(app.GET('/v1/instance/ai/models', { signal })), [app]);
  const usage = useApi((signal) => unwrap(app.GET('/v1/instance/ai/usage', { signal })), [app]);
  const [saved, setSaved] = useState<InstanceAiOut | null>(null);
  const [round, setRound] = useState(0);
  const [note, setNote] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<Problem | null>(null);
  const [tested, setTested] = useState<Tested | null>(null);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const later = useFocusLater();
  const ai = saved ?? state.data;

  const shown = (answer: InstanceAiOut, text: string) => {
    setSaved(answer);
    setRound((before) => before + 1);
    setNote(text);
    later(() => statusLine.current?.focus());
    models.reload();
  };

  const save = async (data: FormData) => {
    if (!ai) return;
    setNote(null);
    setRefusal(null);
    setTested(null);
    const body = instanceAiBody(data, ai.from_environment);
    shown(await confirm(() => unwrap(app.PUT('/v1/instance/ai', { body }))), t('app.admin.saved'));
  };

  const remove = async () => {
    setNote(null);
    setRefusal(null);
    setTested(null);
    try {
      await confirm(() => unwrap(app.DELETE('/v1/instance/ai', {})));
      shown(await unwrap(app.GET('/v1/instance/ai', {})), t('app.ai.removed'));
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setRefusal(found.problem);
    }
  };

  const test = async () => {
    setNote(null);
    setRefusal(null);
    setTested(null);
    try {
      const answer = await confirm(() => unwrap(app.POST('/v1/instance/ai/test', {})));
      setTested({ ok: true, model: answer.model, latencyMs: answer.latency_ms });
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setTested({ ok: false, problem: found.problem });
    }
    usage.reload();
  };

  return (
    <Page title={t('app.instance.ai')}>
      <AiIntro>{t('app.ai.instanceIntro')}</AiIntro>
      <StatusLine ref={statusLine}>{note}</StatusLine>
      {refusal && (
        <Lead>
          <Notice kind="error">{refusalText(translator, refusal)}</Notice>
        </Lead>
      )}
      <Loaded loading={state.loading && !state.data} problem={state.problem} reload={state.reload}>
        {ai && (
          <>
            {ai.from_environment.length > 0 && (
              <Lead>
                <Notice kind="info">{t('app.ai.environment')}</Notice>
              </Lead>
            )}
            <Form key={round} onSubmit={save} submit={t('app.save')}>
              <InstanceFields ai={ai} models={models.data?.models ?? []} />
            </Form>
            <AfterForm>
              <Actions>
                <Button onClick={() => void test()}>{t('app.ai.test')}</Button>
                {(ai.provider !== null || ai.key_set) && (
                  <ConfirmButton
                    label={t('app.ai.remove')}
                    confirm={t('app.ai.removeConfirm')}
                    question={t('app.ai.removeQuestion')}
                    onConfirm={() => void remove()}
                  />
                )}
              </Actions>
              <TestOutcome tested={tested} />
            </AfterForm>
          </>
        )}
      </Loaded>
      <Part title={t('app.ai.use')}>
        <Loaded loading={usage.loading && !usage.data} problem={usage.problem} reload={usage.reload}>
          {usage.data && (
            <UseTable
              byOrganization
              rows={usage.data.items.map((item, index) => ({
                ...item,
                key: `${item.organization_id ?? ''}-${item.month}-${item.feature}-${index}`,
                organization: item.organization_name ?? undefined,
              }))}
            />
          )}
        </Loaded>
      </Part>
    </Page>
  );
}

/** The form's fields; those the environment sets are shown, not changed. */
function InstanceFields(props: { ai: InstanceAiOut; models: readonly string[] }) {
  const { t } = useI18n();
  const { ai, models } = props;
  const fixed = new Set(ai.from_environment);
  const fromEnvironment = (name: string) => (fixed.has(name) ? t('app.ai.fromEnvironment') : undefined);
  // How it is shared now is what the default gives only while nothing else was chosen.
  const shareNow = t(ai.share === 'all' ? 'app.ai.share.nowShared' : 'app.ai.share.nowNotShared');
  const chosen = fixed.has('share') || ai.share_choice !== null;
  return (
    <>
      <SelectField
        name="provider"
        label={t('app.ai.provider')}
        hint={fromEnvironment('provider')}
        disabled={fixed.has('provider')}
        defaultValue={ai.provider ?? ''}
        options={[
          { value: '', label: t('app.ai.provider.none') },
          ...ai.providers.map((kind) => ({ value: kind, label: providerLabel(t, kind) })),
        ]}
      />
      <Field
        name="model"
        label={t('app.ai.model')}
        hint={fromEnvironment('model') ?? t('app.ai.modelHint')}
        disabled={fixed.has('model')}
        autoComplete="off"
        list={models.length > 0 ? 'instance-ai-models' : undefined}
        defaultValue={ai.model ?? ''}
      />
      {models.length > 0 && (
        <datalist id="instance-ai-models">
          {models.map((model) => (
            <option key={model} value={model} />
          ))}
        </datalist>
      )}
      <Field
        name="base_url"
        label={t('app.ai.baseUrl')}
        hint={fromEnvironment('base_url') ?? t('app.ai.baseUrlHint')}
        disabled={fixed.has('base_url')}
        type="url"
        autoComplete="off"
        defaultValue={ai.base_url ?? ''}
      />
      <KeyFields keySet={ai.key_set} hint={ai.key_hint} fixed={fixed.has('key')} />
      <TextAreaField
        name="allowed_base_urls"
        label={t('app.ai.allowedBaseUrls')}
        hint={fromEnvironment('allowed_base_urls') ?? t('app.ai.allowedBaseUrlsHint')}
        disabled={fixed.has('allowed_base_urls')}
        defaultValue={ai.allowed_base_urls.join('\n')}
      />
      <SelectField
        name="share"
        label={t('app.ai.share')}
        hint={fromEnvironment('share') ?? t('app.ai.shareHint')}
        disabled={fixed.has('share')}
        defaultValue={fixed.has('share') ? ai.share : (ai.share_choice ?? '')}
        options={[
          { value: '', label: chosen ? t('app.ai.share.default') : t('app.ai.share.defaultNow', { now: shareNow }) },
          { value: 'all', label: t('app.ai.share.all') },
          { value: 'none', label: t('app.ai.share.none') },
        ]}
      />
      <FieldGroup name="features" legend={t('app.ai.features')} hint={fromEnvironment('features')}>
        <ChoiceList>
          {FEATURES.map((feature) => (
            <ChoiceLine
              key={feature}
              kind="checkbox"
              name={`feature_${feature}`}
              label={t(`app.ai.feature.${feature}`)}
              defaultChecked={ai.features.includes(feature)}
              disabled={fixed.has('features')}
            />
          ))}
        </ChoiceList>
      </FieldGroup>
      <Field
        name="ceiling"
        label={t('app.ai.ceiling')}
        hint={t('app.ai.ceilingHint')}
        type="number"
        min={1}
        defaultValue={ai.ceiling}
      />
      <Field
        name="throttle_booking"
        label={t('app.ai.throttleBooking')}
        hint={t('app.ai.throttleHint')}
        type="number"
        min={1}
        max={10000}
        defaultValue={ai.throttle_booking}
      />
      <Field
        name="throttle_setup"
        label={t('app.ai.throttleSetup')}
        hint={t('app.ai.throttleHint')}
        type="number"
        min={1}
        max={10000}
        defaultValue={ai.throttle_setup}
      />
      <CheckboxField
        name="fallback"
        label={t('app.ai.fallback')}
        hint={t('app.ai.fallbackHint')}
        defaultChecked={ai.fallback}
      />
      <Facts>
        <dt>{t('app.ai.privateNetworks')}</dt>
        <dd>{t(ai.private_networks ? 'app.ai.privateNetworks.on' : 'app.ai.privateNetworks.off')}</dd>
      </Facts>
    </>
  );
}

/** The key: write-only. Set: "set, ends in …", a field to replace it and a box to remove it. */
export function KeyFields(props: { keySet: boolean; hint: string | null; fixed?: boolean }) {
  const { t } = useI18n();
  const state = props.keySet
    ? props.hint
      ? t('app.ai.keySetEndsIn', { hint: props.hint })
      : t('app.ai.keySet')
    : t('app.ai.keyNotSet');
  if (props.fixed) {
    return (
      <Facts>
        <dt>{t('app.ai.key')}</dt>
        <dd>
          {state} {t('app.ai.fromEnvironment')}
        </dd>
      </Facts>
    );
  }
  return (
    <>
      <Field
        name="key"
        label={props.keySet ? t('app.ai.replaceKey') : t('app.ai.key')}
        hint={state}
        type="password"
        autoComplete="new-password"
      />
      {props.keySet && <CheckboxField name="remove_key" label={t('app.ai.removeKey')} />}
    </>
  );
}

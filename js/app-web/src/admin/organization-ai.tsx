/**
 * The organization's AI (`/o/<id>/admin/ai`; M9 spec §2.4, §2.8, §2.10): the instance's key (offered when the instance
 * shares it), its own key, or off; with its own, the provider (Anthropic, OpenAI, or a compatible base URL from the
 * instance's list), the model and the key (write-only); the features, private booking types, the MCP switch with what
 * assistants then see, and a lower daily ceiling; "Test"; this month's and last month's use. Two sentences say what is
 * sent, with a link to the docs.
 */
import Button from '@mui/material/Button';
import { useRef, useState } from 'react';
import { Link } from 'react-router';
import { problemOf, unwrap } from '../api/problems';
import type { AiProviderKind, AiSettingsIn, AiSettingsOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients, useSignedIn } from '../session/session';
import { Actions } from '../ui/actions';
import { CheckboxField, Field, SelectField } from '../ui/field';
import { Form } from '../ui/form';
import { Loaded } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { AfterForm } from './after-form';
import {
  AiIntro,
  numberOf,
  PROVIDER_KINDS,
  providerLabel,
  type Tested,
  TestOutcome,
  textOf,
  UseTable,
} from './ai-parts';
import { KeyFields } from './instance-ai';
import { Lead, useFocusLater } from './list';
import { Part } from './part';
import { StatusLine } from './status-line';

type Mode = NonNullable<AiSettingsOut['mode']>;

/** The PUT's body from the form (the PUT sets every field): the key only when typed. A mode nobody chose stays
 * unchosen (null) while the select is left as it was, so it keeps following the instance's sharing. */
export function organizationAiBody(data: FormData, settings: AiSettingsOut): AiSettingsIn {
  const shown = settings.mode ?? settings.effective.mode;
  const chosen = (textOf(data, 'mode') ?? shown) as Mode;
  const mode = settings.mode === null && chosen === shown ? null : chosen;
  const offered = new Set(settings.instance.features);
  const checked = (name: string, offeredAs: string, current: boolean) =>
    offered.has(offeredAs) ? data.get(name) === 'on' : current;
  const body: AiSettingsIn = {
    mode,
    setup_on: checked('setup_on', 'setup', settings.setup_on),
    booking_on: checked('booking_on', 'booking', settings.booking_on),
    private_types: data.get('private_types') === 'on',
    mcp: checked('mcp', 'mcp', settings.mcp),
    ceiling: numberOf(data, 'ceiling'),
    remove_key: data.get('remove_key') === 'on',
  };
  if (chosen === 'own') {
    const provider = textOf(data, 'provider') as AiProviderKind | null;
    body.provider = provider;
    body.model = textOf(data, 'model');
    body.base_url = provider === 'openai_compatible' ? textOf(data, 'base_url') : null;
    const key = String(data.get('key') ?? '');
    if (key) body.key = key;
  } else {
    // The own key's settings stay saved while another choice applies, for switching back.
    body.provider = settings.provider;
    body.model = settings.model;
    body.base_url = settings.base_url;
  }
  return body;
}

export function OrganizationAiPage() {
  const { t } = useI18n();
  const { ai } = useClients();
  const state = useApi((signal) => unwrap(ai.GET('/v1/plugins/ai/settings', { signal })), [ai]);
  const usage = useApi((signal) => unwrap(ai.GET('/v1/plugins/ai/usage', { signal })), [ai]);
  const [saved, setSaved] = useState<AiSettingsOut | null>(null);
  const [round, setRound] = useState(0);
  const [note, setNote] = useState<string | null>(null);
  const [tested, setTested] = useState<Tested | null>(null);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const later = useFocusLater();
  const settings = saved ?? state.data;

  const save = async (data: FormData) => {
    if (!settings) return;
    setNote(null);
    setTested(null);
    const answer = await unwrap(ai.PUT('/v1/plugins/ai/settings', { body: organizationAiBody(data, settings) }));
    setSaved(answer);
    setRound((before) => before + 1);
    setNote(t('app.admin.saved'));
    later(() => statusLine.current?.focus());
  };

  const test = async () => {
    setNote(null);
    setTested(null);
    try {
      const answer = await unwrap(ai.POST('/v1/plugins/ai/settings/test', {}));
      setTested({ ok: true, model: answer.model, latencyMs: answer.latency_ms });
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setTested({ ok: false, problem: found.problem });
    }
    usage.reload();
  };

  return (
    <Page title={t('app.admin.ai')}>
      <AiIntro>{t('app.ai.whatIsSent')}</AiIntro>
      <StatusLine ref={statusLine}>{note}</StatusLine>
      <Loaded loading={state.loading && !state.data} problem={state.problem} reload={state.reload}>
        {settings && (
          <>
            <Lead>
              <EffectiveLine settings={settings} />
            </Lead>
            <Form key={round} onSubmit={save} submit={t('app.save')}>
              <OrganizationFields settings={settings} />
            </Form>
            {settings.effective.provider !== null && (
              <AfterForm>
                <Actions>
                  <Button onClick={() => void test()}>{t('app.ai.test')}</Button>
                </Actions>
                <TestOutcome tested={tested} />
              </AfterForm>
            )}
          </>
        )}
      </Loaded>
      <Part title={t('app.ai.use')}>
        <Loaded loading={usage.loading && !usage.data} problem={usage.problem} reload={usage.reload}>
          {usage.data && (
            <UseTable rows={usage.data.months.map((item) => ({ ...item, key: `${item.month}-${item.feature}` }))} />
          )}
        </Loaded>
      </Part>
    </Page>
  );
}

/** What applies now: the provider and model, or that AI is off; why, where it was left to an instance without one. */
function EffectiveLine(props: { settings: AiSettingsOut }) {
  const { t } = useI18n();
  const { session } = useSignedIn();
  const { effective, instance } = props.settings;
  if (effective.provider === null && effective.mode === 'instance' && instance.shares) {
    return (
      <Notice kind="info">
        {t('app.ai.effectiveUnset')}{' '}
        {session.instance_admin ? <Link to="/admin/ai">{t('app.ai.setUpInstance')}</Link> : t('app.ai.askInstance')}
      </Notice>
    );
  }
  const text =
    effective.provider === null
      ? t('app.ai.effectiveOff')
      : t('app.ai.effective', {
          provider: providerLabel(t, effective.provider),
          model: effective.model ?? '',
          source: t(`app.ai.source.${effective.mode}`),
        });
  return <Notice kind="info">{text}</Notice>;
}

function OrganizationFields(props: { settings: AiSettingsOut }) {
  const { t } = useI18n();
  const { settings } = props;
  const offered = new Set(settings.instance.features);
  const [mode, setMode] = useState<Mode>(settings.mode ?? settings.effective.mode);
  const kinds = PROVIDER_KINDS.filter(
    (kind) => kind !== 'openai_compatible' || settings.instance.allowed_base_urls.length > 0,
  );
  const [provider, setProvider] = useState<AiProviderKind>(settings.provider ?? kinds[0] ?? 'anthropic');
  // A stored choice of the instance's key stays offered when the instance stops sharing (AI is then off), so a save
  // of the other fields keeps it.
  const modes: Mode[] =
    settings.instance.shares || settings.mode === 'instance' ? ['instance', 'own', 'off'] : ['own', 'off'];
  return (
    <>
      <SelectField
        name="mode"
        label={t('app.ai.mode')}
        hint={settings.instance.shares ? undefined : t('app.ai.mode.notShared')}
        value={mode}
        onChange={(value) => setMode(value as Mode)}
        options={modes.map((value) => ({ value, label: t(`app.ai.mode.${value}`) }))}
      />
      {mode === 'own' && (
        <>
          <SelectField
            name="provider"
            label={t('app.ai.provider')}
            value={provider}
            onChange={(value) => setProvider(value as AiProviderKind)}
            options={kinds.map((kind) => ({ value: kind, label: providerLabel(t, kind) }))}
          />
          {provider === 'openai_compatible' && (
            <SelectField
              name="base_url"
              label={t('app.ai.baseUrl')}
              hint={t('app.ai.baseUrlFromList')}
              defaultValue={settings.base_url ?? settings.instance.allowed_base_urls[0]}
              options={settings.instance.allowed_base_urls.map((url) => ({ value: url, label: url }))}
            />
          )}
          <Field
            name="model"
            label={t('app.ai.model')}
            hint={t('app.ai.modelHint')}
            autoComplete="off"
            required
            defaultValue={settings.model ?? ''}
          />
          <KeyFields keySet={settings.key_set} hint={settings.key_hint} />
        </>
      )}
      {offered.has('setup') && (
        <CheckboxField name="setup_on" label={t('app.ai.feature.setup')} defaultChecked={settings.setup_on} />
      )}
      {offered.has('booking') && (
        <CheckboxField name="booking_on" label={t('app.ai.feature.booking')} defaultChecked={settings.booking_on} />
      )}
      {offered.has('booking') && (
        <CheckboxField
          name="private_types"
          label={t('app.ai.privateTypes')}
          hint={t('app.ai.privateTypesHint')}
          defaultChecked={settings.private_types}
        />
      )}
      {offered.has('mcp') && (
        <CheckboxField name="mcp" label={t('app.ai.mcp')} hint={t('app.ai.mcpHint')} defaultChecked={settings.mcp} />
      )}
      {/* On its own key the instance's ceiling never applies (CLAUDE.md §5): only this one, if any. */}
      <Field
        name="ceiling"
        label={t('app.ai.ceiling')}
        hint={mode === 'own' ? t('app.ai.ceilingOwn') : t('app.ai.ceilingLower', { most: settings.instance.ceiling })}
        type="number"
        min={1}
        max={mode === 'own' ? undefined : settings.instance.ceiling}
        defaultValue={settings.ceiling ?? ''}
      />
    </>
  );
}

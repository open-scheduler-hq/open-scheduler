/**
 * The instance's email (`/admin/email`): where its SMTP settings come from (the
 * environment's, read-only and winning; saved here, with "Remove"; or none) and the form to save them, the password
 * write-only; "Send a test email" sends one to the admin, whatever the source. Every write goes through the
 * confirmation the server may ask for; a save or removal rereads the status (the invitations' text depends on it).
 */
import Button from '@mui/material/Button';
import type { Problem } from '@open-scheduler/core';
import { Fragment, useRef, useState } from 'react';
import { problemOf, unwrap } from '../api/problems';
import type { SmtpOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { Facts } from '../reads/describe';
import { useClients, useSession } from '../session/session';
import { useConfirm } from '../settings/confirm';
import { Actions } from '../ui/actions';
import { ConfirmButton } from '../ui/confirm-button';
import { Field, SelectField } from '../ui/field';
import { Form } from '../ui/form';
import { Loaded } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { AfterForm } from './after-form';
import { Lead, useFocusLater } from './list';
import { refusalText } from './refusal';
import { StatusLine } from './status-line';

export const SECURITIES = ['starttls', 'tls', 'none'] as const;

/** The PUT's body from the form: no `password` unless one is typed (empty keeps the stored one). */
export function smtpBody(data: FormData): {
  host: string;
  port: number | null;
  security: (typeof SECURITIES)[number];
  username: string | null;
  from: string;
  password?: string;
} {
  const text = (name: string) => String(data.get(name) ?? '').trim();
  const port = text('port');
  const password = String(data.get('password') ?? '');
  return {
    host: text('host'),
    port: port ? Number(port) : null,
    security: text('security') as (typeof SECURITIES)[number],
    username: text('username') || null,
    from: text('from'),
    ...(password ? { password } : {}),
  };
}

/** The settings when none are saved and the environment sets none. */
const NO_SMTP: SmtpOut = {
  source: 'none',
  host: null,
  port: null,
  security: null,
  username: null,
  password_set: false,
  from: null,
};

export function InstanceEmailPage() {
  const { t, translator } = useI18n();
  const { app } = useClients();
  const { reload } = useSession();
  const confirm = useConfirm();
  const state = useApi((signal) => unwrap(app.GET('/v1/instance/smtp', { signal })), [app]);
  const [saved, setSaved] = useState<SmtpOut | null>(null);
  const [round, setRound] = useState(0);
  const [note, setNote] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<Problem | null>(null);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const later = useFocusLater();
  const smtp = saved ?? state.data;

  const save = async (data: FormData) => {
    setNote(null);
    setRefusal(null);
    const answer = await confirm(() => unwrap(app.PUT('/v1/instance/smtp', { body: smtpBody(data) })));
    setSaved(answer);
    setRound((before) => before + 1);
    setNote(t('app.admin.saved'));
    // The form is drawn again: the focus goes to what says it's saved.
    later(() => statusLine.current?.focus());
    await reload();
  };

  const remove = async () => {
    setNote(null);
    setRefusal(null);
    try {
      await confirm(() => unwrap(app.DELETE('/v1/instance/smtp', {})));
      // Nothing is saved now: the form shows nothing of what was, before the reread confirms it.
      setSaved(NO_SMTP);
      setRound((before) => before + 1);
      setNote(t('app.email.removed'));
      later(() => statusLine.current?.focus());
      state.reload();
      await reload();
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setRefusal(found.problem);
    }
  };

  const test = async () => {
    setNote(null);
    setRefusal(null);
    try {
      const answer = await confirm(() => unwrap(app.POST('/v1/instance/smtp/test', {})));
      setNote(t('app.email.tested', { to: answer.to }));
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setRefusal(found.problem);
    }
  };

  return (
    <Page title={t('app.instance.email')}>
      <StatusLine ref={statusLine}>{note}</StatusLine>
      {refusal && (
        <Lead>
          <Notice kind="error">{refusalText(translator, refusal)}</Notice>
        </Lead>
      )}
      <Loaded loading={state.loading && !state.data} problem={state.problem} reload={state.reload}>
        {smtp && (
          <>
            {smtp.source === 'environment' ? (
              <EnvironmentSmtp smtp={smtp} />
            ) : (
              <Form key={round} onSubmit={save} submit={t('app.save')}>
                <Field
                  name="host"
                  label={t('app.email.host')}
                  required
                  autoComplete="off"
                  defaultValue={smtp.host ?? ''}
                />
                <Field
                  name="port"
                  label={t('app.email.port')}
                  hint={t('app.email.portHint')}
                  type="number"
                  min={1}
                  max={65535}
                  defaultValue={smtp.port ?? ''}
                />
                <SelectField
                  name="security"
                  label={t('app.email.security')}
                  defaultValue={smtp.security ?? 'starttls'}
                  options={SECURITIES.map((value) => ({ value, label: t(`app.email.security.${value}`) }))}
                />
                <Field
                  name="username"
                  label={t('app.email.username')}
                  autoComplete="off"
                  defaultValue={smtp.username ?? ''}
                />
                <Field
                  name="password"
                  label={t('app.email.password')}
                  type="password"
                  autoComplete="new-password"
                  hint={smtp.password_set ? t('app.email.passwordSet') : undefined}
                />
                <Field
                  name="from"
                  label={t('app.email.from')}
                  hint={t('app.email.fromHint')}
                  required
                  autoComplete="off"
                  defaultValue={smtp.from ?? ''}
                />
              </Form>
            )}
            <AfterForm>
              <Actions>
                <Button onClick={() => void test()}>{t('app.email.test')}</Button>
                {smtp.source === 'saved' && (
                  <ConfirmButton
                    label={t('app.email.remove')}
                    confirm={t('app.email.removeConfirm')}
                    onConfirm={() => void remove()}
                  />
                )}
              </Actions>
            </AfterForm>
          </>
        )}
      </Loaded>
    </Page>
  );
}

/** The environment's settings, which win: shown, not changed. */
function EnvironmentSmtp(props: { smtp: SmtpOut }) {
  const { t } = useI18n();
  const { smtp } = props;
  const rows: [string, string][] = [
    [t('app.email.host'), smtp.host ?? ''],
    [t('app.email.port'), smtp.port === null || smtp.port === undefined ? '' : String(smtp.port)],
    [t('app.email.security'), smtp.security ? t(`app.email.security.${smtp.security}`) : ''],
    [t('app.email.username'), smtp.username ?? ''],
    [t('app.email.password'), t(smtp.password_set ? 'app.email.passwordIsSet' : 'app.email.passwordNotSet')],
    [t('app.email.from'), smtp.from ?? ''],
  ];
  return (
    <>
      <Lead>
        <Notice kind="info">{t('app.email.environment')}</Notice>
      </Lead>
      <Facts>
        {rows.map(([label, value]) => (
          <Fragment key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </Fragment>
        ))}
      </Facts>
    </>
  );
}

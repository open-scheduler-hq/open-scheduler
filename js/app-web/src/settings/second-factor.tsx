/**
 * The second factor (`/settings/second-factor`): set up (a QR code and the secret, a code from the app, then the
 * recovery codes, shown once), new recovery codes, and turning it off; each through a confirmation. Where the clipboard
 * is missing or refuses (a plain-http address), "Copy" selects the codes and says to copy them with the keyboard.
 */
import type { Problem } from '@open-scheduler/core';
import { useRef, useState } from 'react';
import { problemOf, unwrap } from '../api/problems';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients, useSession } from '../session/session';
import { ConfirmButton } from '../ui/confirm-button';
import { Field } from '../ui/field';
import { Form } from '../ui/form';
import { Loaded } from '../ui/loaded';
import { Page } from '../ui/page';
import { useConfirm } from './confirm';

type Stage = { kind: 'idle' } | { kind: 'enrolling'; secret: string; qr: string } | { kind: 'codes'; codes: string[] };

export function SecondFactorPage() {
  const { t, translator } = useI18n();
  const { app } = useClients();
  const { reload } = useSession();
  const confirm = useConfirm();
  const state = useApi((signal) => unwrap(app.GET('/v1/me', { signal })), [app]);
  const [stage, setStage] = useState<Stage>({ kind: 'idle' });
  const [refusal, setRefusal] = useState<Problem | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const codesList = useRef<HTMLUListElement>(null);

  const act = async (action: () => Promise<void>) => {
    setRefusal(null);
    setNote(null);
    try {
      await action();
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setRefusal(found.problem);
    }
  };
  const setUp = () =>
    act(async () => {
      const found = await confirm(() => unwrap(app.POST('/v1/me/totp')));
      setStage({
        kind: 'enrolling',
        secret: found.secret,
        qr: `data:image/svg+xml,${encodeURIComponent(found.qr_svg)}`,
      });
    });
  const turnOn = async (data: FormData) => {
    const code = String(data.get('code') ?? '').replace(/\s+/g, '');
    const found = await confirm(() => unwrap(app.POST('/v1/me/totp/confirm', { body: { code } })));
    setStage({ kind: 'codes', codes: found.recovery_codes });
    await reload();
  };
  const newCodes = () =>
    act(async () => {
      const found = await confirm(() => unwrap(app.POST('/v1/me/recovery-codes')));
      setStage({ kind: 'codes', codes: found.recovery_codes });
    });
  const copyCodes = async (codes: string[]) => {
    try {
      if (!navigator.clipboard) throw new Error('no clipboard');
      await navigator.clipboard.writeText(codes.join('\n'));
      setNote(t('app.totp.copied'));
    } catch {
      const list = codesList.current;
      if (list) {
        list.focus();
        const range = document.createRange();
        range.selectNodeContents(list);
        window.getSelection()?.removeAllRanges();
        window.getSelection()?.addRange(range);
      }
      setNote(t('app.totp.copyFailed'));
    }
  };
  const turnOff = () =>
    act(async () => {
      await confirm(() => unwrap(app.DELETE('/v1/me/totp')));
      setNote(t('app.totp.off'));
      state.reload();
      await reload();
    });
  const saved = () => {
    setStage({ kind: 'idle' });
    state.reload();
  };

  const me = state.data;
  let body = null;
  if (stage.kind === 'enrolling') {
    body = (
      <section className="enrol">
        <p>{t('app.totp.scan')}</p>
        <img className="qr" src={stage.qr} alt={t('app.totp.qr')} width={200} height={200} />
        <p>
          {t('app.totp.secret')} <code className="secret">{stage.secret}</code>
        </p>
        <Form
          onSubmit={turnOn}
          submit={t('app.totp.turnOn')}
          codeFields={{ 'second_factor.invalid': 'code' }}
          actions={
            <button type="button" className="button" onClick={() => setStage({ kind: 'idle' })}>
              {t('app.cancel')}
            </button>
          }
        >
          <Field
            name="code"
            label={t('app.secondFactor.code')}
            hint={t('app.secondFactor.codeHint')}
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={7}
            required
          />
        </Form>
      </section>
    );
  } else if (stage.kind === 'codes') {
    body = (
      <section className="recovery-codes">
        <p>{t('app.totp.codesText')}</p>
        <ul className="codes" ref={codesList} tabIndex={-1} aria-label={t('app.totp.codes')}>
          {stage.codes.map((code) => (
            <li key={code}>
              <code>{code}</code>
            </li>
          ))}
        </ul>
        <div className="actions">
          <button type="button" className="button" onClick={() => void copyCodes(stage.codes)}>
            {t('app.totp.copy')}
          </button>
          <button type="button" className="button primary" onClick={saved}>
            {t('app.totp.saved')}
          </button>
        </div>
      </section>
    );
  } else if (me?.totp) {
    body = (
      <section>
        <p>{t('app.totp.onText')}</p>
        <div className="actions">
          <button type="button" className="button" onClick={() => void newCodes()}>
            {t('app.totp.newCodes')}
          </button>
          <ConfirmButton
            label={t('app.totp.turnOff')}
            confirm={t('app.totp.turnOffConfirm')}
            onConfirm={() => void turnOff()}
          />
        </div>
      </section>
    );
  } else if (me) {
    body = (
      <section>
        <p>{t('app.totp.offText')}</p>
        <button type="button" className="button primary" onClick={() => void setUp()}>
          {t('app.totp.setUp')}
        </button>
      </section>
    );
  }
  return (
    <Page title={t('app.settings.secondFactor')}>
      <p className="list-note" role="status">
        {note}
      </p>
      <Loaded loading={state.loading && !me} problem={state.problem} reload={state.reload}>
        {body}
        {refusal && (
          <p className="notice problem" role="alert">
            {translator.formatProblem(refusal)}
          </p>
        )}
      </Loaded>
    </Page>
  );
}

/**
 * The second factor (`/settings/second-factor`): set up (a QR code and the secret, a code from the app, then the
 * recovery codes, shown once), new recovery codes, and turning it off; each through a confirmation. Where the clipboard
 * is missing or refuses (a plain-http address), "Copy" selects the codes and says to copy them with the keyboard.
 */
import ContentCopyOutlined from '@mui/icons-material/ContentCopyOutlined';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { styled } from '@mui/material/styles';
import type { Problem } from '@open-scheduler/core';
import { useEffect, useRef, useState } from 'react';
import { StatusLine } from '../admin/status-line';
import { problemOf, unwrap } from '../api/problems';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients, useSession } from '../session/session';
import { Actions } from '../ui/actions';
import { ConfirmButton } from '../ui/confirm-button';
import { Field } from '../ui/field';
import { Form } from '../ui/form';
import { Loaded } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { MONO } from '../ui/shown-once';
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

  // What had the focus is gone with the step before: the codes have it, so they are read out and scrolled to.
  useEffect(() => {
    if (stage.kind === 'codes') codesList.current?.focus();
  }, [stage]);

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
      <Part>
        <p>{t('app.totp.scan')}</p>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: 3 }}>
          <Qr src={stage.qr} alt={t('app.totp.qr')} width={200} height={200} />
          <Box sx={{ flex: '1 1 16rem', display: 'grid', gap: 2.25, minWidth: 0 }}>
            <p>
              {t('app.totp.secret')} <Code>{stage.secret}</Code>
            </p>
            <Form
              onSubmit={turnOn}
              submit={t('app.totp.turnOn')}
              codeFields={{ 'second_factor.invalid': 'code' }}
              actions={<Button onClick={() => setStage({ kind: 'idle' })}>{t('app.cancel')}</Button>}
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
          </Box>
        </Box>
      </Part>
    );
  } else if (stage.kind === 'codes') {
    body = (
      <Part>
        <Notice kind="warning">{t('app.totp.codesText')}</Notice>
        <Codes ref={codesList} tabIndex={-1} aria-label={t('app.totp.codes')}>
          {stage.codes.map((code) => (
            <li key={code}>
              <Code>{code}</Code>
            </li>
          ))}
        </Codes>
        <Actions>
          <Button variant="contained" color="primary" onClick={saved}>
            {t('app.totp.saved')}
          </Button>
          <Button startIcon={<ContentCopyOutlined />} onClick={() => void copyCodes(stage.codes)}>
            {t('app.totp.copy')}
          </Button>
        </Actions>
      </Part>
    );
  } else if (me?.totp) {
    body = (
      <Part>
        <Notice kind="success">{t('app.totp.onText')}</Notice>
        <Actions>
          <Button onClick={() => void newCodes()}>{t('app.totp.newCodes')}</Button>
          <ConfirmButton
            label={t('app.totp.turnOff')}
            confirm={t('app.totp.turnOffConfirm')}
            onConfirm={() => void turnOff()}
          />
        </Actions>
      </Part>
    );
  } else if (me) {
    body = (
      <Part>
        <p>{t('app.totp.offText')}</p>
        <Actions>
          <Button variant="contained" color="primary" onClick={() => void setUp()}>
            {t('app.totp.setUp')}
          </Button>
        </Actions>
      </Part>
    );
  }
  return (
    <Page title={t('app.settings.secondFactor')}>
      <StatusLine>{note}</StatusLine>
      <Loaded loading={state.loading && !me} problem={state.problem} reload={state.reload}>
        {body}
        {refusal && (
          <Box sx={{ mt: 2 }}>
            <Notice kind="error">{translator.formatProblem(refusal)}</Notice>
          </Box>
        )}
      </Loaded>
    </Page>
  );
}

const Part = styled('section')({ display: 'grid', gap: 18, maxWidth: '44rem', '& p': { margin: 0 } });

/** Dark on white whatever the page is: a camera reads it so. */
const Qr = styled('img')({
  boxSizing: 'content-box',
  padding: 12,
  border: '1px solid var(--mui-palette-divider)',
  borderRadius: 10,
  backgroundColor: '#fff',
});

const Code = styled('code')({
  fontFamily: MONO,
  fontSize: '0.9375rem',
  overflowWrap: 'anywhere',
});

/** Text to copy, print or write down: a list, so a screen reader says how many there are. */
const Codes = styled('ul')({
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fill, minmax(10rem, 1fr))',
  gap: '6px 16px',
  margin: 0,
  padding: '16px 20px',
  listStyle: 'none',
  border: '1px solid var(--mui-palette-divider)',
  borderRadius: 10,
});

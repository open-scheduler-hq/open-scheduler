/** The second factor's field: the authenticator app's code, or, after a switch, a recovery code. */
import Button from '@mui/material/Button';
import { useState } from 'react';
import { useI18n } from '../i18n/provider';
import { Field } from './field';

/** The body of a second factor from the form's data: `{code}` or `{recovery_code}`, nothing when empty. */
export function secondFactorOf(data: FormData): { code?: string; recovery_code?: string } {
  const code = String(data.get('code') ?? '').replace(/\s+/g, '');
  const recovery = String(data.get('recovery_code') ?? '').trim();
  if (recovery) return { recovery_code: recovery };
  return code ? { code } : {};
}

export function SecondFactorFields() {
  const { t } = useI18n();
  const [recovery, setRecovery] = useState(false);
  return (
    <>
      {recovery ? (
        <Field
          key="recovery"
          name="recovery_code"
          label={t('app.secondFactor.recoveryCode')}
          autoComplete="off"
          spellCheck={false}
          required
        />
      ) : (
        <Field
          key="code"
          name="code"
          label={t('app.secondFactor.code')}
          hint={t('app.secondFactor.codeHint')}
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]*"
          maxLength={6}
          required
        />
      )}
      <Button
        variant="text"
        color="primary"
        onClick={() => setRecovery((value) => !value)}
        // Two lines in German beside a phone's edges, here and in the dialog that asks again.
        sx={{ justifySelf: 'start', ml: -1.25, whiteSpace: 'normal', textAlign: 'start' }}
      >
        {recovery ? t('app.secondFactor.useApp') : t('app.secondFactor.useRecovery')}
      </Button>
    </>
  );
}

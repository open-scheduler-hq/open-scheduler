/** `/reset-password#code=…`: a new password, with the second factor when the account has one; it signs in. */
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { ApiProblem, unwrap } from '../api/problems';
import { useI18n } from '../i18n/provider';
import { useCapturedCode } from '../routing/use-code';
import { useClients, useSession } from '../session/session';
import { Field } from '../ui/field';
import { Form } from '../ui/form';
import { Page } from '../ui/page';
import { SecondFactorFields, secondFactorOf } from '../ui/second-factor-fields';
import { SECOND_FACTOR_FIELDS } from '../ui/sign-in-form';
import { LinkEnded } from './emailed';

export function ResetPassword() {
  const { t } = useI18n();
  const { signedIn } = useSession();
  const { app } = useClients();
  const navigate = useNavigate();
  const code = useCapturedCode();
  const [needsCode, setNeedsCode] = useState(false);
  const [ended, setEnded] = useState<string | null>(null);

  async function reset(data: FormData) {
    if (!code) return;
    const factor = secondFactorOf(data);
    const body = {
      code,
      password: String(data.get('password') ?? ''),
      ...(factor.code ? { totp_code: factor.code } : {}),
      ...(factor.recovery_code ? { recovery_code: factor.recovery_code } : {}),
    };
    try {
      const answer = await unwrap(app.POST('/v1/auth/reset-password', { body }));
      await signedIn(answer);
      navigate('/', { replace: true });
    } catch (error) {
      const problem = error instanceof ApiProblem ? error.problem : null;
      if (problem?.code === 'second_factor.required' && !needsCode) {
        setNeedsCode(true);
        return;
      }
      if (problem?.code === 'code.invalid') {
        setEnded(t('app.emailed.ended'));
        return;
      }
      throw error;
    }
  }

  return (
    <Page title={t('app.reset.title')} className="narrow">
      {!code || ended ? (
        <LinkEnded />
      ) : (
        <Form onSubmit={reset} submit={t('app.reset.submit')} codeFields={SECOND_FACTOR_FIELDS}>
          <Field
            name="password"
            type="password"
            label={t('app.reset.password')}
            hint={t('app.password.hint')}
            autoComplete="new-password"
            required
            minLength={10}
          />
          {needsCode && (
            <>
              <p>{t('app.reset.secondFactor')}</p>
              <SecondFactorFields />
            </>
          )}
        </Form>
      )}
    </Page>
  );
}

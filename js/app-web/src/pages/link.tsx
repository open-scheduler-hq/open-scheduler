/**
 * `/sign-in/link?next=`: a provider's account matches an account here by its email (part E, decision 20); the
 * person proves the account is theirs (its password, then its second factor when it has one) to link and sign in.
 */
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { unwrap } from '../api/problems';
import { useI18n } from '../i18n/provider';
import { safeNext } from '../routing/next';
import { useClients, useSession } from '../session/session';
import { Field } from '../ui/field';
import { Form } from '../ui/form';
import { Page } from '../ui/page';
import { SecondFactorFields, secondFactorOf } from '../ui/second-factor-fields';
import { SECOND_FACTOR_FIELDS } from '../ui/sign-in-form';

export function LinkAccount() {
  const { t } = useI18n();
  const { signedIn } = useSession();
  const { app } = useClients();
  const [search] = useSearchParams();
  const navigate = useNavigate();
  const next = safeNext(search.get('next'));
  const [needsCode, setNeedsCode] = useState(false);

  async function link(data: FormData) {
    const password = String(data.get('password') ?? '');
    const body = { ...(password ? { password } : {}), ...secondFactorOf(data) };
    try {
      const answer = await unwrap(app.POST('/v1/auth/oidc/link', { body }));
      await signedIn(answer);
      navigate(next, { replace: true });
    } catch (error) {
      const code = (error as { problem?: { code?: string } }).problem?.code;
      if (code === 'second_factor.required' && !needsCode) {
        setNeedsCode(true); // not a mistake: the account has a second factor
        return;
      }
      if (code === 'oidc.expired') {
        navigate(`/sign-in?${new URLSearchParams({ oidc_error: 'oidc.expired', next })}`, { replace: true });
        return;
      }
      throw error;
    }
  }

  return (
    <Page title={t('app.link.title')} className="narrow">
      <p>{t('app.link.text')}</p>
      <Form
        onSubmit={link}
        submit={t('app.link.submit')}
        codeFields={{ 'password.wrong': 'password', ...SECOND_FACTOR_FIELDS }}
      >
        <Field name="password" type="password" label={t('app.link.password')} autoComplete="current-password" />
        {needsCode && <SecondFactorFields />}
      </Form>
    </Page>
  );
}

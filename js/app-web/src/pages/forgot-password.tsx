/** `/forgot-password`: a reset link to the account's address; the same page whatever the answer (decision 3). */
import { useState } from 'react';
import { Link } from 'react-router';
import { ApiProblem, unwrap } from '../api/problems';
import { useI18n } from '../i18n/provider';
import { useClients, useSession } from '../session/session';
import { Field } from '../ui/field';
import { Form } from '../ui/form';
import { Page } from '../ui/page';

export function ForgotPassword() {
  const { t } = useI18n();
  const { status } = useSession();
  const { app } = useClients();
  const [sent, setSent] = useState(false);

  async function send(data: FormData) {
    try {
      await unwrap(app.POST('/v1/auth/forgot-password', { body: { email: String(data.get('email') ?? '') } }));
    } catch (error) {
      // A mistyped address is the person's to fix; any other answer must not tell whether the address has an account.
      if (error instanceof ApiProblem && error.problem.code === 'validation_failed') throw error;
    }
    setSent(true);
  }

  return (
    <Page title={t('app.forgot.title')} className="narrow">
      {!status.smtp ? (
        <p>{t('app.forgot.noEmail')}</p>
      ) : sent ? (
        <p role="status">{t('app.forgot.sent')}</p>
      ) : (
        <>
          <p>{t('app.forgot.text')}</p>
          <Form onSubmit={send} submit={t('app.forgot.submit')}>
            <Field name="email" type="email" label={t('app.signIn.email')} autoComplete="email" required />
          </Form>
        </>
      )}
      <p>
        <Link to="/sign-in">{t('app.forgot.back')}</Link>
      </p>
    </Page>
  );
}

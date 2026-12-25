/**
 * `/forgot-password`: a reset link to the account's address; the same page whatever the server answered (decision 3),
 * as the server answers 202 for every address. Only when the request failed (the network, a 5xx) does it say to try
 * again: no email is on its way then.
 */
import { useState } from 'react';
import { ApiProblem, problemOf, unwrap } from '../api/problems';
import { useI18n } from '../i18n/provider';
import { useClients, useSession } from '../session/session';
import { Field } from '../ui/field';
import { Form } from '../ui/form';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { PageLinks } from '../ui/page-links';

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
      const found = problemOf(error);
      if (found.handled) throw error;
      const status = found.problem.status;
      if (status === 0 || status >= 500) {
        const failed = t('app.forgot.failed');
        throw new ApiProblem({ status, title: '', code: 'app.forgot.failed', detail: failed, params: {} });
      }
    }
    setSent(true);
  }

  return (
    <Page title={t('app.forgot.title')} card>
      {!status.smtp ? (
        <p>{t('app.forgot.noEmail')}</p>
      ) : sent ? (
        <Notice kind="success" role="status">
          {t('app.forgot.sent')}
        </Notice>
      ) : (
        <>
          <p>{t('app.forgot.text')}</p>
          <Form onSubmit={send} submit={t('app.forgot.submit')}>
            <Field name="email" type="email" label={t('app.signIn.email')} autoComplete="email" required />
          </Form>
        </>
      )}
      <PageLinks links={[{ to: '/sign-in', text: t('app.forgot.back') }]} />
    </Page>
  );
}

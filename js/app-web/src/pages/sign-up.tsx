/** `/sign-up`, when the installation allows it, and `/sign-up/check-email`. */
import { useNavigate } from 'react-router';
import { unwrap } from '../api/problems';
import { useI18n } from '../i18n/provider';
import { useClients, useSession } from '../session/session';
import { Field } from '../ui/field';
import { Form } from '../ui/form';
import { Page } from '../ui/page';
import { PageLinks } from '../ui/page-links';

export function SignUp() {
  const { t } = useI18n();
  const { status, signedIn } = useSession();
  const { app } = useClients();
  const navigate = useNavigate();

  async function signUp(data: FormData) {
    const text = (name: string) => String(data.get(name) ?? '');
    const answer = await unwrap(
      app.POST('/v1/auth/sign-up', {
        body: { name: text('name'), email: text('email'), password: text('password') },
      }),
    );
    if (answer.status === 'signed_in') {
      await signedIn(answer); // an invitation's sign-up, or an installation without email
      navigate('/', { replace: true });
      return;
    }
    navigate('/sign-up/check-email', { replace: true });
  }

  return (
    <Page title={t('app.signUp.title')} card>
      {status.sign_up ? (
        <Form onSubmit={signUp} submit={t('app.signUp.submit')}>
          <Field name="name" label={t('app.signUp.name')} autoComplete="name" required maxLength={100} />
          <Field name="email" type="email" label={t('app.signIn.email')} autoComplete="email" required />
          <Field
            name="password"
            type="password"
            label={t('app.signIn.password')}
            hint={t('app.password.hint')}
            autoComplete="new-password"
            required
            minLength={10}
          />
        </Form>
      ) : (
        <p>{t('sign_up.closed')}</p>
      )}
      <PageLinks links={[{ to: '/sign-in', text: t('app.signUp.haveAccount') }]} />
    </Page>
  );
}

export function CheckEmail() {
  const { t } = useI18n();
  return (
    <Page title={t('app.checkEmail.title')} card>
      <p>{t('app.checkEmail.text')}</p>
      <PageLinks links={[{ to: '/sign-in', text: t('app.signUp.haveAccount') }]} />
    </Page>
  );
}

/** `/setup`: the first account, an instance admin and the owner of the first organization (M7 spec §5.1). */
import { Link, useNavigate } from 'react-router';
import { unwrap } from '../api/problems';
import { useI18n } from '../i18n/provider';
import { useClients, useSession } from '../session/session';
import { Field } from '../ui/field';
import { Form } from '../ui/form';
import { Page } from '../ui/page';

export function Setup() {
  const { t } = useI18n();
  const { status, signedIn } = useSession();
  const { app } = useClients();
  const navigate = useNavigate();

  if (!status.setup_required) {
    return (
      <Page title={t('app.setup.title')}>
        <p>{t('setup.done')}</p>
        <p>
          <Link to="/sign-in">{t('app.signIn.submit')}</Link>
        </p>
      </Page>
    );
  }

  async function setUp(data: FormData) {
    const text = (name: string) => String(data.get(name) ?? '');
    const answer = await unwrap(
      app.POST('/v1/setup', {
        body: {
          code: text('code').trim(),
          name: text('name'),
          email: text('email'),
          password: text('password'),
          organization: text('organization'),
        },
      }),
    );
    await signedIn(answer);
    navigate('/', { replace: true });
  }

  return (
    <Page title={t('app.setup.title')}>
      <p>{t('app.setup.text')}</p>
      <Form onSubmit={setUp} submit={t('app.setup.submit')} codeFields={{ 'setup.code_invalid': 'code' }}>
        <Field
          name="code"
          label={t('app.setup.code')}
          hint={t('app.setup.codeHint')}
          autoComplete="off"
          spellCheck={false}
          required
        />
        <Field name="name" label={t('app.setup.name')} autoComplete="name" required maxLength={100} />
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
        <Field
          name="organization"
          label={t('app.setup.organization')}
          autoComplete="organization"
          required
          maxLength={100}
        />
      </Form>
    </Page>
  );
}

/**
 * `/setup`: the first account, an instance admin and the owner of the first organization (M7 spec §5.1); then the
 * first run goes on at `/o/<org>/start` (M10 spec §8.1: the company, the products, people), where a reload resumes.
 * Once set up, a signed-in person who opens it goes to their organization.
 */
import { useState } from 'react';
import { Navigate } from 'react-router';
import { unwrap } from '../api/problems';
import { useI18n } from '../i18n/provider';
import { useClients, useSession } from '../session/session';
import { Field } from '../ui/field';
import { Form } from '../ui/form';
import { Page } from '../ui/page';
import { PageLinks } from '../ui/page-links';

export function Setup() {
  const { t } = useI18n();
  const { status, session, signedIn } = useSession();
  const { app } = useClients();
  // Whether this page set the installation up: the first run then goes on at the organization's start page, which
  // the session names once it arrives (the status says "set up" by then).
  const [started, setStarted] = useState(false);

  if (started && session) {
    const organization = session.current_organization;
    return <Navigate to={organization ? `/o/${encodeURIComponent(organization)}/start` : '/'} replace />;
  }
  if (!status.setup_required) {
    if (session) return <Navigate to="/" replace />;
    return (
      <Page title={t('app.setup.title')} card>
        <p>{t('setup.done')}</p>
        <PageLinks links={[{ to: '/sign-in', text: t('app.signIn.submit') }]} />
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
    setStarted(true);
    await signedIn(answer);
  }

  return (
    <Page title={t('app.setup.title')} card>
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

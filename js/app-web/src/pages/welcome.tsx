/** `/welcome`: a person in no organization asks for an invitation, or creates one when they may (decision 6). */
import { Link, useNavigate } from 'react-router';
import { unwrap } from '../api/problems';
import { useI18n } from '../i18n/provider';
import { useClients, useSignedIn } from '../session/session';
import { Field } from '../ui/field';
import { Form } from '../ui/form';
import { Page } from '../ui/page';

export function Welcome() {
  const { t } = useI18n();
  const { session, reload } = useSignedIn();
  const { app } = useClients();
  const navigate = useNavigate();

  async function create(data: FormData) {
    const made = await unwrap(app.POST('/v1/organizations', { body: { name: String(data.get('name') ?? '') } }));
    await reload();
    navigate(`/o/${encodeURIComponent(made.id)}`);
  }

  return (
    <Page title={t('app.welcome.title', { name: session.user.display_name || session.user.email })}>
      {session.organizations.length === 0 ? (
        <p>{t('app.welcome.none')}</p>
      ) : (
        <ul className="link-list">
          {session.organizations.map((organization) => (
            <li key={organization.id}>
              <Link to={`/o/${encodeURIComponent(organization.id)}`}>{organization.name}</Link>
            </li>
          ))}
        </ul>
      )}
      {session.may_create_organization && (
        <section aria-labelledby="create-organization">
          <h2 id="create-organization">{t('app.welcome.createTitle')}</h2>
          <p>{t('app.welcome.createText')}</p>
          <Form onSubmit={create} submit={t('app.welcome.create')}>
            <Field name="name" label={t('app.welcome.name')} required maxLength={100} autoComplete="organization" />
          </Form>
        </section>
      )}
    </Page>
  );
}

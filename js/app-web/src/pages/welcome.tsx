/** `/welcome`: a person in no organization asks for an invitation, or creates one when they may (decision 6). */
import Card from '@mui/material/Card';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import { useNavigate } from 'react-router';
import { unwrap } from '../api/problems';
import { useI18n } from '../i18n/provider';
import { Rows, RowText } from '../reads/rows';
import { useClients, useSignedIn } from '../session/session';
import { Empty } from '../ui/empty';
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
      <Stack>
        {session.organizations.length === 0 ? (
          <Empty title={t('app.welcome.none')} />
        ) : (
          <Rows>
            {session.organizations.map((organization) => (
              <li key={organization.id}>
                <RowText title={organization.name} link={{ to: `/o/${encodeURIComponent(organization.id)}` }} />
              </li>
            ))}
          </Rows>
        )}
        {session.may_create_organization && (
          <Card component="section" aria-labelledby="create-organization" sx={{ p: 2.5 }}>
            <Typography variant="h2" id="create-organization">
              {t('app.welcome.createTitle')}
            </Typography>
            <Typography sx={{ mt: 0.5, mb: 2, color: 'text.secondary' }}>{t('app.welcome.createText')}</Typography>
            <Form onSubmit={create} submit={t('app.welcome.create')}>
              <Field name="name" label={t('app.welcome.name')} required maxLength={100} autoComplete="organization" />
            </Form>
          </Card>
        )}
      </Stack>
    </Page>
  );
}

const Stack = styled('div')({ display: 'grid', gap: 20, maxWidth: '44rem' });

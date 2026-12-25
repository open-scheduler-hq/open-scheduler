/** Adding a person by hand (`/o/<id>/people/new`, M10 spec §4.1): people managers only; then the new person's page. */
import { useNavigate, useParams } from 'react-router';
import { unwrap } from '../api/problems';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { usePlugins } from '../plugins/load';
import { useClients } from '../session/session';
import { Loaded } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { canWritePeople, useDirectory } from './directory';
import { PersonForm } from './person-form';
import { usePersonType } from './person-type';

export function NewPersonPage() {
  const { t } = useI18n();
  const { org = '' } = useParams();
  usePlugins(org);
  const { products } = useClients();
  const navigate = useNavigate();
  const directory = useDirectory();
  const type = usePersonType();
  const locations = useApi((signal) => unwrap(products.GET('/v1/plugins/products/locations', { signal })), [products]);
  const base = `/o/${encodeURIComponent(org)}`;
  if (directory && !canWritePeople(directory)) {
    return (
      <Page title={t('app.people.new.title')} wide>
        <Notice kind="info">{t('app.people.new.managersOnly')}</Notice>
      </Page>
    );
  }
  return (
    <Page title={t('app.people.new.title')} wide>
      <Loaded
        loading={type.loading || locations.loading}
        problem={type.problem ?? locations.problem}
        reload={() => {
          type.reload();
          locations.reload();
        }}
      >
        {type.data && locations.data && (
          <PersonForm
            type={type.data}
            locations={locations.data.items}
            can={{ all: true, planning: true }}
            submit={t('app.people.new.add')}
            onSubmit={async (body) => {
              const made = await unwrap(
                products.POST('/v1/plugins/products/people', { body: { name: body.name ?? '', fields: body.fields } }),
              );
              navigate(`${base}/people/${encodeURIComponent(made.id)}`);
            }}
          />
        )}
      </Loaded>
    </Page>
  );
}

/**
 * Adding a person by hand (`/o/<id>/people/new`, M10 spec §4.1): people managers only; then the new person's page.
 *
 * With `?me=1` it's the reader themself: their name and email are filled in from the session, and once the person is
 * made, the reader's account is linked to them; then it leads back to where they came from. A link that fails is said
 * on the new person's page, where the account is linked by hand: the form isn't sent twice. An account that belongs to
 * a resource of another type can't be linked at all, so there is no form then.
 */
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { problemOf, unwrap } from '../api/problems';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { usePlugins } from '../plugins/load';
import { useShell } from '../products/shell-data';
import { useClients, useSignedIn } from '../session/session';
import { Empty } from '../ui/empty';
import { Loaded } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { canWritePeople } from './directory';
import { type PersonBody, PersonForm } from './person-form';
import { usePersonType } from './person-type';
import { cameFrom } from './yourself';

export function NewPersonPage() {
  const { t } = useI18n();
  const { org = '' } = useParams();
  usePlugins(org);
  const { library, products } = useClients();
  const { user } = useSignedIn().session;
  const me = useSearchParams()[0].get('me') !== null;
  const { state } = useLocation();
  const navigate = useNavigate();
  const shell = useShell();
  const directory = shell?.directory ?? null;
  const type = usePersonType();
  const locations = useApi((signal) => unwrap(products.GET('/v1/plugins/products/locations', { signal })), [products]);
  // Who the reader is already: an account is one person.
  const own = useApi(
    async (signal) =>
      me
        ? (await unwrap(library.GET('/v1/resources', { params: { query: { user_id: user.id, limit: 1 } }, signal })))
            .items
        : [],
    [library, me, user.id],
  );
  const base = `/o/${encodeURIComponent(org)}`;
  const title = t(me ? 'app.people.me.add' : 'app.people.new.title');
  if (directory && !canWritePeople(directory)) {
    return (
      <Page title={title} wide>
        <Notice kind="info">{t('app.people.new.managersOnly')}</Notice>
      </Page>
    );
  }

  const add = async (body: PersonBody) => {
    const made = await unwrap(
      products.POST('/v1/plugins/products/people', { body: { name: body.name ?? '', fields: body.fields } }),
    );
    const page = `${base}/people/${encodeURIComponent(made.id)}`;
    if (!me) {
      navigate(page);
      return;
    }
    try {
      await unwrap(
        products.POST('/v1/plugins/products/people/{person_id}/link', {
          params: { path: { person_id: made.id } },
          body: { user_id: user.id },
        }),
      );
    } catch (error) {
      if (!problemOf(error).handled) navigate(page, { replace: true, state: { unlinked: true } });
      return;
    }
    // Instead of the form: "Back" doesn't lead to it again.
    navigate(cameFrom(state) ?? page, { replace: true });
  };

  const linked = type.data ? own.data?.[0] : undefined;
  const already = linked?.resource_type_id === type.data?.id ? linked : undefined;
  const elsewhere = already ? undefined : linked;
  return (
    <Page title={title} wide>
      <Loaded
        loading={type.loading || locations.loading || own.loading || (!directory && shell?.settled === false)}
        problem={type.problem ?? locations.problem ?? own.problem}
        reload={() => {
          type.reload();
          locations.reload();
          own.reload();
        }}
      >
        {already && (
          <Empty
            title={t('app.people.me.already')}
            action={
              <Button component={Link} to={`${base}/people/${encodeURIComponent(already.id)}`}>
                {t('app.people.me.entry')}
              </Button>
            }
          />
        )}
        {elsewhere && (
          <Empty
            title={t('app.people.me.elsewhere', { name: elsewhere.name })}
            text={t('app.people.me.elsewhereText')}
            action={
              shell?.tenantAdmin && (
                <Button component={Link} to={`${base}/admin/advanced/resources/${encodeURIComponent(elsewhere.id)}`}>
                  {t('app.people.me.elsewhereOpen', { name: elsewhere.name })}
                </Button>
              )
            }
          />
        )}
        {!linked && me && (
          <Typography sx={{ mb: 2.5, color: 'text.secondary', maxWidth: '28rem' }}>
            {t('app.people.me.text')}
          </Typography>
        )}
        {!linked && type.data && locations.data && (
          <PersonForm
            type={type.data}
            {...(me ? { start: { name: user.display_name, email: user.email } } : {})}
            locations={locations.data.items}
            can={{ all: true, planning: true }}
            submit={t('app.people.new.add')}
            onSubmit={add}
          />
        )}
      </Loaded>
    </Page>
  );
}

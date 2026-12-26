/**
 * Adding a person by hand (`/o/<id>/people/new`, M10 spec §4.1), in a dialog over People: people managers only.
 *
 * With `?me=1` it's the reader themself: their name and email are filled in from the session, and once the person is
 * made, the reader's account is linked to them. A link that fails is said on the new person's page, where the account
 * is linked by hand: the form isn't sent twice. An account that belongs to a resource of another type can't be linked
 * at all, so there is no form then.
 */
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { Link, useNavigate } from 'react-router';
import { problemOf, unwrap } from '../api/problems';
import type { LocationOut, Person, ResourceTypeOut } from '../api/types';
import { type ApiState, useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useShell } from '../products/shell-data';
import { useClients, useSignedIn } from '../session/session';
import { Dialog } from '../ui/dialog';
import { Empty } from '../ui/empty';
import { canWritePeople } from './directory';
import { type PersonBody, PersonDialog } from './person-form';

export function NewPersonDialog(props: {
  organization: string;
  /** It's the reader themself. */
  me: boolean;
  type: ApiState<ResourceTypeOut | null>;
  locations: ApiState<{ items: LocationOut[] }>;
  onClose(): void;
  onAdded(person: Person): void;
}) {
  const { t } = useI18n();
  const { library, products } = useClients();
  const { user } = useSignedIn().session;
  const { me, type, locations } = props;
  const navigate = useNavigate();
  const shell = useShell();
  const directory = shell?.directory ?? null;
  // Who the reader is already: an account is one person.
  const own = useApi(
    async (signal) =>
      me
        ? (await unwrap(library.GET('/v1/resources', { params: { query: { user_id: user.id, limit: 1 } }, signal })))
            .items
        : [],
    [library, me, user.id],
  );
  const base = `/o/${encodeURIComponent(props.organization)}`;
  const title = t(me ? 'app.people.me.add' : 'app.people.new.title');

  const add = async (body: PersonBody) => {
    const made = await unwrap(
      products.POST('/v1/plugins/products/people', { body: { name: body.name ?? '', fields: body.fields } }),
    );
    if (!me) {
      props.onAdded(made);
      return true;
    }
    try {
      const linked = await unwrap(
        products.POST('/v1/plugins/products/people/{person_id}/link', {
          params: { path: { person_id: made.id } },
          body: { user_id: user.id },
        }),
      );
      props.onAdded(linked);
      return true;
    } catch (error) {
      if (!problemOf(error).handled) {
        navigate(`${base}/people/${encodeURIComponent(made.id)}`, { replace: true, state: { unlinked: true } });
      }
      return false;
    }
  };

  const linked = type.data ? own.data?.[0] : undefined;
  if (linked) {
    const already = linked.resource_type_id === type.data?.id;
    return (
      <Dialog title={title} onClose={props.onClose}>
        {already ? (
          <Empty
            title={t('app.people.me.already')}
            action={
              <Button component={Link} to={`${base}/people/${encodeURIComponent(linked.id)}`}>
                {t('app.people.me.entry')}
              </Button>
            }
          />
        ) : (
          <Empty
            title={t('app.people.me.elsewhere', { name: linked.name })}
            text={t('app.people.me.elsewhereText')}
            action={
              shell?.tenantAdmin && (
                <Button component={Link} to={`${base}/admin/advanced/resources/${encodeURIComponent(linked.id)}`}>
                  {t('app.people.me.elsewhereOpen', { name: linked.name })}
                </Button>
              )
            }
          />
        )}
      </Dialog>
    );
  }
  return (
    <PersonDialog
      title={title}
      submit={t('app.people.new.add')}
      all
      type={type.data}
      locations={locations.data?.items}
      start={me ? { name: user.display_name, email: user.email } : undefined}
      intro={
        me && <Typography sx={{ color: 'text.secondary', maxWidth: '44rem' }}>{t('app.people.me.text')}</Typography>
      }
      gone={
        (directory !== null && !canWritePeople(directory) && t('app.people.new.managersOnly')) ||
        (type.data === null && t('app.people.notReady'))
      }
      reading={{
        loading: !type.data || !locations.data || !own.data || (!directory && shell?.settled === false),
        problem: type.problem ?? locations.problem ?? own.problem,
        reload: () => {
          type.reload();
          locations.reload();
          own.reload();
        },
      }}
      onSubmit={add}
      onClose={props.onClose}
    />
  );
}

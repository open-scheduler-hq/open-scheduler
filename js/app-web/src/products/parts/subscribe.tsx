/**
 * "Subscribe" on a product's page of one's own (My bookings, My schedule): a calendar feed of what the person has booked
 * or is planned for in that product, whoever entered it. Who may book for others can add what they entered for others,
 * as in every toolbar's dialog. On a calendar or timeline the `ics` plugin's own button makes a feed; a list has no
 * toolbar, so this is a button of the page, there while the organization has the plugin. The address is shown once and
 * kept nowhere; a line says where it goes in the apps most people have, in those apps' own words.
 *
 * A feed of one's own shows its details unless the person says otherwise: they see nothing there they don't know
 * already. With what they entered for others in it, showing them is theirs to choose.
 *
 * The calendar feeds' settings open the same dialog over their list, and are told of the feed as it is made.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { useState } from 'react';
import { unwrap } from '../../api/problems';
import { useI18n } from '../../i18n/provider';
import { API_BASE } from '../../pages/new-booking';
import { usePlugins } from '../../plugins/load';
import { useClients } from '../../session/session';
import { Actions } from '../../ui/actions';
import { Dialog } from '../../ui/dialog';
import { CheckboxField, Field } from '../../ui/field';
import { Form } from '../../ui/form';
import { ShownOnce } from '../../ui/shown-once';
import { useShell } from '../shell-data';

/** As long as a feed's name may be (the server's `FeedName`). */
const MAX_NAME = 200;

interface SubscribeProps {
  organization: string;
  workspace: string;
  /** The name its dialog starts with. */
  name: string;
  /** What the feed holds, in the product's words. */
  intro: string;
}

export function Subscribe(props: SubscribeProps) {
  const { t } = useI18n();
  const { server } = usePlugins(props.organization);
  const [open, setOpen] = useState(false);
  if (!server?.names.has('ics')) return null;
  return (
    <>
      <Button onClick={() => setOpen(true)}>{t('ui.ics.subscribe')}</Button>
      {open && <SubscribeDialog {...props} onClose={() => setOpen(false)} />}
    </>
  );
}

export function SubscribeDialog(
  props: SubscribeProps & {
    /** The feed is made; its address shows until the dialog closes. */
    onMade?(feed: { id: string; name: string }): void;
    onClose(): void;
  },
) {
  const { t, language } = useI18n();
  const { library } = useClients();
  const [address, setAddress] = useState<string | null>(null);
  const [entered, setEntered] = useState(false);
  /** What the person chose; null until they did. */
  const [details, setDetails] = useState<boolean | null>(null);
  const shows = details ?? !entered;
  const bookOthers = useShell()?.shown.some((item) => item.workspace === props.workspace && item.bookOthers) === true;

  const make = async (form: FormData) => {
    const made = await unwrap(
      library.POST('/v1/plugins/ics/feeds', {
        body: {
          name: String(form.get('name') ?? '').trim() || props.name,
          workspace_ids: [props.workspace],
          mine: true,
          for_me: !entered,
          details: shows,
          locale: language,
        },
      }),
    );
    // Where this browser reaches the API: `made.url` is the server's own idea of it, behind a proxy another.
    setAddress(new URL(`${API_BASE}${made.path}`, window.location.href).href);
    props.onMade?.({ id: made.id, name: made.name });
  };

  if (address !== null) {
    return (
      <Dialog title={t('ui.ics.created_title')} onClose={props.onClose}>
        <Box sx={{ mb: 2 }}>
          <ShownOnce label={t('ui.ics.address')} value={address} note={t('ui.ics.shown_once')} />
        </Box>
        <Typography sx={{ mb: 2, color: 'text.secondary' }}>{t('app.settings.feeds.where')}</Typography>
        <Actions>
          {/* `webcals:` for `https:`, so that no app fetches the secret in the open. */}
          <Button component="a" href={address.replace(/^http/, 'webcal')}>
            {t('ui.ics.open')}
          </Button>
        </Actions>
      </Dialog>
    );
  }
  return (
    <Dialog title={t('ui.ics.title')} onClose={props.onClose}>
      <Typography sx={{ mb: 2 }}>{props.intro}</Typography>
      <Form
        onSubmit={make}
        submit={t('ui.ics.create')}
        actions={<Button onClick={props.onClose}>{t('app.cancel')}</Button>}
      >
        <Field name="name" label={t('ui.name')} defaultValue={props.name} maxLength={MAX_NAME} autoComplete="off" />
        {bookOthers && (
          <CheckboxField name="entered" label={t('ui.ics.entered')} checked={entered} onChange={setEntered} />
        )}
        <CheckboxField name="details" label={t('ui.ics.details')} checked={shows} onChange={setDetails} />
      </Form>
    </Dialog>
  );
}

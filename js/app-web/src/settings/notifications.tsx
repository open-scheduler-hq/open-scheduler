/**
 * The notification settings of an organization (`/o/<id>/settings/notifications`): a row per kind of notice and a
 * column per channel, a box in each; "Save" sends the boxes that changed. A plugin's kind is named by the plugin's own
 * text `<kind>.name`; a kind or channel without a text shows by its id.
 */
import Card from '@mui/material/Card';
import Checkbox from '@mui/material/Checkbox';
import { styled } from '@mui/material/styles';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import { useState } from 'react';
import { StatusLine } from '../admin/status-line';
import { unwrap } from '../api/problems';
import type { PreferencesOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { keyOrText, nameOf } from '../plugins/load';
import { useClients } from '../session/session';
import { Form } from '../ui/form';
import { Loaded } from '../ui/loaded';
import { Page } from '../ui/page';

const cell = (kind: string, channel: string) => `${kind}\n${channel}`;

export function NotificationsPage() {
  const { t } = useI18n();
  const { app } = useClients();
  const state = useApi((signal) => unwrap(app.GET('/v1/me/notifications', { signal })), [app]);
  const [saved, setSaved] = useState<PreferencesOut | null>(null);
  const [changes, setChanges] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [note, setNote] = useState<string | null>(null);
  const shown = saved ?? state.data;
  const stored = new Map<string, boolean>();
  for (const kind of shown?.kinds ?? []) {
    for (const [channel, enabled] of Object.entries(kind.channels)) stored.set(cell(kind.kind, channel), enabled);
  }
  const kindName = (kind: string) =>
    keyOrText(t, `app.notifications.kind.${kind}`) || nameOf(t, `${kind}.name`, 'notice');
  const channelName = (channel: string) => nameOf(t, `app.notifications.channel.${channel}`, 'channel');

  const toggle = (kind: string, channel: string, enabled: boolean) => {
    setNote(null);
    setChanges((before) => {
      const next = new Map(before);
      if (stored.get(cell(kind, channel)) === enabled) next.delete(cell(kind, channel));
      else next.set(cell(kind, channel), enabled);
      return next;
    });
  };
  const save = async () => {
    const settings = [...changes].map(([key, enabled]) => {
      const [kind = '', channel = ''] = key.split('\n');
      return { kind, channel, enabled };
    });
    const answer = await unwrap(app.PUT('/v1/me/notifications', { body: { settings } }));
    setSaved(answer);
    setChanges(new Map());
    setNote(t('app.notifications.saved'));
  };

  return (
    <Page title={t('app.settings.notifications')} subtitle={t('app.notifications.intro')}>
      <StatusLine>{note}</StatusLine>
      <Loaded loading={state.loading} problem={state.problem} reload={state.reload}>
        {shown && (
          <WideForm>
            <Form onSubmit={save} submit={t('app.save')}>
              <Card sx={{ position: 'relative', overflowX: 'auto' }}>
                <Boxes size="small">
                  <TableHead>
                    <TableRow>
                      <TableCell scope="col">{t('app.notifications.kindHeader')}</TableCell>
                      {shown.channels.map((channel) => (
                        <TableCell key={channel} scope="col" align="center">
                          {channelName(channel)}
                        </TableCell>
                      ))}
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {shown.kinds.map((kind) => (
                      <TableRow key={kind.kind}>
                        <TableCell component="th" scope="row">
                          {kindName(kind.kind)}
                        </TableCell>
                        {shown.channels.map((channel) => {
                          const key = cell(kind.kind, channel);
                          return (
                            <TableCell key={channel} align="center" padding="none">
                              <Checkbox
                                checked={changes.get(key) ?? stored.get(key) ?? false}
                                onChange={(_, checked) => toggle(kind.kind, channel, checked)}
                                slotProps={{
                                  input: { 'aria-label': `${kindName(kind.kind)}: ${channelName(channel)}` },
                                }}
                              />
                            </TableCell>
                          );
                        })}
                      </TableRow>
                    ))}
                  </TableBody>
                </Boxes>
              </Card>
            </Form>
          </WideForm>
        )}
      </Loaded>
    </Page>
  );
}

/** The table is as wide as it is read well, not as a field. */
const WideForm = styled('div')({ '& > form': { maxWidth: '44rem' } });

/** A table on a phone too: a line per kind with its boxes beside it is shorter than a card for each. */
const Boxes = styled(Table)(({ theme }) => ({
  '& th': { overflowWrap: 'break-word' },
  '& tbody th': { fontWeight: 'inherit' },
  '& tbody tr:last-of-type > *': { borderBottom: 0 },
  // The last column would stand out of sight on the narrowest phone.
  [theme.breakpoints.down('sm')]: {
    '& th': { paddingInline: 8 },
    '& th:first-of-type': { paddingInlineStart: 14 },
    // Its longest word ("Geräteadministratoren") is wider than what the two others leave.
    '& tbody th': { hyphens: 'auto', overflowWrap: 'anywhere' },
  },
}));

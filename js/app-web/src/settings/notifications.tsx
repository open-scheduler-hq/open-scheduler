/**
 * The notification settings of an organization (`/o/<id>/settings/notifications`): a row per kind of notice and a
 * column per channel, a box in each; "Save" sends the boxes that changed. A plugin's kind is named by the plugin's own
 * text `<kind>.name`; a kind or channel without a text shows by its id.
 */
import { useState } from 'react';
import { unwrap } from '../api/problems';
import type { PreferencesOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { keyOrText } from '../plugins/load';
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
  const kindName = (kind: string) => keyOrText(t, `app.notifications.kind.${kind}`, keyOrText(t, `${kind}.name`, kind));
  const channelName = (channel: string) => keyOrText(t, `app.notifications.channel.${channel}`, channel);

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
    <Page title={t('app.settings.notifications')}>
      <p>{t('app.notifications.intro')}</p>
      <p className="list-note" role="status">
        {note}
      </p>
      <Loaded loading={state.loading} problem={state.problem} reload={state.reload}>
        {shown && (
          <Form onSubmit={save} submit={t('app.save')}>
            <div className="table-scroll">
              <table className="preferences">
                <thead>
                  <tr>
                    <th scope="col">{t('app.notifications.kindHeader')}</th>
                    {shown.channels.map((channel) => (
                      <th key={channel} scope="col">
                        {channelName(channel)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {shown.kinds.map((kind) => (
                    <tr key={kind.kind}>
                      <th scope="row">{kindName(kind.kind)}</th>
                      {shown.channels.map((channel) => {
                        const key = cell(kind.kind, channel);
                        const checked = changes.get(key) ?? stored.get(key) ?? false;
                        return (
                          <td key={channel}>
                            <input
                              type="checkbox"
                              aria-label={`${kindName(kind.kind)}: ${channelName(channel)}`}
                              checked={checked}
                              onChange={(event) => toggle(kind.kind, channel, event.currentTarget.checked)}
                            />
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Form>
        )}
      </Loaded>
    </Page>
  );
}

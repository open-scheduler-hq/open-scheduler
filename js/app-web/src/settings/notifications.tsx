/**
 * The notification settings of an organization (`/o/<id>/settings/notifications`): a row per kind of notice, in groups,
 * and a column per channel, a box in each. A box is saved when it's pressed, one after the other, and shows what was
 * pressed until the server has answered; one it refuses goes back, and the line at the window's bottom says why. A
 * plugin's kind is named by the plugin's own text `<kind>.name`; a kind or channel without a text shows by its id.
 */
import Card from '@mui/material/Card';
import Checkbox from '@mui/material/Checkbox';
import { styled } from '@mui/material/styles';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import type { Problem } from '@open-scheduler/core';
import { useRef, useState } from 'react';
import { StatusLine } from '../admin/status-line';
import { problemOf, unwrap } from '../api/problems';
import type { PreferencesOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { keyOrText, nameOf } from '../plugins/load';
import { useClients } from '../session/session';
import { PHONE_BAR_HEIGHT } from '../shell/heights';
import { NARROW_PX } from '../shell/narrow';
import { Loaded } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { noticeGroups } from './notice-groups';

/** What the last presses did: nothing yet, all saved, or the boxes that went back, each with why. */
type Said = 'nothing' | 'saved' | readonly { box: string; problem: Problem }[];

const cell = (kind: string, channel: string) => `${kind}\n${channel}`;

export function NotificationsPage() {
  const { t, translator } = useI18n();
  const { app } = useClients();
  const state = useApi((signal) => unwrap(app.GET('/v1/me/notifications', { signal })), [app]);
  const [answer, setAnswer] = useState<PreferencesOut | null>(null);
  // The boxes the server hasn't answered yet, each with its last press.
  const [pressed, setPressed] = useState<ReadonlyMap<string, { enabled: boolean; press: number }>>(new Map());
  const [said, setSaid] = useState<Said>('nothing');
  const presses = useRef(0);
  const last = useRef<Promise<void>>(Promise.resolve());
  const shown = answer ?? state.data;
  const kindName = (kind: string) =>
    keyOrText(t, `app.notifications.kind.${kind}`) || nameOf(t, `${kind}.name`, 'notice');
  const channelName = (channel: string) => nameOf(t, `app.notifications.channel.${channel}`, 'channel');

  const toggle = (kind: string, channel: string, enabled: boolean) => {
    const box = cell(kind, channel);
    presses.current += 1;
    const press = presses.current;
    setSaid('nothing');
    setPressed((before) => new Map(before).set(box, { enabled, press }));
    // Each answer holds every box: one after the other, so the last answer is the newest.
    last.current = last.current.then(async () => {
      try {
        const settings = [{ kind, channel, enabled }];
        setAnswer(await unwrap(app.PUT('/v1/me/notifications', { body: { settings } })));
        // What was refused stays said until the next press.
        if (presses.current === press) setSaid((before) => (before === 'nothing' ? 'saved' : before));
      } catch (error) {
        const found = problemOf(error);
        const refused = { box: `${kindName(kind)}: ${channelName(channel)}`, problem: found.problem };
        if (!found.handled) setSaid((before) => [...(typeof before === 'string' ? [] : before), refused]);
      }
      setPressed((before) => {
        if (before.get(box)?.press !== press) return before;
        const next = new Map(before);
        next.delete(box);
        return next;
      });
    });
  };

  return (
    <Page title={t('app.settings.notifications')} subtitle={t('app.notifications.intro')}>
      <Loaded loading={state.loading} problem={state.problem} reload={state.reload}>
        {shown && (
          <Card sx={{ position: 'relative', overflowX: 'auto', maxWidth: WIDTH }}>
            <Boxes size="small">
              <TableHead>
                <TableRow>
                  <TableCell scope="col">{t('app.notifications.kindHeader')}</TableCell>
                  {shown.channels.map((channel) => {
                    const name = channelName(channel);
                    // “E-Mail” is one word, for all its hyphen.
                    const whiteSpace = name.includes(' ') ? undefined : 'nowrap';
                    return (
                      <TableCell key={channel} scope="col" align="center" sx={{ whiteSpace }}>
                        {name}
                      </TableCell>
                    );
                  })}
                </TableRow>
              </TableHead>
              {noticeGroups(shown.kinds).map((group) => (
                <TableBody key={group.id}>
                  <TableRow>
                    <GroupHead component="th" scope="rowgroup" colSpan={shown.channels.length + 1}>
                      {t(`app.notifications.group.${group.id}`)}
                    </GroupHead>
                  </TableRow>
                  {group.kinds.map((kind) => (
                    <TableRow key={kind.kind}>
                      <TableCell component="th" scope="row">
                        {kindName(kind.kind)}
                      </TableCell>
                      {shown.channels.map((channel) => {
                        const key = cell(kind.kind, channel);
                        return (
                          <TableCell key={channel} align="center" padding="none">
                            <Checkbox
                              checked={pressed.get(key)?.enabled ?? kind.channels[channel] ?? false}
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
              ))}
            </Boxes>
          </Card>
        )}
      </Loaded>
      <InView>
        <StatusLine>{said === 'saved' && t('app.notifications.saved')}</StatusLine>
        {typeof said !== 'string' && (
          <Notice kind="error">
            {said.map(({ box, problem }, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: they only ever become more.
              <p key={index}>
                {t('app.notifications.notSaved', { name: box })} {translator.formatProblem(problem)}
              </p>
            ))}
          </Notice>
        )}
      </InView>
    </Page>
  );
}

/** The table is as wide as it is read well. */
const WIDTH = '44rem';

const PHONE = `@media (max-width: ${NARROW_PX - 0.02}px)`;

/** Over the phone's bar, which may take two lines of names. */
const overBar = (px: number) => `calc(${PHONE_BAR_HEIGHT + 14 + px}px + env(safe-area-inset-bottom, 0px))`;

/**
 * What the last press did, in view wherever in the long table the box is: at the window's bottom edge, under the table
 * once that ends. It comes after the table, so nothing moves under the pointer when it appears.
 */
const InView = styled('div')(({ theme }) => ({
  position: 'sticky',
  bottom: 16,
  zIndex: 1,
  maxWidth: WIDTH,
  marginTop: 16,
  '& > *': { margin: 0, boxShadow: theme.shadows[8] },
  '& > p:empty': { boxShadow: 'none' },
  [PHONE]: { bottom: overBar(8) },
}));

/** A table on a phone too: a line per kind with its boxes beside it is shorter than a card for each. */
const Boxes = styled(Table)(({ theme }) => ({
  '& th': { overflowWrap: 'break-word' },
  '& tbody th': { fontWeight: 'inherit' },
  '& tbody:last-of-type tr:last-of-type > *': { borderBottom: 0 },
  // A box reached by keyboard stays clear of the line that says what the last press did.
  '&& tbody input': { scrollMarginBottom: 80, [PHONE]: { scrollMarginBottom: overBar(72) } },
  // The last column would stand out of sight on the narrowest phone.
  [theme.breakpoints.down('sm')]: {
    '& th': { paddingInline: 8 },
    '& th:first-of-type': { paddingInlineStart: 14 },
    // Its longest word ("Geräteadministratoren") is wider than what the two others leave; a short one stays whole.
    '& tbody th': { hyphens: 'auto', hyphenateLimitChars: '12 5 5', overflowWrap: 'anywhere' },
  },
}));

/** A group's name over its rows. */
const GroupHead = styled(TableCell)(({ theme }) => ({
  '&&': { ...theme.typography.subtitle2, color: (theme.vars ?? theme).palette.text.secondary, paddingTop: 20 },
})) as typeof TableCell;

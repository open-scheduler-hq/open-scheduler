/**
 * The instance's users (`/admin/users`): searched and paged, each with their organizations
 * and flags; disable or enable, make or remove instance admin, mark the email verified, a reset link (shown once; not
 * for a disabled user), remove the second factor and delete (both after asking). The admin's own row can't be
 * disabled, demoted or deleted. Every write goes through the confirmation; a refusal shows in its row, and an
 * organization's last admin names the organization.
 */
import Button from '@mui/material/Button';
import type { Problem } from '@open-scheduler/core';
import { useRef, useState } from 'react';
import { problemOf, unwrap } from '../api/problems';
import type { InstanceUserOut } from '../api/types';
import { usePaged } from '../api/use-paged';
import { useI18n } from '../i18n/provider';
import { useClients, useSignedIn } from '../session/session';
import { useConfirm } from '../settings/confirm';
import { ConfirmButton } from '../ui/confirm-button';
import { Loaded, ShowMore } from '../ui/loaded';
import { Page } from '../ui/page';
import { Tag } from '../ui/tag';
import { timeAgo } from '../ui/when';
import { Email, Named } from './entry';
import { AdminList, focusAfterRow, RowActions, RowRefusal, rowIn, useFocusLater } from './list';
import { NewSecret } from './new-secret';
import { refusalText } from './refusal';
import { SearchBox } from './search';
import { StatusLine } from './status-line';

export const USERS_PAGE = 50;

type UserPatch = { disabled?: boolean; instance_admin?: boolean; email_verified?: boolean };

export function InstanceUsersPage() {
  const { t, translator, tag, zone } = useI18n();
  const { app } = useClients();
  const { session } = useSignedIn();
  const confirm = useConfirm();
  const [query, setQuery] = useState('');
  const paged = usePaged<InstanceUserOut>(
    (cursor, signal) =>
      unwrap(
        app.GET('/v1/instance/users', {
          params: { query: { limit: USERS_PAGE, ...(query ? { q: query } : {}), ...(cursor ? { cursor } : {}) } },
          signal,
        }),
      ),
    [app, query],
    (user) => user.id,
  );
  const [note, setNote] = useState<string | null>(null);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const later = useFocusLater();
  const [made, setMade] = useState<{ email: string; link: string } | null>(null);
  const [refusal, setRefusal] = useState<{ id: string; problem: Problem } | null>(null);

  const nameOf = (user: InstanceUserOut) => user.display_name || user.email;

  /** A refusal's text: an organization's last admin names the organization. */
  const textOf = (user: InstanceUserOut, problem: Problem): string => {
    const id = problem.params?.organization_id;
    if (problem.code === 'member.last_admin' && typeof id === 'string') {
      const organization = user.organizations.find((item) => item.id === id)?.name ?? id;
      return t('app.users.lastAdminOf', { organization });
    }
    return refusalText(translator, problem);
  };

  /** Runs `action` for `user` through the confirmation; a refusal shows in the row. */
  const act = async (user: InstanceUserOut, action: () => Promise<void>) => {
    setRefusal(null);
    setNote(null);
    try {
      await action();
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setRefusal({ id: user.id, problem: found.problem });
    }
  };

  const patch = (user: InstanceUserOut, body: UserPatch) =>
    act(user, async () => {
      paged.replace(
        await confirm(() =>
          unwrap(app.PATCH('/v1/instance/users/{user_id}', { params: { path: { user_id: user.id } }, body })),
        ),
      );
    });

  const resetLink = (user: InstanceUserOut) =>
    act(user, async () => {
      setMade(null);
      const answer = await confirm(() =>
        unwrap(app.POST('/v1/instance/users/{user_id}/reset-link', { params: { path: { user_id: user.id } } })),
      );
      setMade({ email: user.email, link: answer.link });
    });

  const removeSecondFactor = (user: InstanceUserOut) =>
    act(user, async () => {
      await confirm(() =>
        unwrap(app.DELETE('/v1/instance/users/{user_id}/second-factor', { params: { path: { user_id: user.id } } })),
      );
      paged.replace({ ...user, totp: false });
      setNote(t('app.users.secondFactorRemoved', { name: nameOf(user) }));
    });

  const remove = (user: InstanceUserOut) => {
    const moveOn = focusAfterRow(rowIn(statusLine.current?.closest('main'), user.id), statusLine.current);
    return act(user, async () => {
      await confirm(() =>
        unwrap(app.DELETE('/v1/instance/users/{user_id}', { params: { path: { user_id: user.id } } })),
      );
      paged.remove(user.id);
      setNote(t('app.users.deleted', { name: nameOf(user) }));
      later(moveOn);
    });
  };

  return (
    <Page title={t('app.instance.users')}>
      <StatusLine ref={statusLine}>{note}</StatusLine>
      {made && (
        <NewSecret
          label={t('app.users.resetLink', { email: made.email })}
          value={made.link}
          note={t('app.users.resetLinkNote')}
        />
      )}
      <SearchBox label={t('app.users.search')} onSearch={setQuery} />
      <Loaded loading={paged.loading && !paged.items} problem={paged.problem} reload={paged.reload}>
        <AdminList<InstanceUserOut>
          caption={t('app.instance.users')}
          empty={query ? t('app.users.noneFound') : t('app.users.none')}
          rows={paged.items ?? []}
          rowKey={(user) => user.id}
          columns={[
            {
              key: 'name',
              label: t('app.users.name'),
              cell: (user) => (
                <Named>
                  <strong>{nameOf(user)}</strong>
                  {user.id === session.user.id && <Tag>{t('app.members.you')}</Tag>}
                  {user.instance_admin && <Tag tone="primary">{t('app.users.instanceAdmin')}</Tag>}
                  {user.disabled && <Tag tone="warning">{t('app.members.disabled')}</Tag>}
                </Named>
              ),
            },
            {
              key: 'email',
              label: t('app.users.email'),
              cell: (user) => (
                <Named>
                  <Email>{user.email}</Email>
                  {!user.email_verified && <Tag tone="warning">{t('app.users.notVerified')}</Tag>}
                </Named>
              ),
            },
            {
              key: 'organizations',
              label: t('app.users.organizations'),
              cell: (user) => user.organizations.map((organization) => organization.name).join(', '),
            },
            {
              key: 'totp',
              label: t('app.members.secondFactor'),
              cell: (user) => t(user.totp ? 'app.members.on' : 'app.members.off'),
            },
            {
              key: 'last',
              label: t('app.members.lastSignIn'),
              room: '7rem',
              cell: (user) =>
                user.last_sign_in_at ? timeAgo(user.last_sign_in_at, tag, zone) : t('app.members.never'),
            },
          ]}
          actions={(user) => {
            const self = user.id === session.user.id;
            return (
              <>
                <RowActions name={nameOf(user)} menu>
                  {!self && (
                    <Button onClick={() => void patch(user, { disabled: !user.disabled })}>
                      {t(user.disabled ? 'app.users.enable' : 'app.users.disable')}
                    </Button>
                  )}
                  {!user.instance_admin && (
                    <Button onClick={() => void patch(user, { instance_admin: true })}>
                      {t('app.users.makeAdmin')}
                    </Button>
                  )}
                  {user.instance_admin && !self && (
                    <Button onClick={() => void patch(user, { instance_admin: false })}>
                      {t('app.users.removeAdmin')}
                    </Button>
                  )}
                  {!user.email_verified && (
                    <Button onClick={() => void patch(user, { email_verified: true })}>
                      {t('app.users.markVerified')}
                    </Button>
                  )}
                  {!user.disabled && (
                    <Button onClick={() => void resetLink(user)}>{t('app.users.resetLinkButton')}</Button>
                  )}
                  {user.totp && (
                    <ConfirmButton
                      label={t('app.users.removeSecondFactor')}
                      confirm={t('app.users.removeSecondFactorConfirm')}
                      onConfirm={() => void removeSecondFactor(user)}
                    />
                  )}
                  {!self && (
                    <ConfirmButton
                      label={t('app.users.delete')}
                      confirm={t('app.users.deleteConfirm', { name: nameOf(user) })}
                      onConfirm={() => void remove(user)}
                    />
                  )}
                </RowActions>
                {refusal?.id === user.id && <RowRefusal>{textOf(user, refusal.problem)}</RowRefusal>}
              </>
            );
          }}
        />
        <ShowMore more={paged.more} loading={paged.loading} onMore={paged.showMore} />
      </Loaded>
    </Page>
  );
}

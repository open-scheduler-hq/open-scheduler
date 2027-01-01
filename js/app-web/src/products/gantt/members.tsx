/**
 * A plan's people (M12 spec §5.2), for its managers: who is listed and as what, somebody added by name, a role changed,
 * somebody taken off. Each takes effect at once. The owner stays a manager. Before the reader takes rights of their
 * own away, they are asked.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import type { Problem } from '@open-scheduler/core';
import { useCallback, useState } from 'react';
import { Finder } from '../../admin/finder';
import { peopleSaid } from '../../admin/person-picker';
import { problemOf, unwrap } from '../../api/problems';
import { useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { useClients } from '../../session/session';
import { Actions } from '../../ui/actions';
import { ConfirmButton } from '../../ui/confirm-button';
import { Dialog, DialogBody, DialogFoot } from '../../ui/dialog';
import { SelectField } from '../../ui/field';
import { Loaded } from '../../ui/loaded';
import { Notice } from '../../ui/notice';
import { Tag } from '../../ui/tag';
import type { Member, Plan, PlanRole } from './data';

const MEMBERS = '/v1/plugins/products/gantt/plans/{plan_id}/members';
const MEMBER = '/v1/plugins/products/gantt/plans/{plan_id}/members/{user_id}';
const ROLES: readonly PlanRole[] = ['manager', 'editor', 'viewer'];

export function MembersDialog(props: {
  plan: Plan;
  /** The reader's account. */
  me: string;
  onClose(): void;
  /** The list changed. */
  onChanged(): void;
  /** The plan isn't there for the reader any more. */
  onLeft(): void;
}) {
  const { t, translator } = useI18n();
  const { products } = useClients();
  const { plan, me } = props;
  const members = useApi(
    (signal) => unwrap(products.GET(MEMBERS, { params: { path: { plan_id: plan.id } }, signal })),
    [products, plan.id],
  );
  const [added, setAdded] = useState<PlanRole>('editor');
  const [refused, setRefused] = useState<Problem | null>(null);
  /** A lower role the reader chose for themselves, until they say that they mean it. */
  const [asked, setAsked] = useState<PlanRole | null>(null);

  const find = useCallback(
    async (q: string, signal: AbortSignal) => {
      const path = { plan_id: plan.id };
      const found = await unwrap(
        products.GET('/v1/plugins/products/gantt/plans/{plan_id}/people', {
          params: { path, query: { q } },
          signal,
        }),
      );
      return { items: found.items.map((item) => ({ ...item, id: item.user_id })), more: found.more };
    },
    [products, plan.id],
  );

  /** `role` null: taken off. */
  const change = async (user: string, role: PlanRole | null) => {
    setRefused(null);
    setAsked(null);
    const params = { path: { plan_id: plan.id, user_id: user } };
    try {
      const answer = await unwrap(
        role === null ? products.DELETE(MEMBER, { params }) : products.PUT(MEMBER, { params, body: { role } }),
      );
      if (answer.own_role === null) return props.onLeft();
      props.onChanged();
      // Only managers have this list.
      if (answer.own_role !== 'manager') return props.onClose();
    } catch (error) {
      const { problem, handled } = problemOf(error);
      if (!handled) setRefused(problem);
    }
    members.reload();
  };

  const items = members.data?.items;
  const name = (member: Member) => member.name ?? t('app.gantt.people.former');
  const options = ROLES.map((role) => ({ value: role, label: t(`app.gantt.people.${role}`) }));

  return (
    <Dialog title={t('app.gantt.people.title', { name: plan.name })} parts onClose={props.onClose}>
      <DialogBody foot>
        {plan.access === 'open' && <p>{t('app.gantt.people.open')}</p>}
        {refused && <Notice kind="error">{translator.formatProblem(refused)}</Notice>}
        <Loaded kept={items !== undefined} loading={members.loading} problem={members.problem} reload={members.reload}>
          <Box component="ul" sx={{ listStyle: 'none', p: 0 }}>
            {items?.map((member) => (
              <Box
                component="li"
                key={member.user_id}
                sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, py: 1 }}
              >
                <Box component="span" sx={{ flex: '1 1 10rem', overflowWrap: 'anywhere' }}>
                  {name(member)} {member.owner && <Tag>{t('app.gantt.plans.owner')}</Tag>}
                </Box>
                <Box sx={{ minWidth: '10rem' }}>
                  <SelectField
                    name={`role-${member.user_id}`}
                    label={t('app.gantt.people.roleOf', { name: name(member) })}
                    options={options}
                    value={member.user_id === me ? (asked ?? member.role) : member.role}
                    disabled={member.owner}
                    onChange={(value) => {
                      const role = value as PlanRole;
                      if (role === member.role) setAsked(null);
                      else if (member.user_id === me) setAsked(role);
                      else void change(member.user_id, role);
                    }}
                  />
                </Box>
                {!member.owner &&
                  (member.user_id === me ? (
                    <ConfirmButton
                      label={t('app.gantt.people.removeNamed', { name: name(member) })}
                      question={t('app.gantt.people.removeMe')}
                      confirm={t('app.gantt.people.removeMeYes')}
                      onConfirm={() => void change(me, null)}
                    />
                  ) : (
                    <Button onClick={() => void change(member.user_id, null)}>
                      {t('app.gantt.people.removeNamed', { name: name(member) })}
                    </Button>
                  ))}
                {member.user_id === me && asked && (
                  <Box sx={{ flexBasis: '100%', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
                    <span>{t('app.gantt.people.lessQuestion')}</span>
                    <Button variant="contained" color="error" autoFocus onClick={() => void change(me, asked)}>
                      {t('app.gantt.people.lessYes')}
                    </Button>
                    <Button onClick={() => setAsked(null)}>{t('app.keep')}</Button>
                  </Box>
                )}
              </Box>
            ))}
          </Box>
          <Box sx={{ display: 'grid', gap: 2 }}>
            <SelectField
              name="role"
              label={t('app.gantt.people.addedRole')}
              options={options}
              value={added}
              onChange={(value) => setAdded(value as PlanRole)}
            />
            <Finder
              label={t('app.gantt.people.add')}
              hint={t('app.gantt.people.addHint')}
              find={find}
              nameOf={(item) => item.name}
              exclude={new Set(items?.map((member) => member.user_id))}
              said={(answer, offered, open) => peopleSaid(t, answer, offered, open)}
              onPick={(item) => void change(item.id, added)}
            />
          </Box>
        </Loaded>
      </DialogBody>
      <DialogFoot>
        <Actions>
          <Button onClick={props.onClose}>{t('app.close')}</Button>
        </Actions>
      </DialogFoot>
    </Dialog>
  );
}

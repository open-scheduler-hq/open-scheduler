/**
 * The Schedule's open roles (M10 spec §7.1, §7.2): places on projects no person holds yet. A role has no hours of its
 * own: it works the plan's day, which the section says once (a role whose hours were changed under Advanced shows
 * its own). Planners, and those who arrange People's teams, add and rename them in a dialog and remove them; the server
 * refuses to remove one with allocations to come and says how many, and closes one with past allocations only, which keeps them.
 * Planners also swap a person in (`SwapDialog`). Only open ones are listed; nobody else sees this part of the page.
 * The rest of the page leads here too: to adding one, and to swapping a person in.
 */
import AddOutlined from '@mui/icons-material/AddOutlined';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { useState } from 'react';
import { formProblem } from '../../admin/refusal';
import { unwrap } from '../../api/problems';
import { useI18n } from '../../i18n/provider';
import { Rows } from '../../reads/rows';
import { useClients } from '../../session/session';
import { Actions } from '../../ui/actions';
import { ConfirmButton } from '../../ui/confirm-button';
import { Empty } from '../../ui/empty';
import { Field } from '../../ui/field';
import { useFocusRow } from '../../ui/focus-row';
import { FormDialog } from '../../ui/form-dialog';
import { Section, useStatus } from '../parts/section';
import type { PlanningData, PlanningRole } from './data';
import { SwapDialog, swappedText } from './swap';

/** A role's name from its form; a refusal at the name when it's empty. */
export function roleOf(form: FormData): { name: string } {
  const name = String(form.get('name') ?? '').trim();
  if (!name) throw formProblem([{ path: ['name'], code: 'app.planning.roles.nameNeeded' }]);
  return { name };
}

export function OpenRoles(props: {
  data: PlanningData;
  reload(): void;
  /** Whether a role is being added. */
  adding: boolean;
  onAdding(adding: boolean): void;
  /** The role a person is being swapped into; null while none is. */
  swapping: string | null;
  onSwapping(role: string | null): void;
}) {
  const { data, reload, adding, onAdding, swapping, onSwapping } = props;
  const { t } = useI18n();
  const { products } = useClients();
  const status = useStatus();
  const [editing, setEditing] = useState<PlanningRole | null>(null);
  const focusRow = useFocusRow(data, status.line);
  if (!data.can.roles) return null;
  const open = data.roles.filter((role) => role.activeUntil === null);
  const swapped = open.find((role) => role.id === swapping) ?? null;

  const add = async (form: FormData) => {
    const body = roleOf(form);
    status.say(null);
    const made = await unwrap(products.POST('/v1/plugins/products/planning/roles', { body }));
    status.say(t('app.planning.roles.added', { name: made.name }));
    reload();
    focusRow(made.id);
  };

  const save = async (role: PlanningRole, form: FormData) => {
    const body = roleOf(form);
    status.say(null);
    const changed = await unwrap(
      products.PATCH('/v1/plugins/products/planning/roles/{role_id}', { params: { path: { role_id: role.id } }, body }),
    );
    status.say(t('app.planning.roles.saved', { name: changed.name }));
    reload();
    focusRow(role.id);
  };

  const remove = async (role: PlanningRole) => {
    status.say(null);
    try {
      await unwrap(
        products.DELETE('/v1/plugins/products/planning/roles/{role_id}', { params: { path: { role_id: role.id } } }),
      );
    } catch (error) {
      status.refuse(error);
      reload();
      return;
    }
    status.say(t('app.planning.roles.removed', { name: role.name }), true);
    reload();
  };

  return (
    <Section title={t('app.planning.shared.openRoles')} status={status}>
      <Typography sx={{ mb: 2, color: 'text.secondary', maxWidth: '44rem' }}>
        <span>{t('app.planning.roles.hint')}</span>{' '}
        <span>{t('app.planning.roles.hours', { hours: data.hoursPerDay })}</span>
      </Typography>
      <Box sx={{ mb: 2 }}>
        {open.length === 0 ? (
          <Empty title={t('app.planning.roles.none')} />
        ) : (
          <Rows>
            {open.map((role) => (
              <li key={role.id} data-row={role.id}>
                <Box sx={{ flex: '1 1 14rem', minWidth: 0, overflowWrap: 'anywhere' }}>
                  <Typography component="span" variant="subtitle1" className="planning-role-name">
                    {role.name}
                  </Typography>
                  {role.capacity !== data.hoursPerDay && (
                    <Typography component="span" variant="body2" sx={{ display: 'block', color: 'text.secondary' }}>
                      {t('app.planning.shared.hoursPerDay', { hours: role.capacity })}
                    </Typography>
                  )}
                </Box>
                <Actions>
                  {data.can.plan && <Button onClick={() => onSwapping(role.id)}>{t('app.planning.roles.swap')}</Button>}
                  <Button onClick={() => setEditing(role)}>{t('app.planning.roles.edit')}</Button>
                  <ConfirmButton
                    label={t('app.planning.roles.remove')}
                    confirm={t('app.planning.roles.removeConfirm')}
                    question={t('app.planning.roles.removeQuestion')}
                    onConfirm={() => void remove(role)}
                  />
                </Actions>
              </li>
            ))}
          </Rows>
        )}
      </Box>
      <Button startIcon={<AddOutlined />} onClick={() => onAdding(true)}>
        {t('app.planning.roles.add')}
      </Button>
      {(adding || editing) && (
        <FormDialog
          title={editing ? t('app.planning.roles.editTitle', { name: editing.name }) : t('app.planning.roles.add')}
          submit={t(editing ? 'app.save' : 'app.planning.roles.addButton')}
          onSubmit={(form) => (editing ? save(editing, form) : add(form))}
          onClose={() => {
            setEditing(null);
            onAdding(false);
          }}
        >
          <Field
            name="name"
            label={t('app.planning.roles.name')}
            defaultValue={editing?.name}
            maxLength={200}
            required
          />
        </FormDialog>
      )}
      {swapped && (
        <SwapDialog
          data={data}
          role={swapped}
          onClose={() => onSwapping(null)}
          onSwapped={(answer, name) => {
            onSwapping(null);
            status.say(swappedText(answer, name, swapped.name, t));
            reload();
          }}
        />
      )}
    </Section>
  );
}

/**
 * An invitation's roles: rows of a role and where it applies (the whole organization or a
 * workspace), added and removed; one field of the form (`roles`), each select its own (`roles.<n>.role_id`), so a
 * refusal of one shows at it. A new row has no role until one is chosen: `unchosenRoles` refuses it.
 */
import Button from '@mui/material/Button';
import { styled } from '@mui/material/styles';
import { useI18n } from '../i18n/provider';
import { FieldGroup, SelectField } from '../ui/field';
import { Pair } from '../ui/pair';
import { RowFrame } from './editor-row';
import { type AdminNames, roleName } from './names';
import { formProblem } from './refusal';

export interface RoleGrant {
  role_id: string;
  workspace_id: string | null;
}

/** A row of the form: a grant and the key it keeps while rows come and go. */
export interface RoleRow extends RoleGrant {
  key: number;
}

/** The grants of `rows`, as the API takes them; refused at each row with no role chosen. */
export function grantsOf(rows: readonly RoleRow[]): RoleGrant[] {
  const unchosen = rows.flatMap((row, index) =>
    row.role_id ? [] : [{ path: ['roles', String(index), 'role_id'], code: 'app.roles.chooseRole' }],
  );
  if (unchosen.length > 0) throw formProblem(unchosen);
  return rows.map((row) => ({ role_id: row.role_id, workspace_id: row.workspace_id }));
}

let nextKey = 0;

/** Under each other on a phone: "Whole organization" doesn't fit half its width. */
const RoleAndPlace = styled(Pair)({ gridTemplateColumns: 'repeat(auto-fit, minmax(min(12rem, 100%), 1fr))' });

export function RoleRows(props: { names: AdminNames; value: readonly RoleRow[]; onChange(value: RoleRow[]): void }) {
  const { t } = useI18n();
  const { names, value } = props;
  const change = (index: number, grant: Partial<RoleGrant>) =>
    props.onChange(value.map((item, at) => (at === index ? { ...item, ...grant } : item)));
  return (
    <FieldGroup name="roles" legend={t('app.invitations.roles')} hint={t('app.invitations.rolesHint')}>
      {value.map((grant, index) => (
        <RowFrame key={grant.key}>
          <legend>{t('app.invitations.roleRow', { number: index + 1 })}</legend>
          <RoleAndPlace>
            <SelectField
              name={`roles.${index}.role_id`}
              label={t('app.invitations.role')}
              value={grant.role_id}
              onChange={(value) => change(index, { role_id: value })}
              options={[
                { value: '', label: t('app.roles.choose') },
                ...names.roles.map((role) => ({ value: role.id, label: roleName(t, role, names.roles) })),
              ]}
            />
            <SelectField
              name={`roles.${index}.workspace_id`}
              label={t('app.invitations.where')}
              value={grant.workspace_id ?? ''}
              onChange={(value) => change(index, { workspace_id: value || null })}
              options={[
                { value: '', label: t('app.names.wholeOrganization') },
                ...names.workspaces.map((workspace) => ({ value: workspace.id, label: workspace.name })),
              ]}
            />
          </RoleAndPlace>
          <Button onClick={() => props.onChange(value.filter((_, at) => at !== index))}>
            {t('app.invitations.removeRole', { number: index + 1 })}
          </Button>
        </RowFrame>
      ))}
      {names.roles.length > 0 && (
        <Button
          onClick={() => {
            nextKey += 1;
            props.onChange([...value, { key: nextKey, role_id: '', workspace_id: null }]);
          }}
        >
          {t('app.invitations.addRole')}
        </Button>
      )}
    </FieldGroup>
  );
}

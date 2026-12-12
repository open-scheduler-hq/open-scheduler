/**
 * An invitation's roles (part G plan, decision 10): rows of a role and where it applies (the whole organization or a
 * workspace), added and removed; one field of the form (`roles`), each select its own (`roles.<n>.role_id`), so a
 * refusal of one shows at it. A new row has no role until one is chosen (review M5): `unchosenRoles` refuses it.
 */
import { useI18n } from '../i18n/provider';
import { FieldGroup, SelectField } from '../ui/field';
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

export function RoleRows(props: { names: AdminNames; value: readonly RoleRow[]; onChange(value: RoleRow[]): void }) {
  const { t } = useI18n();
  const { names, value } = props;
  const change = (index: number, grant: Partial<RoleGrant>) =>
    props.onChange(value.map((item, at) => (at === index ? { ...item, ...grant } : item)));
  return (
    <FieldGroup name="roles" legend={t('app.invitations.roles')} hint={t('app.invitations.rolesHint')}>
      {value.map((grant, index) => (
        <fieldset key={grant.key} className="role-row">
          <legend className="visually-hidden">{t('app.invitations.roleRow', { number: index + 1 })}</legend>
          <SelectField
            name={`roles.${index}.role_id`}
            label={t('app.invitations.role')}
            value={grant.role_id}
            onChange={(event) => change(index, { role_id: event.currentTarget.value })}
            options={[
              { value: '', label: t('app.roles.choose') },
              ...names.roles.map((role) => ({ value: role.id, label: roleName(t, role, names.roles) })),
            ]}
          />
          <SelectField
            name={`roles.${index}.workspace_id`}
            label={t('app.invitations.where')}
            value={grant.workspace_id ?? ''}
            onChange={(event) => change(index, { workspace_id: event.currentTarget.value || null })}
            options={[
              { value: '', label: t('app.names.wholeOrganization') },
              ...names.workspaces.map((workspace) => ({ value: workspace.id, label: workspace.name })),
            ]}
          />
          <button
            type="button"
            className="button role-row-remove"
            onClick={() => props.onChange(value.filter((_, at) => at !== index))}
          >
            {t('app.invitations.removeRole', { number: index + 1 })}
          </button>
        </fieldset>
      ))}
      {names.roles.length > 0 && (
        <button
          type="button"
          className="button"
          onClick={() => {
            nextKey += 1;
            props.onChange([...value, { key: nextKey, role_id: '', workspace_id: null }]);
          }}
        >
          {t('app.invitations.addRole')}
        </button>
      )}
    </FieldGroup>
  );
}

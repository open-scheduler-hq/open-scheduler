/**
 * Giving a role (part G plan, decision 7): the role, who (a member found by name, a group, or everyone) and where (the
 * whole organization or a workspace); either of the last two fixed by the page it's on. A refusal, `forbidden` with
 * the line on what an admin may give, shows in the form.
 */
import { useState } from 'react';
import { unwrap } from '../api/problems';
import type { PersonOut } from '../api/types';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { SelectField } from '../ui/field';
import { Form, useFormState } from '../ui/form';
import { type AdminNames, memberName, type PrincipalOut, type RoleAssignmentOut, roleName } from './names';
import { PersonPicker } from './person-picker';
import { adminNotes, formProblem } from './refusal';

type Kind = PrincipalOut['kind'];

export function AssignmentForm(props: {
  names: AdminNames;
  /** Fixed when given (a group's page). */
  principal?: PrincipalOut;
  /** Fixed when given (a workspace's page). */
  workspace?: string | null;
  onAssigned(assignment: RoleAssignmentOut): void;
  onCancel(): void;
  /** The form's name (by default "Add an assignment"). */
  label?: string;
  /** Whether a group may be chosen (not for an admin of a workspace only, who can't read the groups); default true. */
  groups?: boolean;
}) {
  const { t } = useI18n();
  const { library } = useClients();
  const { names } = props;
  const groups = props.groups ?? true;
  const [kind, setKind] = useState<Kind>(props.principal?.kind ?? (groups ? 'group' : 'user'));
  const [person, setPerson] = useState<PersonOut | null>(null);

  const assign = async (data: FormData) => {
    const role = String(data.get('role_id') ?? '');
    // No role is given unchosen (review M5); a member to pick is asked for at the same time.
    const missing = [
      ...(role ? [] : [{ path: ['role_id'], code: 'app.roles.chooseRole' }]),
      ...(!props.principal && kind === 'user' && !person
        ? [{ path: ['person'], code: 'app.assignments.pickMember' }]
        : []),
    ];
    if (missing.length > 0) throw formProblem(missing);
    let principal: { kind: Kind; id?: string };
    if (props.principal) {
      principal = props.principal.id ? { kind: props.principal.kind, id: props.principal.id } : { kind: 'everyone' };
    } else if (kind === 'user') {
      if (!person) throw formProblem([{ path: ['person'], code: 'app.assignments.pickMember' }]);
      principal = { kind, id: person.id };
    } else if (kind === 'group') {
      principal = { kind, id: String(data.get('group') ?? '') };
    } else {
      principal = { kind: 'everyone' };
    }
    const workspace = props.workspace !== undefined ? props.workspace : String(data.get('workspace_id') ?? '') || null;
    props.onAssigned(
      await unwrap(
        library.POST('/v1/role-assignments', {
          body: { role_id: role, principal, workspace_id: workspace },
        }),
      ),
    );
  };

  return (
    <Form
      label={props.label ?? t('app.assignments.add')}
      onSubmit={assign}
      submit={t('app.assignments.submit')}
      notes={adminNotes(t)}
      codeFields={{ 'role_assignment.exists': 'role_id' }}
      actions={
        <button type="button" className="button" onClick={props.onCancel}>
          {t('app.cancel')}
        </button>
      }
    >
      <SelectField
        name="role_id"
        label={t('app.assignments.role')}
        options={[
          { value: '', label: t('app.roles.choose') },
          ...names.roles.map((item) => ({ value: item.id, label: roleName(t, item, names.roles) })),
        ]}
      />
      {!props.principal && (
        <>
          <SelectField
            name="kind"
            label={t('app.assignments.who')}
            value={kind}
            onChange={(event) => {
              setKind(event.currentTarget.value as Kind);
              setPerson(null);
            }}
            options={[
              ...(groups ? [{ value: 'group', label: t('app.assignments.kindGroup') }] : []),
              { value: 'user', label: t('app.assignments.kindUser') },
              { value: 'everyone', label: t('app.names.everyone') },
            ]}
          />
          {kind === 'user' && <MemberField person={person} onPick={setPerson} />}
          {kind === 'group' && (
            <SelectField
              name="group"
              label={t('app.assignments.group')}
              options={names.groups.map((group) => ({ value: group.id, label: group.name }))}
            />
          )}
        </>
      )}
      {props.workspace === undefined && (
        <SelectField
          name="workspace_id"
          label={t('app.assignments.where')}
          options={[
            { value: '', label: t('app.names.wholeOrganization') },
            ...names.workspaces.map((workspace) => ({ value: workspace.id, label: workspace.name })),
          ]}
        />
      )}
    </Form>
  );
}

/** The member picked, a field of the form (`person`), so "Pick a member." shows at it. */
function MemberField(props: { person: PersonOut | null; onPick(person: PersonOut): void }) {
  const { t } = useI18n();
  const { errors } = useFormState();
  const error = props.person ? undefined : errors.person;
  return (
    <div
      className="field"
      data-field="person"
      tabIndex={error ? -1 : undefined}
      aria-invalid={error ? true : undefined}
    >
      <PersonPicker label={t('app.assignments.member')} onPick={props.onPick} />
      {props.person && (
        <p className="picked">
          {t('app.assignments.picked')}{' '}
          <strong>{memberName({ display_name: props.person.display_name, email: '' })}</strong>
        </p>
      )}
      {error && <p className="field-error">{error}</p>}
    </div>
  );
}

/**
 * An organization's owner, as the instance admin gives one: an existing user, found among
 * the instance's users, or an email address (an owner invitation, whose link comes back). `ownerOf` reads the choice,
 * and refuses at the picker when no user is picked.
 */
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { useState } from 'react';
import { unwrap } from '../api/problems';
import type { PersonOut } from '../api/types';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { Field, SelectField } from '../ui/field';
import { FieldTexts, useFieldParts } from '../ui/field-shell';
import { useFormState } from '../ui/form';
import { type PeopleFound, PersonPicker, PICKER_PAGE } from './person-picker';
import { formProblem } from './refusal';

export type OwnerKind = 'user' | 'email';

export interface OwnerChoice {
  kind: OwnerKind;
  setKind(kind: OwnerKind): void;
  person: PersonOut | null;
  setPerson(person: PersonOut | null): void;
}

export function useOwnerChoice(): OwnerChoice {
  const [kind, setKind] = useState<OwnerKind>('user');
  const [person, setPerson] = useState<PersonOut | null>(null);
  return { kind, setKind, person, setPerson };
}

/** The owner the form names: `{user_id}` or `{email}`. */
export function ownerOf(choice: OwnerChoice, data: FormData): { user_id: string } | { email: string } {
  if (choice.kind === 'email') return { email: String(data.get('owner.email') ?? '').trim() };
  if (!choice.person) throw formProblem([{ path: ['owner', 'user_id'], code: 'app.owner.pickUser' }]);
  return { user_id: choice.person.id };
}

export function OwnerFields(props: { choice: OwnerChoice }) {
  const { t } = useI18n();
  const { app } = useClients();
  const { choice } = props;
  const { edited } = useFormState();
  const refused = useFieldParts('owner.user_id', undefined);
  const parts = choice.person ? { ...refused, error: undefined } : refused;
  const search = async (query: string, signal: AbortSignal): Promise<PeopleFound> => {
    const page = await unwrap(
      app.GET('/v1/instance/users', { params: { query: { q: query, limit: PICKER_PAGE } }, signal }),
    );
    // Each with their email: two users may share a name, and the owner gets the organization.
    const people = page.items
      .filter((user) => !user.disabled)
      .map((user) => ({
        id: user.id,
        display_name: user.display_name ? `${user.display_name} (${user.email})` : user.email,
      }));
    return { people, more: page.next_cursor !== null };
  };
  return (
    <>
      <SelectField
        name="owner_kind"
        label={t('app.owner.label')}
        value={choice.kind}
        onChange={(value) => {
          choice.setKind(value as OwnerKind);
          choice.setPerson(null);
        }}
        options={[
          { value: 'user', label: t('app.owner.user') },
          { value: 'email', label: t('app.owner.email') },
        ]}
      />
      {choice.kind === 'user' ? (
        <Box
          data-field="owner.user_id"
          tabIndex={parts.error ? -1 : undefined}
          aria-invalid={parts.error ? true : undefined}
          sx={{ '&:focus': { outline: 'none' } }}
        >
          <PersonPicker
            label={t('app.owner.userLabel')}
            search={search}
            onPick={(person) => {
              choice.setPerson(person);
              edited();
            }}
          />
          {choice.person && (
            <Typography variant="body2" sx={{ mt: 0.75, overflowWrap: 'anywhere' }}>
              {t('app.assignments.picked')} <strong>{choice.person.display_name}</strong>
            </Typography>
          )}
          <FieldTexts parts={parts} />
        </Box>
      ) : (
        <Field name="owner.email" label={t('app.owner.emailLabel')} type="email" required autoComplete="off" />
      )}
    </>
  );
}

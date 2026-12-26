/**
 * One person as a field of a form: picked by searching (`PersonPicker`), then shown, with the search for another under
 * them. The form sends the id as `name`. While there is nobody, the group and the search in it have the same name: it
 * is seen once, over the search.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { useMemo, useState } from 'react';
import type { PersonOut } from '../api/types';
import { useI18n } from '../i18n/provider';
import { FieldGroup } from '../ui/field';
import { PersonAvatar } from '../ui/person-avatar';
import { type PeopleFound, PersonPicker } from './person-picker';

/** Still read out, not seen. */
const UNSEEN = {
  position: 'absolute',
  width: '1px',
  height: '1px',
  m: 0,
  p: 0,
  overflow: 'hidden',
  clipPath: 'inset(50%)',
  whiteSpace: 'nowrap',
} as const;

export function PickedPerson(props: {
  name: string;
  label: string;
  /** What the search is called while there is someone: "Choose another manager". */
  other: string;
  /** Who it is at first, by id. */
  first?: string | null;
  /** The name of the one it is at first, and what is said until it is known. */
  firstName?: string;
  /** Whether it may be nobody: then there is "Clear". */
  optional?: boolean;
  /** Someone not to offer. */
  except?: string | null;
  search?(query: string, signal: AbortSignal): Promise<PeopleFound>;
  /** For a page that says who it was. */
  onPick?(person: PersonOut): void;
}) {
  const { t } = useI18n();
  const { first = null, except, search } = props;
  const [picked, setPicked] = useState<{ id: string; name: string | null } | null>(
    first ? { id: first, name: null } : null,
  );
  const exclude = useMemo(() => new Set(except ? [except] : []), [except]);
  const name = picked?.name ?? props.firstName ?? '';
  return (
    <FieldGroup name={props.name} legend={props.label} sx={picked ? {} : { '& > legend': UNSEEN }}>
      <input type="hidden" name={props.name} value={picked?.id ?? ''} />
      {picked && (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, mb: 1.75 }}>
          <PersonAvatar name={name} size={28} />
          <Box component="span" sx={{ flex: '1 1 8rem', minWidth: 0, overflowWrap: 'anywhere' }}>
            {name}
          </Box>
          {props.optional && <Button onClick={() => setPicked(null)}>{t('app.people.clearManager')}</Button>}
        </Box>
      )}
      <PersonPicker
        label={picked ? props.other : props.label}
        exclude={exclude}
        onPick={(person) => {
          setPicked({ id: person.id, name: person.display_name });
          props.onPick?.(person);
        }}
        {...(search ? { search } : {})}
      />
    </FieldGroup>
  );
}

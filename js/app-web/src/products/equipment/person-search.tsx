/**
 * For whom a booking is, a field of the booking's form: one of the organization's active members, found by typing their
 * name (`GET /organization/people?q=`, once typing stops); empty, it's for oneself. A name that is only typed picks
 * nobody: the field goes back to who was picked once it's left.
 */
import Autocomplete from '@mui/material/Autocomplete';
import FormHelperText from '@mui/material/FormHelperText';
import OutlinedInput from '@mui/material/OutlinedInput';
import type { Problem } from '@open-scheduler/core';
import { type KeyboardEvent, useEffect, useState } from 'react';
import { SEARCH_DELAY } from '../../admin/finder';
import { PICKER_PAGE } from '../../admin/person-picker';
import { problemOf, unwrap } from '../../api/problems';
import type { PersonOut } from '../../api/types';
import { useI18n } from '../../i18n/provider';
import { useClients } from '../../session/session';
import { FieldShell, useFieldParts } from '../../ui/field-shell';
import { FLOATING } from '../../ui/floating';

interface Found {
  people: PersonOut[];
  more: boolean;
}

export function PersonSearch(props: {
  name: string;
  label: string;
  hint: string;
  /** Shown while it's empty: whom that means. */
  placeholder: string;
  /** The name of the button that empties it. */
  clear: string;
  value: PersonOut | null;
  onPick(person: PersonOut | null): void;
}) {
  const { t, translator } = useI18n();
  const { app } = useClients();
  const parts = useFieldParts(props.name, props.hint);
  const [text, setText] = useState(props.value?.display_name ?? '');
  /** What the person typed, to search for; '' while the text is only the name of who was picked. */
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<Found | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    setProblem(null);
    if (query === '') {
      setFound(null);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      unwrap(
        app.GET('/v1/organization/people', {
          params: { query: { q: query, limit: PICKER_PAGE } },
          signal: controller.signal,
        }),
      ).then(
        (page) => {
          if (!controller.signal.aborted) setFound({ people: page.items, more: page.next_cursor !== null });
        },
        (error: unknown) => {
          if (controller.signal.aborted) return;
          const refused = problemOf(error);
          if (!refused.handled) setProblem(refused.problem);
        },
      );
    }, SEARCH_DELAY);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [app, query]);

  const people = found?.people ?? [];
  const shown = open && people.length > 0;
  const said = problem
    ? translator.formatProblem(problem)
    : found && people.length === 0
      ? t('app.admin.nobodyFound')
      : shown && found?.more
        ? t('app.admin.moreMatch')
        : '';
  // Enter with a search that isn't finished takes who is found, and never sends the form for somebody else.
  const keys = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && query !== '') event.preventDefault();
  };
  return (
    <FieldShell name={props.name} label={props.label} parts={parts}>
      <Autocomplete
        id={parts.id}
        options={people}
        // The server has searched.
        filterOptions={(all) => all}
        value={props.value}
        inputValue={text}
        open={shown}
        onOpen={() => setOpen(true)}
        onClose={() => setOpen(false)}
        onChange={(_, person) => props.onPick(person)}
        onInputChange={(_, next, reason) => {
          setText(next);
          setQuery(reason === 'input' ? next.trim() : '');
        }}
        onKeyDown={keys}
        getOptionLabel={(person) => person.display_name}
        getOptionKey={(person) => person.id}
        isOptionEqualToValue={(one, other) => one.id === other.id}
        autoHighlight
        fullWidth
        forcePopupIcon={false}
        clearText={props.clear}
        slotProps={{
          popper: { ...FLOATING },
          // What there is to say stands under the field, closed or open.
          status: { hidden: true },
          // Reached by keyboard as well: MUI takes it out, as emptying the text does the same, which nothing here says.
          clearIndicator: { tabIndex: 0 },
        }}
        // The way back to oneself is always seen, not only under the mouse.
        sx={{ '& .MuiAutocomplete-clearIndicator': { visibility: 'visible' } }}
        renderInput={(params) => (
          <OutlinedInput
            id={params.id}
            disabled={params.disabled}
            fullWidth
            placeholder={props.placeholder}
            {...params.slotProps.input}
            slotProps={{
              input: {
                ...params.slotProps.htmlInput,
                'aria-invalid': parts.error ? true : undefined,
                'aria-describedby': parts.described,
              },
            }}
          />
        )}
      />
      <FormHelperText role="status" component="p" error={false} sx={{ '&:empty': { m: 0 } }}>
        {said}
      </FormHelperText>
    </FieldShell>
  );
}

/**
 * A long list of choices, found by typing (people, items, time zones): MUI's autocomplete, with a mouse and with a
 * finger, since the system's own list can't be searched. It finds in a choice's label and in its detail. What is sent
 * is the choice's value, '' while there is none; text that names no choice gives way to the one chosen before.
 */
import Autocomplete, { createFilterOptions } from '@mui/material/Autocomplete';
import OutlinedInput from '@mui/material/OutlinedInput';
import { type KeyboardEvent, useState } from 'react';
import { FieldShell, useFieldParts } from './field-shell';
import { FLOATING } from './floating';

export interface Found {
  value: string;
  label: string;
  /** What tells it from another of that name: an email, a place. */
  detail?: string;
}

const matches = createFilterOptions<Found>({ stringify: (option) => `${option.label} ${option.detail ?? ''}` });

export function SearchField(props: {
  name: string;
  label: string;
  hint?: string;
  options: readonly Found[];
  value?: string;
  defaultValue?: string;
  required?: boolean;
  disabled?: boolean;
  /** Shown while nothing is chosen. */
  placeholder?: string;
  className?: string;
  /** Holds no value: what is chosen goes to the page alone, and the field is empty for the next one. */
  empties?: boolean;
  onChange?(value: string): void;
}) {
  const { name, label, hint, options, required = false, disabled = false } = props;
  const parts = useFieldParts(name, hint);
  const [picked, setPicked] = useState(props.defaultValue ?? '');
  const wanted = props.value ?? picked;
  const chosen = options.find((option) => option.value === wanted) ?? null;
  const [text, setText] = useState(chosen?.label ?? '');
  // Enter with a search that isn't finished takes what is found, and never sends the form with the choice before it.
  const keys = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && text !== (chosen?.label ?? '')) event.preventDefault();
  };
  return (
    <FieldShell
      name={name}
      label={label}
      parts={parts}
      disabled={disabled}
      required={required}
      className={props.className}
    >
      <Autocomplete
        id={parts.id}
        options={options}
        value={chosen}
        onChange={(_, option) => {
          const next = option?.value ?? '';
          setPicked(next);
          props.onChange?.(next);
        }}
        {...(props.empties && { inputValue: text })}
        onInputChange={(_, next, reason) => setText(props.empties && reason !== 'input' ? '' : next)}
        onKeyDown={keys}
        filterOptions={matches}
        getOptionLabel={(option) => option.label}
        getOptionKey={(option) => option.value}
        isOptionEqualToValue={(option, other) => option.value === other.value}
        disableClearable={required}
        disabled={disabled}
        autoHighlight
        fullWidth
        slotProps={{
          popper: { ...FLOATING },
          // Styled once, on the list: there may be hundreds of entries, drawn again with every letter.
          listbox: { sx: { '& small': { display: 'block', fontSize: '0.8125rem', color: 'text.secondary' } } },
        }}
        renderOption={({ key, ...item }, option) => (
          <li key={key} {...item}>
            <span>
              {option.label}
              {option.detail && <small>{option.detail}</small>}
            </span>
          </li>
        )}
        renderInput={(params) => (
          <OutlinedInput
            id={params.id}
            disabled={params.disabled}
            fullWidth
            placeholder={props.placeholder ?? ''}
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
      <input type="hidden" name={name} value={chosen?.value ?? ''} disabled={disabled} />
    </FieldShell>
  );
}

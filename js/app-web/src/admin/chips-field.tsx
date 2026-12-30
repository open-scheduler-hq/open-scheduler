/**
 * Several choices of one field, each a chip in it: typing finds one more, among the choices the page holds or, with
 * `search`, among what the server finds. The arrows move through the list and the chips, Backspace and Delete take a
 * chip away, and Enter never sends the form while something is typed.
 */
import Autocomplete, { createFilterOptions } from '@mui/material/Autocomplete';
import Chip from '@mui/material/Chip';
import FormHelperText from '@mui/material/FormHelperText';
import OutlinedInput from '@mui/material/OutlinedInput';
import { useState } from 'react';
import { FINDS } from '../ui/edits';
import { FieldShell, useFieldParts } from '../ui/field-shell';
import { FLOATING } from '../ui/floating';
import type { Found } from '../ui/search-field';

const matches = createFilterOptions<Found>();

export function ChipsField(props: {
  name: string;
  label: string;
  hint?: string | undefined;
  required?: boolean;
  disabled?: boolean;
  chosen: readonly Found[];
  options: readonly Found[];
  /** The server searches: it gets what is typed, `options` are its answer, and `said` stands under the field. */
  search?: { placeholder: string; said: string; onText(text: string): void };
  /** The values of what is chosen now, in the order the chips stood and new ones last. */
  onChange(values: string[]): void;
}) {
  const { name, label, chosen, search, required = false, disabled = false } = props;
  const parts = useFieldParts(name, props.hint);
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const held = new Set(chosen.map((item) => item.value));
  const offered = props.options.filter((option) => !held.has(option.value));
  return (
    <FieldShell name={name} label={label} parts={parts} disabled={disabled} required={required}>
      <Autocomplete
        multiple
        id={parts.id}
        // What is chosen is always among the options for MUI, and never in the open list.
        options={[...chosen, ...offered]}
        filterSelectedOptions
        filterOptions={search ? (found) => found : matches}
        value={[...chosen]}
        inputValue={text}
        // A search's list opens with its answer; before there is one it has nothing to say.
        open={open && (!search || offered.length > 0)}
        onOpen={() => setOpen(true)}
        onClose={() => setOpen(false)}
        onChange={(_, items) => props.onChange(items.map((item) => item.value))}
        onInputChange={(_, next, reason) => {
          // MUI empties the text whenever the chips are another list, as they are when a name arrives.
          if (reason === 'reset') return;
          setText(next);
          search?.onText(next);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && text !== '') event.preventDefault();
        }}
        getOptionLabel={(option) => option.label}
        getOptionKey={(option) => option.value}
        isOptionEqualToValue={(option, other) => option.value === other.value}
        disabled={disabled}
        disableClearable
        disableCloseOnSelect={!search}
        autoHighlight={!search}
        forcePopupIcon={!search}
        fullWidth
        slotProps={{
          popper: { ...FLOATING },
          ...(search ? { status: { hidden: true } } : {}),
        }}
        renderValue={(items, getItemProps) =>
          items.map((item, index) => {
            const { key: _, ...chip } = getItemProps({ index });
            return (
              <Chip
                key={item.value}
                data-chip=""
                label={item.label}
                {...chip}
                sx={{
                  height: 26,
                  '@media (pointer: coarse)': { height: 34, '& > svg': { fontSize: 26 } },
                }}
              />
            );
          })
        }
        renderInput={(params) => (
          <OutlinedInput
            id={params.id}
            disabled={params.disabled}
            fullWidth
            placeholder={search && !disabled ? search.placeholder : ''}
            {...params.slotProps.input}
            slotProps={{
              input: {
                ...params.slotProps.htmlInput,
                ...FINDS,
                'aria-invalid': parts.error ? true : undefined,
                'aria-describedby': parts.described,
              },
            }}
          />
        )}
      />
      {search && (
        <FormHelperText role="status" component="p" error={false} sx={{ '&:empty': { m: 0 } }}>
          {search.said}
        </FormHelperText>
      )}
    </FieldShell>
  );
}

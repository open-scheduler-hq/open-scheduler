/**
 * Finding an item among those the page holds, by its name, in the tree's order: at most `FOUND` answers at a time, each
 * with its category and its place. What is picked goes to the page, and the field is empty for the next one. Enter
 * takes the only answer and never sends the form it is in.
 */
import SearchOutlined from '@mui/icons-material/SearchOutlined';
import Autocomplete from '@mui/material/Autocomplete';
import FormHelperText from '@mui/material/FormHelperText';
import InputAdornment from '@mui/material/InputAdornment';
import OutlinedInput from '@mui/material/OutlinedInput';
import { useState } from 'react';
import { useI18n } from '../../i18n/provider';
import { FieldShell, useFieldParts } from '../../ui/field-shell';
import { FLOATING } from '../../ui/floating';
import type { EquipmentData } from './data';
import type { EquipmentItem } from './tree';

/** How many items a search shows. */
const FOUND = 8;

export function ItemSearch(props: {
  data: EquipmentData;
  items: ReadonlyMap<string, EquipmentItem>;
  onPick(item: EquipmentItem): void;
}) {
  const { t, tag } = useI18n();
  const parts = useFieldParts('find-item', undefined);
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const query = text.trim().toLocaleLowerCase(tag);
  const found = query
    ? [...props.items.values()].filter((item) => item.name.toLocaleLowerCase(tag).includes(query))
    : [];
  const shown = found.slice(0, FOUND);
  const said = !query
    ? ''
    : found.length === 0
      ? t('app.equipment.qualifications.noItem')
      : found.length > FOUND
        ? t('app.equipment.qualifications.moreItems')
        : '';
  const whereOf = (item: EquipmentItem) => {
    const category = props.data.allCategories.find((one) => one.id === item.categoryId)?.name;
    return [category, item.path.join(' › ')].filter(Boolean).join(' · ');
  };
  return (
    <FieldShell name="find-item" label={t('app.equipment.qualifications.findItem')} parts={parts}>
      <Autocomplete
        id={parts.id}
        options={shown}
        filterOptions={(all) => all}
        value={null}
        inputValue={text}
        open={open && shown.length > 0}
        onOpen={() => setOpen(true)}
        onClose={() => setOpen(false)}
        // Only one: Enter takes it. Of several, none is taken for the person.
        autoHighlight={shown.length === 1}
        fullWidth
        forcePopupIcon={false}
        getOptionLabel={(item) => item.name}
        getOptionKey={(item) => item.id}
        onInputChange={(_, next, reason) => {
          if (reason === 'input') setText(next);
        }}
        onChange={(_, item) => {
          if (!item) return;
          props.onPick(item);
          setText('');
          setOpen(false);
        }}
        onKeyDown={(event) => {
          // The search is no value of the form it's in.
          if (event.key === 'Enter') event.preventDefault();
        }}
        slotProps={{
          popper: { ...FLOATING },
          // What there is to say stands under the field, closed or open.
          status: { hidden: true },
          listbox: { sx: { '& small': { display: 'block', fontSize: '0.8125rem', color: 'text.secondary' } } },
        }}
        renderOption={({ key, ...entry }, item) => (
          <li key={key} {...entry}>
            <span>
              {item.name} <small>{whereOf(item)}</small>
            </span>
          </li>
        )}
        renderInput={(params) => (
          <OutlinedInput
            id={params.id}
            type="search"
            fullWidth
            {...params.slotProps.input}
            startAdornment={
              <InputAdornment position="start" sx={{ ml: 0.75, mr: 0 }}>
                <SearchOutlined sx={{ fontSize: 18 }} />
              </InputAdornment>
            }
            slotProps={{ input: { ...params.slotProps.htmlInput, 'aria-describedby': parts.described } }}
          />
        )}
      />
      <FormHelperText role="status" component="p" sx={{ '&:empty': { m: 0 } }}>
        {said}
      </FormHelperText>
    </FieldShell>
  );
}

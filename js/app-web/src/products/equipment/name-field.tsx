/**
 * The search for a part of an item's name or place, on Find & book and on All bookings (M10 spec §6.3). The page keeps
 * it in its address, and follows once typing stops.
 */
import SearchRounded from '@mui/icons-material/SearchRounded';
import InputAdornment from '@mui/material/InputAdornment';
import OutlinedInput from '@mui/material/OutlinedInput';
import { useEffect, useRef, useState } from 'react';
import { SEARCH_DELAY } from '../../admin/finder';
import { useI18n } from '../../i18n/provider';
import { FieldShell, useFieldParts } from '../../ui/field-shell';

/** The longest name the server searches for. */
export const MAX_NAME = 200;

export function NameField(props: { value: string; onChange(name: string): void }) {
  const { t } = useI18n();
  const parts = useFieldParts('q', undefined);
  const [text, setText] = useState(props.value);
  // What was told to the page and hasn't come back from it: the address is drawn a moment later, and typing goes on
  // meanwhile. The page's value counts when it's none of these (the filters taken back, the browser's Back).
  const told = useRef<string[]>([]);
  useEffect(() => {
    const at = told.current.indexOf(props.value);
    told.current.splice(0, at < 0 ? told.current.length : at + 1);
    if (at < 0) setText(props.value);
  }, [props.value]);
  const latest = useRef(props.onChange);
  latest.current = props.onChange;
  useEffect(() => {
    const wanted = text.trim();
    if (wanted === props.value) return;
    const timer = setTimeout(() => {
      told.current.push(wanted);
      latest.current(wanted);
    }, SEARCH_DELAY);
    return () => clearTimeout(timer);
  }, [text, props.value]);
  return (
    <FieldShell name="q" label={t('app.equipment.find.name')} parts={parts}>
      <OutlinedInput
        id={parts.id}
        name="q"
        type="search"
        value={text}
        placeholder={t('app.equipment.find.namePlaceholder')}
        onChange={(event) => setText(event.target.value)}
        slotProps={{ input: { maxLength: MAX_NAME, enterKeyHint: 'search' } }}
        startAdornment={
          <InputAdornment position="start" sx={{ mr: 0 }}>
            <SearchRounded aria-hidden="true" fontSize="small" />
          </InputAdornment>
        }
      />
    </FieldShell>
  );
}

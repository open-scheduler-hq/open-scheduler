/**
 * Finding something by typing where the server searches (a person, a resource): a combobox that asks once typing stops,
 * so it works among any number of them. The arrows move through the answers, Enter picks one and never sends the form
 * it's in, Escape and the focus leaving close them; an answer that comes once the focus has left doesn't open them. It
 * holds no value: what is picked goes to the page, and the field is empty for the next one. A list the page holds
 * already is `ui/search-field.tsx`'s.
 */
import SearchOutlined from '@mui/icons-material/SearchOutlined';
import Autocomplete from '@mui/material/Autocomplete';
import FormHelperText from '@mui/material/FormHelperText';
import InputAdornment from '@mui/material/InputAdornment';
import InputLabel from '@mui/material/InputLabel';
import OutlinedInput from '@mui/material/OutlinedInput';
import type { Problem } from '@open-scheduler/core';
import { useEffect, useId, useRef, useState } from 'react';
import { problemOf } from '../api/problems';
import { useI18n } from '../i18n/provider';
import { FieldBox } from '../ui/field-shell';
import { FLOATING } from '../ui/floating';

/** How long typing must stop before a search, in milliseconds. */
export const SEARCH_DELAY = 300;
/** How many answers one search reads. */
export const FINDER_PAGE = 20;

/** What one search found: a page, and whether more match. */
export interface Answer<T> {
  items: readonly T[];
  more: boolean;
}

export function Finder<T extends { id: string }>(props: {
  label: string;
  hint?: string;
  disabled?: boolean;
  /** Another function asks at once. */
  find(query: string, signal: AbortSignal): Promise<Answer<T>>;
  nameOf(item: T): string;
  /** Left out of the answers. */
  exclude?: ReadonlySet<string>;
  /** Shown at the end of the answers, but not to be picked: why not. */
  off?(item: T): string | undefined;
  /** What the line under the field says of an answer; `offered`: what of it can be picked, `open`: whether it shows. */
  said(answer: Answer<T>, offered: readonly T[], open: boolean): string;
  onPick(item: T): void;
}) {
  const { t, translator } = useI18n();
  const { find } = props;
  const id = useId();
  const [text, setText] = useState('');
  const [answer, setAnswer] = useState<Answer<T> | null>(null);
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  /** The list opens under the whole field, so that the line under it can be read meanwhile. */
  const [field, setField] = useState<HTMLElement | null>(null);
  const away = useRef(false); // the focus was in the input and has left it

  useEffect(() => {
    const query = text.trim();
    setProblem(null);
    if (!query) {
      setAnswer(null);
      setOpen(false);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      find(query, controller.signal).then(
        (found) => {
          if (controller.signal.aborted) return;
          setAnswer(found);
          setOpen(!away.current);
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
  }, [find, text]);

  const listed = (answer?.items ?? []).filter((item) => !props.exclude?.has(item.id));
  const offered = listed.filter((item) => props.off?.(item) === undefined);
  const options = [...offered, ...listed.filter((item) => props.off?.(item) !== undefined)];
  const shown = open && options.length > 0;

  return (
    <FieldBox ref={setField} disabled={props.disabled ?? false}>
      <InputLabel id={`${id}-label`} htmlFor={id}>
        {props.label}
      </InputLabel>
      <Autocomplete
        id={id}
        options={options}
        // The server has searched: what it found by an email needn't hold the text in its name.
        filterOptions={(found) => found}
        value={null}
        inputValue={text}
        open={shown}
        disabled={props.disabled ?? false}
        disableListWrap
        handleHomeEndKeys={false}
        fullWidth
        getOptionLabel={props.nameOf}
        getOptionKey={(item) => item.id}
        getOptionDisabled={(item) => props.off?.(item) !== undefined}
        onInputChange={(_, next, reason) => {
          if (reason === 'input') setText(next);
        }}
        // While typing, the answers to the text before stay as they are until the new ones come.
        onOpen={(event) => {
          if (event.type !== 'change') setOpen(true);
        }}
        onClose={() => setOpen(false)}
        onChange={(_, item) => {
          if (!item) return;
          props.onPick(item);
          setText('');
          setAnswer(null);
          setOpen(false);
        }}
        onKeyDown={(event) => {
          // The search is no value of the form it's in.
          if (event.key === 'Enter') event.preventDefault();
        }}
        slotProps={{
          popper: { ...FLOATING, anchorEl: field },
          // What there is to say stands under the field, closed or open.
          status: { hidden: true },
        }}
        renderOption={({ key, ...entry }, item) => {
          const off = props.off?.(item);
          return (
            <li key={key} {...entry}>
              {props.nameOf(item)}
              {off !== undefined && ` (${off})`}
            </li>
          );
        }}
        renderInput={(params) => (
          <OutlinedInput
            id={params.id}
            type="search"
            // Nothing is listed before: an empty field says what it waits for.
            placeholder={t('app.admin.typeName')}
            fullWidth
            disabled={params.disabled}
            ref={params.slotProps.input.ref}
            className={params.slotProps.input.className}
            onMouseDown={params.slotProps.input.onMouseDown}
            // No arrow at its end, which MUI leaves room for: the browser's own cross stands there.
            sx={{ '&&&&': { pr: 1.25 } }}
            startAdornment={
              <InputAdornment position="start" sx={{ ml: 0.75, mr: 0 }}>
                <SearchOutlined sx={{ fontSize: 18 }} />
              </InputAdornment>
            }
            slotProps={{
              input: { ...params.slotProps.htmlInput, 'aria-describedby': props.hint ? `${id}-hint` : undefined },
            }}
            onFocus={() => {
              away.current = false;
            }}
            onBlur={() => {
              away.current = true;
            }}
          />
        )}
      />
      {props.hint && <FormHelperText id={`${id}-hint`}>{props.hint}</FormHelperText>}
      <FormHelperText role="status" component="p" sx={{ '&:empty': { m: 0 } }}>
        {problem ? translator.formatProblem(problem) : answer ? props.said(answer, offered, shown) : ''}
      </FormHelperText>
    </FieldBox>
  );
}

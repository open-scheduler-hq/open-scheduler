/** A list's search box: it searches 300 ms after typing stops, or at once on Enter. */
import SearchOutlined from '@mui/icons-material/SearchOutlined';
import InputAdornment from '@mui/material/InputAdornment';
import InputLabel from '@mui/material/InputLabel';
import OutlinedInput from '@mui/material/OutlinedInput';
import { useEffect, useId, useRef, useState } from 'react';
import { FieldBox } from '../ui/field-shell';
import { SEARCH_DELAY } from './finder';

export function SearchBox(props: {
  label: string;
  /** What it holds at first: what was searched for before (routing/kept-search.ts). */
  initial?: string;
  onSearch(query: string): void;
}) {
  const id = useId();
  const [text, setText] = useState(props.initial ?? '');
  const last = useRef(text);
  const search = useRef(props.onSearch);
  search.current = props.onSearch;

  const run = useRef((query: string) => {
    if (query === last.current) return;
    last.current = query;
    search.current(query);
  }).current;

  useEffect(() => {
    const timer = setTimeout(() => run(text.trim()), SEARCH_DELAY);
    return () => clearTimeout(timer);
  }, [run, text]);

  return (
    <FieldBox className="admin-search" sx={{ maxWidth: '28rem' }}>
      <InputLabel htmlFor={id}>{props.label}</InputLabel>
      <OutlinedInput
        id={id}
        type="search"
        value={text}
        startAdornment={
          <InputAdornment position="start" sx={{ mr: 0 }}>
            <SearchOutlined sx={{ fontSize: 18 }} />
          </InputAdornment>
        }
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return;
          event.preventDefault();
          run(text.trim());
        }}
      />
    </FieldBox>
  );
}

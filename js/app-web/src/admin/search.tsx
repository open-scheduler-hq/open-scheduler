/** A list's search box (part G plan, decision 3): it searches 300 ms after typing stops, or at once on Enter. */
import { useEffect, useId, useRef, useState } from 'react';
import { SEARCH_DELAY } from './person-picker';

export function SearchBox(props: { label: string; onSearch(query: string): void }) {
  const id = useId();
  const [text, setText] = useState('');
  const last = useRef('');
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
    <div className="field admin-search">
      <label htmlFor={id}>{props.label}</label>
      <input
        id={id}
        type="search"
        value={text}
        onChange={(event) => setText(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return;
          event.preventDefault();
          run(text.trim());
        }}
      />
    </div>
  );
}

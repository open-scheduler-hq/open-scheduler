/**
 * Finding a person by name: a combobox that searches the organization's active members
 * (`GET /organization/people?q=`, one page of 20) once typing stops, so it works in an organization of any size.
 * Arrows move through the answers, Enter picks one without sending the form it's in, Escape and the focus leaving
 * close them; an answer that comes once the focus has left doesn't open them. When more people match than the page
 * lists, it asks for more of the name: above the answers, or instead of "No one found." when everyone on the page is
 * left out (`exclude`). `search` replaces where it looks (the instance's users).
 */
import type { Problem } from '@open-scheduler/core';
import { type KeyboardEvent, useEffect, useId, useRef, useState } from 'react';
import { problemOf, unwrap } from '../api/problems';
import type { PersonOut } from '../api/types';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';

/** How long typing must stop before a search, in milliseconds. */
export const SEARCH_DELAY = 300;
/** How many people one search reads. */
export const PICKER_PAGE = 20;

/** What one search found: a page of people, and whether more match. */
export interface PeopleFound {
  people: PersonOut[];
  more: boolean;
}

export function PersonPicker(props: {
  label: string;
  hint?: string;
  /** People not to offer (already there). */
  exclude?: ReadonlySet<string>;
  /** Whether it's off (the person may only look). */
  disabled?: boolean;
  onPick(person: PersonOut): void;
  search?(query: string, signal: AbortSignal): Promise<PeopleFound>;
}) {
  const { t, translator } = useI18n();
  const { app } = useClients();
  const id = useId();
  const [text, setText] = useState('');
  const [found, setFound] = useState<PersonOut[] | null>(null);
  const [more, setMore] = useState(false); // the search found more than its page
  const [active, setActive] = useState(-1);
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const away = useRef(false); // the focus was in the input and has left it
  const search = useRef(props.search);
  search.current = props.search;

  useEffect(() => {
    const query = text.trim();
    setProblem(null);
    if (!query) {
      setFound(null);
      setOpen(false);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const read =
        search.current ??
        (async (q: string, signal: AbortSignal): Promise<PeopleFound> => {
          const page = await unwrap(
            app.GET('/v1/organization/people', { params: { query: { q, limit: PICKER_PAGE } }, signal }),
          );
          return { people: page.items, more: page.next_cursor !== null };
        });
      read(query, controller.signal).then(
        (answer) => {
          if (controller.signal.aborted) return;
          setFound(answer.people);
          setMore(answer.more);
          setActive(-1);
          setOpen(!away.current);
        },
        (error: unknown) => {
          if (controller.signal.aborted) return;
          const answer = problemOf(error);
          if (!answer.handled) setProblem(answer.problem);
        },
      );
    }, SEARCH_DELAY);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [app, text]);

  const options = (found ?? []).filter((person) => !props.exclude?.has(person.id));
  const optionId = (person: PersonOut) => `${id}-option-${person.id}`;
  const shown = open && options.length > 0;
  const current = shown && active >= 0 ? options[active] : undefined;

  const pick = (person: PersonOut) => {
    props.onPick(person);
    setText('');
    setFound(null);
    setOpen(false);
    setActive(-1);
  };

  const key = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (options.length === 0) return;
      event.preventDefault();
      setOpen(true);
      setActive((index) =>
        event.key === 'ArrowDown' ? Math.min(index + 1, options.length - 1) : Math.max(index - 1, 0),
      );
    } else if (event.key === 'Enter') {
      // The search box is no value of the form it's in: Enter picks, and never sends the form.
      event.preventDefault();
      if (current) pick(current);
    } else if (event.key === 'Escape' && open) {
      event.preventDefault();
      setOpen(false);
      setActive(-1);
    }
  };

  const hint = () => {
    if (found === null) return '';
    if (options.length > 0) return shown && more ? t('app.admin.moreMatch') : '';
    if (!more) return t('app.admin.nobodyFound');
    return t(found.length > 0 ? 'app.admin.refineSearch' : 'app.admin.moreMatch');
  };
  return (
    <div className="field person-picker">
      <label htmlFor={id}>{props.label}</label>
      {props.hint && (
        <p id={`${id}-hint`} className="field-hint">
          {props.hint}
        </p>
      )}
      <input
        id={id}
        type="search"
        role="combobox"
        autoComplete="off"
        aria-autocomplete="list"
        aria-expanded={shown}
        aria-controls={`${id}-list`}
        aria-activedescendant={current ? optionId(current) : undefined}
        aria-describedby={props.hint ? `${id}-hint` : undefined}
        value={text}
        disabled={props.disabled}
        onChange={(event) => setText(event.currentTarget.value)}
        onKeyDown={key}
        onFocus={() => {
          away.current = false;
        }}
        onBlur={() => {
          away.current = true;
          setOpen(false);
          setActive(-1);
        }}
      />
      {shown && (
        // The ARIA combobox pattern: the focus stays in the input, which moves through the options by
        // aria-activedescendant, so the options take no focus and no keys of their own, and a press anywhere on the list
        // (its scrollbar and its edge too) leaves the focus where it is.
        <div
          id={`${id}-list`}
          role="listbox"
          aria-label={props.label}
          className="person-picker-list"
          onMouseDown={(event) => event.preventDefault()}
        >
          {options.map((person, index) => (
            // biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useKeyWithClickEvents: the input has the focus and the keys (above).
            <div
              key={person.id}
              id={optionId(person)}
              role="option"
              aria-selected={index === active}
              onClick={() => pick(person)}
            >
              {person.display_name}
            </div>
          ))}
        </div>
      )}
      <p role="status" className="field-hint">
        {problem ? translator.formatProblem(problem) : hint()}
      </p>
    </div>
  );
}

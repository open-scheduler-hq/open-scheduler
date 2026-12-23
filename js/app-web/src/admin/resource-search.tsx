/**
 * Finding one of the organization's resources by name: a combobox like the person picker
 * (`GET /v1/resources?q=`, one page of 20, once typing stops). Those in `exclude` are shown as "In the tree" and can't
 * be picked; Enter picks the one the arrows chose and never sends a form it's in.
 */
import type { Problem } from '@open-scheduler/core';
import { type KeyboardEvent, useEffect, useId, useState } from 'react';
import { problemOf, unwrap } from '../api/problems';
import type { ResourceOut } from '../api/types';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { SEARCH_DELAY } from './person-picker';

export function ResourceSearch(props: {
  label: string;
  /** Resources not to offer: shown with `excludedNote`. */
  exclude: ReadonlySet<string>;
  excludedNote: string;
  disabled?: boolean;
  onPick(resource: ResourceOut): void;
}) {
  const { t, translator } = useI18n();
  const { library } = useClients();
  const id = useId();
  const [text, setText] = useState('');
  const [found, setFound] = useState<ResourceOut[] | null>(null);
  const [active, setActive] = useState(-1);
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);

  useEffect(() => {
    const q = text.trim();
    setProblem(null);
    if (!q) {
      setFound(null);
      setOpen(false);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      unwrap(library.GET('/v1/resources', { params: { query: { q, limit: 20 } }, signal: controller.signal })).then(
        (answer) => {
          if (controller.signal.aborted) return;
          setFound(answer.items);
          setActive(-1);
          setOpen(true);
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
  }, [library, text]);

  const offered = (found ?? []).filter((resource) => !props.exclude.has(resource.id));
  const there = (found ?? []).filter((resource) => props.exclude.has(resource.id));
  const optionId = (resource: ResourceOut) => `${id}-option-${resource.id}`;
  const shown = open && (found ?? []).length > 0;
  const current = shown && active >= 0 ? offered[active] : undefined;

  const pick = (resource: ResourceOut) => {
    props.onPick(resource);
    setText('');
    setFound(null);
    setOpen(false);
    setActive(-1);
  };

  const key = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (offered.length === 0) return;
      event.preventDefault();
      setOpen(true);
      setActive((index) =>
        event.key === 'ArrowDown' ? Math.min(index + 1, offered.length - 1) : Math.max(index - 1, 0),
      );
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (current) pick(current);
    } else if (event.key === 'Escape' && open) {
      event.preventDefault();
      setOpen(false);
      setActive(-1);
    }
  };

  const status = problem
    ? translator.formatProblem(problem)
    : found !== null && found.length === 0
      ? t('app.tree.nothingFound')
      : '';
  return (
    <div className="field person-picker">
      <label htmlFor={id}>{props.label}</label>
      <input
        id={id}
        type="search"
        role="combobox"
        autoComplete="off"
        aria-autocomplete="list"
        aria-expanded={shown}
        aria-controls={`${id}-list`}
        aria-activedescendant={current ? optionId(current) : undefined}
        value={text}
        disabled={props.disabled}
        onChange={(event) => setText(event.currentTarget.value)}
        onKeyDown={key}
      />
      {shown && (
        <div id={`${id}-list`} role="listbox" aria-label={props.label} className="person-picker-list">
          {offered.map((resource, index) => (
            // biome-ignore lint/a11y/useFocusableInteractive lint/a11y/useKeyWithClickEvents: the input has the focus and the keys (above).
            <div
              key={resource.id}
              id={optionId(resource)}
              role="option"
              aria-selected={index === active}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => pick(resource)}
            >
              {resource.name}
            </div>
          ))}
          {there.map((resource) => (
            // biome-ignore lint/a11y/useFocusableInteractive: the input has the focus (above); these can't be picked.
            <div key={resource.id} id={optionId(resource)} role="option" aria-selected={false} aria-disabled="true">
              {resource.name} <span className="field-hint">({props.excludedNote})</span>
            </div>
          ))}
        </div>
      )}
      <p role="status" className="field-hint">
        {status}
      </p>
    </div>
  );
}

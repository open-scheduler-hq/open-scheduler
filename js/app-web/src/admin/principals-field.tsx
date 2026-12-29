/**
 * People and groups, or only groups, each a chip: typing finds more, named through the library; one it doesn't know
 * shows as its id. Where the host can't look them up the list stays as it is, and the field says so.
 */
import { isProblem, type NamedPrincipal, type PrincipalKind, type PrincipalSource } from '@open-scheduler/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n/provider';
import { ChipsField } from './chips-field';
import { SEARCH_DELAY } from './finder';

/** The fewest characters a search for people takes (the server's). */
const SEARCH_FROM = 2;

export type Principal = { kind: PrincipalKind; id: string };

const keyOf = ({ kind, id }: Principal) => `${kind}:${id}`;

/** Whether the host's hooks can't find people at all. */
function unsupported(error: unknown): boolean {
  const problem = error instanceof Error && 'problem' in error ? error.problem : error;
  return isProblem(problem) && problem.code === 'principals.unsupported';
}

export function PrincipalsField(props: {
  name: string;
  label: string;
  hint?: string | undefined;
  required?: boolean;
  disabled?: boolean;
  /** What can be found; another list asks again. */
  kinds: readonly PrincipalKind[];
  principals: PrincipalSource;
  chosen: readonly Principal[];
  placeholder: string;
  /** What it says when a search finds nothing. */
  nothing: string;
  onChange(chosen: Principal[]): void;
}) {
  const { t } = useI18n();
  const { hint, disabled = false, kinds, principals, chosen } = props;
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  const [available, setAvailable] = useState(true);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<readonly NamedPrincipal[] | null>(null);
  const [failed, setFailed] = useState(false);
  const named = useCallback(
    (list: readonly NamedPrincipal[]) =>
      setNames((before) => new Map([...before, ...list.map((item) => [keyOf(item), item.name] as const)])),
    [],
  );

  // Whoever is there from the start; who is picked later comes with a name.
  const first = useRef(chosen.map(keyOf));
  useEffect(() => {
    if (first.current.length === 0) return;
    let current = true;
    principals.name(first.current).then(
      (list) => {
        if (current) named(list);
      },
      (error: unknown) => {
        // Else the ids show: no search has failed.
        if (current && unsupported(error)) setAvailable(false);
      },
    );
    return () => {
      current = false;
    };
  }, [principals, named]);

  useEffect(() => {
    setFailed(false);
    if (query.length < SEARCH_FROM) {
      setFound(null);
      return;
    }
    let current = true;
    const timer = setTimeout(() => {
      principals.search(query, kinds).then(
        (list) => {
          if (!current) return;
          named(list);
          setFound(list);
        },
        (error: unknown) => {
          if (!current) return;
          setFound(null);
          if (unsupported(error)) setAvailable(false);
          else setFailed(true); // a refusal or no network: say so, not "no one found"
        },
      );
    }, SEARCH_DELAY);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [principals, query, kinds, named]);

  return (
    <ChipsField
      name={props.name}
      label={props.label}
      hint={[hint, available ? null : t('ui.form.principals_unavailable')].filter(Boolean).join(' ') || undefined}
      required={props.required ?? false}
      disabled={disabled || !available}
      options={(found ?? []).map((item) => ({ value: keyOf(item), label: item.name }))}
      chosen={chosen.map((item) => ({ value: keyOf(item), label: names.get(keyOf(item)) ?? item.id }))}
      search={{
        placeholder: props.placeholder,
        said: failed ? t('ui.form.principals_failed') : found?.length === 0 ? props.nothing : '',
        onText: (text) => setQuery(text.trim()),
      }}
      onChange={(keys) =>
        props.onChange(
          keys.map((key) => {
            const at = key.indexOf(':');
            return { kind: key.slice(0, at) as PrincipalKind, id: key.slice(at + 1) };
          }),
        )
      }
    />
  );
}

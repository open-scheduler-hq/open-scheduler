/**
 * Finding a person: a `Finder` over the organization's active members (`GET /organization/people?q=`, one page of 20),
 * by name; `search` replaces where it looks (the instance's users, by name and email). When more people match than the
 * page lists, it asks for more of the name, also instead of "No one found." when everyone on the page is left out
 * (`exclude`).
 */
import { useCallback, useRef } from 'react';
import { unwrap } from '../api/problems';
import type { PersonOut } from '../api/types';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { type Answer, FINDER_PAGE, Finder } from './finder';

/** How many people one search reads. */
export const PICKER_PAGE = FINDER_PAGE;

/** What one search found: a page of people, and whether more match. */
export interface PeopleFound {
  people: PersonOut[];
  more: boolean;
}

/** What the line under a search for people says of its answer (`Finder`'s `said`). */
export function peopleSaid(
  t: (key: string) => string,
  { items, more }: Answer<PersonOut>,
  offered: readonly PersonOut[],
  open: boolean,
): string {
  if (offered.length > 0) return open && more ? t('app.admin.moreMatch') : '';
  if (!more) return t('app.admin.nobodyFound');
  return t(items.length > 0 ? 'app.admin.refineSearch' : 'app.admin.moreMatch');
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
  const { t } = useI18n();
  const { app } = useClients();
  const search = useRef(props.search);
  search.current = props.search;
  const find = useCallback(
    async (q: string, signal: AbortSignal): Promise<Answer<PersonOut>> => {
      if (search.current) {
        const { people, more } = await search.current(q, signal);
        return { items: people, more };
      }
      const page = await unwrap(
        app.GET('/v1/organization/people', { params: { query: { q, limit: PICKER_PAGE } }, signal }),
      );
      return { items: page.items, more: page.next_cursor !== null };
    },
    [app],
  );
  return (
    <Finder
      label={props.label}
      hint={props.hint}
      disabled={props.disabled}
      exclude={props.exclude}
      find={find}
      nameOf={(person) => person.display_name}
      said={(answer, offered, open) => peopleSaid(t, answer, offered, open)}
      onPick={props.onPick}
    />
  );
}

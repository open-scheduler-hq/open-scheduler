/**
 * The way back to People from a page it leads to (a person's, the lists' choices, the import): to the list as it was
 * narrowed there, which its links hand on (`FromList`).
 */
import { useLocation, useParams } from 'react-router';
import { useI18n } from '../i18n/provider';
import type { KeptSearch } from '../routing/kept-search';
import { BackLink } from '../ui/back-link';

/** How People was narrowed when somebody left it for the page: the location's state of People's links. */
export interface FromList extends KeptSearch {
  /** The list's query (routing/dialog-address.ts). */
  list?: string;
}

/** Where the list is, with its filters, and the state that brings its search back. */
export function usePeopleList(): { to: string; state: KeptSearch } {
  const { org = '' } = useParams();
  const from = useLocation().state as FromList | null;
  const people = `/o/${encodeURIComponent(org)}/people`;
  return { to: from?.list ? `${people}?${from.list}` : people, state: from?.search ? { search: from.search } : {} };
}

export function BackToPeople() {
  const { t } = useI18n();
  return <BackLink {...usePeopleList()}>{t('app.people.backToList')}</BackLink>;
}

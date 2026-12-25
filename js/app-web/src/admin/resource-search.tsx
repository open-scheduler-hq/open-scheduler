/**
 * Finding one of the organization's resources by name: a `Finder` over `GET /v1/resources?q=`. Those in `exclude` are
 * shown as "In the tree" and can't be picked.
 */
import { useCallback } from 'react';
import { unwrap } from '../api/problems';
import type { ResourceOut } from '../api/types';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { type Answer, FINDER_PAGE, Finder } from './finder';

export function ResourceSearch(props: {
  label: string;
  /** Resources not to offer: shown with `excludedNote`. */
  exclude: ReadonlySet<string>;
  excludedNote: string;
  disabled?: boolean;
  onPick(resource: ResourceOut): void;
}) {
  const { t } = useI18n();
  const { library } = useClients();
  const find = useCallback(
    async (q: string, signal: AbortSignal): Promise<Answer<ResourceOut>> => {
      const page = await unwrap(library.GET('/v1/resources', { params: { query: { q, limit: FINDER_PAGE } }, signal }));
      return { items: page.items, more: page.next_cursor !== null };
    },
    [library],
  );
  return (
    <Finder
      label={props.label}
      disabled={props.disabled}
      find={find}
      nameOf={(resource) => resource.name}
      off={(resource) => (props.exclude.has(resource.id) ? props.excludedNote : undefined)}
      said={({ items }) => (items.length === 0 ? t('app.tree.nothingFound') : '')}
      onPick={props.onPick}
    />
  );
}

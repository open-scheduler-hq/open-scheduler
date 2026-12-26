/**
 * Finding one of the organization's resources by name: a `Finder` over `GET /v1/resources?q=`. Those that `off` gives
 * a reason for ("In the tree") are shown with it and can't be picked.
 */
import { useCallback } from 'react';
import { unwrap } from '../api/problems';
import type { ResourceOut } from '../api/types';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { type Answer, FINDER_PAGE, Finder } from './finder';

export function ResourceSearch(props: {
  label: string;
  /** Why a resource can't be picked. */
  off(resource: ResourceOut): string | undefined;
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
      find={find}
      nameOf={(resource) => resource.name}
      off={props.off}
      said={({ items }) => (items.length === 0 ? t('app.tree.nothingFound') : '')}
      onPick={props.onPick}
    />
  );
}

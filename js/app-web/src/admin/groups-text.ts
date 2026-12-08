/** A group's source in words (part G plan, decision 8): "Set here", or the provider that sets it. */
import type { GroupOut, StatusOut } from '../api/types';

export const MANUAL = 'manual';
const OIDC = 'oidc:';

/** The provider's name for `oidc:<slug>` (from the status's enabled providers), else the slug; null for a manual one. */
export function groupProvider(group: Pick<GroupOut, 'source'>, status: Pick<StatusOut, 'providers'>): string | null {
  if (!group.source.startsWith(OIDC)) return group.source === MANUAL ? null : group.source;
  const slug = group.source.slice(OIDC.length);
  return status.providers.find((provider) => provider.slug === slug)?.name ?? slug;
}

/** "Set here" or "From <provider>". */
export function groupSourceText(
  t: (key: string, values?: Record<string, unknown>) => string,
  group: Pick<GroupOut, 'source'>,
  status: Pick<StatusOut, 'providers'>,
): string {
  const provider = groupProvider(group, status);
  return provider === null ? t('app.groups.setHere') : t('app.groups.from', { provider });
}

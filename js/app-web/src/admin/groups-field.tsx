/**
 * The groups a quota covers, each a chip, found by name: in a form, whose body they join as one hidden field each. The
 * group ids are the ones the server's `group_ids` takes. Where the organization has no group yet, it says so and where
 * to make one, to those who may.
 */
import { principalSource } from '@open-scheduler/core';
import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router';
import { unwrap } from '../api/problems';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { useFormState } from '../ui/form';
import { Notice } from '../ui/notice';
import { useUnsaved } from '../ui/unsaved';
import { type Principal, PrincipalsField } from './principals-field';

const GROUPS = ['group'] as const;

/**
 * What is said where a search finds no group: that there is none at all, or, to one who can't make one, who does. Only
 * the organization's administrators may list its groups and make new ones; until it's known, only what the search
 * found. `asks`: not where there is one already.
 */
function useNothing(asks: boolean): 'noGroupYet' | 'noGroupForYou' | 'noGroupFound' {
  const { app, library } = useClients();
  const { data } = useApi(
    async (signal) => {
      if (!asks) return null;
      if (!(await unwrap(library.GET('/v1/me', { signal }))).tenant_admin) return 'noGroupForYou';
      const { items } = await unwrap(app.GET('/v1/organization/groups', { signal }));
      return items.length === 0 ? 'noGroupYet' : null;
    },
    [app, library, asks],
  );
  return data ?? 'noGroupFound';
}

export function GroupsField(props: {
  name: string;
  hint?: string;
  /** Those it starts with. */
  groups: readonly string[];
  disabled?: boolean;
  /** Whether the form shows it now, if it doesn't always. */
  shown?: boolean;
}) {
  const { t } = useI18n();
  const { library } = useClients();
  const { edited } = useFormState();
  const unsaved = useUnsaved();
  const { org = '' } = useParams();
  const { name, disabled = false, shown = true } = props;
  const nothing = useNothing(shown && props.groups.length === 0);
  const principals = useMemo(() => principalSource(library), [library]);
  const [chosen, setChosen] = useState<readonly Principal[]>(() => props.groups.map((id) => ({ kind: 'group', id })));
  return (
    <>
      <PrincipalsField
        name={name}
        label={t('app.quotas.groups')}
        hint={props.hint}
        disabled={disabled}
        kinds={GROUPS}
        principals={principals}
        chosen={chosen}
        placeholder={t('app.quotas.findGroup')}
        nothing={t(`app.quotas.${nothing}`)}
        onChange={(next) => {
          edited();
          setChosen(next);
        }}
      />
      {nothing === 'noGroupYet' && (
        <Notice kind="info">
          {t('app.quotas.noGroupYet')}{' '}
          <Link to={`/o/${org}/admin/groups`} onClick={unsaved?.followed}>
            {t('app.quotas.makeGroup')}
          </Link>
        </Notice>
      )}
      {chosen.map(({ id }) => (
        <input key={id} type="hidden" name={name} value={id} disabled={disabled} />
      ))}
    </>
  );
}

/** The groups a form's `GroupsField` of this name holds. */
export function groupsOf(data: FormData, name: string): string[] {
  return data.getAll(name).map(String);
}

/** Whether two lists of groups are the same, in whichever order. */
export function sameGroups(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id) => b.includes(id));
}

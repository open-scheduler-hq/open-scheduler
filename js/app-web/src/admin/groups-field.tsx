/**
 * The groups a quota covers, each a chip, found by name: in a form, whose body they join as one hidden field each. The
 * group ids are the ones the server's `group_ids` takes.
 */
import { principalSource } from '@open-scheduler/core';
import { useMemo, useState } from 'react';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { useFormState } from '../ui/form';
import { type Principal, PrincipalsField } from './principals-field';

const GROUPS = ['group'] as const;

export function GroupsField(props: {
  name: string;
  hint?: string;
  /** Those it starts with. */
  groups: readonly string[];
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const { library } = useClients();
  const { edited } = useFormState();
  const { name, disabled = false } = props;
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
        nothing={t('app.quotas.noGroupFound')}
        onChange={(next) => {
          edited();
          setChosen(next);
        }}
      />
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

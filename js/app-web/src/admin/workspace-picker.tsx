/**
 * The workspaces a webhook reaches (part H1 plan, Task 9, decision 10): "Every workspace" (`[]`) or "Chosen
 * workspaces", checkboxes of those the admin sees plus each saved id they don't ("A workspace you can't see or that's
 * gone"), checked and kept unless unchecked: what the form doesn't show survives a save. "Chosen" with none checked is
 * refused in the form, never sent as every workspace.
 */
import { useState } from 'react';
import { useI18n } from '../i18n/provider';
import { FieldGroup } from '../ui/field';
import { formProblem } from './refusal';

/** The ids a `WorkspacePicker` named `name` holds: `[]` for every workspace. */
export function workspaceIdsOf(data: FormData, name: string): string[] {
  if (data.get(`${name}_mode`) !== 'chosen') return [];
  const ids = data.getAll(name).map(String);
  if (ids.length === 0) throw formProblem([{ path: [name], code: 'app.webhooks.chooseWorkspace' }]);
  return ids;
}

export function WorkspacePicker(props: {
  name: string;
  workspaces: readonly { id: string; name: string }[];
  defaultValue: readonly string[];
}) {
  const { t } = useI18n();
  const [chosen, setChosen] = useState(props.defaultValue.length > 0);
  const [unseen] = useState(() => props.defaultValue.filter((id) => !props.workspaces.some((item) => item.id === id)));
  const rows = [
    ...props.workspaces.map((item) => ({ id: item.id, label: item.name })),
    ...unseen.map((id) => ({ id, label: t('app.webhooks.unseenWorkspace') })),
  ];

  return (
    <FieldGroup name={props.name} legend={t('app.webhooks.workspaces')} hint={t('app.webhooks.workspacesHint')}>
      {(['all', 'chosen'] as const).map((mode) => (
        <label key={mode} className="choice">
          <input
            type="radio"
            name={`${props.name}_mode`}
            value={mode}
            checked={chosen === (mode === 'chosen')}
            onChange={() => setChosen(mode === 'chosen')}
          />{' '}
          {t(`app.webhooks.workspaceMode.${mode}`)}
        </label>
      ))}
      <div className="workspace-choices" hidden={!chosen}>
        {rows.map((row) => (
          <label key={row.id} className="choice">
            <input
              type="checkbox"
              name={props.name}
              value={row.id}
              defaultChecked={props.defaultValue.includes(row.id)}
              disabled={!chosen}
            />{' '}
            {row.label}
          </label>
        ))}
      </div>
    </FieldGroup>
  );
}

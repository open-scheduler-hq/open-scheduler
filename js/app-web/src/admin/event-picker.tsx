/**
 * The events a webhook sends (part H1 plan, Task 9, decision 10): "Every event" (`*`), or per kind (folded in a
 * `<details>`) "All events" (`<kind>.*`) or some of its actions (`<kind>.<action>`, off while "All events" is checked),
 * from `GET /v1/event-types`. Saved patterns read back to the same checkboxes, a kind or action the app has no name for
 * as it is; checkboxes named `events`. Nothing chosen is refused at the picker before anything is sent.
 */
import { useState } from 'react';
import type { EventTypeOut } from '../api/types';
import { appMessages } from '../i18n';
import { useI18n } from '../i18n/provider';
import { FieldGroup } from '../ui/field';
import { formProblem } from './refusal';

/** A kind's name in the UI's language, or the kind as it is. */
export function useEventNames(): { kind(kind: string): string; action(action: string): string } {
  const { t } = useI18n();
  const known = (code: string) => code in appMessages.en;
  return {
    kind: (kind) => (known(`app.events.kind.${kind}`) ? t(`app.events.kind.${kind}`) : kind),
    action: (action) => (known(`app.events.action.${action}`) ? t(`app.events.action.${action}`) : action),
  };
}

/** The patterns an `EventPicker` holds: `*` alone when checked; a kind's `.*` stands for its actions. */
export function patternsOf(data: FormData): string[] {
  const picked = data.getAll('events').map(String);
  if (picked.includes('*')) return ['*'];
  const all = new Set(picked.filter((pattern) => pattern.endsWith('.*')).map((pattern) => pattern.slice(0, -2)));
  const patterns = [
    ...new Set(picked.filter((pattern) => pattern.endsWith('.*') || !all.has(pattern.split('.')[0] ?? ''))),
  ].sort();
  if (patterns.length === 0) throw formProblem([{ path: ['events'], code: 'app.webhooks.chooseEvents' }]);
  return patterns;
}

/** A pattern's kind and action (`*` for all of the kind), split at the first dot as the library does. */
function split(pattern: string): { kind: string; action: string } {
  const dot = pattern.indexOf('.');
  return dot < 0 ? { kind: pattern, action: '' } : { kind: pattern.slice(0, dot), action: pattern.slice(dot + 1) };
}

interface Kind {
  kind: string;
  actions: string[];
}

/** The kinds the library lists, then those only saved patterns name; each with its actions, saved ones added. */
function kindsOf(types: readonly EventTypeOut[], stored: readonly string[]): Kind[] {
  const kinds: Kind[] = types.map((type) => ({ kind: type.kind, actions: [...type.actions] }));
  for (const pattern of stored) {
    if (pattern === '*') continue;
    const { kind, action } = split(pattern);
    let found = kinds.find((item) => item.kind === kind);
    if (!found) {
      found = { kind, actions: [] };
      kinds.push(found);
    }
    if (action !== '*' && action !== '' && !found.actions.includes(action)) found.actions.push(action);
  }
  return kinds;
}

export function EventPicker(props: { types: readonly EventTypeOut[]; defaultValue: readonly string[] }) {
  const { t } = useI18n();
  const names = useEventNames();
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set(props.defaultValue));
  const [opened] = useState(
    () => new Set(props.defaultValue.filter((pattern) => pattern !== '*').map((pattern) => split(pattern).kind)),
  );
  const every = picked.has('*');
  const toggle = (pattern: string, on: boolean) =>
    setPicked((before) => {
      const next = new Set(before);
      if (on) next.add(pattern);
      else next.delete(pattern);
      return next;
    });

  return (
    <FieldGroup name="events" legend={t('app.webhooks.events')} className="event-picker">
      <label className="choice">
        <input
          type="checkbox"
          name="events"
          value="*"
          checked={every}
          onChange={(event) => toggle('*', event.currentTarget.checked)}
        />{' '}
        {t('app.webhooks.everyEvent')}
      </label>
      {kindsOf(props.types, props.defaultValue).map(({ kind, actions }) => {
        const all = picked.has(`${kind}.*`);
        return (
          <details key={kind} open={opened.has(kind) || undefined}>
            <summary>{names.kind(kind)}</summary>
            <fieldset className="field-group">
              <legend>{names.kind(kind)}</legend>
              <label className="choice">
                <input
                  type="checkbox"
                  name="events"
                  value={`${kind}.*`}
                  checked={all}
                  disabled={every}
                  onChange={(event) => toggle(`${kind}.*`, event.currentTarget.checked)}
                />{' '}
                {t('app.webhooks.allEvents')}
              </label>
              {actions.map((action) => (
                <label key={action} className="choice">
                  <input
                    type="checkbox"
                    name="events"
                    value={`${kind}.${action}`}
                    checked={picked.has(`${kind}.${action}`)}
                    disabled={every || all}
                    onChange={(event) => toggle(`${kind}.${action}`, event.currentTarget.checked)}
                  />{' '}
                  {names.action(action)}
                </label>
              ))}
            </fieldset>
          </details>
        );
      })}
    </FieldGroup>
  );
}

/**
 * The events a webhook sends: "Every event" (`*`), or per kind, each folded, "All events" (`<kind>.*`) or some of its
 * actions (`<kind>.<action>`, off while "All events" is checked), from `GET /v1/event-types`. Saved patterns read back
 * to the same checkboxes, a kind or action the app has no name for as it is; checkboxes named `events`. Nothing chosen
 * is refused at the picker before anything is sent.
 */
import { useState } from 'react';
import type { EventTypeOut } from '../api/types';
import { useI18n } from '../i18n/provider';
import { FieldGroup } from '../ui/field';
import { Folded } from '../ui/folded';
import { ChoiceLine, ChoiceList } from './choices';
import { formProblem } from './refusal';

/** A kind's name in the UI's language, or the kind as it is. */
export function useEventNames(): { kind(kind: string): string; action(action: string): string } {
  const { t, known } = useI18n();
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

/** What most webhooks are for, first; the library lists its kinds by name. */
const FIRST = ['booking', 'series'];
const placeOf = (type: EventTypeOut) => (FIRST.includes(type.kind) ? FIRST.indexOf(type.kind) : FIRST.length);

/** The kinds the library lists, then those only saved patterns name; each with its actions, saved ones added. */
function kindsOf(types: readonly EventTypeOut[], stored: readonly string[]): Kind[] {
  const kinds: Kind[] = [...types]
    .sort((a, b) => placeOf(a) - placeOf(b))
    .map((type) => ({ kind: type.kind, actions: [...type.actions] }));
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
    <FieldGroup name="events" legend={t('app.webhooks.events')}>
      <ChoiceList>
        <ChoiceLine
          kind="checkbox"
          name="events"
          value="*"
          label={t('app.webhooks.everyEvent')}
          checked={every}
          onChange={(on) => toggle('*', on)}
        />
      </ChoiceList>
      {kindsOf(props.types, props.defaultValue).map(({ kind, actions }) => {
        const all = picked.has(`${kind}.*`);
        return (
          <Folded key={kind} summary={names.kind(kind)} open={opened.has(kind)}>
            <ChoiceList nested>
              <ChoiceLine
                kind="checkbox"
                name="events"
                value={`${kind}.*`}
                label={t('app.webhooks.allEvents')}
                checked={all}
                disabled={every}
                onChange={(on) => toggle(`${kind}.*`, on)}
              />
              {actions.map((action) => (
                <ChoiceLine
                  key={action}
                  kind="checkbox"
                  name="events"
                  value={`${kind}.${action}`}
                  label={names.action(action)}
                  checked={picked.has(`${kind}.${action}`)}
                  disabled={every || all}
                  onChange={(on) => toggle(`${kind}.${action}`, on)}
                />
              ))}
            </ChoiceList>
          </Folded>
        );
      })}
    </FieldGroup>
  );
}

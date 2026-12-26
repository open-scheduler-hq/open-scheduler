/**
 * A webhook's fields in a dialog: a new one over the list, and one that is there over its page, of which only what
 * changed is sent, never a secret. Both pickers' refusals show at once.
 */
import { ApiProblem, unwrap } from '../api/problems';
import type { WebhookOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { CheckboxField, Field, TextAreaField } from '../ui/field';
import { FormColumns, FormPart } from '../ui/form-columns';
import { FormDialog } from '../ui/form-dialog';
import { readCatalog } from './catalog';
import { EventPicker, patternsOf } from './event-picker';
import { formProblem, useRereadOnForbidden } from './refusal';
import { WorkspacePicker, workspaceIdsOf } from './workspace-picker';

export interface WebhookValues {
  url: string;
  events: string[];
  workspace_ids: string[];
  include_private: boolean;
  active: boolean;
  description: string | null;
}

/** The form's webhook; both pickers' refusals at once. */
function valuesOf(data: FormData): WebhookValues {
  const refused: { path: string[]; code: string }[] = [];
  const read = <T,>(get: () => T, fallback: T): T => {
    try {
      return get();
    } catch (error) {
      if (!(error instanceof ApiProblem)) throw error;
      for (const item of error.problem.errors ?? []) refused.push({ path: item.path.map(String), code: item.code });
      return fallback;
    }
  };
  const events = read(() => patternsOf(data), []);
  const workspaceIds = read(() => workspaceIdsOf(data, 'workspace_ids'), []);
  if (refused.length > 0) throw formProblem(refused);
  const text = (name: string) => String(data.get(name) ?? '').trim();
  return {
    url: text('url'),
    events,
    workspace_ids: workspaceIds,
    include_private: data.get('include_private') === 'on',
    active: data.get('active') === 'on',
    description: text('description') || null,
  };
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
}

/** What `values` changes in `stored`. */
export function webhookChanges(stored: WebhookOut, values: WebhookValues): Partial<WebhookValues> {
  const changes: Partial<WebhookValues> = {};
  if (values.url !== stored.url) changes.url = values.url;
  if (!sameSet(values.events, stored.events)) changes.events = values.events;
  if (!sameSet(values.workspace_ids, stored.workspace_ids)) changes.workspace_ids = values.workspace_ids;
  if (values.include_private !== stored.include_private) changes.include_private = values.include_private;
  if (values.active !== stored.active) changes.active = values.active;
  if (values.description !== stored.description) changes.description = values.description;
  return changes;
}

/** What the fields offer: the event types and the admin's workspaces. */
export function useWebhookChoices() {
  const { library } = useClients();
  const types = useApi((signal) => unwrap(library.GET('/v1/event-types', { signal })), [library]);
  const catalog = useApi((signal) => readCatalog(library, signal, { workspaces: true }), [library]);
  useRereadOnForbidden(catalog.problem);
  return {
    types: types.data,
    workspaces: catalog.data?.workspaces,
    loading: (types.loading && !types.data) || (catalog.loading && !catalog.data),
    problem: types.problem ?? catalog.problem,
    reload() {
      types.reload();
      catalog.reload();
    },
  };
}

/** `webhook`: the one that is edited; a new one without. */
export function WebhookDialog(props: {
  webhook?: WebhookOut;
  choices: ReturnType<typeof useWebhookChoices>;
  onClose(): void;
  onSend(values: WebhookValues): Promise<void>;
}) {
  const { t } = useI18n();
  const { webhook, choices } = props;
  return (
    <FormDialog
      title={webhook ? t('app.editNamed', { name: webhook.url }) : t('app.webhooks.new')}
      submit={t(webhook ? 'app.save' : 'app.webhooks.create')}
      maxWidth="md"
      reading={choices}
      notes={{ forbidden: t('app.webhooks.privateForbidden') }}
      onClose={props.onClose}
      onSubmit={(data) => props.onSend(valuesOf(data))}
    >
      <FormColumns>
        <FormPart>
          <Field
            name="url"
            label={t('app.webhooks.url')}
            type="url"
            required
            autoComplete="off"
            spellCheck={false}
            defaultValue={webhook?.url ?? ''}
          />
          <EventPicker types={choices.types ?? []} defaultValue={webhook?.events ?? []} />
        </FormPart>
        <FormPart>
          <WorkspacePicker
            name="workspace_ids"
            workspaces={choices.workspaces ?? []}
            defaultValue={webhook?.workspace_ids ?? []}
          />
          <CheckboxField
            name="include_private"
            label={t('app.webhooks.includePrivate')}
            hint={t('app.webhooks.includePrivateHint')}
            defaultChecked={webhook?.include_private ?? false}
          />
          <CheckboxField name="active" label={t('app.webhooks.active')} defaultChecked={webhook?.active ?? true} />
          <TextAreaField
            name="description"
            label={t('app.webhooks.description')}
            rows={2}
            defaultValue={webhook?.description ?? ''}
          />
        </FormPart>
      </FormColumns>
    </FormDialog>
  );
}

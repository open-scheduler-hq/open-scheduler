/**
 * A new workspace (`/o/<id>/admin/workspaces/new`; part H1 plan, Tasks 7 and 8, decision 9): it starts empty (name,
 * time zone, description), from an installed template, or from a template file; it then opens on its page.
 */
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { unwrap } from '../api/problems';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { Field, TextAreaField } from '../ui/field';
import { Form } from '../ui/form';
import { Page } from '../ui/page';
import { TimeZoneField } from './time-zone';

export type StartFrom = 'empty' | 'installed' | 'file';

function EmptyWorkspace() {
  const { t } = useI18n();
  const { library } = useClients();
  const { org = '' } = useParams();
  const navigate = useNavigate();

  const create = async (data: FormData) => {
    const text = (name: string) => String(data.get(name) ?? '').trim();
    const workspace = await unwrap(
      library.POST('/v1/workspaces', {
        body: { name: text('name'), time_zone: text('time_zone'), description: text('description') || null },
      }),
    );
    navigate(`/o/${org}/admin/workspaces/${workspace.id}`);
  };

  return (
    <Form onSubmit={create} submit={t('app.adminWorkspaces.create')}>
      <Field name="name" label={t('app.adminWorkspaces.name')} required autoComplete="off" />
      <TimeZoneField name="time_zone" label={t('app.adminWorkspaces.timeZone')} />
      <TextAreaField name="description" label={t('app.adminWorkspaces.description')} rows={2} />
    </Form>
  );
}

export function NewWorkspacePage() {
  const { t } = useI18n();
  const { org = '' } = useParams();
  const [from, setFrom] = useState<StartFrom>('empty');
  const choices: StartFrom[] = ['empty'];

  return (
    <Page title={t('app.adminWorkspaces.new')}>
      <p>
        <Link to={`/o/${org}/admin/workspaces`}>{t('app.adminWorkspaces.all')}</Link>
      </p>
      <fieldset className="field field-group">
        <legend>{t('app.adminWorkspaces.startFrom')}</legend>
        {choices.map((choice) => (
          <label key={choice} className="choice">
            <input
              type="radio"
              name="start_from"
              value={choice}
              checked={from === choice}
              onChange={() => setFrom(choice)}
            />{' '}
            {t(`app.adminWorkspaces.from.${choice}`)}
          </label>
        ))}
      </fieldset>
      {from === 'empty' && <EmptyWorkspace />}
    </Page>
  );
}

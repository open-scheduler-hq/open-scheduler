/** The password (`/settings/password`): the current one and a new one, through a confirmation. */
import { useState } from 'react';
import { unwrap } from '../api/problems';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { Field } from '../ui/field';
import { Form } from '../ui/form';
import { Loaded } from '../ui/loaded';
import { Page } from '../ui/page';
import { useConfirm } from './confirm';

export function PasswordPage() {
  const { t } = useI18n();
  const { app } = useClients();
  const confirm = useConfirm();
  const state = useApi((signal) => unwrap(app.GET('/v1/me', { signal })), [app]);
  const [note, setNote] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const change = async (data: FormData) => {
    setNote(null);
    const body = { current: String(data.get('current') ?? ''), new: String(data.get('new') ?? '') };
    await confirm(() => unwrap(app.POST('/v1/me/password', { body })));
    setNote(t('app.password.changed'));
    setRound((value) => value + 1); // empties the fields
  };
  return (
    <Page title={t('app.settings.password')}>
      <p className="list-note" role="status">
        {note}
      </p>
      <Loaded loading={state.loading} problem={state.problem} reload={state.reload}>
        {state.data &&
          (state.data.has_password ? (
            <>
              <p>{t('app.password.keeps')}</p>
              <Form
                key={round}
                onSubmit={change}
                submit={t('app.password.submit')}
                codeFields={{
                  'password.wrong': 'current',
                  'password.too_short': 'new',
                  'password.too_long': 'new',
                  'password.is_email': 'new',
                }}
              >
                <Field
                  name="current"
                  label={t('app.password.current')}
                  type="password"
                  autoComplete="current-password"
                  required
                />
                <Field
                  name="new"
                  label={t('app.password.new')}
                  type="password"
                  autoComplete="new-password"
                  hint={t('app.password.hint')}
                  required
                />
              </Form>
            </>
          ) : (
            <p>{t('app.password.none')}</p>
          ))}
      </Loaded>
    </Page>
  );
}

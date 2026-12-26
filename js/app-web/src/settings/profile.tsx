/**
 * The profile (`/settings/profile`): name, language, time zone and email. Only what changed is sent; an email change
 * goes through a confirmation and takes effect once the link sent to the new address is opened. A new language or
 * zone applies at once.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { styled } from '@mui/material/styles';
import type { Problem } from '@open-scheduler/core';
import { useState } from 'react';
import { StatusLine } from '../admin/status-line';
import { problemOf, unwrap } from '../api/problems';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients, useSession } from '../session/session';
import { Field, SelectField } from '../ui/field';
import { Form } from '../ui/form';
import { Loaded } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { useConfirm } from './confirm';

/** The languages the app has texts in, by their own names. */
export const LANGUAGES = [
  { value: 'en', label: 'English' },
  { value: 'de', label: 'Deutsch' },
] as const;

function zones(): string[] {
  try {
    return Intl.supportedValuesOf('timeZone');
  } catch {
    return [];
  }
}

/** A language's name in itself (`fr`: "français"), else its tag. */
function languageName(tag: string): string {
  try {
    return new Intl.DisplayNames([tag], { type: 'language' }).of(tag) ?? tag;
  } catch {
    return tag;
  }
}

/**
 * `options` with the stored value among them: a language or zone the list lacks (one a provider's
 * sign-up stored, or `UTC`, which browsers don't list) stays selected, and saving something else leaves it as it is.
 */
export function withStored(
  options: readonly { value: string; label: string }[],
  stored: string | null,
  label: (value: string) => string,
) {
  if (!stored || options.some((option) => option.value === stored)) return [...options];
  return [...options, { value: stored, label: label(stored) }];
}

const Stack = styled('div')({ display: 'grid', gap: 20, maxWidth: '44rem' });

export function ProfilePage() {
  const { t, translator } = useI18n();
  const { app } = useClients();
  const { reload } = useSession();
  const confirm = useConfirm();
  const state = useApi((signal) => unwrap(app.GET('/v1/me', { signal })), [app]);
  // Its code, not its words: after a change of the language it is said in the new one.
  const [note, setNote] = useState<{ code: string; email?: string } | null>(null);
  const [refusal, setRefusal] = useState<Problem | null>(null);
  const me = state.data;

  const save = async (data: FormData) => {
    if (!me) return;
    setNote(null);
    const text = (name: string) => String(data.get(name) ?? '').trim();
    const changed: { display_name?: string; locale?: string | null; time_zone?: string | null; email?: string } = {};
    if (text('display_name') !== me.display_name) changed.display_name = text('display_name');
    if ((text('locale') || null) !== me.locale) changed.locale = text('locale') || null;
    if ((text('time_zone') || null) !== me.time_zone) changed.time_zone = text('time_zone') || null;
    if (text('email') !== me.email) changed.email = text('email');
    if (Object.keys(changed).length === 0) {
      setNote({ code: 'app.profile.unchanged' });
      return;
    }
    await confirm(() => unwrap(app.PATCH('/v1/me', { body: changed })));
    state.reload();
    await reload();
    setNote(changed.email ? { code: 'app.profile.emailSent', email: changed.email } : { code: 'app.profile.saved' });
  };

  const verify = async () => {
    setRefusal(null);
    try {
      await unwrap(app.POST('/v1/me/verify-email'));
      setNote({ code: 'app.profile.verifySent', email: me?.email ?? '' });
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setRefusal(found.problem);
    }
  };

  const browser = { value: '', label: t('app.profile.browsers') };
  return (
    <Page title={t('app.settings.profile')}>
      <StatusLine>{note && t(note.code, { email: note.email ?? '' })}</StatusLine>
      <Loaded loading={state.loading && !me} problem={state.problem} reload={state.reload}>
        {me && (
          <Stack>
            {!me.email_verified && (
              <Notice kind="warning">
                {t('app.profile.unverified')}
                <Box sx={{ mt: 1 }}>
                  <Button onClick={() => void verify()}>{t('app.profile.verifyAgain')}</Button>
                </Box>
              </Notice>
            )}
            {refusal && <Notice kind="error">{translator.formatProblem(refusal)}</Notice>}
            <Form onSubmit={save} submit={t('app.save')}>
              <Field
                name="display_name"
                label={t('app.profile.name')}
                defaultValue={me.display_name}
                autoComplete="name"
              />
              <SelectField
                name="locale"
                label={t('app.profile.language')}
                defaultValue={me.locale ?? ''}
                options={withStored([browser, ...LANGUAGES], me.locale, languageName)}
              />
              <SelectField
                name="time_zone"
                label={t('app.profile.timeZone')}
                defaultValue={me.time_zone ?? ''}
                options={withStored(
                  [browser, ...zones().map((zone) => ({ value: zone, label: zone.replaceAll('_', ' ') }))],
                  me.time_zone,
                  (zone) => zone.replaceAll('_', ' '),
                )}
              />
              <Field
                name="email"
                label={t('app.profile.email')}
                type="email"
                defaultValue={me.email}
                autoComplete="email"
                hint={t('app.profile.emailHint')}
              />
            </Form>
          </Stack>
        )}
      </Loaded>
    </Page>
  );
}

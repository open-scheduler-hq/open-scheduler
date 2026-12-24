/**
 * The API tokens (`/settings/tokens`): each with its organization, whether it may change anything, its last use and
 * its end; "New token" makes one (through a confirmation) in an organization of the person's, and shows it once, with
 * "Copy"; "Revoke" stops one at once, after asking.
 */
import type { Problem } from '@open-scheduler/core';
import { fromWallClock } from '@open-scheduler/core';
import { useState } from 'react';
import { problemOf, unwrap } from '../api/problems';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients, useSignedIn } from '../session/session';
import { ConfirmButton } from '../ui/confirm-button';
import { DayField } from '../ui/day-field';
import { Field, SelectField } from '../ui/field';
import { Form } from '../ui/form';
import { Loaded } from '../ui/loaded';
import { Page } from '../ui/page';
import { ShownOnce } from '../ui/shown-once';
import { timeAgo } from '../ui/when';
import { useConfirm } from './confirm';

/** The end of the day `date` (`YYYY-MM-DD`) in `zone`: the next day's midnight there. */
export function endOfDay(date: string, zone: string): string {
  const [year = 0, month = 1, day = 1] = date.split('-').map(Number);
  return fromWallClock(new Date(year, month - 1, day + 1), zone).toISOString();
}

export function TokensPage() {
  const { t, translator, tag, zone } = useI18n();
  const { app } = useClients();
  const { session } = useSignedIn();
  const confirm = useConfirm();
  const state = useApi((signal) => unwrap(app.GET('/v1/me/tokens', { signal })), [app]);
  const [making, setMaking] = useState(false);
  const [made, setMade] = useState<string | null>(null);
  const [revoked, setRevoked] = useState<ReadonlySet<string>>(new Set());
  const [refusal, setRefusal] = useState<Problem | null>(null);
  const ids = session.organizations.map((organization) => organization.id);
  const current = session.current_organization;
  const preferred = current && ids.includes(current) ? current : ids[0];
  const items = (state.data?.items ?? []).filter((item) => !revoked.has(item.id));
  const dates = new Intl.DateTimeFormat(tag, { timeZone: zone, dateStyle: 'medium' });

  const make = async (data: FormData) => {
    const last = String(data.get('ends') ?? '');
    const body = {
      name: String(data.get('name') ?? '').trim(),
      organization_id: String(data.get('organization') ?? ''),
      read_only: data.get('read_only') === 'on',
      ...(last ? { ends_at: endOfDay(last, zone) } : {}),
    };
    const found = await confirm(() => unwrap(app.POST('/v1/me/tokens', { body })));
    setMade(found.token);
    setMaking(false);
    state.reload();
  };
  const revoke = async (id: string) => {
    setRefusal(null);
    try {
      await unwrap(app.DELETE('/v1/me/tokens/{token_id}', { params: { path: { token_id: id } } }));
      setRevoked((before) => new Set([...before, id]));
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setRefusal(found.problem);
    }
  };

  return (
    <Page title={t('app.settings.tokens')}>
      <p>{t('app.tokens.intro')}</p>
      {made && <ShownOnce label={t('app.tokens.made')} value={made} note={t('app.tokens.shownOnce')} />}
      {refusal && (
        <p className="notice problem" role="alert">
          {translator.formatProblem(refusal)}
        </p>
      )}
      {making ? (
        <Form
          onSubmit={make}
          submit={t('app.tokens.make')}
          codeFields={{ 'token.ends_invalid': 'ends', 'organization.not_member': 'organization' }}
          actions={
            <button type="button" className="button" onClick={() => setMaking(false)}>
              {t('app.cancel')}
            </button>
          }
        >
          <Field name="name" label={t('app.tokens.name')} required maxLength={200} autoComplete="off" />
          <SelectField
            name="organization"
            label={t('app.tokens.organization')}
            defaultValue={preferred}
            options={session.organizations.map((organization) => ({
              value: organization.id,
              label: organization.name,
            }))}
          />
          <div className="field field-check">
            <label>
              <input type="checkbox" name="read_only" /> {t('app.tokens.readOnly')}
            </label>
          </div>
          <DayField name="ends" label={t('app.tokens.lastDay')} hint={t('app.tokens.lastDayHint')} />
        </Form>
      ) : (
        <button
          type="button"
          className="button primary"
          onClick={() => {
            setMaking(true);
            setMade(null);
          }}
        >
          {t('app.tokens.new')}
        </button>
      )}
      <Loaded loading={state.loading} problem={state.problem} reload={state.reload}>
        {items.length === 0 ? (
          <p>{t('app.tokens.none')}</p>
        ) : (
          <ul className="settings-list">
            {items.map((item) => (
              <li key={item.id} className="settings-row">
                <div className="settings-row-main">
                  <strong>{item.name}</strong>
                  <span className="tag">{t(item.read_only ? 'app.tokens.readOnly' : 'app.tokens.mayChange')}</span>
                  <p className="settings-meta">
                    <span>{item.organization_name}</span>
                    <code>osat_{item.hint}…</code>
                    <span>
                      {item.last_used_at
                        ? t('app.tokens.lastUsed', { when: timeAgo(item.last_used_at, tag, zone) })
                        : t('app.tokens.neverUsed')}
                    </span>
                    <span>
                      {item.ends_at
                        ? t('app.tokens.ends', { date: dates.format(new Date(item.ends_at)) })
                        : t('app.tokens.endless')}
                    </span>
                  </p>
                </div>
                <ConfirmButton
                  label={t('app.tokens.revoke')}
                  confirm={t('app.tokens.revokeConfirm')}
                  onConfirm={() => void revoke(item.id)}
                />
              </li>
            ))}
          </ul>
        )}
      </Loaded>
    </Page>
  );
}

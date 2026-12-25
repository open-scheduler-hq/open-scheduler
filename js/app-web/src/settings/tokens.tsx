/**
 * The API tokens (`/settings/tokens`): each with its organization, whether it may change anything, its last use and
 * its end; "New token" makes one (through a confirmation) in an organization of the person's, and shows it once, with
 * "Copy"; "Revoke" stops one at once, after asking.
 */
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Chip from '@mui/material/Chip';
import { styled } from '@mui/material/styles';
import type { Problem } from '@open-scheduler/core';
import { fromWallClock } from '@open-scheduler/core';
import { useState } from 'react';
import { todayIn } from '../admin/zoned';
import { problemOf, unwrap } from '../api/problems';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { Rows } from '../reads/rows';
import { useClients, useSignedIn } from '../session/session';
import { AddButton, useHolds } from '../ui/add-button';
import { ConfirmButton } from '../ui/confirm-button';
import { DayField } from '../ui/day-field';
import { Empty } from '../ui/empty';
import { CheckboxField, Field, SelectField } from '../ui/field';
import { Form } from '../ui/form';
import { Loaded } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { ShownOnce } from '../ui/shown-once';
import { timeAgo } from '../ui/when';
import { useConfirm } from './confirm';
import { SettingText } from './row';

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
  /** Its last day, as the form asks for it: a token that ends at a day's midnight was last good the day before. */
  const ends = (at: string) => {
    const last = Date.parse(at) - 1;
    if (last < Date.now()) return t('app.tokens.ended', { date: dates.format(last) });
    return todayIn(zone, last) === todayIn(zone)
      ? t('app.tokens.endsToday')
      : t('app.tokens.ends', { date: dates.format(last) });
  };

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

  const holds = useHolds(state.data && items);
  const none = !state.loading && state.problem === null && items.length === 0;
  const start = !making && (
    <AddButton
      onClick={() => {
        setMaking(true);
        setMade(null);
      }}
    >
      {t('app.tokens.new')}
    </AddButton>
  );
  return (
    <Page title={t('app.settings.tokens')} subtitle={t('app.tokens.intro')} actions={holds && start}>
      <Stack>
        {made && <ShownOnce label={t('app.tokens.made')} value={made} note={t('app.tokens.shownOnce')} />}
        {refusal && <Notice kind="error">{translator.formatProblem(refusal)}</Notice>}
        {making && (
          <Card sx={{ p: 2.5 }}>
            <Form
              onSubmit={make}
              submit={t('app.tokens.make')}
              codeFields={{ 'token.ends_invalid': 'ends', 'organization.not_member': 'organization' }}
              actions={<Button onClick={() => setMaking(false)}>{t('app.cancel')}</Button>}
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
              <CheckboxField name="read_only" label={t('app.tokens.readOnly')} />
              <DayField name="ends" label={t('app.tokens.lastDay')} hint={t('app.tokens.lastDayHint')} />
            </Form>
          </Card>
        )}
        <Loaded loading={state.loading} problem={state.problem} reload={state.reload}>
          {none ? (
            !making && <Empty title={t('app.tokens.none')} action={start} />
          ) : (
            <Rows>
              {items.map((item) => (
                <li key={item.id}>
                  <SettingText
                    title={item.name}
                    chip={
                      <Chip
                        size="small"
                        variant="outlined"
                        label={t(item.read_only ? 'app.tokens.readOnly' : 'app.tokens.mayChange')}
                      />
                    }
                  >
                    <span>{item.organization_name}</span>
                    <code>osat_{item.hint}…</code>
                    <span>
                      {item.last_used_at
                        ? t('app.tokens.lastUsed', { when: timeAgo(item.last_used_at, tag, zone) })
                        : t('app.tokens.neverUsed')}
                    </span>
                    <span>{item.ends_at ? ends(item.ends_at) : t('app.tokens.endless')}</span>
                  </SettingText>
                  <ConfirmButton
                    label={t('app.tokens.revoke')}
                    confirm={t('app.tokens.revokeConfirm')}
                    onConfirm={() => void revoke(item.id)}
                  />
                </li>
              ))}
            </Rows>
          )}
        </Loaded>
      </Stack>
    </Page>
  );
}

const Stack = styled('div')({ display: 'grid', gap: 20 });

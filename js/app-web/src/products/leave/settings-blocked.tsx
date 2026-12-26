/**
 * Blocked periods in Leave's Settings (M10 spec §5.3): the current and coming ones, the past ones folded, added and
 * edited in a dialog, with the same fields as in the workspace's administration, in Leave's words.
 */
import AddOutlined from '@mui/icons-material/AddOutlined';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import MuiLink from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import { useState } from 'react';
import { Link } from 'react-router';
import {
  atDays,
  blockedPeriodBody,
  knownOf,
  PeriodFields,
  readChoices,
  readPeriods,
} from '../../admin/blocked-periods';
import { RowActions } from '../../admin/list';
import { unwrap } from '../../api/problems';
import type { BlockedPeriodIn, BlockedPeriodOut, BlockedPeriodPatch } from '../../api/types';
import { useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { canWriteLocations } from '../../people/directory';
import { EntryText, Rows } from '../../reads/rows';
import { useClients } from '../../session/session';
import { ConfirmButton } from '../../ui/confirm-button';
import { Empty } from '../../ui/empty';
import { useFocusRow } from '../../ui/focus-row';
import { Folded } from '../../ui/folded';
import { FormDialog } from '../../ui/form-dialog';
import { Hint } from '../../ui/hint';
import { Loaded } from '../../ui/loaded';
import { Section, useStatus } from '../parts/section';
import { useShell } from '../shell-data';
import type { SectionProps } from './data';
import { LeaveDays } from './days';
import { EntryName } from './parts';

export function BlockedSection(props: Omit<SectionProps, 'reload'>) {
  const { t } = useI18n();
  const { library } = useClients();
  const { workspace } = props;
  const { zone } = props.data;
  const shell = useShell();
  const status = useStatus();
  const [editing, setEditing] = useState<BlockedPeriodOut | 'new' | null>(null);
  const read = useApi(
    async (signal) => {
      const [periods, choices] = await Promise.all([
        readPeriods(library, signal, workspace),
        readChoices(library, signal, workspace),
      ]);
      return { periods: periods.items, choices };
    },
    [library, workspace],
  );
  const choices = read.data?.choices;
  const focusRow = useFocusRow(read.data, status.line);
  const start = (period: BlockedPeriodOut | 'new') => {
    status.say(null);
    setEditing(period);
  };

  const save = async (period: BlockedPeriodOut | null, form: FormData) => {
    const body = blockedPeriodBody(form, period, workspace, zone, knownOf(choices));
    let id = period?.id;
    try {
      if (!period) id = (await unwrap(library.POST('/v1/blocked-periods', { body: body as BlockedPeriodIn }))).id;
      else if (Object.keys(body).length > 0) {
        await unwrap(
          library.PATCH('/v1/blocked-periods/{blocked_period_id}', {
            params: { path: { blocked_period_id: period.id } },
            body: body as BlockedPeriodPatch,
          }),
        );
      }
    } catch (error) {
      throw atDays(error, form);
    }
    status.say(t('app.admin.saved'));
    read.reload();
    if (id) focusRow(id);
  };

  const remove = async (period: BlockedPeriodOut) => {
    status.say(null);
    try {
      await unwrap(
        library.DELETE('/v1/blocked-periods/{blocked_period_id}', {
          params: { path: { blocked_period_id: period.id } },
        }),
      );
    } catch (error) {
      status.refuse(error);
      read.reload();
      return;
    }
    status.say(t('app.blocked.deleted'), true);
    read.reload();
  };

  const names = new Map([
    ...(choices?.types ?? []).map((type) => [type.id, type.name] as const),
    ...(choices?.tree ?? []).map((row) => [row.node.id, row.name] as const),
  ]);
  const named = (ids: readonly string[], all: string) =>
    ids.length === 0 ? all : ids.flatMap((id) => names.get(id) || []).join(', ');
  const now = Date.now();
  const all = read.data?.periods ?? [];
  const coming = all.filter((item) => Date.parse(item.end) > now).sort((a, b) => a.start.localeCompare(b.start));
  const past = all.filter((item) => Date.parse(item.end) <= now).sort((a, b) => b.start.localeCompare(a.start));

  const list = (periods: readonly BlockedPeriodOut[]) => (
    <Rows>
      {periods.map((period) => (
        <li key={period.id} data-row={period.id}>
          <EntryText>
            <EntryName>{period.name}</EntryName>
            <Typography variant="body2">
              <LeaveDays start={period.start} end={period.end} zone={zone} />
            </Typography>
            <Hint>
              {[
                named(period.booking_type_ids, t('app.blocked.everyType')),
                named(period.node_ids, t('app.blocked.wholeTree')),
                t(`app.blocked.does.${period.on_violation}`),
              ].join(' · ')}
            </Hint>
            {period.description && <Typography variant="body2">{period.description}</Typography>}
          </EntryText>
          <RowActions>
            <Button aria-label={t('app.leave.settings.editType', { name: period.name })} onClick={() => start(period)}>
              {t('app.leave.settings.edit')}
            </Button>
            <ConfirmButton
              label={t('app.delete')}
              confirm={t('app.blocked.deleteConfirm')}
              onConfirm={() => void remove(period)}
            />
          </RowActions>
        </li>
      ))}
    </Rows>
  );

  return (
    <Section title={t('app.leave.settings.blocked')} status={status}>
      <Box sx={{ mb: 2 }}>
        <Hint>{t('app.leave.settings.blockedHint')}</Hint>
        <Hint sx={{ mt: 0.5 }}>
          {t('app.leave.settings.blockedClosed')}
          {shell && canWriteLocations(shell.directory) && (
            <>
              {' '}
              <MuiLink component={Link} to={`/o/${encodeURIComponent(shell.organization)}/locations`}>
                {t('app.locations.title')}
              </MuiLink>
            </>
          )}
        </Hint>
      </Box>
      <Loaded loading={read.loading} problem={read.problem} reload={read.reload} kept={read.data !== undefined}>
        {coming.length === 0 ? <Empty title={t('app.blocked.none')} /> : list(coming)}
        {past.length > 0 && (
          <Box sx={{ mt: 1 }}>
            <Folded summary={t('app.blocked.past')}>{list(past)}</Folded>
          </Box>
        )}
        <Box sx={{ mt: 2 }}>
          <Button startIcon={<AddOutlined />} onClick={() => start('new')}>
            {t('app.leave.settings.blockedAdd')}
          </Button>
        </Box>
      </Loaded>
      {editing && choices && (
        <FormDialog
          title={
            editing === 'new'
              ? t('app.leave.settings.blockedAdd')
              : t('app.leave.settings.editType', { name: editing.name })
          }
          submit={t(editing === 'new' ? 'app.leave.settings.addButton' : 'app.save')}
          onSubmit={(form) => save(editing === 'new' ? null : editing, form)}
          onClose={() => setEditing(null)}
        >
          <PeriodFields period={editing === 'new' ? null : editing} choices={choices} zone={zone} disabled={false} />
        </FormDialog>
      )}
    </Section>
  );
}

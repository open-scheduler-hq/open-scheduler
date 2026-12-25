/**
 * The calendars (`/o/<id>/admin/advanced/calendars`): each with its parent and time
 * zone ("Inherited" without one), deleted from its row (one still in use is kept, and its row says what uses it); a
 * new one (`…/new`) and one's own page (`…/<id>`) share `CalendarForm`. A calendar that's gone says so.
 */
import Button from '@mui/material/Button';
import type { Problem } from '@open-scheduler/core';
import { useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { problemOf, unwrap } from '../api/problems';
import type { CalendarIn, CalendarOut, CalendarPatch } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { Actions } from '../ui/actions';
import { ConfirmButton } from '../ui/confirm-button';
import { Loaded } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { CalendarForm } from './calendar-form';
import { CalendarPreview } from './calendar-preview';
import { readCatalog } from './catalog';
import { AdminList, focusAfterRow, Lead, RowRefusal, rowIn, useFocusLater } from './list';
import { useRereadOnForbidden } from './refusal';
import { calendarName } from './resource-types';
import { StatusLine } from './status-line';

export function CalendarsPage() {
  const { t, translator } = useI18n();
  const { library } = useClients();
  const { org = '' } = useParams();
  const catalog = useApi((signal) => readCatalog(library, signal, { calendars: true }), [library]);
  useRereadOnForbidden(catalog.problem);
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  const [refusal, setRefusal] = useState<{ id: string; problem: Problem } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const listArea = useRef<HTMLDivElement>(null);
  const later = useFocusLater();
  const calendars = catalog.data?.calendars ?? [];

  const remove = async (calendar: CalendarOut) => {
    setRefusal(null);
    setNote(null);
    const moveOn = focusAfterRow(rowIn(listArea.current, calendar.id), statusLine.current);
    try {
      await unwrap(library.DELETE('/v1/calendars/{calendar_id}', { params: { path: { calendar_id: calendar.id } } }));
    } catch (error) {
      const found = problemOf(error);
      if (found.handled) return;
      if (found.problem.status !== 404) {
        setRefusal({ id: calendar.id, problem: found.problem });
        return;
      }
    }
    setRemoved((before) => new Set([...before, calendar.id]));
    setNote(t('app.calendars.deleted'));
    later(moveOn);
  };

  return (
    <Page title={t('app.admin.calendars')}>
      <StatusLine ref={statusLine}>{note}</StatusLine>
      <Lead>
        <Actions>
          <Button variant="contained" color="primary" component={Link} to={`/o/${org}/admin/advanced/calendars/new`}>
            {t('app.calendars.new')}
          </Button>
        </Actions>
        {catalog.data?.cut && <Notice kind="warning">{t('app.admin.catalogCut')}</Notice>}
      </Lead>
      <Loaded loading={catalog.loading && !catalog.data} problem={catalog.problem} reload={catalog.reload}>
        <div ref={listArea}>
          <AdminList<CalendarOut>
            caption={t('app.admin.calendars')}
            empty={t('app.calendars.noneYet')}
            rows={calendars.filter((calendar) => !removed.has(calendar.id))}
            rowKey={(calendar) => calendar.id}
            columns={[
              {
                key: 'name',
                label: t('app.calendars.name'),
                cell: (calendar) => (
                  <Link to={`/o/${org}/admin/advanced/calendars/${calendar.id}`}>{calendar.name}</Link>
                ),
              },
              {
                key: 'parent',
                label: t('app.calendars.parent'),
                cell: (calendar) => calendarName(t, calendars, calendar.parent_id),
              },
              {
                key: 'zone',
                label: t('app.calendars.timeZone'),
                cell: (calendar) => calendar.time_zone ?? t('app.calendars.inherited'),
              },
            ]}
            actions={(calendar) => (
              <>
                <ConfirmButton
                  label={t('app.delete')}
                  confirm={t('app.calendars.deleteConfirm')}
                  onConfirm={() => void remove(calendar)}
                />
                {refusal?.id === calendar.id && <RowRefusal>{translator.formatProblem(refusal.problem)}</RowRefusal>}
              </>
            )}
          />
        </div>
      </Loaded>
    </Page>
  );
}

export function NewCalendarPage() {
  const { t } = useI18n();
  const { library } = useClients();
  const { org = '' } = useParams();
  const navigate = useNavigate();
  const catalog = useApi((signal) => readCatalog(library, signal, { calendars: true }), [library]);
  useRereadOnForbidden(catalog.problem);

  const create = async (body: CalendarIn | CalendarPatch) => {
    const calendar = await unwrap(library.POST('/v1/calendars', { body: body as CalendarIn }));
    navigate(`/o/${org}/admin/advanced/calendars/${calendar.id}`);
    return calendar;
  };

  return (
    <Page title={t('app.calendars.new')}>
      <p>
        <Link to={`/o/${org}/admin/advanced/calendars`}>{t('app.calendars.all')}</Link>
      </p>
      <Loaded loading={catalog.loading && !catalog.data} problem={catalog.problem} reload={catalog.reload}>
        {catalog.data && (
          <CalendarForm calendars={catalog.data.calendars} submit={t('app.calendars.create')} onSave={create} />
        )}
      </Loaded>
    </Page>
  );
}

export function CalendarPage() {
  const { t } = useI18n();
  const { library } = useClients();
  const { org = '', calendar: id = '' } = useParams();
  const read = useApi(
    (signal) => unwrap(library.GET('/v1/calendars/{calendar_id}', { params: { path: { calendar_id: id } }, signal })),
    [library, id],
  );
  const catalog = useApi((signal) => readCatalog(library, signal, { calendars: true }), [library]);
  useRereadOnForbidden(read.problem ?? catalog.problem);
  const [saved, setSaved] = useState<CalendarOut | null>(null);
  const [gone, setGone] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  // Counts the saves, so the preview reads the calendar again after each.
  const [round, setRound] = useState(0);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const later = useFocusLater();
  const calendar = saved?.id === id ? saved : read.data;
  const all = (
    <p>
      <Link to={`/o/${org}/admin/advanced/calendars`}>{t('app.calendars.all')}</Link>
    </p>
  );

  if (gone || read.problem?.status === 404) {
    return (
      <Page title={t('app.admin.calendars')}>
        <p>{t('app.calendars.isGone')}</p>
        {all}
      </Page>
    );
  }

  const save = async (body: CalendarIn | CalendarPatch): Promise<CalendarOut> => {
    if (!calendar) throw new Error('no calendar to save');
    setNote(null);
    if (Object.keys(body).length === 0) {
      setNote(t('app.admin.unchanged'));
      return calendar;
    }
    let answer: CalendarOut;
    try {
      answer = await unwrap(
        library.PATCH('/v1/calendars/{calendar_id}', {
          params: { path: { calendar_id: calendar.id } },
          body: body as CalendarPatch,
        }),
      );
    } catch (error) {
      if (problemOf(error).problem.status === 404) setGone(true);
      throw error;
    }
    setSaved(answer);
    setRound((value) => value + 1);
    setNote(t('app.admin.saved'));
    later(() => statusLine.current?.focus());
    return answer;
  };

  return (
    <Page title={calendar?.name ?? t('app.admin.calendars')}>
      {all}
      <StatusLine ref={statusLine}>{note}</StatusLine>
      <Loaded
        loading={(read.loading && !calendar) || (catalog.loading && !catalog.data)}
        problem={read.problem ?? catalog.problem}
        reload={() => {
          read.reload();
          catalog.reload();
        }}
      >
        {calendar && catalog.data && (
          <CalendarForm
            key={calendar.id}
            calendar={read.data}
            calendars={catalog.data.calendars}
            submit={t('app.save')}
            onSave={save}
          />
        )}
        {calendar && <CalendarPreview calendarId={calendar.id} revision={round} />}
      </Loaded>
    </Page>
  );
}

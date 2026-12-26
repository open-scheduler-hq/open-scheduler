/**
 * The calendars (`/o/<id>/admin/advanced/calendars`): each with its parent and time zone ("Inherited" without one), its
 * working hours day by day, and deleted from its row (one still in use is kept, and its row says what uses it). A new
 * one (`…/new`) and one's own fields (`…/<id>`) open over the list.
 */
import Button from '@mui/material/Button';
import type { Problem } from '@open-scheduler/core';
import { useRef, useState } from 'react';
import { Link } from 'react-router';
import { problemOf, unwrap } from '../api/problems';
import type { CalendarOut } from '../api/types';
import { type ApiState, useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useRouteDialog } from '../routing/dialog-address';
import { useClients } from '../session/session';
import { AddButton, useHolds } from '../ui/add-button';
import { ConfirmButton } from '../ui/confirm-button';
import { useFocusRow } from '../ui/focus-row';
import { FormDialog } from '../ui/form-dialog';
import { Loaded } from '../ui/loaded';
import { Page } from '../ui/page';
import { CalendarFields, calendarChanges, calendarOf } from './calendar-form';
import { CalendarPreview } from './calendar-preview';
import { type Catalog, readCatalog } from './catalog';
import { AdminList, CutNotice, focusAfterRow, RowActions, RowRefusal, rowIn, useFocusLater } from './list';
import { dialogTitle, together } from './over-list';
import { useRereadOnForbidden } from './refusal';
import { calendarName } from './resource-types';
import { StatusLine } from './status-line';

export function CalendarsPage() {
  const { t, translator } = useI18n();
  const { library } = useClients();
  const catalog = useApi((signal) => readCatalog(library, signal, { calendars: true }), [library]);
  useRereadOnForbidden(catalog.problem);
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  const [refusal, setRefusal] = useState<{ id: string; problem: Problem } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [previewed, setPreviewed] = useState<CalendarOut | null>(null);
  const dialog = useRouteDialog('calendar');
  const statusLine = useRef<HTMLParagraphElement>(null);
  const listArea = useRef<HTMLDivElement>(null);
  const later = useFocusLater();
  const focusRow = useFocusRow(catalog.data, statusLine);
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

  const done = (said: string, changed: string | null) => {
    setRefusal(null);
    setNote(said);
    if (changed === null) return;
    catalog.reload();
    focusRow(changed);
  };

  const shown = catalog.data && calendars.filter((calendar) => !removed.has(calendar.id));
  const holds = useHolds(shown);
  const start = <AddButton {...dialog.link('new')}>{t('app.calendars.new')}</AddButton>;
  return (
    <Page title={t('app.admin.calendars')} actions={holds && start}>
      <StatusLine ref={statusLine}>{note}</StatusLine>
      <CutNotice cut={catalog.data?.cut} problem={catalog.problem} />
      <Loaded
        loading={catalog.loading}
        problem={catalog.problem}
        reload={catalog.reload}
        kept={catalog.data !== undefined}
      >
        <div ref={listArea}>
          <AdminList<CalendarOut>
            caption={t('app.admin.calendars')}
            empty={t('app.calendars.noneYet')}
            start={start}
            rows={shown ?? []}
            rowKey={(calendar) => calendar.id}
            columns={[
              {
                key: 'name',
                label: t('app.calendars.name'),
                cell: (calendar) => <Link {...dialog.link(calendar.id)}>{calendar.name}</Link>,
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
                <RowActions>
                  <Button onClick={() => setPreviewed(calendar)}>{t('app.calendars.workingHours')}</Button>
                  <ConfirmButton
                    label={t('app.delete')}
                    confirm={t('app.calendars.deleteConfirm')}
                    onConfirm={() => void remove(calendar)}
                  />
                </RowActions>
                {refusal?.id === calendar.id && <RowRefusal>{translator.formatProblem(refusal.problem)}</RowRefusal>}
              </>
            )}
          />
        </div>
      </Loaded>
      {dialog.value && (
        <CalendarDialog
          key={dialog.value}
          id={dialog.value === 'new' ? null : dialog.value}
          catalog={catalog}
          onDone={done}
          onClose={dialog.close}
        />
      )}
      {previewed && <CalendarPreview calendar={previewed} onClose={() => setPreviewed(null)} />}
    </Page>
  );
}

/** A calendar's form; `id`: null for a new one. */
function CalendarDialog(props: {
  id: string | null;
  catalog: ApiState<Catalog>;
  /** What was done, in words, and the calendar the list shows another way now, if any. */
  onDone(said: string, changed: string | null): void;
  onClose(): void;
}) {
  const { t } = useI18n();
  const { library } = useClients();
  const { id, catalog } = props;
  const read = useApi(
    async (signal) =>
      id === null
        ? null
        : unwrap(library.GET('/v1/calendars/{calendar_id}', { params: { path: { calendar_id: id } }, signal })),
    [library, id],
  );
  useRereadOnForbidden(read.problem);
  const calendar = read.data ?? null;
  const name = calendar?.name ?? catalog.data?.calendars.find((each) => each.id === id)?.name;

  const save = async (form: FormData) => {
    const entered = calendarOf(form);
    if (!calendar) {
      const made = await unwrap(library.POST('/v1/calendars', { body: entered }));
      props.onDone(t('app.admin.added', { name: made.name }), made.id);
      return;
    }
    const body = calendarChanges(calendar, entered);
    if (Object.keys(body).length === 0) return props.onDone(t('app.admin.unchanged'), null);
    try {
      await unwrap(
        library.PATCH('/v1/calendars/{calendar_id}', { params: { path: { calendar_id: calendar.id } }, body }),
      );
    } catch (error) {
      if (problemOf(error).problem.status !== 404) throw error;
      return props.onDone(t('app.calendars.isGone'), calendar.id);
    }
    props.onDone(t('app.admin.saved'), calendar.id);
  };

  return (
    <FormDialog
      title={dialogTitle(t, id, name, { new: 'app.calendars.new', list: 'app.admin.calendars' })}
      maxWidth="md"
      submit={t(id === null ? 'app.calendars.create' : 'app.save')}
      reading={together(read, catalog)}
      gone={read.problem?.status === 404 && t('app.calendars.isGone')}
      onSubmit={save}
      onClose={props.onClose}
    >
      {catalog.data && <CalendarFields calendar={calendar} calendars={catalog.data.calendars} />}
    </FormDialog>
  );
}

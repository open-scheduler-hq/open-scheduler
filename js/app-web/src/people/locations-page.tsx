/**
 * Locations (`/o/<id>/locations`, M10 spec §4.1): where people work, in the organization's order, each with its
 * public holidays, time zone and how many people work there. Those who may change locations add and edit them in a
 * dialog over the list, reorder and delete them; a location people work at, or the last one, can't be deleted, and the
 * row says why.
 */
import ArrowDownwardOutlined from '@mui/icons-material/ArrowDownwardOutlined';
import ArrowUpwardOutlined from '@mui/icons-material/ArrowUpwardOutlined';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import Typography from '@mui/material/Typography';
import type { Problem } from '@open-scheduler/core';
import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router';
import { StatusLine } from '../admin/status-line';
import { problemOf, unwrap } from '../api/problems';
import type { LocationIn, LocationOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { usePlugins } from '../plugins/load';
import { useStatus } from '../products/parts/section';
import { EntryText, Rows, Wide } from '../reads/rows';
import { useClients } from '../session/session';
import { Actions } from '../ui/actions';
import { AddButton } from '../ui/add-button';
import { ConfirmButton } from '../ui/confirm-button';
import { useFocusRow } from '../ui/focus-row';
import { Loaded } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { canWriteLocations, useDirectory } from './directory';
import { LocationDialog, locationChanges } from './location-form';

export function LocationsPage() {
  const { t, tag, translator } = useI18n();
  const { org = '' } = useParams();
  usePlugins(org);
  const { library, products } = useClients();
  const directory = useDirectory();
  const writing = canWriteLocations(directory);
  const read = useApi((signal) => unwrap(products.GET('/v1/plugins/products/locations', { signal })), [products]);
  const [editing, setEditing] = useState<LocationOut | 'new' | null>(null);
  const [problems, setProblems] = useState<Record<string, Problem | null>>({});
  const status = useStatus();
  const focusRow = useFocusRow(read.data, status.line);
  const locations = [...(read.data?.items ?? [])].sort((a, b) => a.position - b.position);
  const zone = locations[0]?.time_zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const countries = new Intl.DisplayNames([tag], { type: 'region' });
  const withRegions = [...new Set(locations.flatMap((each) => (each.country && each.region ? [each.country] : [])))];
  /** The regions' names, by country and code; a code stands for itself until they are read, or when they can't be. */
  const regions = useApi(
    async (signal) => {
      const read = withRegions.map(async (code) => {
        const found = await unwrap(
          library.GET('/v1/holidays/countries/{code}', { params: { path: { code } }, signal }),
        );
        return found.regions.map((region): [string, string] => [`${code} ${region.code}`, region.name]);
      });
      return new Map((await Promise.all(read)).flat());
    },
    [library, withRegions.join(' ')],
  );

  // The arrow just pressed: a row that is moved in the page loses the focus, and it is pressed again to move on.
  const list = useRef<HTMLUListElement>(null);
  const pressed = useRef<{ id: string; down: boolean } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per answer, which is what moves the rows.
  useEffect(() => {
    const row = pressed.current && list.current?.querySelector(`[data-row="${pressed.current.id}"]`);
    if (!row || !(document.activeElement === document.body || row.contains(document.activeElement))) return;
    // At the end of the list the arrow is off; the other one is beside it.
    const [first, other] = pressed.current?.down ? ['down', 'up'] : ['up', 'down'];
    const on = (to?: string) => row.querySelector<HTMLButtonElement>(`[data-move="${to}"]:not(:disabled)`);
    (on(first) ?? on(other))?.focus();
    pressed.current = null;
  }, [read.data]);

  const save = async (before: LocationOut | 'new', after: LocationIn) => {
    if (before === 'new') {
      const made = await unwrap(products.POST('/v1/plugins/products/locations', { body: after }));
      status.say(t('app.locations.added', { name: after.name }));
      focusRow(made.id);
    } else {
      const patch = locationChanges(before, after);
      if (Object.keys(patch).length > 0) {
        await unwrap(
          products.PATCH('/v1/plugins/products/locations/{location_id}', {
            params: { path: { location_id: before.id } },
            body: patch,
          }),
        );
      }
      status.say(t('app.people.saved'));
      focusRow(before.id);
    }
    read.reload();
  };
  const act = async (id: string, run: () => Promise<unknown>) => {
    setProblems((before) => ({ ...before, [id]: null }));
    status.say(null);
    try {
      await run();
      read.reload();
    } catch (error) {
      pressed.current = null;
      const found = problemOf(error);
      if (!found.handled) setProblems((before) => ({ ...before, [id]: found.problem }));
    }
  };
  const move = (location: LocationOut, position: number) =>
    act(location.id, () =>
      unwrap(
        products.PATCH('/v1/plugins/products/locations/{location_id}', {
          params: { path: { location_id: location.id } },
          body: { position },
        }),
      ),
    );
  const arrow = (location: LocationOut, index: number, down: boolean) => ({
    'aria-label': t(down ? 'app.locations.moveDown' : 'app.locations.moveUp', { name: location.name }),
    'data-move': down ? 'down' : 'up',
    disabled: index === (down ? locations.length - 1 : 0),
    onClick: () => {
      pressed.current = { id: location.id, down };
      void move(location, down ? index + 1 : index - 1);
    },
  });
  const holidays = ({ country, region }: LocationOut) => {
    if (!country) return t('app.locations.noHolidays');
    const place = [countries.of(country) ?? country, region && (regions.data?.get(`${country} ${region}`) ?? region)];
    return t('app.locations.holidays', { place: place.filter(Boolean).join(', ') });
  };

  return (
    <Page
      title={t('app.locations.title')}
      subtitle={t('app.locations.intro')}
      actions={
        writing &&
        read.data &&
        !read.problem && <AddButton onClick={() => setEditing('new')}>{t('app.locations.add')}</AddButton>
      }
    >
      <Loaded loading={read.loading} problem={read.problem} reload={read.reload} kept={read.data !== undefined}>
        <StatusLine ref={status.line}>{status.note}</StatusLine>
        {locations.length > 0 && (
          // One under the other however wide the page is: they are put in order, up and down.
          <Rows ref={list} sx={{ gridTemplateColumns: 'minmax(0, 1fr)' }}>
            {locations.map((location, index) => {
              const refusal = problems[location.id];
              return (
                <li key={location.id} data-row={location.id}>
                  <EntryText>
                    <Typography variant="subtitle1" component="h2" sx={{ overflowWrap: 'anywhere' }}>
                      {location.name}
                    </Typography>
                    <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                      {holidays(location)}
                    </Typography>
                    {location.time_zone && (
                      <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                        {t('app.locations.zone', { zone: location.time_zone.replaceAll('_', ' ') })}
                      </Typography>
                    )}
                    <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                      {t('app.locations.people', { count: location.people })}
                    </Typography>
                  </EntryText>
                  {/* Buttons that stay, not a menu: moving a location takes several presses. */}
                  {writing && (
                    <Actions>
                      <Button onClick={() => setEditing(location)}>{t('app.locations.edit')}</Button>
                      {locations.length > 1 && (
                        <>
                          <IconButton {...arrow(location, index, false)}>
                            <ArrowUpwardOutlined fontSize="small" />
                          </IconButton>
                          <IconButton {...arrow(location, index, true)}>
                            <ArrowDownwardOutlined fontSize="small" />
                          </IconButton>
                        </>
                      )}
                      <ConfirmButton
                        label={t('app.locations.delete')}
                        confirm={t('app.locations.deleteName', { name: location.name })}
                        onConfirm={() =>
                          void act(location.id, () =>
                            unwrap(
                              products.DELETE('/v1/plugins/products/locations/{location_id}', {
                                params: { path: { location_id: location.id } },
                              }),
                            ),
                          )
                        }
                      />
                    </Actions>
                  )}
                  {refusal && (
                    <Wide>
                      <Notice kind="error">{translator.formatProblem(refusal)}</Notice>
                    </Wide>
                  )}
                </li>
              );
            })}
          </Rows>
        )}
      </Loaded>
      {editing && (
        <LocationDialog
          location={editing === 'new' ? undefined : editing}
          zone={zone}
          onSubmit={(location) => save(editing, location)}
          onClose={() => setEditing(null)}
        />
      )}
    </Page>
  );
}

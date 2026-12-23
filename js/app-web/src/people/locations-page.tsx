/**
 * Locations (`/o/<id>/locations`, M10 spec §4.1): where people work, in the organization's order, each with its
 * public holidays, time zone and how many people work there. Those who may change locations add, edit, reorder and
 * delete them; a location people work at, or the last one, can't be deleted, and the row says why.
 */
import type { Problem } from '@open-scheduler/core';
import { useState } from 'react';
import { useParams } from 'react-router';
import { problemOf, unwrap } from '../api/problems';
import type { LocationOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { usePlugins } from '../plugins/load';
import { useClients } from '../session/session';
import { ConfirmButton } from '../ui/confirm-button';
import { Loaded } from '../ui/loaded';
import { Page } from '../ui/page';
import { canWriteLocations, useDirectory } from './directory';
import { LocationForm, locationChanges } from './location-form';

export function LocationsPage() {
  const { t, tag, translator } = useI18n();
  const { org = '' } = useParams();
  usePlugins(org);
  const { products } = useClients();
  const directory = useDirectory();
  const writing = canWriteLocations(directory);
  const read = useApi((signal) => unwrap(products.GET('/v1/plugins/products/locations', { signal })), [products]);
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [problems, setProblems] = useState<Record<string, Problem | null>>({});
  const [note, setNote] = useState<string | null>(null);
  const locations = [...(read.data?.items ?? [])].sort((a, b) => a.position - b.position);
  const zone = locations[0]?.time_zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const countries = new Intl.DisplayNames([tag], { type: 'region' });

  const act = async (id: string, run: () => Promise<unknown>) => {
    setProblems((before) => ({ ...before, [id]: null }));
    setNote(null);
    try {
      await run();
      read.reload();
    } catch (error) {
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
  const place = (location: LocationOut) =>
    [location.country ? countries.of(location.country) : null, location.region, location.time_zone]
      .filter(Boolean)
      .join(' · ');

  return (
    <Page title={t('app.locations.title')} className="locations-page">
      <Loaded loading={read.loading && !read.data} problem={read.problem} reload={read.reload}>
        <p>{t('app.locations.intro')}</p>
        {note && (
          <p className="notice" role="status">
            {note}
          </p>
        )}
        {writing &&
          (editing === 'new' ? (
            <LocationForm
              label={t('app.locations.add')}
              submit={t('app.locations.addButton')}
              zone={zone}
              onCancel={() => setEditing(null)}
              onSubmit={async (location) => {
                await unwrap(products.POST('/v1/plugins/products/locations', { body: location }));
                setEditing(null);
                setNote(t('app.locations.added', { name: location.name }));
                read.reload();
              }}
            />
          ) : (
            <p>
              <button type="button" className="button primary" onClick={() => setEditing('new')}>
                {t('app.locations.add')}
              </button>
            </p>
          ))}
        <ul className="locations">
          {locations.map((location, index) => {
            const refusal = problems[location.id];
            return (
              <li key={location.id} className="location">
                <h2>{location.name}</h2>
                <p className="location-facts">{place(location)}</p>
                <p className="location-facts">{t('app.locations.people', { count: location.people })}</p>
                {writing && editing === location.id && (
                  <LocationForm
                    label={t('app.locations.editName', { name: location.name })}
                    submit={t('app.people.save')}
                    location={location}
                    zone={zone}
                    onCancel={() => setEditing(null)}
                    onSubmit={async (after) => {
                      const patch = locationChanges(location, after);
                      if (Object.keys(patch).length > 0) {
                        await unwrap(
                          products.PATCH('/v1/plugins/products/locations/{location_id}', {
                            params: { path: { location_id: location.id } },
                            body: patch,
                          }),
                        );
                      }
                      setEditing(null);
                      setNote(t('app.people.saved'));
                      read.reload();
                    }}
                  />
                )}
                {writing && editing !== location.id && (
                  <div className="row-actions">
                    <button type="button" className="button" onClick={() => setEditing(location.id)}>
                      {t('app.locations.edit')}
                    </button>
                    <button
                      type="button"
                      className="button"
                      aria-label={t('app.locations.moveUp', { name: location.name })}
                      disabled={index === 0}
                      onClick={() => void move(location, index - 1)}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className="button"
                      aria-label={t('app.locations.moveDown', { name: location.name })}
                      disabled={index === locations.length - 1}
                      onClick={() => void move(location, index + 1)}
                    >
                      ↓
                    </button>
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
                  </div>
                )}
                {refusal && <p role="alert">{translator.formatProblem(refusal)}</p>}
              </li>
            );
          })}
        </ul>
      </Loaded>
    </Page>
  );
}

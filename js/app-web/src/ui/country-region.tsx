/**
 * A country and, once the country has regions, a region: the public holidays of a place (M10 spec §4.1, §8.1). The
 * countries are those the server has holidays for, named in the UI's language; with `guess`, a place with no country
 * yet starts at the browser locale's country. While the lists are read, or when they can't be, the stored values
 * are sent as they are.
 */
import { styled } from '@mui/material/styles';
import { useEffect, useRef, useState } from 'react';
import { unwrap } from '../api/problems';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { localeRegion } from '../pages/place-defaults';
import { useClients } from '../session/session';
import { SelectField } from './field';
import { Loaded } from './loaded';

/** A country and its region, in one line where the longer names have room, else under each other. */
export const CountryAndRegion = styled('div')({
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(min(11.5rem, 100%), 1fr))',
  alignItems: 'start',
  gap: '14px 12px',
  '& > *': { minWidth: 0 },
});

export function CountryRegionFields(props: {
  country: string | null;
  region: string | null;
  nameCountry: string;
  nameRegion: string;
  guess?: boolean;
  /** Told of each country chosen ('' for none), also of the one guessed. */
  onCountry?(code: string): void;
}) {
  const { t, tag } = useI18n();
  const { library } = useClients();
  const countries = useApi((signal) => unwrap(library.GET('/v1/holidays/countries', { signal })), [library]);
  const guessed = props.guess ? localeRegion(tag) : null;
  const known = new Set((countries.data ?? []).map((country) => country.code));
  const [country, setCountry] = useState<string | null>(null);
  const chosen = country ?? props.country ?? (guessed && known.has(guessed) ? guessed : '');
  const told = useRef(props.onCountry);
  told.current = props.onCountry;
  const start = !props.country && country === null ? chosen : '';
  useEffect(() => {
    if (start) told.current?.(start);
  }, [start]);
  const read = useApi(
    async (signal) => {
      if (!chosen) return null;
      const params = { path: { code: chosen } };
      const found = await unwrap(library.GET('/v1/holidays/countries/{code}', { params, signal }));
      return { country: chosen, regions: found.regions };
    },
    [library, chosen],
  );
  // The country chosen before keeps its answer until this one's is there: its regions aren't this one's.
  const regions = read.data?.country === chosen ? read.data.regions : undefined;
  const names = new Intl.DisplayNames([tag], { type: 'region' });
  const countryOptions = [
    { value: '', label: t('app.start.noCountry') },
    ...(countries.data ?? [])
      .map((item) => ({ value: item.code, label: names.of(item.code) ?? item.code }))
      .sort((a, b) => a.label.localeCompare(b.label, tag)),
  ];
  const regionOptions = [
    { value: '', label: t('app.start.wholeCountry') },
    ...(regions ?? []).map((region) => ({ value: region.code, label: region.name })),
  ];
  // Until the lists are read (or when reading them failed), the stored values go with the form, so a save made
  // meanwhile keeps the place's public holidays.
  const keepCountry = countries.data === undefined;
  const keepRegion = keepCountry || (chosen !== '' && chosen === props.country && regions === undefined);
  return (
    <>
      {keepCountry && <input type="hidden" name={props.nameCountry} value={props.country ?? ''} />}
      {keepRegion && <input type="hidden" name={props.nameRegion} value={props.region ?? ''} />}
      <Loaded loading={countries.loading} problem={countries.problem} reload={countries.reload}>
        <CountryAndRegion sx={{ rowGap: '18px' }}>
          <SelectField
            name={props.nameCountry}
            label={t('app.start.country')}
            options={countryOptions}
            value={chosen}
            onChange={(code) => {
              setCountry(code);
              props.onCountry?.(code);
            }}
          />
          {chosen && regionOptions.length > 1 && !keepRegion && (
            <SelectField
              key={chosen}
              name={props.nameRegion}
              label={t('app.start.region')}
              options={regionOptions}
              defaultValue={chosen === props.country ? (props.region ?? '') : ''}
            />
          )}
        </CountryAndRegion>
      </Loaded>
    </>
  );
}

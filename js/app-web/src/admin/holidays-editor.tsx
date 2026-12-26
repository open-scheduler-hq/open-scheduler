/**
 * A calendar's public holidays: rows of country (named in the UI's language,
 * sorted by name), region ("Whole country" or one of the country's), categories (the country's, "public" checked on a
 * new row; none checked leaves the key out, the library's default) and whether a holiday on a weekend moves to a
 * weekday (`observed`, on by default). A country's regions and categories are read once, whichever rows use it. A
 * stored country, region or category the server doesn't offer stays offered as itself.
 */
import Button from '@mui/material/Button';
import { useEffect, useRef, useState } from 'react';
import { unwrap } from '../api/problems';
import type { HolidayCountryDetail, HolidayRegionIn } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { CountryAndRegion } from '../ui/country-region';
import { CheckboxField, FieldGroup, SelectField } from '../ui/field';
import { ChoiceLine, ChoiceList } from './choices';
import { formProblem } from './refusal';
import { FRAMED } from './rows';

function text(data: FormData, name: string): string {
  const value = data.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

/** The rows a `HolidaysEditor` holds, as the body's `holidays`; a row without a country is refused at it. */
export function holidaysOf(data: FormData): HolidayRegionIn[] {
  const regions: HolidayRegionIn[] = [];
  const refused: { path: string[]; code: string }[] = [];
  for (let index = 0; data.has(`holidays.${index}.country`); index += 1) {
    const at = `holidays.${index}`;
    const country = text(data, `${at}.country`);
    if (!country) refused.push({ path: ['holidays', String(index), 'country'], code: 'app.calendars.pickCountry' });
    const categories = data.getAll(`${at}.categories`).map(String);
    regions.push({
      country,
      subdivision: text(data, `${at}.subdivision`) || null,
      ...(categories.length > 0 ? { categories } : {}),
      observed: data.get(`${at}.observed`) === 'on',
    });
  }
  if (refused.length > 0) throw formProblem(refused);
  return regions;
}

/** Holidays as the library compares them: defaults spelled out. */
export function normalHolidays(regions: readonly HolidayRegionIn[]) {
  return regions.map((region) => ({
    country: region.country,
    subdivision: region.subdivision ?? null,
    categories: region.categories ?? [],
    observed: region.observed ?? true,
  }));
}

interface Row {
  id: number;
  country: string;
  subdivision: string;
  categories: string[];
  observed: boolean;
}

let next = 0;

export function HolidaysEditor(props: { defaultValue: readonly HolidayRegionIn[] }) {
  const { t, tag, known } = useI18n();
  // The holiday library's categories by name where the app has one, else as their code (re-graded).
  const categoryName = (category: string) => {
    const code = `app.calendars.category.${category}`;
    return known(code) ? t(code) : category;
  };
  const { library } = useClients();
  const [rows, setRows] = useState<Row[]>(() =>
    props.defaultValue.map((region) => {
      next += 1;
      return {
        id: next,
        country: region.country,
        subdivision: region.subdivision ?? '',
        categories: [...(region.categories ?? [])],
        observed: region.observed ?? true,
      };
    }),
  );
  const countries = useApi((signal) => unwrap(library.GET('/v1/holidays/countries', { signal })), [library]);
  const asked = useRef(new Set<string>());
  const [details, setDetails] = useState<ReadonlyMap<string, HolidayCountryDetail>>(new Map());

  // Each country's regions and categories, read once, whichever rows use it.
  useEffect(() => {
    for (const row of rows) {
      const code = row.country;
      if (!code || asked.current.has(code)) continue;
      asked.current.add(code);
      unwrap(library.GET('/v1/holidays/countries/{code}', { params: { path: { code } } })).then(
        (detail) => setDetails((before) => new Map(before).set(code, detail)),
        () => asked.current.delete(code),
      );
    }
  }, [rows, library]);

  const regionNames = new Intl.DisplayNames([tag], { type: 'region', fallback: 'code' });
  const named = (countries.data ?? [])
    .map((country) => ({ value: country.code, label: regionNames.of(country.code) ?? country.code }))
    .sort((a, b) => a.label.localeCompare(b.label, tag));

  const change = (id: number, update: Partial<Row>) =>
    setRows((current) => current.map((row) => (row.id === id ? { ...row, ...update } : row)));

  return (
    <FieldGroup name="holidays" legend={t('app.calendars.holidays')} hint={t('app.calendars.holidaysHint')}>
      {rows.map((row, index) => {
        const at = `holidays.${index}`;
        const detail = details.get(row.country);
        const countryOptions = [
          { value: '', label: t('app.calendars.chooseCountry') },
          ...named,
          ...(row.country && !named.some((item) => item.value === row.country)
            ? [{ value: row.country, label: regionNames.of(row.country) ?? row.country }]
            : []),
        ];
        const regions = detail?.regions ?? [];
        const regionOptions = [
          { value: '', label: t('app.calendars.wholeCountry') },
          ...regions.map((region) => ({ value: region.code, label: region.name })),
          ...(row.subdivision && !regions.some((region) => region.code === row.subdivision)
            ? [{ value: row.subdivision, label: row.subdivision }]
            : []),
        ];
        const categories = [...new Set([...(detail?.categories ?? []), ...row.categories])];
        return (
          <FieldGroup key={row.id} name={at} legend={t('app.calendars.holidayRow', { n: index + 1 })} sx={FRAMED}>
            <CountryAndRegion sx={{ mb: 1.75 }}>
              <SelectField
                name={`${at}.country`}
                label={t('app.calendars.country')}
                options={countryOptions}
                value={row.country}
                onChange={(value) => change(row.id, { country: value, subdivision: '', categories: ['public'] })}
              />
              <SelectField
                name={`${at}.subdivision`}
                label={t('app.calendars.region')}
                options={regionOptions}
                value={row.subdivision}
                disabled={!row.country}
                onChange={(value) => change(row.id, { subdivision: value })}
              />
            </CountryAndRegion>
            {categories.length > 0 && (
              <FieldGroup name={`${at}.categories`} legend={t('app.calendars.categories')}>
                {/* Three kinds, as many as most countries have at most, share a line in a column of settings. */}
                <ChoiceList
                  sx={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(10.25rem, 100%), 1fr))', columnGap: '12px' }}
                >
                  {categories.map((category) => (
                    <ChoiceLine
                      key={category}
                      kind="checkbox"
                      name={`${at}.categories`}
                      value={category}
                      label={categoryName(category)}
                      checked={row.categories.includes(category)}
                      onChange={(on) =>
                        change(row.id, {
                          categories: on
                            ? [...row.categories, category]
                            : row.categories.filter((item) => item !== category),
                        })
                      }
                    />
                  ))}
                </ChoiceList>
              </FieldGroup>
            )}
            <CheckboxField
              name={`${at}.observed`}
              label={t('app.calendars.observed')}
              checked={row.observed}
              onChange={(observed) => change(row.id, { observed })}
            />
            <Button onClick={() => setRows((current) => current.filter((item) => item.id !== row.id))}>
              {t('app.calendars.removeHolidays')}
            </Button>
          </FieldGroup>
        );
      })}
      <Button
        onClick={() => {
          next += 1;
          setRows((current) => [
            ...current,
            { id: next, country: '', subdivision: '', categories: ['public'], observed: true },
          ]);
        }}
      >
        {t('app.calendars.addHolidays')}
      </Button>
    </FieldGroup>
  );
}

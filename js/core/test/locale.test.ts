import { afterEach, describe, expect, it, vi } from 'vitest';
import { canonicalLocale, formatLocale, messageLanguage, PSEUDO_LOCALE, weekStartDay } from '../src/i18n/locale';
import { FIRST_DAYS } from '../src/i18n/week-start';

describe('canonicalLocale', () => {
  it('writes a tag the canonical way, and takes _ for -', () => {
    expect(canonicalLocale('en')).toBe('en');
    expect(canonicalLocale('de-at')).toBe('de-AT');
    expect(canonicalLocale('en_GB')).toBe('en-GB');
    expect(canonicalLocale(' EN_gb ')).toBe('en-GB');
    expect(canonicalLocale('en-XA')).toBe(PSEUDO_LOCALE);
  });

  it('reads a missing, empty or broken tag as en', () => {
    for (const value of [null, undefined, '', '   ', 'xx_YY!', '-', 'en--GB']) {
      expect(canonicalLocale(value)).toBe('en');
    }
  });
});

describe('messageLanguage', () => {
  it('is German for every German tag, else English', () => {
    expect(messageLanguage('de')).toBe('de');
    expect(messageLanguage('de-CH')).toBe('de');
    expect(messageLanguage('de-AT')).toBe('de');
    expect(messageLanguage('fr')).toBe('en');
    expect(messageLanguage('en-GB')).toBe('en');
    expect(messageLanguage(PSEUDO_LOCALE)).toBe('en');
  });
});

describe('formatLocale', () => {
  it('is the tag itself, but en for the pseudo-locale', () => {
    expect(formatLocale('fr')).toBe('fr');
    expect(formatLocale('de-AT')).toBe('de-AT');
    expect(formatLocale(PSEUDO_LOCALE)).toBe('en');
  });
});

/** The week starts the spec's examples name (0 Sunday … 6 Saturday). */
const STARTS: Record<string, number> = {
  en: 0,
  'en-US': 0,
  'en-GB': 1,
  de: 1,
  'de-AT': 1,
  'en-IN': 0,
  'pt-BR': 0,
  'ar-EG': 6,
  fr: 1,
  [PSEUDO_LOCALE]: 0,
};

describe('weekStartDay', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('comes from Intl where it knows', () => {
    for (const [tag, day] of Object.entries(STARTS)) expect(weekStartDay(tag), tag).toBe(day);
  });

  it('comes from the table where Intl knows nothing, with the region a tag without one maximizes to', () => {
    const proto = Intl.Locale.prototype as unknown as Record<string, unknown>;
    vi.spyOn(Intl.Locale.prototype as unknown as { getWeekInfo: () => unknown }, 'getWeekInfo').mockImplementation(
      () => {
        throw new TypeError('not here');
      },
    );
    if ('weekInfo' in proto) {
      vi.spyOn(Intl.Locale.prototype as unknown as { weekInfo: unknown }, 'weekInfo', 'get').mockImplementation(() => {
        throw new TypeError('not here');
      });
    }
    for (const [tag, day] of Object.entries(STARTS)) expect(weekStartDay(tag), tag).toBe(day);
  });

  it('honours a first-day keyword where Intl does', () => {
    expect(weekStartDay('en-US-u-fw-mon')).toBe(1);
  });

  it('honours a first-day keyword where Intl knows no weeks (Firefox), over the region', () => {
    const proto = Intl.Locale.prototype as unknown as Record<string, unknown>;
    vi.spyOn(Intl.Locale.prototype as unknown as { getWeekInfo: () => unknown }, 'getWeekInfo').mockImplementation(
      () => {
        throw new TypeError('not here');
      },
    );
    if ('weekInfo' in proto) {
      vi.spyOn(Intl.Locale.prototype as unknown as { weekInfo: unknown }, 'weekInfo', 'get').mockImplementation(() => {
        throw new TypeError('not here');
      });
    }
    expect(weekStartDay('en-US-u-fw-mon')).toBe(1);
    expect(weekStartDay('de-u-fw-sun')).toBe(0);
    expect(weekStartDay('en-GB-u-ca-gregory-fw-sat')).toBe(6);
    expect(weekStartDay('en-US')).toBe(0);
    expect(weekStartDay('de')).toBe(1);
  });
});

describe('the first-day table', () => {
  const intlDay = (region: string) => {
    const locale = new Intl.Locale(`und-${region}`) as Intl.Locale & {
      getWeekInfo?: () => { firstDay: number };
      weekInfo?: { firstDay: number };
    };
    const info = locale.getWeekInfo?.() ?? locale.weekInfo;
    return info === undefined ? undefined : info.firstDay % 7;
  };

  it('agrees with Intl for every region it lists', () => {
    for (const [region, day] of Object.entries(FIRST_DAYS)) expect(intlDay(region), region).toBe(day);
  });

  it('leaves out regions whose week starts on Monday', () => {
    for (const region of ['DE', 'FR', 'GB', 'PL', 'AT', 'CH', 'NL', 'AU']) {
      expect(FIRST_DAYS[region], region).toBeUndefined();
      expect(intlDay(region), region).toBe(1);
    }
  });
});

describe("the library's likely regions", () => {
  it('match what Intl maximizes each language to', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync(
      new URL('../../../python/open-scheduler/src/open_scheduler/templates/week_start.py', import.meta.url),
      'utf8',
    );
    const table = /LIKELY: Final\[dict\[str, str\]\] = \{([\s\S]*?)\n\}/.exec(source)?.[1] ?? '';
    const pairs = [...table.matchAll(/"([a-z]{2,3})": "([A-Z]{2})"/g)].map((match) => [match[1], match[2]]);
    expect(pairs.length).toBeGreaterThanOrEqual(60);
    for (const [language, region] of pairs) {
      expect([language, new Intl.Locale(language ?? '').maximize().region]).toEqual([language, region]);
    }
  });
});

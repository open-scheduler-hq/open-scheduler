/**
 * The regions whose week doesn't start on Monday, from CLDR's `firstDay` data (0 Sunday, 5 Friday, 6 Saturday), for
 * browsers whose `Intl.Locale` has neither `getWeekInfo()` nor `weekInfo` (M5 spec §15.2). Generated from Node's ICU
 * 78.3 (CLDR 48) by asking `new Intl.Locale('und-XX').getWeekInfo()` for every two-letter region, without the old
 * aliases `maximize()` never gives. `test/locale.test.ts` compares it with `Intl`, so an ICU update shows.
 */
const SUNDAY = [
  'AG',
  'AS',
  'BD',
  'BR',
  'BS',
  'BT',
  'BW',
  'BZ',
  'CA',
  'CO',
  'DM',
  'DO',
  'ET',
  'GT',
  'GU',
  'HK',
  'HN',
  'ID',
  'IL',
  'IN',
  'IS',
  'JM',
  'JP',
  'KE',
  'KH',
  'KR',
  'LA',
  'MH',
  'MM',
  'MO',
  'MT',
  'MX',
  'MZ',
  'NI',
  'NP',
  'PA',
  'PE',
  'PH',
  'PK',
  'PR',
  'PT',
  'PY',
  'SA',
  'SG',
  'SV',
  'TH',
  'TT',
  'TW',
  'UM',
  'US',
  'VE',
  'VI',
  'WS',
  'YE',
  'ZA',
  'ZW',
];
const FRIDAY = ['MV'];
const SATURDAY = ['AF', 'BH', 'DJ', 'DZ', 'EG', 'IQ', 'IR', 'JO', 'KW', 'LY', 'OM', 'QA', 'SD', 'SY'];

export const FIRST_DAYS: Readonly<Record<string, number>> = Object.freeze(
  Object.fromEntries([
    ...SUNDAY.map((region) => [region, 0] as const),
    ...FRIDAY.map((region) => [region, 5] as const),
    ...SATURDAY.map((region) => [region, 6] as const),
  ]),
);

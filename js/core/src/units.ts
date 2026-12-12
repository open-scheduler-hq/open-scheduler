/** A resource type's capacity unit as a reader sees it: "units" or "Stück", and "unit" for exactly one. */
import { canonicalLocale } from './i18n/locale';

/** What the API says of a unit: one string for everyone, and texts by language (none: the string is all there is). */
export interface CapacityUnit {
  readonly capacity_unit: string;
  readonly capacity_unit_texts?: Readonly<Record<string, { readonly other: string; readonly one?: string | null }>>;
}

/**
 * The unit in the language of `locale`, from its longest tag down, else in English, else the one text there is. With
 * an `amount`, the singular where the plural rules of the text's language give the number one, if the unit has it.
 */
export function unitLabel(unit: CapacityUnit, locale: string, amount?: number): string {
  const texts = Object.entries(unit.capacity_unit_texts ?? {});
  const byTag = (tag: string) => texts.find(([known]) => known.toLowerCase().replaceAll('_', '-') === tag);
  const subtags = locale.toLowerCase().replaceAll('_', '-').split('-');
  let found: (typeof texts)[number] | undefined;
  for (let length = subtags.length; length > 0 && !found; length -= 1)
    found = byTag(subtags.slice(0, length).join('-'));
  found ??= byTag('en') ?? texts.find(([, text]) => text.other === unit.capacity_unit);
  if (!found) return unit.capacity_unit;
  const [tag, { one, other }] = found;
  if (!one || amount === undefined) return other;
  return new Intl.PluralRules(canonicalLocale(tag)).select(amount) === 'one' ? one : other;
}

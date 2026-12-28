/** The letters that stand for the workspaces in the collapsed sidebar, where all of them would have the same icon. */
import { initials } from '../ui/person-avatar';

/** A name's letters and digits, each with its accent, as one capital: a sign tells nobody anything. */
function characters(words: string): string[] {
  const signs = [...words.normalize('NFC')].filter((sign) => /[\p{L}\p{N}]/u.test(sign));
  return signs.map((sign) => [...sign.toUpperCase()][0] ?? '');
}

const WORDS = {
  last: (name: string) =>
    characters(
      name
        .split(/[\s._]+/)
        .filter(Boolean)
        .at(-1) ?? '',
    ),
  all: characters,
};

/**
 * Each name's initials. Names with the same ones keep their first letter and take, for the second, the place in their
 * last word, or else in the whole name, that tells the most of them apart: "TO" and "TE" for Team Nord and Team Nebel.
 * What stands for another name already is left to it.
 */
export function lettersOf(names: readonly string[]): string[] {
  let letters = names.map(initials);
  const twice = new Set(letters.filter((own, index) => letters.indexOf(own) !== index));
  for (const same of twice) {
    const before = letters;
    const others = new Set(before.filter((own) => own !== same));
    const first = [...same][0] ?? '';
    for (const wordsOf of [WORDS.last, WORDS.all]) {
      const found = names.map(wordsOf);
      const length = Math.max(...found.map((own) => own.length));
      // From the first one for a name without initials, which has no first letter yet.
      for (let place = first ? 1 : 0; place < length; place += 1) {
        const tried = before.map((own, index) => {
          const other = own === same ? found[index]?.[place] : undefined;
          return other && !others.has(first + other) ? first + other : own;
        });
        if (new Set(tried).size > new Set(letters).size) letters = tried;
      }
    }
  }
  return letters;
}

/** The letters that stand for the workspaces in the collapsed sidebar, where all of them would have the same icon. */
import { initials } from '../ui/person-avatar';

/** By code points: a letter outside the basic plane stays whole. */
function lastWord(name: string): string[] {
  return [
    ...(name
      .split(/[\s._]+/)
      .filter(Boolean)
      .at(-1) ?? ''),
  ];
}

function allWords(name: string): string[] {
  return [...name.replace(/[\s._]+/g, '')];
}

/**
 * Each name's initials. Names with the same ones keep their first letter and take, for the second, the place in their
 * last word, or else in the whole name, that tells the most of them apart: "TO" and "TE" for Team Nord and Team Nebel.
 */
export function lettersOf(names: readonly string[]): string[] {
  let letters = names.map(initials);
  const twice = new Set(letters.filter((own, index) => letters.indexOf(own) !== index));
  for (const same of twice) {
    const before = letters;
    for (const charactersOf of [lastWord, allWords]) {
      const characters = names.map(charactersOf);
      const length = Math.max(...characters.map((own) => own.length));
      for (let place = 1; place < length; place += 1) {
        const tried = before.map((own, index) => {
          const other = own === same ? characters[index]?.[place] : undefined;
          return other ? `${[...own][0]}${other.toUpperCase()}` : own;
        });
        if (new Set(tried).size > new Set(letters).size) letters = tried;
      }
    }
  }
  return letters;
}

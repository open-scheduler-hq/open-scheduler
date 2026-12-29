/**
 * The places where a long word of a name may break: roughly its syllables, by the rules English and German share. The
 * browser's own hyphenation isn't enough for names: it knows only some languages, and some browsers leave out every
 * word with a capital letter. A place that isn't quite the dictionary's still reads better than "Administratio|n".
 */

/** A shorter word fits the narrowest name column, or is cut nowhere anybody would notice. */
const LONG = 9;
/** And in the column of a wide element, a shorter word than this fits a line of its own. */
export const LONG_ON_WIDE = 24;
/** Letters that stay together at either end. */
const LEFT = 3;
const RIGHT = 3;

const WORD = /\p{L}+/gu;
/** One sound written with several letters. */
const SOUND = /sch|ch|ck|ph|th|sh|qu|./gu;
/** Two sounds that begin a syllable together ("tra", "blu"). */
const TOGETHER = /^(?:[bcfgkpv][lr]|[dt]r|(?:sch|ch|ph|th)r)$/;

/**
 * Words with a vowel first that often end a German compound: it is broken before them, not a letter earlier
 * ("Rechts-abteilung", not "Recht-sabteilung").
 */
const SECOND =
  /(?<=...)(?:abteil|anlage|arbeit|assist|ausbild|einkauf|entwickl|ingenieur|innendienst|organis|unterstutz)/g;

/** Its letters without accents, in lower case, one for each of the word's. */
const plain = (word: string) =>
  [...word].map((letter) => letter.normalize('NFD').charAt(0).toLowerCase() || letter).join('');

/** Where in a run of consonants between two vowels the next syllable begins. */
function nextSyllable(consonants: string): number {
  const sounds = consonants.match(SOUND) ?? [];
  const last = sounds.at(-1) ?? '';
  const before = sounds.at(-2) ?? '';
  const pair = before + last;
  const together = TOGETHER.test(pair) || (sounds.length > 2 && /^s[pt]$/.test(pair));
  return consonants.length - (together ? pair : last).length;
}

function parts(word: string, long: number): string[] {
  const letters = plain(word);
  if (word.length < long || letters.length !== word.length) return [word];
  const places = new Set<number>();
  for (const found of letters.matchAll(/(?<=[aeiouy])(?:qu|[^aeiouy])+(?=[aeiouy])/g)) {
    places.add(found.index + nextSyllable(found[0]));
  }
  for (const { index } of letters.matchAll(SECOND)) {
    for (let at = index - 1; at > 0 && !/[aeiouy]/.test(letters.charAt(at)); at -= 1) places.delete(at);
    places.add(index);
  }
  // "Engineer-ing", not "Enginee-ring".
  const ing = letters.length - 3;
  if (/[aeiouy][^aeiouy]ing$/.test(letters)) {
    places.delete(ing - 1);
    places.add(ing);
  }
  const found: string[] = [];
  let from = 0;
  for (const place of [...places].sort((a, b) => a - b)) {
    if (place < LEFT || word.length - place < RIGHT) continue;
    found.push(word.slice(from, place));
    from = place;
  }
  return [...found, word.slice(from)];
}

/** `name` in the pieces it may be broken between; one piece, the name, when no word has `long` letters. */
export function syllables(name: string, long = LONG): string[] {
  const pieces: string[] = [''];
  let from = 0;
  const add = (text: string) => pieces.push((pieces.pop() ?? '') + text);
  for (const word of name.matchAll(WORD)) {
    add(name.slice(from, word.index));
    const [first = '', ...rest] = parts(word[0], long);
    add(first);
    pieces.push(...rest);
    from = word.index + word[0].length;
  }
  add(name.slice(from));
  return pieces;
}

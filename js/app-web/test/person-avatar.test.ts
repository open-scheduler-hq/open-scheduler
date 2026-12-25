/** A person's initials, the same wherever they stand: in a list, and on the menu of the person themselves. */
import { expect, it } from 'vitest';
import { initials } from '../src/ui/person-avatar';

it.each([
  ['Felix Wagner', 'FW'],
  ['Alice van Dyck', 'AD'],
  ['Cher', 'C'],
  // People who are known by their email, or by the start of it.
  ['felix.wagner@x.example', 'FW'],
  ['felix.wagner', 'FW'],
  ['anna-lena schmidt', 'AS'],
  ['anna-lena.schmidt@x.example', 'AS'],
  // A double name is one name.
  ['Hans Müller-Lüdenscheidt', 'HM'],
  ['Jean-Pierre', 'J'],
  ['  élodie   dupont ', 'ÉD'],
  ['𝒜da Lovelace', '𝒜L'],
  ['', ''],
])('%s: %s', (name, letters) => expect(initials(name)).toBe(letters));

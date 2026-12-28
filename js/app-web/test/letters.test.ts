/** What stands for each workspace in the collapsed sidebar: its initials, and with the same ones letters that differ. */
import { expect, it } from 'vitest';
import { lettersOf } from '../src/shell/letters';

it.each([
  [
    ['Werkstatt', 'Team Nord'],
    ['W', 'TN'],
  ],
  [
    ['Team Nord', 'Labor', 'Team Nebel'],
    ['TO', 'L', 'TE'],
  ],
  // One is the start of the other.
  [
    ['Team Nord', 'Team Nordost'],
    ['TN', 'TO'],
  ],
  [
    ['Raum 101', 'Raum 102', 'Raum 113'],
    ['R1', 'R2', 'R3'],
  ],
  [
    ['Wartung', 'Werkstatt'],
    ['WA', 'WE'],
  ],
  // The last words are the same: the first ones tell.
  [
    ['Team Nord Berlin', 'Tisch Nord Berlin'],
    ['TE', 'TI'],
  ],
  // The letters another one has already are left to it.
  [
    ['Team Nord', 'Team Nordost', 'Team Ost'],
    ['TN', 'TS', 'TO'],
  ],
  // The last word is asked before the whole name.
  [
    ['Tisch Nord', 'Team Nebel'],
    ['TO', 'TE'],
  ],
  [
    ['Tisch Nord. ', 'Team Nebel.'],
    ['TO', 'TE'],
  ],
  // One that was alone with its letters keeps them for itself.
  [
    ['Team No', 'Team Ne', 'Team Nu', 'Tor Ost'],
    ['TN', 'TE', 'TU', 'TO'],
  ],
  // Letters and digits only, one of each, and an accent stays with its letter.
  [
    ['Lab-A', 'Lab/B'],
    ['LA', 'LB'],
  ],
  [
    ['Straße', 'Strand'],
    ['SS', 'SN'],
  ],
  [
    ['Ba\u0308r', 'Bar'],
    ['BÄ', 'BA'],
  ],
  // Names without initials: what is before an "@" is what an email's are made of.
  [
    ['@home', '@work'],
    ['H', 'W'],
  ],
  // Nothing tells them apart.
  [
    ['Labor', 'Labor'],
    ['L', 'L'],
  ],
  [[], []],
])('%j: %j', (names, letters) => expect(lettersOf(names)).toEqual(letters));

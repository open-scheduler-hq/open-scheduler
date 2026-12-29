/**
 * The files Snipe-IT exports (M10 spec §6.3), told from others and read column by column. The headers are those its
 * custom asset report and its asset list have in English and in German; what is in the rows is made up.
 */
import { describe, expect, it } from 'vitest';
import { readCsv } from '../src/people/csv';
import { isGone, snipeItColumns, unguarded, withQuotesDoubled } from '../src/products/equipment/snipe-it';

const REPORT = {
  en: [
    ...['ID', 'Company', 'Asset Name', 'Asset Tag', 'Model', 'Model No.', 'Category', 'Manufacturer', 'Serial'],
    ...['Purchased', 'Cost', 'EOL', 'Order Number', 'Supplier', 'Location', 'Address', 'Address', 'City', 'State'],
    ...['Default Location', 'Checked Out', 'Type', 'Username', 'Email', 'Employee No.', 'Manager', 'Department'],
    ...['Title', 'Phone', 'User Address', 'User City', 'Notes', 'Status', 'Checkout Date', 'Deleted', 'Notes', 'URL'],
  ],
  de: [
    ...['ID', 'Firma', 'Asset Name', 'Asset Tag', 'Modell', 'Modellnr.', 'Kategorie', 'Hersteller', 'Seriennummer'],
    ...['Standort', 'Standard-Standort', 'Herausgegeben', 'Typ', 'Username', 'Employee No.', 'Manager', 'Abteilung'],
    ...['Titel', 'Telefonnummer', 'Adressinformation', 'Notizen', 'Status', 'Gelöscht', 'Notizen', 'URL'],
  ],
};

/** What the header's columns hold, by name; of two with one name, the last. */
const told = (header: readonly string[]) => {
  const columns = snipeItColumns(header);
  return columns && Object.fromEntries(header.map((name, index) => [name, columns[index] ?? null]));
};

/** What the columns "Notes" of a file with a tag, a model, a serial and `header` hold. */
const notes = (...header: string[]) => {
  const all = ['Asset Tag', 'Model', 'Serial', ...header];
  const columns = snipeItColumns(all) ?? [];
  return all.flatMap((name, index) => (name === 'Notes' ? [columns[index]] : []));
};

describe('a file from Snipe-IT', () => {
  it('is told by its columns in English and German', () => {
    expect(told(REPORT.en)).toMatchObject({
      ID: null,
      Company: null,
      'Asset Name': 'name',
      'Asset Tag': 'tag',
      Model: 'model',
      'Model No.': null,
      Category: 'category',
      Manufacturer: 'manufacturer',
      Serial: 'serial',
      Location: 'location',
      'Default Location': null,
      Status: 'status',
      Deleted: 'deleted',
      Notes: 'notes',
    });
    expect(told(REPORT.de)).toMatchObject({
      'Asset Name': 'name',
      'Asset Tag': 'tag',
      Modell: 'model',
      Kategorie: 'category',
      Hersteller: 'manufacturer',
      Seriennummer: 'serial',
      Standort: 'location',
      'Standard-Standort': null,
      Gelöscht: 'deleted',
      Notizen: 'notes',
    });
  });

  it('is no file of ours, nor one with a tag alone', () => {
    expect(snipeItColumns(['ID', 'Name', 'Place', 'How many', 'Description', 'Serial number'])).toBeNull();
    expect(snipeItColumns(['Asset Tag', 'Room', 'Category'])).toBeNull();
    expect(snipeItColumns(['Asset Tag', 'Model', 'Category'])).not.toBeNull();
  });

  it.each(['en', 'de'] as const)('keeps out whatever is about a person (%s)', (language) => {
    const header = REPORT[language];
    const columns = snipeItColumns(header) ?? [];
    const kept = header.filter((_, index) => columns[index] === 'person');
    expect(kept).toEqual(
      language === 'en'
        ? [
            ...['Checked Out', 'Username', 'Email', 'Employee No.', 'Manager', 'Department', 'Title', 'Phone'],
            ...['User Address', 'User City', 'Notes'],
          ]
        : [
            ...['Herausgegeben', 'Username', 'Employee No.', 'Manager', 'Abteilung', 'Titel', 'Telefonnummer'],
            ...['Adressinformation', 'Notizen'],
          ],
    );
    expect(snipeItColumns(['Asset Tag', 'Model', 'Name', 'Checked Out To: Last Name', 'Created By'])).toEqual([
      ...['tag', 'model', 'name', 'person', 'person'],
    ]);
  });

  it('tells the asset’s notes from those about the person who has it', () => {
    expect(notes('Checked Out', 'Username', 'Notes', 'Status', 'Notes')).toEqual(['person', 'notes']);
    expect(notes('Checked Out', 'Notes', 'Notes')).toEqual(['person', 'notes']);
    expect(notes('Checked Out', 'Username', 'Status', 'Notes')).toEqual(['notes']);
    expect(notes('Status', 'Notes', 'Checked Out To')).toEqual(['notes']); // the asset list, as it is
    expect(notes('Notes', 'Checked Out To')).toEqual(['notes']); // without its status: the list has no others
  });

  it('never takes notes as the asset’s that may be about the person', () => {
    // The report can have the person's notes without another word about them, and they stand before the status.
    expect(notes('Notes', 'Status')).toEqual([null]);
    expect(notes('Checked Out', 'Username', 'Notes', 'Status')).toEqual([null]);
    expect(notes('Notes', 'Status', 'Checked Out To')).toEqual([null]); // the asset list, its columns moved
    expect(notes('Notes', 'Notes', 'Status')).toEqual([null, null]); // a file whose columns somebody moved
    // Without the status nothing tells: either's.
    expect(notes('Notes')).toEqual([null]);
    expect(notes('Checked Out', 'Username', 'Notes')).toEqual([null]);
  });
});

describe('its cells', () => {
  it('lose the mark before what a spreadsheet would run', () => {
    expect(['`=SUM(1)', '`-80 freezer', '`@home', '`quoted`', '-80 freezer'].map(unguarded)).toEqual([
      ...['=SUM(1)', '-80 freezer', '@home', '`quoted`', '-80 freezer'],
    ]);
  });

  it('read with a quote after a backslash, as PHP writes it', () => {
    const file = 'Asset Tag,Notes\r\nA-1,"a 5\\" disk, and a 3\\" one"\r\nA-2,"C:\\temp, old\\"\r\n';
    expect(readCsv(file)).toBeNull();
    expect(readCsv(withQuotesDoubled(file))?.rows).toEqual([
      ['A-1', 'a 5\\" disk, and a 3\\" one'],
      ['A-2', 'C:\\temp, old\\'],
    ]);
  });

  it('say by the status’ type which assets can’t be lent, and a pending one by its name too', () => {
    const out = [
      ...['Broken (archived)', 'Retired (undeployable)', 'In Repair (undeployable)', 'Kaputt (Undeployable)'],
      ...['Sold (pending)', 'Lost/Stolen (pending)', 'Verkauft (Pending)'],
    ];
    const comeIn = [
      ...['Ready to Deploy (deployable)', 'With somebody (deployed)', 'Ordered (pending)', 'Pending (pending)'],
      ...['In Archive Room (deployable)', 'Lost & found desk (deployed)', 'Unsold (pending)'],
    ];
    expect(out.filter((status) => !isGone(status))).toEqual([]);
    expect(comeIn.filter(isGone)).toEqual([]);
  });

  it('say by the status’ name alone, where the file has no type, which assets are gone', () => {
    const out = [
      ...['Archived', 'Retired', 'Decommissioned', 'Disposed of', 'Lost/Stolen', 'LOST', 'Sold', 'Scrapped'],
      ...['Broken - Not Fixable', 'Archiviert', 'Ausgemustert 2025', 'Ausgesondert', 'Entsorgt', 'Stillgelegt'],
      ...['Verloren', 'Gestohlen', 'Verkauft', 'Verschrottet', 'Schrott', 'Defekt, nicht reparierbar'],
    ];
    const comeIn = [
      ...['Ready to Deploy Deployed', 'Pending', 'Out for Repair', 'In Reparatur', 'Broken', 'Vermisst', ''],
      ...['To be soldered', 'Unsold'],
    ];
    expect(out.filter((status) => !isGone(status))).toEqual([]);
    expect(comeIn.filter(isGone)).toEqual([]);
  });
});

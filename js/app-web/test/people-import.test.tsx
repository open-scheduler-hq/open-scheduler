/**
 * Importing people from a CSV file (M10 spec §4.1, §3.13): the file read and checked in the browser, its columns
 * matched, a dry run whose rows show their outcome or errors, missing options added to the lists on request, then the
 * import itself.
 */

import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { readCsv } from '../src/people/csv';
import { mouse, choose as pick } from './controls';
import { type FakeRequest, type Handler, json, refused } from './fake-api';
import { peopleWorld, personType } from './people';
import { renderApp } from './render';

const IMPORT = 'POST /api/v1/plugins/products/people/import';
const MANAGER = ['products.people_write', 'products.people_plan'];
const FILE = 'Name;E-Mail;Team;Notes\nAna;ana@x.example;Design;likes tea\nBo;bo@x.example;Ops;\n';

type ImportBody = { csv: string; dry_run?: boolean; columns?: unknown };
const row = (number: number, outcome: string, errors: unknown[] = []) => ({
  row: number,
  outcome,
  resource_id: null,
  errors,
});

function world(answer: (body: ImportBody) => Response, more: Record<string, Handler> = {}) {
  return peopleWorld({
    can: MANAGER,
    more: { [IMPORT]: (request: FakeRequest) => answer(request.body as ImportBody), ...more },
  });
}

const sent = (api: ReturnType<typeof world>) =>
  api.requests.filter((request) => request.method === 'POST').map((request) => request.body as ImportBody);

async function choose(text: string) {
  const field = (await screen.findByLabelText('CSV file')) as HTMLInputElement;
  fireEvent.change(field, { target: { files: [new File([text], 'people.csv', { type: 'text/csv' })] } });
}

async function toTheCheck(text = FILE) {
  await choose(text);
  fireEvent.click(await screen.findByRole('button', { name: 'Check' }));
}

describe('importing people', () => {
  it('goes through the steps: columns guessed, a dry run, then the import', async () => {
    const api = world((body) => json({ applied: body.dry_run !== true, rows: [row(1, 'create'), row(2, 'update')] }));
    renderApp('/o/a/people/import', api);
    await choose('Name,E-Mail\nAna,ana@x.example\nBo,bo@x.example\n');
    expect(((await screen.findByRole('combobox', { name: 'Name' })) as HTMLSelectElement).value).toBe('name');
    expect((screen.getByRole('combobox', { name: 'E-Mail' }) as HTMLSelectElement).value).toBe('field.email');
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    const table = await screen.findByRole('table', { name: 'The file’s rows' });
    expect(within(table).getByText('New')).toBeTruthy();
    expect(within(table).getByText('Changed')).toBeTruthy();
    const check = sent(api)[0];
    expect(check?.dry_run).toBe(true);
    expect(check?.columns).toBeUndefined();
    expect(readCsv(check?.csv ?? '')).toEqual({
      header: ['name', 'field.email'],
      rows: [
        ['Ana', 'ana@x.example'],
        ['Bo', 'bo@x.example'],
      ],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    expect(await screen.findByText('1 added, 1 changed.')).toBeTruthy();
    expect(sent(api)[1]?.dry_run).toBeUndefined();
    expect(screen.getByRole('link', { name: 'Back to People' }).getAttribute('href')).toBe('/o/a/people');
  });

  it('says where the import is, and gives the focus to each step’s heading', async () => {
    renderApp(
      '/o/a/people/import',
      world((body) => json({ applied: body.dry_run !== true, rows: [row(1, 'create'), row(2, 'create')] })),
    );
    const at = () => {
      const steps = within(screen.getByRole('list', { name: 'Import people' })).getAllByRole('listitem');
      expect(steps).toHaveLength(4);
      return steps.findIndex((step) => step.getAttribute('aria-current') === 'step');
    };
    const focused = (name: string) =>
      waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { level: 2, name })));
    expect(await screen.findByRole('heading', { level: 2, name: 'The file' })).toBeTruthy();
    // The page's own heading keeps it when the page opens.
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
    expect(at()).toBe(0);
    await choose(FILE);
    await focused('The columns');
    expect(at()).toBe(1);
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    await focused('Check and import');
    expect(at()).toBe(2);
    fireEvent.click(screen.getByRole('button', { name: 'Back to the columns' }));
    await focused('The columns');
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Import' }));
    await focused('Done');
    expect(at()).toBe(3);
  });

  it('doesn’t call back who has gone on to another page before the import was done', async () => {
    let done = () => {};
    const waits = new Promise<void>((resolve) => {
      done = resolve;
    });
    const rows = [row(1, 'create'), row(2, 'create')];
    const api = peopleWorld({
      can: MANAGER,
      more: {
        [IMPORT]: async (request: FakeRequest) => {
          const dry = (request.body as ImportBody).dry_run === true;
          if (!dry) await waits;
          return json({ applied: !dry, rows });
        },
      },
    });
    const page = renderApp('/o/a/people/import', api);
    await toTheCheck();
    fireEvent.click(await screen.findByRole('button', { name: 'Import' }));
    await waitFor(() => expect(sent(api)).toHaveLength(2));
    page.go('/o/a/people');
    await screen.findByRole('heading', { level: 1, name: 'People' });
    await act(async () => done());
    expect(page.location()).toBe('/o/a/people');
  });

  it('takes the columns picked with a mouse', async () => {
    mouse();
    const api = world(() => json({ applied: false, rows: [row(1, 'create'), row(2, 'create')] }));
    renderApp('/o/a/people/import', api);
    await choose(FILE);
    await pick(await screen.findByRole('combobox', { name: 'Notes' }), 'Job role');
    await pick(screen.getByRole('combobox', { name: 'Team' }), 'Leave out');
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    await waitFor(() => expect(sent(api)).toHaveLength(1));
    expect(readCsv(sent(api)[0]?.csv ?? '')).toEqual({
      header: ['name', 'field.email', 'field.job_role'],
      rows: [
        ['Ana', 'ana@x.example', 'likes tea'],
        ['Bo', 'bo@x.example', ''],
      ],
    });
  });

  it('leaves out a column it can’t match, or one left out', async () => {
    const api = world(() => json({ applied: false, rows: [row(1, 'create'), row(2, 'create')] }));
    renderApp('/o/a/people/import', api);
    await choose(FILE);
    expect(((await screen.findByRole('combobox', { name: 'Notes' })) as HTMLSelectElement).value).toBe('');
    fireEvent.change(screen.getByRole('combobox', { name: 'Team' }), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    await waitFor(() => expect(sent(api)).toHaveLength(1));
    expect(readCsv(sent(api)[0]?.csv ?? '')?.header).toEqual(['name', 'field.email']);
  });

  it('needs the Email mapped', async () => {
    const api = world(() => json({ applied: false, rows: [] }));
    renderApp('/o/a/people/import', api);
    await choose(FILE);
    fireEvent.change(await screen.findByRole('combobox', { name: 'E-Mail' }), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(await screen.findByText('People are matched by their Email; add people without one by hand.')).toBeTruthy();
    expect(sent(api)).toHaveLength(0);
  });

  it('refuses a file it can’t read, before any request', async () => {
    const api = world(() => json({ applied: false, rows: [] }));
    renderApp('/o/a/people/import', api);
    await choose('Name,Name\nAna,Ana\n');
    expect(await screen.findByText('The column Name appears twice.')).toBeTruthy();
    await choose('Name,E-Mail\nAna\nBo,bo@x.example,3\n');
    // As a spreadsheet numbers them: the header is row 1, and an empty line counts.
    expect(await screen.findByText('Rows 2, 3 have a different number of cells than the first row.')).toBeTruthy();
    await choose('Name,E-Mail\nAna,ana@x.example\n\nBo\n');
    expect(await screen.findByText('Row 4 has a different number of cells than the first row.')).toBeTruthy();
    await choose('Name,E-Mail\n"Ana,ana@x.example\n');
    expect(await screen.findByText(/can’t be read as CSV/)).toBeTruthy();
    expect(sent(api)).toHaveLength(0);
  });

  it('shows each row’s errors beside its cells, and waits for a clean check', async () => {
    renderApp(
      '/o/a/people/import',
      world(() =>
        json({
          applied: false,
          rows: [
            row(1, 'unchanged'),
            row(2, 'error', [{ code: 'value.invalid', column: 'field.team', params: { reason: 'option' } }]),
          ],
        }),
      ),
    );
    await toTheCheck();
    const table = await screen.findByRole('table', { name: 'The file’s rows' });
    const bo = within(table).getByText('Bo').closest('tr') as HTMLElement;
    expect(within(bo).getByText(/^Team: /).textContent).toBe('Team: “Ops” isn’t one of the choices.');
    expect(within(table).getByText('Unchanged')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Import' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('numbers the checked rows as the file’s are in a spreadsheet, the header and empty lines counted', async () => {
    const taken = { code: 'field.not_unique', column: 'field.email', params: { key: 'email' } };
    renderApp(
      '/o/a/people/import',
      world(() => json({ applied: false, rows: [row(1, 'create'), row(2, 'error', [taken])] })),
    );
    await toTheCheck('Name,E-Mail\nAna,ana@x.example\n\nBo,bo@x.example\n');
    const table = await screen.findByRole('table', { name: 'The file’s rows' });
    const rowOf = (name: string) => within(table).getByText(name).closest('tr') as HTMLElement;
    expect(within(rowOf('Ana')).getAllByRole('cell')[0]?.textContent).toBe('2');
    expect(within(rowOf('Bo')).getAllByRole('cell')[0]?.textContent).toBe('4');
    expect(within(rowOf('Bo')).getByText(/^Email: /)).toBeTruthy();
  });

  it('says a date it can’t read as it stands in the file, with the two ways to write one', async () => {
    const issue = { code: 'value.invalid', column: 'field.joined', params: { reason: 'date' } };
    renderApp(
      '/o/a/people/import',
      world(() => json({ applied: false, rows: [row(1, 'error', [issue])] })),
    );
    await toTheCheck('Name,E-Mail,Joined\nAna,ana@x.example,12/31/2026\n');
    const table = await screen.findByRole('table', { name: 'The file’s rows' });
    expect(within(table).getByRole('listitem').textContent).toBe(
      'Joined: “12/31/2026” isn’t a date such as 2027-01-31 or 31.01.2027.',
    );
  });

  it('sends no more than the server takes, and says so at the columns', async () => {
    const api = world(() => json({ applied: false, rows: [row(1, 'create')] }));
    renderApp('/o/a/people/import', api);
    // Too much only with the notes: a cell reads up to 131,072 characters.
    const people = Array.from({ length: 40 }, (_, index) => `P${index},p${index}@x.example,${'x'.repeat(130_000)}`);
    await choose(`Name,E-Mail,Notes\n${people.join('\n')}\n`);
    fireEvent.change(await screen.findByRole('combobox', { name: 'Notes' }), { target: { value: 'field.job_role' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(await screen.findByText(/^This file is larger than 5 MB\./)).toBeTruthy();
    expect(sent(api)).toHaveLength(0);
    fireEvent.change(screen.getByRole('combobox', { name: 'Notes' }), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    await waitFor(() => expect(sent(api)).toHaveLength(1));
  });

  it('says why a value was refused in words, naming the field as the page does', async () => {
    renderApp(
      '/o/a/people/import',
      world(() =>
        json({
          applied: false,
          rows: [
            row(1, 'error', [
              { code: 'field.invalid_type', column: 'field.manager', params: { expected: 'resource' } },
              { code: 'field.not_unique', column: 'field.email', params: { key: 'email' } },
              { code: 'some.new_code', column: 'field.team', params: {} },
              { code: 'some.other_code', column: null, params: {} },
            ]),
          ],
        }),
      ),
    );
    await toTheCheck('Name,E-Mail,Team,Manager\nBo,bo@x.example,Sales,nobody@x.example\n');
    const table = await screen.findByRole('table', { name: 'The file’s rows' });
    expect(
      within(table)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      'Manager: Nobody has the Email “nobody@x.example”.',
      'Email: “Email” must be unique: another resource of this type already has this value.',
      // One this page has no words for: its code is what there is to look for, or to ask about.
      'Team: This value isn’t accepted. (some.new_code)',
      'Something went wrong. (some.other_code)',
    ]);
  });

  it('draws a long file’s rows bit by bit, but every refused one at once', async () => {
    const people = Array.from({ length: 620 }, (_, index) => `P${index + 1},p${index + 1}@x.example`);
    const taken = { code: 'field.not_unique', column: 'field.email', params: { key: 'email' } };
    renderApp(
      '/o/a/people/import',
      world(() =>
        json({
          applied: false,
          rows: people.map((_, index) => (index === 609 ? row(610, 'error', [taken]) : row(index + 1, 'create'))),
        }),
      ),
    );
    await toTheCheck(`Name,E-Mail\n${people.join('\n')}\n`);
    const table = await screen.findByRole('table', { name: 'The file’s rows' });
    const rows = () => [...table.querySelectorAll('tbody tr')];
    expect(rows()).toHaveLength(500);
    const last = rows().at(-1) as HTMLElement;
    expect(within(last).getByText('P610')).toBeTruthy();
    expect(within(last).getByText(/^Email: /)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    expect(rows()).toHaveLength(620);
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  });

  it('shows a refusal of the whole file above the table', async () => {
    renderApp(
      '/o/a/people/import',
      world(() => refused(422, 'csv.unknown_column', { params: { column: 'field.notes' } })),
    );
    await toTheCheck();
    expect(await screen.findByText("The column field.notes isn't one the import knows.")).toBeTruthy();
  });

  it('adds the values the lists lack, reading the type again first, then checks again', async () => {
    let reads = 0;
    const fresh = personType();
    // Someone added a job role meanwhile: the PATCH keeps it.
    const jobRole = fresh.field_defs.find((def) => def.key === 'job_role');
    jobRole?.options?.push({ value: 'qa', label: 'QA' });
    let checks = 0;
    const api = world(
      () => {
        checks += 1;
        return json({
          applied: false,
          rows:
            checks === 1
              ? [
                  row(1, 'create'),
                  row(2, 'error', [{ code: 'value.invalid', column: 'field.team', params: { reason: 'option' } }]),
                ]
              : [row(1, 'create'), row(2, 'create')],
        });
      },
      {
        'GET /api/v1/resource-types': () => {
          reads += 1;
          return json({ items: [reads === 1 ? personType() : fresh], next_cursor: null });
        },
        'PATCH /api/v1/resource-types/{resource_type_id}': (request) => json({ ...fresh, ...(request.body as object) }),
      },
    );
    renderApp('/o/a/people/import', api);
    await toTheCheck();
    expect(await screen.findByText('Not in the lists yet: Team: Ops.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add them to the lists' }));
    await waitFor(() => expect(checks).toBe(2));
    const patch = api.requests.find((request) => request.method === 'PATCH')?.body as {
      field_defs: { key: string; options: { value: string; label: string }[] | null }[];
    };
    expect(patch.field_defs.find((def) => def.key === 'team')?.options).toEqual([
      { value: 'design', label: 'Design' },
      { value: 'sales', label: 'Sales' },
      { value: 'Ops', label: 'Ops' },
    ]);
    expect(patch.field_defs.find((def) => def.key === 'job_role')?.options).toContainEqual({
      value: 'qa',
      label: 'QA',
    });
    expect(reads).toBeGreaterThanOrEqual(2);
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Import' }) as HTMLButtonElement).disabled).toBe(false),
    );
  });

  it('goes back to the check when the import finds new errors', async () => {
    renderApp(
      '/o/a/people/import',
      world((body) =>
        json(
          body.dry_run
            ? { applied: false, rows: [row(1, 'create'), row(2, 'create')] }
            : {
                applied: false,
                rows: [
                  row(1, 'create'),
                  row(2, 'error', [{ code: 'csv.duplicate_key', column: null, params: { key: 'bo@x.example' } }]),
                ],
              },
        ),
      ),
    );
    await toTheCheck();
    fireEvent.click(await screen.findByRole('button', { name: 'Import' }));
    expect(await screen.findByText('Another row of the file has the same key bo@x.example.')).toBeTruthy();
    expect(screen.queryByText(/added, \d+ changed/)).toBeNull();
  });

  it('reads a file Excel saved as Windows-1252, and says so', async () => {
    const api = world(() => json({ applied: false, rows: [row(1, 'create')] }));
    renderApp('/o/a/people/import', api);
    // "Name;E-Mail\nJürgen;j@x.example\n" in Windows-1252: ü is the single byte 0xFC.
    const bytes = new Uint8Array([
      ...new TextEncoder().encode('Name;E-Mail\nJ'),
      0xfc,
      ...new TextEncoder().encode('rgen;j@x.example\n'),
    ]);
    const field = (await screen.findByLabelText('CSV file')) as HTMLInputElement;
    fireEvent.change(field, { target: { files: [new File([bytes], 'people.csv', { type: 'text/csv' })] } });
    expect(await screen.findByText(/isn’t UTF-8, so it was read as Excel’s plain “CSV”/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    await waitFor(() => expect(sent(api)).toHaveLength(1));
    expect(readCsv(sent(api)[0]?.csv ?? '')?.rows).toEqual([['Jürgen', 'j@x.example']]);
  });

  it('drops empty columns at the end, as Excel writes them', async () => {
    const api = world(() => json({ applied: false, rows: [row(1, 'create')] }));
    renderApp('/o/a/people/import', api);
    await choose('Name;E-Mail;;\nAna;ana@x.example;;\n');
    fireEvent.click(await screen.findByRole('button', { name: 'Check' }));
    await waitFor(() => expect(sent(api)).toHaveLength(1));
    expect(readCsv(sent(api)[0]?.csv ?? '')?.header).toEqual(['name', 'field.email']);
  });

  it('is for people managers only', async () => {
    renderApp('/o/a/people/import', peopleWorld({ can: ['products.people_plan'] }));
    expect(await screen.findByText('Only people managers import people.')).toBeTruthy();
  });
});

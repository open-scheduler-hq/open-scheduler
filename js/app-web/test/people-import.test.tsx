/**
 * Importing people from a CSV file (M10 spec §4.1, §3.13): the file read and checked in the browser, its columns
 * matched, a dry run whose rows show their outcome or errors, missing options added to the lists on request, then the
 * import itself.
 */

import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { readCsv } from '../src/people/csv';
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
    expect(within(table).getByText('Updated')).toBeTruthy();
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
    expect(await screen.findByText('Imported 2 people.')).toBeTruthy();
    expect(sent(api)[1]?.dry_run).toBeUndefined();
    expect(screen.getByRole('link', { name: 'Back to People' }).getAttribute('href')).toBe('/o/a/people');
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
    expect(await screen.findByText('Rows 1, 2 don’t have as many cells as the header.')).toBeTruthy();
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
    expect(within(bo).getByText(/^Team: /)).toBeTruthy();
    expect(within(table).getByText('Unchanged')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Import' }) as HTMLButtonElement).disabled).toBe(true);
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
    expect(screen.queryByText(/^Imported/)).toBeNull();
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
    expect(await screen.findByText(/wasn’t saved as UTF-8/)).toBeTruthy();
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

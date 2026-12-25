/**
 * The print page for QR codes (M8 spec §6.2): a node picker (the whole tree by default), A4
 * or Letter as a class on the sheet, a grid of codes with names drawn from the server's symbols (never its markup),
 * and a warning when the codes hold a loopback address.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { adminApi, sent, workspaceOut } from './admin';
import { choose, mouse } from './controls';
import { type FakeRequest, type Handler, json, refused } from './fake-api';
import { renderApp } from './render';

const LAB = workspaceOut('w-lab', 'Lab');
const PAGE = '/o/a/admin/advanced/workspaces/w-lab/qr';

function symbol(id: string, name: string, link: string) {
  return (
    `<symbol id="qr-${id}" data-link="${link}" viewBox="0 0 25 25"><title>${name}</title>` +
    '<rect width="25" height="25" fill="#fff"/><path d="M2 2h7v1h-7z" fill="#000"/></symbol>'
  );
}

function sheet(base = 'https://scheduler.example.com') {
  return (
    '<svg xmlns="http://www.w3.org/2000/svg">' +
    symbol('r-1', 'Microscope 1', `${base}/o/a/r/r-1`) +
    symbol('r-2', 'Scope &lt;B&gt;', `${base}/o/a/r/r-2`) +
    '</svg>'
  );
}

function svg(body: string): Response {
  return new Response(body, { headers: { 'content-type': 'image/svg+xml' } });
}

function api(routes: Record<string, Handler> = {}) {
  return adminApi({
    'GET /api/v1/workspaces': () => json({ items: [LAB], next_cursor: null, actions: { 'w-lab': ['admin'] } }),
    'GET /api/v1/workspaces/{workspace_id}': () => json(LAB),
    'GET /api/v1/workspaces/{workspace_id}/nodes': () =>
      json([
        { id: 'n-site', workspace_id: 'w-lab', parent_id: null, position: 0, label: 'Site A', resource_id: null },
        { id: 'n-room', workspace_id: 'w-lab', parent_id: 'n-site', position: 0, label: 'Room 1', resource_id: null },
        { id: 'n-m1', workspace_id: 'w-lab', parent_id: 'n-room', position: 0, label: null, resource_id: 'r-1' },
      ]),
    'GET /api/app/v1/qr-sheet.svg': () => svg(sheet()),
    ...routes,
  });
}

describe('the QR codes print page', () => {
  it("is a section of the workspace's admin, and draws a code with its name and address per symbol", async () => {
    const fake = api();
    renderApp(PAGE, fake);
    expect(await screen.findByRole('heading', { level: 1, name: 'Print QR codes' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Print QR codes' }).getAttribute('href')).toBe(PAGE);
    const codes = await screen.findAllByRole('figure');
    expect(codes.map((code) => within(code).getByRole('img').getAttribute('aria-label'))).toEqual([
      'Microscope 1',
      'Scope <B>',
    ]);
    expect(within(codes[0] as HTMLElement).getByText('https://scheduler.example.com/o/a/r/r-1')).toBeTruthy();
    expect(codes[0]?.querySelector('path')?.getAttribute('d')).toBe('M2 2h7v1h-7z');
    const read = fake.requests.find((request) => request.path === '/api/app/v1/qr-sheet.svg');
    expect(read?.query.get('workspace')).toBe('w-lab');
    expect(read?.query.has('node')).toBe(false);
    expect(read?.headers.get('x-open-scheduler-organization')).toBe('a');
    expect(screen.queryByText(/won't open on a phone/)).toBeNull();
  });

  it('never puts the answer into the page as markup', async () => {
    renderApp(
      PAGE,
      api({
        'GET /api/app/v1/qr-sheet.svg': () =>
          svg(
            '<svg xmlns="http://www.w3.org/2000/svg"><script>window.hacked = 1</script>' +
              symbol('r-1', 'M', 'https://scheduler.example.com/o/a/r/r-1').replace('<rect', '<foreignObject/><rect') +
              '</svg>',
          ),
      }),
    );
    await screen.findAllByRole('figure');
    expect(document.querySelector('script, foreignObject')).toBeNull();
  });

  it('narrows the sheet to a group of the tree', async () => {
    const seen: FakeRequest[] = [];
    renderApp(
      PAGE,
      api({
        'GET /api/app/v1/qr-sheet.svg': (request) => {
          seen.push(request);
          return svg(sheet());
        },
      }),
    );
    const picker = (await screen.findByLabelText('Part of the tree')) as HTMLSelectElement;
    await waitFor(() =>
      expect([...picker.options].map((option) => option.textContent)).toEqual([
        'Whole tree',
        'Site A',
        'Site A › Room 1',
      ]),
    );
    fireEvent.change(picker, { target: { value: 'n-room' } });
    await waitFor(() => expect(seen.at(-1)?.query.get('node')).toBe('n-room'));
  });

  it('switches the paper between A4 and Letter', async () => {
    renderApp(PAGE, api());
    await screen.findAllByRole('figure');
    const sheetElement = document.querySelector('.qr-sheet');
    expect(sheetElement?.classList.contains('paper-a4')).toBe(true);
    fireEvent.change(screen.getByLabelText('Paper'), { target: { value: 'letter' } });
    expect(sheetElement?.classList.contains('paper-letter')).toBe(true);
    expect(sheetElement?.classList.contains('paper-a4')).toBe(false);
  });

  it('takes the part and the paper from their lists with a mouse', async () => {
    mouse();
    const fake = api();
    renderApp(PAGE, fake);
    await screen.findAllByRole('figure');
    await choose(screen.getByLabelText('Paper'), 'Letter');
    expect(document.querySelector('.qr-sheet')?.classList.contains('paper-letter')).toBe(true);
    await choose(screen.getByLabelText('Part of the tree'), 'Site A › Room 1');
    await waitFor(() =>
      expect(sent(fake.requests, 'GET', '/api/app/v1/qr-sheet.svg').at(-1)?.query.get('node')).toBe('n-room'),
    );
  });

  it("warns when the codes hold a loopback address, which a phone can't open", async () => {
    renderApp(PAGE, api({ 'GET /api/app/v1/qr-sheet.svg': () => svg(sheet('http://localhost:8080')) }));
    expect(await screen.findByText(/won't open on a phone/)).toBeTruthy();
  });

  it('shows the refusal for a tree too big for one sheet', async () => {
    renderApp(
      PAGE,
      api({ 'GET /api/app/v1/qr-sheet.svg': () => refused(422, 'qr.too_many', { params: { max: 500, count: 600 } }) }),
    );
    expect(await screen.findByText(/at most 500 codes/)).toBeTruthy();
  });
});

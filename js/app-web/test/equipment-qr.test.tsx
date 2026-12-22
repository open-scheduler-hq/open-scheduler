/**
 * The Catalogue's QR codes (`?qr=all|<node>`, M10 spec §6.3): Advanced's sheet of codes for all of Equipment's items or
 * a site's or group's, with the paper, Print and the loopback warning, in Equipment's words.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { forbiddenIn } from '../src/products/equipment/admin-words';
import { EQUIPMENT_WORKSPACE } from './equipment';
import { adminWorld, pageText } from './equipment-admin';
import { type FakeRequest, type Handler, refused } from './fake-api';
import { renderApp } from './render';

vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => () => <div data-testid={name} />;
  return { Timeline: view('timeline'), BookingList: view('list'), BookingForm: view('form'), Balances: view('b') };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div data-testid="calendar" /> }));

beforeEach(() => window.localStorage.clear());

const SHEET = 'GET /api/app/v1/qr-sheet.svg';
const PAGE = '/o/a/equipment/catalogue';

function symbol(id: string, name: string, link: string) {
  return (
    `<symbol id="qr-${id}" data-link="${link}" viewBox="0 0 25 25"><title>${name}</title>` +
    '<rect width="25" height="25" fill="#fff"/><path d="M2 2h7v1h-7z" fill="#000"/></symbol>'
  );
}

function svg(base = 'https://scheduler.example.com'): Response {
  const body =
    '<svg xmlns="http://www.w3.org/2000/svg">' +
    symbol('r-microscope', 'Microscope', `${base}/o/a/r/r-microscope`) +
    symbol('r-laptop', 'Laptop', `${base}/o/a/r/r-laptop`) +
    '</svg>';
  return new Response(body, { headers: { 'content-type': 'image/svg+xml' } });
}

function world(sheet: Handler = () => svg(), language: 'en' | 'de' = 'en') {
  const seen: FakeRequest[] = [];
  const api = adminWorld({
    language,
    more: {
      [SHEET]: (request) => {
        seen.push(request);
        return sheet(request);
      },
    },
  });
  return { api, seen };
}

const loaded = () => waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull());

describe('QR codes of Equipment', () => {
  it('reads the sheet of the whole tree for ?qr=all and draws a code per item', async () => {
    const { api, seen } = world();
    renderApp(`${PAGE}?qr=all`, api);
    expect(await screen.findByRole('heading', { level: 2, name: 'QR codes' })).toBeTruthy();
    const codes = await screen.findAllByRole('figure');
    expect(codes.map((code) => within(code).getByRole('img').getAttribute('aria-label'))).toEqual([
      'Microscope',
      'Laptop',
    ]);
    expect(seen.at(-1)?.query.get('workspace')).toBe(EQUIPMENT_WORKSPACE);
    expect(seen.at(-1)?.query.has('node')).toBe(false);
    expect((screen.getByLabelText('Site or group') as HTMLSelectElement).value).toBe('');
    expect(screen.getByRole('button', { name: 'Print' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Back to the catalogue' }).getAttribute('href')).toBe(PAGE);
  });

  it('narrows the sheet to a site or a group, named in the address', async () => {
    const { api, seen } = world();
    const view = renderApp(`${PAGE}?qr=n-lab`, api);
    await screen.findAllByRole('figure');
    expect(seen.at(-1)?.query.get('node')).toBe('n-lab');
    const picker = screen.getByLabelText('Site or group') as HTMLSelectElement;
    await waitFor(() =>
      expect([...picker.options].map((option) => option.textContent)).toEqual([
        'All items',
        'Main',
        'Main / Lab',
        'North',
      ]),
    );
    expect(picker.value).toBe('n-lab');
    fireEvent.change(picker, { target: { value: 'n-north' } });
    await waitFor(() => expect(seen.at(-1)?.query.get('node')).toBe('n-north'));
    expect(view.current()?.search).toBe('?qr=n-north');
    fireEvent.change(picker, { target: { value: '' } });
    await waitFor(() => expect(view.current()?.search).toBe('?qr=all'));
    await waitFor(() => expect(seen.at(-1)?.query.has('node')).toBe(false));
  });

  it('switches the paper between A4 and Letter', async () => {
    renderApp(`${PAGE}?qr=all`, world().api);
    await screen.findAllByRole('figure');
    const sheet = document.querySelector('.qr-sheet');
    expect(sheet?.classList.contains('paper-a4')).toBe(true);
    fireEvent.change(screen.getByLabelText('Paper'), { target: { value: 'letter' } });
    expect(sheet?.classList.contains('paper-letter')).toBe(true);
  });

  it('draws “Site or group” and “Paper” as the app’s other fields, each with its label', async () => {
    renderApp(`${PAGE}?qr=all`, world().api);
    await screen.findAllByRole('figure');
    for (const label of ['Site or group', 'Paper']) {
      const picker = screen.getByLabelText(label) as HTMLSelectElement;
      const field = picker.parentElement as HTMLElement;
      expect([label, field.classList.contains('field')]).toEqual([label, true]);
      expect(within(field).getByText(label).tagName).toBe('LABEL');
      expect(field.parentElement?.classList.contains('qr-controls')).toBe(true);
    }
  });

  it('warns when the codes hold a loopback address', async () => {
    renderApp(`${PAGE}?qr=all`, world(() => svg('http://localhost:8080')).api);
    expect(await screen.findByText(/won't open on a phone/)).toBeTruthy();
  });

  it.each([
    ['en', 'A sheet holds at most 500 codes. Print a site or a group at a time.'],
    ['de', 'Ein Blatt fasst höchstens 500 Codes. Drucken Sie jeweils einen Standort oder eine Gruppe.'],
  ] as const)('says to print a site or a group at a time over 500 codes (%s)', async (language, sentence) => {
    renderApp(
      `${PAGE}?qr=all`,
      world(() => refused(422, 'qr.too_many', { params: { max: 500, count: 600 } }), language).api,
    );
    expect(await screen.findByText(sentence)).toBeTruthy();
    expect(forbiddenIn(pageText(document.body), language)).toEqual([]);
  });

  it('says a group without items has none, in Equipment’s words', async () => {
    renderApp(
      `${PAGE}?qr=n-north`,
      world(
        () =>
          new Response('<svg xmlns="http://www.w3.org/2000/svg"></svg>', {
            headers: { 'content-type': 'image/svg+xml' },
          }),
      ).api,
    );
    expect(await screen.findByText('This site or group has no items.')).toBeTruthy();
  });

  it.each(['en', 'de'] as const)('never says the engine’s words (%s)', async (language) => {
    renderApp(`${PAGE}?qr=n-lab`, world(undefined, language).api);
    await screen.findAllByRole('figure');
    await loaded();
    expect(forbiddenIn(pageText(document.body), language)).toEqual([]);
  });

  it.each(['en', 'de'] as const)('says an unknown group in Equipment’s words (%s)', async (language) => {
    renderApp(`${PAGE}?qr=n-gone`, world(() => refused(404, 'qr.not_found'), language).api);
    await screen.findByRole('alert');
    expect(forbiddenIn(pageText(document.body), language)).toEqual([]);
  });
});

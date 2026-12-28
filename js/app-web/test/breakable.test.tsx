/**
 * Where a long address in a title breaks: after a slash, and what is read and copied stays the address. A
 * page's heading, a dialog's title and the list of webhooks have theirs so.
 */
import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { Breakable } from '../src/ui/breakable';
import { Dialog } from '../src/ui/dialog';
import { Page } from '../src/ui/page';
import { renderPart } from './part';
import { apiFor, renderTree } from './render';

/** The text's pieces, between the places to break at: elements that hold nothing and that nobody hears of. */
function piecesOf(element: HTMLElement): string[] {
  const pieces = [''];
  for (const node of element.childNodes) {
    if (node instanceof HTMLElement && node.getAttribute('aria-hidden') === 'true' && !node.textContent)
      pieces.push('');
    else pieces[pieces.length - 1] += node.textContent ?? '';
  }
  return pieces;
}

it.each([
  ['https://hooks.example/bookings', ['https://', 'hooks.example/', 'bookings']],
  ['Edit https://hooks.example/a/b/', ['Edit https://', 'hooks.example/', 'a/', 'b/']],
  [
    'From https://a.example/b to https://c.example/d now',
    ['From https://', 'a.example/', 'b to https://', 'c.example/', 'd now'],
  ],
  // A slash between words is no address.
  ['Phase 2 and/or https://a.example/b', ['Phase 2 and/or https://', 'a.example/', 'b']],
  ['and/or', ['and/or']],
  ['HTTPS://a.example/b and/or c', ['HTTPS://', 'a.example/', 'b and/or c']],
  ['(https://a.example/b)', ['(https://', 'a.example/', 'b)']],
  // A host may be wider than a phone's line with "https://" before it: then it has one of its own.
  ['https://outlook.office.com', ['https://', 'outlook.office.com']],
  ['Meeting rooms', ['Meeting rooms']],
  ['/', ['/']],
  ['', ['']],
])('%s: %j', (text, pieces) => {
  render(
    <h1>
      <Breakable>{text}</Breakable>
    </h1>,
  );
  const heading = screen.getByRole('heading', { name: text }); // what a screen reader reads
  expect(piecesOf(heading)).toEqual(pieces);
  expect(heading.textContent).toBe(text); // and what is copied
});

const ADDRESS = 'https://hooks.example/bookings';

it('is what a page’s heading is made of', async () => {
  renderTree('/x', apiFor(null), <Page title={ADDRESS}>content</Page>);
  expect(piecesOf(await screen.findByRole('heading', { level: 1, name: ADDRESS }))).toHaveLength(3);
});

it('is what a dialog’s title is made of', async () => {
  renderPart(
    <Dialog title={`Edit ${ADDRESS}`} onClose={() => {}}>
      content
    </Dialog>,
  );
  expect(piecesOf(await screen.findByRole('heading', { level: 2, name: `Edit ${ADDRESS}` }))).toHaveLength(3);
});

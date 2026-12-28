/** Where a long address in a title breaks: after a slash, and what is read and copied stays the address. */
import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { Breakable } from '../src/ui/breakable';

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

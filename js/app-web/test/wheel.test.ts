/** The mouse wheel and number fields (`src/ui/wheel.ts`): a field that would count takes no wheel. */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { keepNumbersFromTheWheel } from '../src/ui/wheel';

function field(type: string, into: ParentNode & Node = document.body): HTMLInputElement {
  const input = document.createElement('input');
  input.type = type;
  into.appendChild(input);
  return input;
}

const wheel = (over: Element) =>
  over.dispatchEvent(new WheelEvent('wheel', { deltaY: 120, bubbles: true, composed: true }));

describe('the mouse wheel', () => {
  beforeAll(() => keepNumbersFromTheWheel(document));
  afterEach(() => document.body.replaceChildren());

  it('takes the focus from the number field under it, so the browser scrolls instead of counting', () => {
    const number = field('number');
    number.focus();
    wheel(number);
    expect(document.activeElement).not.toBe(number);
  });

  it('does so in an element’s own fields too', () => {
    const host = document.body.appendChild(document.createElement('div'));
    const root = host.attachShadow({ mode: 'open' });
    const number = field('number', root);
    number.focus();
    expect(root.activeElement).toBe(number);
    wheel(number);
    expect(root.activeElement).toBeNull();
  });

  it('leaves the focus where it is over anything else', () => {
    const [text, number] = [field('text'), field('number')];
    text.focus();
    wheel(text);
    wheel(number); // it hasn't the focus: the browser scrolls anyway
    expect(document.activeElement).toBe(text);
    number.focus();
    wheel(text);
    expect(document.activeElement).toBe(number);
  });
});

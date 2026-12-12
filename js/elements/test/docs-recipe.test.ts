// @vitest-environment happy-dom
/**
 * The guide's "Describe it" recipe (M9 part C, Task 7) runs as written: its markup and script, with a fake `fetch`
 * answering a proposal, put the answer's draft into the form.
 */
import { readFileSync } from 'node:fs';
import { URL as NodeUrl } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

const GUIDE = readFileSync(new NodeUrl('../../../docs/getting-started.md', import.meta.url), 'utf8');
const BLOCK = /```html\n<!-- recipe: describe-it -->\n([\s\S]*?)```/.exec(GUIDE)?.[1] ?? '';

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe('the describe-it recipe', () => {
  it('posts the text and hands the draft to the form', async () => {
    expect(BLOCK).not.toBe('');
    const [markup = '', script = ''] = BLOCK.split(/<script type="module">|<\/script>/);
    document.body.innerHTML = markup;
    const draft = { booking_type_id: 't', resources: [{ resource_id: 'r' }], start: 'a', end: 'b', rule: null };
    const fetch = vi.fn(async () => new Response(JSON.stringify({ draft, question: null, choices: [] })));
    vi.stubGlobal('fetch', fetch);
    new Function(script)();
    (document.querySelector('input') as HTMLInputElement).value = "I'm off Dec 23 – Jan 2";
    document.querySelector('form')?.dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(() =>
      expect((document.querySelector('os-booking-form') as unknown as { draft?: unknown }).draft).toEqual(draft),
    );
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/v1/plugins/ai/bookings/propose');
    expect(JSON.parse(String(init.body))).toMatchObject({
      workspace_id: 'WORKSPACE-ID',
      text: "I'm off Dec 23 – Jan 2",
    });
  });

  it("shows the server's sentence when the text can't become a booking", async () => {
    const [markup = '', script = ''] = BLOCK.split(/<script type="module">|<\/script>/);
    document.body.innerHTML = markup;
    const said = 'The AI couldn’t tell when; give the dates, for example 23 December to 2 January.';
    const problem = { status: 422, title: 'Unprocessable Content', code: 'ai.booking_unclear', params: { text: said } };
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify(problem), { status: 422 })),
    );
    new Function(script)();
    document.querySelector('form')?.dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(() => expect(document.querySelector('#asked')?.textContent).toBe(said));
  });
});

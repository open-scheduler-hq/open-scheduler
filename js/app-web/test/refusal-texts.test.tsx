/**
 * A refusal is kept as the problem the server answered and put into words when it's drawn: the plugins' texts can come
 * after it, and a text made before them would stay the server's English sentence.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Messages, Problem } from '@open-scheduler/core';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ApiProblem } from '../src/api/problems';
import { I18nProvider, useI18n } from '../src/i18n/provider';
import { Field } from '../src/ui/field';
import { Form } from '../src/ui/form';
import { pluginOut } from './admin';
import { json, productsMessages, refused } from './fake-api';
import { LOCATIONS, peopleWorld } from './people';
import { renderApp } from './render';

const SRC = resolve(import.meta.dirname, '../src');
const DETAIL = 'the server’s English sentence';
const TEXTS: Messages = { 'plug.taken': 'Schon vergeben.', 'plug.full': 'Alles belegt.' };

function problem(more: Partial<Problem>): ApiProblem {
  return new ApiProblem({ title: 'Conflict', status: 409, code: 'plug.full', detail: DETAIL, params: {}, ...more });
}

/** The call that starts at `from`, up to the bracket that closes it. */
function callAt(source: string, from: number): string {
  let depth = 0;
  for (let at = source.indexOf('(', from); at < source.length; at += 1) {
    if (source[at] === '(') depth += 1;
    else if (source[at] === ')') depth -= 1;
    if (depth === 0) return source.slice(from, at + 1);
  }
  return source.slice(from);
}

/** A form refused with `error`, and a button that hands the plugin's texts over, as the loaded plugins do. */
function Refused(props: { error: ApiProblem; codeFields?: Record<string, string> }) {
  const { setLayers } = useI18n();
  return (
    <>
      <button type="button" onClick={() => setLayers([TEXTS])}>
        texts
      </button>
      <Form
        submit="Send"
        codeFields={props.codeFields ?? {}}
        onSubmit={async () => {
          throw props.error;
        }}
      >
        <Field label="Name" name="name" />
      </Form>
    </>
  );
}

async function refusedThenTexts(error: ApiProblem, codeFields?: Record<string, string>) {
  render(
    <I18nProvider tag="de">
      <Refused error={error} {...(codeFields ? { codeFields } : {})} />
    </I18nProvider>,
  );
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Send' })));
  expect(screen.getByText(DETAIL)).toBeTruthy();
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'texts' })));
  expect(screen.queryByText(DETAIL)).toBeNull();
}

describe('a refusal that comes before the plugins’ texts', () => {
  it('is said in them in a form’s summary, once they’re there', async () => {
    await refusedThenTexts(problem({}));
    expect(within(screen.getByRole('alert')).getByText('Alles belegt.')).toBeTruthy();
  });

  it('is said in them at the form’s field, which stays the invalid one', async () => {
    await refusedThenTexts(problem({ code: 'plug.taken' }), { 'plug.taken': 'name' });
    expect(screen.getByText('Schon vergeben.')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Name' }).getAttribute('aria-invalid')).toBe('true');
  });

  it('is said in them on a page', async () => {
    let answer = () => {};
    const late = new Promise<void>((done) => {
      answer = done;
    });
    renderApp(
      '/o/a/locations',
      peopleWorld({
        can: ['products.location_write'],
        more: {
          'GET /api/v1/plugins': async () => {
            await late;
            return json([
              pluginOut('open-scheduler-products', { builtin: true, routes: true, messages: productsMessages() }),
            ]);
          },
          'GET /api/v1/plugins/products/locations': () => json({ items: LOCATIONS }),
          'DELETE /api/v1/plugins/products/locations/{location_id}': () => refused(409, 'products.location_in_use'),
        },
      }),
    );
    const row = async () =>
      (await screen.findByRole('heading', { level: 2, name: 'Berlin' })).closest('li') as HTMLElement;
    fireEvent.click(await within(await row()).findByRole('button', { name: 'Delete' }));
    fireEvent.click(within(await row()).getByRole('button', { name: 'Delete Berlin' }));
    await within(await row()).findByRole('alert');
    await act(async () => answer());
    expect(
      await within(await row()).findByText('People work at this location: move them to another one first.'),
    ).toBeTruthy();
  });

  it('is kept as the problem: no state is set to its text', () => {
    const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter((name) => /\.tsx?$/.test(name));
    const kept = files.flatMap((name) => {
      const source = readFileSync(join(SRC, name), 'utf8');
      return [...source.matchAll(/\bset[A-Z]\w*\(/g)]
        .map((match) => callAt(source, match.index))
        .filter((call) => /formatProblem\(|refusalText\(/.test(call))
        .map((call) => `${name}: ${call.split('\n')[0]}`);
    });
    expect(kept).toEqual([]);
  });
});

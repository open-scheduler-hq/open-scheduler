/**
 * Leave's place in the app (M10 spec §2.4, §5.3, §9): its builtin pages, its words over the elements' and the
 * library's, what its pages read together, and the links that open its calendar.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from '@formatjs/icu-messageformat-parser';
import { createRegistry, createTranslator, pluginMessages } from '@open-scheduler/core';
import { screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLeave } from '../src/products/leave/data';
import { leaveRegistry, leaveWords } from '../src/products/leave/words';
import { pluginOut } from './admin';
import { appMessages } from './app-texts';
import { json, productsMessages } from './fake-api';
import { ENGINE_WORDS, LEAVE, LEAVE_WORKSPACE, leaveWorld } from './leave';
import { renderApp, renderTree } from './render';

vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => () => <div data-testid={name} />;
  return { Timeline: view('timeline'), BookingList: view('list'), BookingForm: view('form'), Balances: view('b') };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div data-testid="calendar" /> }));

const CORE = Object.fromEntries(
  (['en', 'de'] as const).map((language) => [
    language,
    JSON.parse(readFileSync(join(import.meta.dirname, `../../core/src/i18n/${language}.json`), 'utf8')) as Record<
      string,
      string
    >,
  ]),
) as Record<'en' | 'de', Record<string, string>>;

type Element = ReturnType<typeof parse>[number];

function argumentsOf(elements: Element[], into = new Set<string>()): Set<string> {
  for (const element of elements) {
    if ('value' in element && element.type !== 0 && typeof element.value === 'string') into.add(element.value);
    if ('options' in element) for (const option of Object.values(element.options)) argumentsOf(option.value, into);
    if ('children' in element) argumentsOf(element.children, into);
  }
  return into;
}

beforeEach(() => window.localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('the builtin pages', () => {
  it('draws the component of a page the product declares', async () => {
    renderApp('/o/a/leave', leaveWorld());
    expect(await screen.findByRole('heading', { level: 1, name: 'My leave' })).toBeTruthy();
  });

  it('is loading until the texts that name it are read, and never shows a code', async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const texts = async () => {
      await held;
      return json([pluginOut('open-scheduler-products', { builtin: true, messages: productsMessages() })]);
    };
    renderApp('/o/a/leave', leaveWorld({ more: { 'GET /api/v1/plugins': texts } }));
    await waitFor(() => expect(screen.getByRole('main').textContent).toContain('Loading'));
    await new Promise((resolve) => setTimeout(resolve, 150)); // every other read has answered
    expect(document.body.textContent).not.toContain('products.');
    release();
    expect(await screen.findByRole('heading', { level: 1, name: 'My leave' })).toBeTruthy();
  });

  it('shows the not-found page for a page this version doesn’t have', async () => {
    const strange = { ...LEAVE, pages: [{ ...LEAVE.pages[0], delivery: { kind: 'builtin', page: 'leave.later' } }] };
    renderApp('/o/a/leave', leaveWorld({ more: { 'GET /api/app/v1/products': () => json([strange]) } }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeTruthy();
  });

  it('opens the team calendar for a link to a day, and My leave for one without', async () => {
    const dated = renderApp(`/o/a/w/${LEAVE_WORKSPACE}?view=timeline&date=2027-01-11`, leaveWorld());
    await waitFor(() => expect(dated.location()).toBe('/o/a/leave/calendar?date=2027-01-11'));
    dated.unmount();
    const plain = renderApp(`/o/a/w/${LEAVE_WORKSPACE}?view=timeline`, leaveWorld());
    await waitFor(() => expect(plain.location()).toBe('/o/a/leave'));
  });
});

describe('Leave’s words', () => {
  const server = { names: new Set<string>(), messages: {} } as unknown as Parameters<typeof pluginMessages>[1];

  it('go over the registry’s own, which still gives everything else, also what is added later', () => {
    const base = createRegistry();
    const forked = leaveRegistry(base);
    base.add('toolbarActions', { id: 'x', plugin: 'demo', label: 'X', run: () => undefined });
    expect(forked.list('toolbarActions').map((item) => item.id)).toEqual(['x']);
    for (const [language, title] of [
      ['en', 'Request leave'],
      ['de', 'Urlaub beantragen'],
    ] as const) {
      const translator = createTranslator(language, { messages: pluginMessages(forked, server, language) });
      expect(translator.t('ui.form.new_title')).toBe(title);
    }
    expect(leaveRegistry(base)).toBe(forked); // the same one each time, so the elements don't start over
  });

  it.each([
    ['en', 'Only my leave', 'Also leave I recorded for others'],
    ['de', 'Nur meine Abwesenheiten', 'Auch Abwesenheiten, die ich für andere eingetragen habe'],
  ] as const)('ask whose leave a calendar feed has, in %s', (language, mine, entered) => {
    const registry = leaveRegistry(createRegistry());
    const { t } = createTranslator(language, { messages: pluginMessages(registry, server, language) });
    expect([t('ui.ics.mine'), t('ui.ics.entered')]).toEqual([mine, entered]);
  });

  it.each(['en', 'de'] as const)('replace existing %s texts, with arguments those have', (language) => {
    const words = leaveWords(language);
    expect(Object.keys(words).length).toBeGreaterThan(30);
    for (const [code, text] of Object.entries(words)) {
      const original = { ...CORE[language], ...appMessages[language] }[code];
      expect(original, code).toBeDefined();
      const known = argumentsOf(parse(original ?? ''));
      expect(
        [...argumentsOf(parse(text))].filter((name) => !known.has(name)),
        code,
      ).toEqual([]);
    }
  });

  it.each(['en', 'de'] as const)('and its %s texts never use the engine’s', (language) => {
    const found = Object.entries(appMessages[language]).filter(
      // An ICU argument's name (`{resource_name}`) isn't shown.
      ([key, text]) => key.startsWith('app.leave.') && ENGINE_WORDS.test(text.replace(/\{\w+(, \w+)*/g, '')),
    );
    expect(found).toEqual([]);
  });
});

function Probe() {
  const leave = useLeave(LEAVE_WORKSPACE);
  return <output>{leave.data ? JSON.stringify({ own: leave.data.own, can: leave.data.can }) : 'reading'}</output>;
}

describe('useLeave', () => {
  const read = async () => {
    await waitFor(() => expect(screen.getByRole('status').textContent).not.toBe('reading'));
    return JSON.parse(screen.getByRole('status').textContent ?? '');
  };

  it('finds the person’s own entry, their team and what they may do', async () => {
    renderTree('/o/a/leave', leaveWorld({ held: ['workspace.view', 'workspace.admin'] }), <Probe />);
    expect(await read()).toEqual({
      own: {
        id: 'p-alice',
        name: 'Alice',
        team: 'Engineering',
        teamNode: 'n-eng',
        userId: 'u-alice',
        activeUntil: null,
      },
      can: { bookOthers: false, seePrivate: false, settings: true },
    });
  });

  it('knows who is shown private leave', async () => {
    renderTree('/o/a/leave', leaveWorld({ held: ['workspace.view', 'booking.view_private'] }), <Probe />);
    expect((await read()).can).toEqual({ bookOthers: false, seePrivate: true, settings: false });
  });

  it('has no own entry for an account that is nobody in People', async () => {
    renderTree('/o/a/leave', leaveWorld({ own: [] }), <Probe />);
    expect((await read()).own).toBeNull();
  });
});

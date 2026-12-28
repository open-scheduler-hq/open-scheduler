/** The organization's AI: the instance's key, our own, or off; the features and switches. */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AiSettingsOut } from '../src/api/types';
import { adminApi, sent } from './admin';
import { choose, chosen, mouse } from './controls';
import { json, problem } from './fake-api';
import { renderApp, sessionOut } from './render';

const PATH = '/api/v1/plugins/ai/settings';

function settingsOut(overrides: Partial<AiSettingsOut> = {}): AiSettingsOut {
  return {
    mode: null,
    provider: null,
    model: null,
    base_url: null,
    key_set: false,
    key_hint: null,
    setup_on: true,
    booking_on: true,
    private_types: false,
    mcp: false,
    ceiling: null,
    effective: { mode: 'instance', provider: 'anthropic', model: 'claude-opus-5-5' },
    instance: {
      shares: true,
      ceiling: 2_000_000,
      allowed_base_urls: ['https://openrouter.ai/api/v1'],
      features: ['booking', 'mcp', 'setup'],
    },
    ...overrides,
  };
}

function api(stored: AiSettingsOut = settingsOut(), routes = {}) {
  return adminApi({
    'GET /api/v1/plugins/ai/settings': () => json(stored),
    'PUT /api/v1/plugins/ai/settings': () => json(stored),
    'GET /api/v1/plugins/ai/usage': () =>
      json({
        months: [
          { month: '2026-11', feature: 'booking', requests: 3, input_tokens: 300, output_tokens: 30, errors: 0 },
        ],
      }),
    ...routes,
  });
}

async function form() {
  await screen.findByRole('heading', { name: 'AI', level: 1 });
  return screen.findByRole('button', { name: 'Save' });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the organization's AI", () => {
  it('shows what applies now, what is sent, the switches and the use', async () => {
    renderApp('/o/a/admin/ai', api());
    await form();
    expect(screen.getByText("Requests use Anthropic, model claude-opus-5-5 (the instance's key).")).toBeTruthy();
    expect(screen.getByText(/Booking from a sentence sends the person's text/)).toBeTruthy();
    expect((screen.getByLabelText('AI for this organization') as HTMLSelectElement).value).toBe('instance');
    expect((screen.getByLabelText('Booking from a sentence') as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText(/Their names, such as sick leave/)).toBeTruthy();
    expect(screen.getByText(/the assistant's provider receives it/)).toBeTruthy();
    expect(screen.queryByLabelText('API key')).toBeNull();
    const table = await screen.findByRole('table');
    expect(within(table).getByText('2026-11')).toBeTruthy();
  });

  it('offers no instance key when the instance does not share it', async () => {
    renderApp(
      '/o/a/admin/ai',
      api(
        settingsOut({
          effective: { mode: 'off', provider: null, model: null },
          instance: { shares: false, ceiling: 2_000_000, allowed_base_urls: [], features: ['booking', 'setup'] },
        }),
      ),
    );
    await form();
    expect(screen.getByText('AI is off for this organization.')).toBeTruthy();
    const mode = screen.getByLabelText('AI for this organization') as HTMLSelectElement;
    expect([...mode.options].map((option) => option.value)).toEqual(['own', 'off']);
    expect(screen.queryByLabelText(/Let members connect their assistants/)).toBeNull();
    fireEvent.change(mode, { target: { value: 'own' } });
    const provider = screen.getByLabelText('Provider') as HTMLSelectElement;
    expect([...provider.options].map((option) => option.value)).toEqual(['anthropic', 'openai']);
  });

  it('saves our own key: the provider, a base URL from the list, the model, the key only when typed', async () => {
    const app = api();
    renderApp('/o/a/admin/ai', app);
    await form();
    fireEvent.change(screen.getByLabelText('AI for this organization'), { target: { value: 'own' } });
    fireEvent.change(screen.getByLabelText('Provider'), { target: { value: 'openai_compatible' } });
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'meta-llama/llama-4' } });
    fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'sk-or-key' } });
    fireEvent.click(screen.getByLabelText(/Let members connect their assistants/));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(sent(app.requests, 'PUT', PATH).map((request) => request.body)).toEqual([
      {
        mode: 'own',
        provider: 'openai_compatible',
        base_url: 'https://openrouter.ai/api/v1',
        model: 'meta-llama/llama-4',
        key: 'sk-or-key',
        setup_on: true,
        booking_on: true,
        private_types: false,
        mcp: true,
        ceiling: null,
        remove_key: false,
      },
    ]);
  });

  it('is set with a mouse, the key, the provider and its address picked from their lists', async () => {
    mouse();
    const app = api();
    renderApp('/o/a/admin/ai', app);
    await form();
    const mode = screen.getByLabelText('AI for this organization');
    expect(chosen(mode)).toBe("Use the instance's");
    await choose(mode, 'Use our own key');
    await choose(screen.getByLabelText('Provider'), 'OpenAI-compatible endpoint');
    expect(chosen(screen.getByLabelText('Base URL'))).toBe('https://openrouter.ai/api/v1');
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'meta-llama/llama-4' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(sent(app.requests, 'PUT', PATH).map((request) => request.body)).toMatchObject([
      {
        mode: 'own',
        provider: 'openai_compatible',
        base_url: 'https://openrouter.ai/api/v1',
        model: 'meta-llama/llama-4',
      },
    ]);
  });

  it('shows a stored key only as "set, ends in …"', async () => {
    renderApp(
      '/o/a/admin/ai',
      api(
        settingsOut({ mode: 'own', provider: 'anthropic', model: 'claude-opus-5-5', key_set: true, key_hint: 'wxyz' }),
      ),
    );
    await form();
    expect(screen.getByText('A key is set, ending in wxyz.')).toBeTruthy();
    expect((screen.getByLabelText('Replace the key') as HTMLInputElement).value).toBe('');
  });

  describe('off because the instance has no provider', () => {
    const unset = settingsOut({ effective: { mode: 'instance', provider: null, model: null } });
    const why = /^AI is off for this organization: the instance has no provider set up\./;

    it('says so, and leads who runs the instance to setting one up', async () => {
      const session = sessionOut({ instance_admin: true });
      renderApp('/o/a/admin/ai', api(unset, { 'GET /api/app/v1/session': () => json(session) }));
      await form();
      const said = screen.getByText(why);
      const way = within(said).getByRole('link', { name: 'Set up the instance’s AI' });
      expect(way.getAttribute('href')).toBe('/admin/ai');
      expect(screen.queryByRole('button', { name: 'Test' }), 'nothing to test').toBeNull();
    });

    it('says who can set one up, to everyone else', async () => {
      renderApp('/o/a/admin/ai', api(unset));
      await form();
      const said = screen.getByText(why);
      expect(said.textContent).toContain('An administrator of the instance can do that, or you use a key of your own.');
      expect(within(said).queryByRole('link')).toBeNull();
    });
  });

  const unshared = { ...settingsOut().instance, shares: false };
  it.each([
    ['it was switched off here', { mode: 'off', effective: { mode: 'off', provider: null, model: null } }],
    [
      'the instance stopped sharing its key',
      { mode: 'instance', effective: { mode: 'instance', provider: null, model: null }, instance: unshared },
    ],
    ['its own key can’t be used', { mode: 'own', effective: { mode: 'own', provider: null, model: null } }],
  ] as const)('only says that it is off when %s', async (_, stored) => {
    renderApp('/o/a/admin/ai', api(settingsOut(stored)));
    await form();
    expect(screen.getByText('AI is off for this organization.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Test' })).toBeNull();
  });

  it('says how "Test" went', async () => {
    renderApp(
      '/o/a/admin/ai',
      api(settingsOut(), {
        'POST /api/v1/plugins/ai/settings/test': () => json(problem(409, 'ai.not_configured'), 409),
      }),
    );
    await form();
    fireEvent.click(screen.getByRole('button', { name: 'Test' }));
    expect(await screen.findByText("AI isn't set up for this organization.")).toBeTruthy();
  });

  it("keeps the stored choice of the instance's key when the instance stops sharing it", async () => {
    const app = api(
      settingsOut({
        mode: 'instance',
        effective: { mode: 'instance', provider: null, model: null },
        instance: { shares: false, ceiling: 2_000_000, allowed_base_urls: [], features: ['booking', 'mcp', 'setup'] },
      }),
    );
    renderApp('/o/a/admin/ai', app);
    await form();
    const mode = screen.getByLabelText('AI for this organization') as HTMLSelectElement;
    expect(mode.value).toBe('instance');
    fireEvent.click(screen.getByLabelText(/Let members connect their assistants/));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(sent(app.requests, 'PUT', PATH).map((request) => (request.body as { mode: string }).mode)).toEqual([
      'instance',
    ]);
  });

  it("leaves an unchosen mode unchosen, so it follows the instance's sharing later", async () => {
    const app = api(
      settingsOut({
        effective: { mode: 'off', provider: null, model: null },
        instance: { shares: false, ceiling: 2_000_000, allowed_base_urls: [], features: ['booking', 'mcp', 'setup'] },
      }),
    );
    renderApp('/o/a/admin/ai', app);
    await form();
    fireEvent.click(screen.getByLabelText(/Let members connect their assistants/));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(sent(app.requests, 'PUT', PATH).map((request) => (request.body as { mode: string | null }).mode)).toEqual([
      null,
    ]);
  });

  it("holds a ceiling to the instance's limit on its key, and to none on our own", async () => {
    renderApp('/o/a/admin/ai', api());
    await form();
    const ceiling = screen.getByLabelText('Tokens a day per organization') as HTMLInputElement;
    expect(screen.getByText("At most 2,000,000, the instance's limit; empty uses it.")).toBeTruthy();
    expect(ceiling.max).toBe('2000000');
    fireEvent.change(screen.getByLabelText('AI for this organization'), { target: { value: 'own' } });
    expect(screen.getByText("On your own key the instance's limit doesn't apply; empty means no limit.")).toBeTruthy();
    expect(screen.queryByText(/At most/)).toBeNull();
    expect((screen.getByLabelText('Tokens a day per organization') as HTMLInputElement).max).toBe('');
  });

  it('is in German too', async () => {
    const german = sessionOut({ user: { ...sessionOut().user, locale: 'de-DE' } });
    renderApp('/o/a/admin/ai', api(settingsOut(), { 'GET /api/app/v1/session': () => json(german) }));
    await screen.findByRole('heading', { name: 'KI', level: 1 });
    await waitFor(() => expect(screen.getByLabelText('KI für diese Organisation')).toBeTruthy());
    expect(screen.getByText(/Buchen mit einem Satz sendet den Text der Person/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('KI für diese Organisation'), { target: { value: 'own' } });
    expect(screen.getByText(/Mit Ihrem eigenen Schlüssel gilt das Limit der Instanz nicht/)).toBeTruthy();
  });
});

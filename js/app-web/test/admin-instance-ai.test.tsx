/** The instance's AI: the settings, the key write-only, the environment's values read-only. */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { InstanceAiOut } from '../src/api/types';
import { me } from './account';
import { confirmPassword, onceRefused, sent } from './admin';
import { choose, mouse } from './controls';
import { type FakeRequest, type Handler, json, problem } from './fake-api';
import { apiFor, renderApp, sessionOut, statusOut } from './render';

const PATH = '/api/app/v1/instance/ai';

function aiOut(overrides: Partial<InstanceAiOut> = {}): InstanceAiOut {
  return {
    provider: 'anthropic',
    model: 'claude-opus-5-5',
    base_url: null,
    key_set: true,
    key_hint: 'wxyz',
    allowed_base_urls: ['https://openrouter.ai/api/v1'],
    features: ['booking', 'mcp', 'setup'],
    share: 'all',
    share_choice: null,
    ceiling: 2_000_000,
    throttle_booking: 20,
    throttle_setup: 5,
    fallback: false,
    private_networks: false,
    from_environment: [],
    providers: ['anthropic', 'openai', 'openai_compatible'],
    ...overrides,
  };
}

function api(routes: Record<string, Handler> = {}, ai: InstanceAiOut = aiOut()) {
  const session = sessionOut({ instance_admin: true });
  return apiFor(session, statusOut(), {
    'GET /api/v1/me': () => json({ user: { id: 'u-alice', display_name: 'Alice', groups: [] }, tenant_admin: false }),
    'GET /api/app/v1/me': () => json(me({ id: 'u-alice', email: 'alice@x.example', totp: false })),
    'GET /api/app/v1/me/identities': () => json({ items: [] }),
    'POST /api/app/v1/auth/confirm': () => json({ until: '2026-12-08T12:05:00Z' }),
    'GET /api/app/v1/instance/ai': () => json(ai),
    'GET /api/app/v1/instance/ai/models': () => json({ models: ['claude-opus-5-5', 'claude-sonnet-5-5'] }),
    'GET /api/app/v1/instance/ai/usage': () =>
      json({
        items: [
          {
            organization_id: 'o-acme',
            organization_name: 'Acme',
            month: '2026-12',
            feature: 'booking',
            requests: 1200,
            input_tokens: 345678,
            output_tokens: 9000,
            errors: 2,
          },
          {
            organization_id: null,
            organization_name: null,
            month: '2026-12',
            feature: 'test',
            requests: 1,
            input_tokens: 10,
            output_tokens: 5,
            errors: 0,
          },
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

describe("the instance's AI", () => {
  it('offers a provider another package installs, by its name', async () => {
    renderApp('/admin/ai', api({}, aiOut({ providers: ['anthropic', 'bedrock', 'openai', 'openai_compatible'] })));
    await form();
    expect(screen.getByRole('option', { name: 'bedrock' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'OpenAI-compatible endpoint' })).toBeTruthy();
  });

  it('shows the saved settings, the key only as "set, ends in …", and the use per organization', async () => {
    renderApp('/admin/ai', api());
    await form();
    expect((screen.getByLabelText('Provider') as HTMLSelectElement).value).toBe('anthropic');
    expect((screen.getByLabelText('Model') as HTMLInputElement).value).toBe('claude-opus-5-5');
    expect(screen.getByText('A key is set, ending in wxyz.')).toBeTruthy();
    expect((screen.getByLabelText('Replace the key') as HTMLInputElement).value).toBe('');
    expect(screen.getByLabelText('Remove the key')).toBeTruthy();
    expect((screen.getByLabelText('Endpoints organizations may choose') as HTMLTextAreaElement).value).toBe(
      'https://openrouter.ai/api/v1',
    );
    expect(screen.getByRole('option', { name: 'Automatic (now shared)' })).toBeTruthy();
    expect(screen.getByText("Not allowed: the server's operator can allow them.")).toBeTruthy();
    expect(screen.getByText(/the answer may then come from a model you didn't choose/)).toBeTruthy();
    const table = await screen.findByRole('table');
    expect(within(table).getByText('Acme')).toBeTruthy();
    expect(within(table).getByText('1,200')).toBeTruthy();
    expect(within(table).getByText("The instance's tests, or an organization since deleted")).toBeTruthy();
    expect(screen.getByRole('link', { name: 'What is sent and kept' }).getAttribute('href')).toContain('docs/ai.md');
  });

  it('doesn’t say how the key would be shared automatically while a choice is saved: that says how it is now', async () => {
    renderApp('/admin/ai', api({}, aiOut({ share: 'none', share_choice: 'none' })));
    await form();
    expect(screen.getByRole('option', { name: 'Automatic' })).toBeTruthy();
    expect((screen.getByLabelText("The instance's key") as HTMLSelectElement).value).toBe('none');
  });

  it('saves without the key when it is left empty, with it when typed, after a confirmation', async () => {
    const seen: FakeRequest[] = [];
    const app = api({ 'PUT /api/app/v1/instance/ai': onceRefused(() => json(aiOut()), seen) });
    renderApp('/admin/ai', app);
    fireEvent.click(await form());
    await confirmPassword();
    expect(await screen.findByText('Saved.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Replace the key'), { target: { value: 'sk-ant-new-key' } });
    fireEvent.change(screen.getByLabelText("The instance's key"), { target: { value: 'none' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent(app.requests, 'PUT', PATH)).toHaveLength(3));
    const bodies = seen.map((request) => request.body as Record<string, unknown>);
    expect(bodies[1]).toEqual({
      provider: 'anthropic',
      model: 'claude-opus-5-5',
      base_url: null,
      allowed_base_urls: ['https://openrouter.ai/api/v1'],
      features: ['setup', 'booking', 'mcp'],
      share: null,
      ceiling: 2_000_000,
      throttle_booking: 20,
      throttle_setup: 5,
      fallback: false,
      remove_key: false,
    });
    expect(bodies[2]).toMatchObject({ key: 'sk-ant-new-key', share: 'none' });
  });

  it('is set with a mouse, the provider and who may use the key picked from their lists', async () => {
    mouse();
    const app = api({ 'PUT /api/app/v1/instance/ai': () => json(aiOut()) });
    renderApp('/admin/ai', app);
    await form();
    await choose(screen.getByLabelText('Provider'), 'OpenAI');
    await choose(screen.getByLabelText("The instance's key"), 'Every organization may use it');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Booking from a sentence' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(sent(app.requests, 'PUT', PATH).map((request) => request.body)).toMatchObject([
      { provider: 'openai', share: 'all', features: ['setup', 'mcp'] },
    ]);
  });

  it('shows what the environment sets read-only, and leaves it out of the save', async () => {
    const app = api(
      { 'PUT /api/app/v1/instance/ai': () => json(aiOut()) },
      aiOut({ from_environment: ['key', 'model', 'private_networks', 'provider'], private_networks: true }),
    );
    renderApp('/admin/ai', app);
    await form();
    expect(screen.getByText(/The server's environment sets some of these settings/)).toBeTruthy();
    expect((screen.getByLabelText('Provider') as HTMLSelectElement).disabled).toBe(true);
    expect((screen.getByLabelText('Model') as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByLabelText('Replace the key')).toBeNull();
    expect(screen.getByText(/A key is set, ending in wxyz. Set by the server's environment./)).toBeTruthy();
    expect(screen.getByText("Allowed by the server's operator.")).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent(app.requests, 'PUT', PATH)).toHaveLength(1));
    const [body] = sent(app.requests, 'PUT', PATH).map((request) => request.body as Record<string, unknown>);
    expect(body).not.toHaveProperty('provider');
    expect(body).not.toHaveProperty('model');
    expect(body).not.toHaveProperty('key');
  });

  it('says how "Test" went: the model and time, or the refusal with the provider’s words', async () => {
    let calls = 0;
    const app = api({
      'POST /api/app/v1/instance/ai/test': () => {
        calls += 1;
        return calls === 1
          ? json({ ok: true, model: 'claude-opus-5-5', latency_ms: 812 })
          : json(problem(502, 'ai.key_refused', { params: { message: 'invalid x-api-key' } }), 502);
      },
    });
    renderApp('/admin/ai', app);
    await form();
    fireEvent.click(screen.getByRole('button', { name: 'Test' }));
    expect(await screen.findByText('The provider answered in 812 ms (model claude-opus-5-5).')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Test' }));
    expect(await screen.findByText('The AI provider refused the key.')).toBeTruthy();
    expect(screen.getByText('The provider said: invalid x-api-key')).toBeTruthy();
  });

  it('removes the saved settings after asking', async () => {
    const app = api({ 'DELETE /api/app/v1/instance/ai': () => new Response(null, { status: 204 }) });
    renderApp('/admin/ai', app);
    await form();
    fireEvent.click(screen.getByRole('button', { name: 'Remove the settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Yes, remove the AI settings and key' }));
    await waitFor(() => expect(sent(app.requests, 'DELETE', PATH)).toHaveLength(1));
    expect(await screen.findByText('The AI settings were removed.')).toBeTruthy();
  });

  it('is in German too', async () => {
    const german = sessionOut({ instance_admin: true, user: { ...sessionOut().user, locale: 'de-DE' } });
    renderApp('/admin/ai', api({ 'GET /api/app/v1/session': () => json(german) }));
    await screen.findByRole('heading', { name: 'KI', level: 1 });
    expect(await screen.findByText('Ein Schlüssel ist festgelegt, er endet auf wxyz.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Testen' })).toBeTruthy();
  });
});

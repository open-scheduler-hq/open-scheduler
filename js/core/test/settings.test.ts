import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApiClient } from '../src/api/client';
import { createTranslator } from '../src/i18n';
import { createRegistry, type SettingsPanelContext, type SettingsPanelContribution } from '../src/registry';
import { mountSettingsPanel } from '../src/registry/settings';

/** Enough of an element for a panel: children it can add, and `replaceChildren`, which empties it. */
function element() {
  const children: unknown[] = [];
  return {
    children,
    append(...nodes: unknown[]) {
      children.push(...nodes);
    },
    replaceChildren(...nodes: unknown[]) {
      children.splice(0, children.length, ...nodes);
    },
  };
}

type FakeElement = ReturnType<typeof element>;

const context: SettingsPanelContext = {
  client: createApiClient({ baseUrl: 'https://api.example.test' }),
  translator: createTranslator('en'),
  locale: 'en',
};

function panel(overrides: Partial<SettingsPanelContribution> = {}): SettingsPanelContribution {
  return {
    id: 'demo.tenant',
    plugin: 'demo',
    scope: 'tenant',
    title: 'demo.settings.title',
    mount(target) {
      (target as unknown as FakeElement).append('the panel');
    },
    ...overrides,
  };
}

describe('settings panels', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('are a point of the registry, filtered by the server plugin they require', () => {
    const registry = createRegistry();
    registry.add('settingsPanels', panel());
    registry.add('settingsPanels', panel({ id: 'lab.user', plugin: 'lab', scope: 'user', requires: 'lab' }));
    expect(registry.list('settingsPanels').map((p) => p.id)).toEqual(['demo.tenant']);
    expect(registry.list('settingsPanels', new Set(['lab'])).map((p) => p.id)).toEqual(['demo.tenant', 'lab.user']);
  });

  it('mount into an element with the context, and unmount once, through their cleanup', () => {
    const registry = createRegistry();
    const target = element();
    const cleanup = vi.fn();
    const mount = vi.fn((into: HTMLElement) => {
      (into as unknown as FakeElement).append('the panel');
      return cleanup;
    });
    const unmount = mountSettingsPanel(registry, panel({ mount }), target as unknown as HTMLElement, context);
    expect(mount).toHaveBeenCalledWith(target, context);
    expect(target.children).toEqual(['the panel']);
    unmount();
    unmount();
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(target.children).toEqual([]);
  });

  it('leave the element empty when mounting throws, logged once', () => {
    const registry = createRegistry();
    const target = element();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const broken = panel({
      mount(into) {
        (into as unknown as FakeElement).append('half');
        throw new Error('boom');
      },
    });
    const unmount = mountSettingsPanel(registry, broken, target as unknown as HTMLElement, context);
    expect(target.children).toEqual([]);
    mountSettingsPanel(registry, broken, element() as unknown as HTMLElement, context);
    expect(error).toHaveBeenCalledTimes(1);
    unmount();
  });

  it('survive a cleanup that throws', () => {
    const registry = createRegistry();
    const target = element();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const unmount = mountSettingsPanel(
      registry,
      panel({
        mount() {
          return () => {
            throw new Error('cleanup failed');
          };
        },
      }),
      target as unknown as HTMLElement,
      context,
    );
    expect(() => unmount()).not.toThrow();
    expect(target.children).toEqual([]);
  });
});

// @vitest-environment happy-dom

import { act, createElement, createRef, type ReactElement, StrictMode } from 'react';
import { createRoot, hydrateRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Balances, BookingForm, BookingList, Timeline } from '../src/index';

// The elements stay out: the tests look at the bare tags React makes and what the components set on them.
vi.mock('@open-scheduler/elements', () => ({}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('component() (M5 spec §17)', () => {
  let container: HTMLElement;
  let root: Root | undefined;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
  });

  afterEach(() => {
    act(() => root?.unmount());
    root = undefined;
    document.body.replaceChildren();
  });

  function render(element: ReactElement): HTMLElement {
    act(() => {
      root ??= createRoot(container);
      root.render(element);
    });
    const tag = container.firstElementChild;
    if (!(tag instanceof HTMLElement)) throw new Error('nothing rendered');
    return tag;
  }

  it('renders the tag with each attribute prop in kebab case, as text', () => {
    const element = render(
      createElement(Timeline, {
        apiBase: '/s',
        workspace: 'w',
        locale: 'de',
        live: false,
        utilization: true,
        confirmMoves: true,
        deletable: false,
      }),
    );
    expect(element.tagName).toBe('OS-TIMELINE');
    expect(element.getAttribute('api-base')).toBe('/s');
    expect(element.getAttribute('workspace')).toBe('w');
    expect(element.getAttribute('locale')).toBe('de');
    expect(element.getAttribute('live')).toBe('false');
    expect(element.getAttribute('utilization')).toBe('true');
    expect([element.getAttribute('confirm-moves'), element.getAttribute('deletable')]).toEqual(['true', 'false']);
  });

  it('passes utilization as percent or left, and the list’s overdue status', () => {
    const timeline = render(createElement(Timeline, { apiBase: '/s', workspace: 'w', utilization: 'left' }));
    expect(timeline.getAttribute('utilization')).toBe('left');
    const list = render(createElement(BookingList, { apiBase: '/s', workspace: 'w', status: 'overdue' }));
    expect(list.getAttribute('status')).toBe('overdue');
  });

  it('passes the timeline’s resources as a comma list', () => {
    const element = render(createElement(Timeline, { apiBase: '/s', workspace: 'w', resources: ['r1', 'r2'] }));
    expect(element.getAttribute('resources')).toBe('r1,r2');
  });

  it('passes the list’s sort as a comma list', () => {
    const list = render(createElement(BookingList, { apiBase: '/s', workspace: 'w', sort: ['typeName', 'resources'] }));
    expect(list.getAttribute('sort')).toBe('typeName,resources');
  });

  it('passes Balances its props: attributes in kebab case, getHeaders and registry as properties', () => {
    const registry = { list: () => [] } as never;
    const headers = () => ({ Authorization: 'Bearer t' });
    const element = render(
      createElement(Balances, {
        apiBase: '/s',
        workspace: 'w',
        resource: 'r',
        date: '2028-02-01',
        locale: 'de',
        theme: 'dark',
        credentials: 'include',
        live: false,
        bridgeDays: 'off',
        limit: 6,
        getHeaders: headers,
        registry,
      }),
    );
    expect(element.tagName).toBe('OS-BALANCES');
    const attributes = Object.fromEntries([...element.attributes].map((a) => [a.name, a.value]));
    expect(attributes).toEqual({
      'api-base': '/s',
      workspace: 'w',
      resource: 'r',
      date: '2028-02-01',
      locale: 'de',
      theme: 'dark',
      credentials: 'include',
      live: 'false',
      'bridge-days': 'off',
      limit: '6',
    });
    expect(typeof (element as unknown as { getHeaders: unknown }).getHeaders).toBe('function');
    expect((element as unknown as { registry: unknown }).registry).toBe(registry);
  });

  it('removes an attribute whose prop goes away, or becomes undefined or null', () => {
    render(createElement(Timeline, { apiBase: '/s', locale: 'de', timeZone: 'Europe/Berlin', view: 'week' }));
    const element = render(createElement(Timeline, { apiBase: '/s', timeZone: undefined, view: null as never }));
    expect(element.hasAttribute('locale')).toBe(false);
    expect(element.hasAttribute('time-zone')).toBe(false);
    expect(element.hasAttribute('view')).toBe(false);
    expect(element.getAttribute('api-base')).toBe('/s');
  });

  it('sets objects as properties, not attributes, and clears one whose prop goes away', () => {
    const registry = { plugins: [] } as never;
    const getHeaders = () => ({ Authorization: 'Bearer t' });
    const element = render(createElement(Timeline, { registry, getHeaders })) as HTMLElement & Record<string, unknown>;
    expect(element.registry).toBe(registry);
    expect((element.getHeaders as () => unknown)()).toEqual({ Authorization: 'Bearer t' }); // one stable function
    expect(element.hasAttribute('registry')).toBe(false);
    expect(element.hasAttribute('get-headers')).toBe(false);
    render(createElement(Timeline, { getHeaders }));
    expect(element.registry).toBeUndefined();
  });

  it('hears the element’s events through on<Name>, with their detail', () => {
    const saved = vi.fn();
    const closed = vi.fn();
    const element = render(createElement(BookingForm, { workspace: 'w', onBookingSaved: saved, onClose: closed }));
    const detail = { booking: { id: 'b' }, warnings: [], created: true };
    element.dispatchEvent(new CustomEvent('os-booking-saved', { detail, bubbles: true, composed: true }));
    element.dispatchEvent(new CustomEvent('os-close', { detail: {} }));
    expect(saved).toHaveBeenCalledOnce();
    const [event] = saved.mock.calls[0] ?? [];
    expect((event as CustomEvent).detail).toBe(detail);
    expect(closed).toHaveBeenCalledOnce();
  });

  it('calls the latest callback once when its identity changes, and stops when the prop goes away', () => {
    const first = vi.fn();
    const second = vi.fn();
    render(createElement(Timeline, { onBookingSaved: first }));
    const element = render(createElement(Timeline, { onBookingSaved: second }));
    element.dispatchEvent(new CustomEvent('os-booking-saved', { detail: {} }));
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledOnce();
    render(createElement(Timeline, {}));
    element.dispatchEvent(new CustomEvent('os-booking-saved', { detail: {} }));
    expect(second).toHaveBeenCalledOnce();
  });

  it('stops listening once unmounted', () => {
    const saved = vi.fn();
    const element = render(createElement(Timeline, { onBookingSaved: saved }));
    act(() => root?.unmount());
    root = undefined;
    element.dispatchEvent(new CustomEvent('os-booking-saved', { detail: {} }));
    expect(saved).not.toHaveBeenCalled();
  });

  it('gives the element as its ref', () => {
    const ref = createRef<HTMLElement>();
    const element = render(createElement(Timeline, { ref, workspace: 'w' }));
    expect(ref.current).toBe(element);
  });

  it('listens once under StrictMode’s double effects', () => {
    const saved = vi.fn();
    const element = render(createElement(StrictMode, null, createElement(Timeline, { onBookingSaved: saved })));
    element.dispatchEvent(new CustomEvent('os-booking-saved', { detail: {} }));
    expect(saved).toHaveBeenCalledOnce();
  });

  it('passes className, style and id through', () => {
    const element = render(
      createElement(Timeline, { id: 'plan', className: 'wide tall', style: { height: '400px' }, workspace: 'w' }),
    );
    expect(element.id).toBe('plan');
    expect(element.className).toBe('wide tall');
    expect(element.style.height).toBe('400px');
  });

  it('hydrates the server’s markup without a warning, then sets the attributes', () => {
    const props = { apiBase: '/s', workspace: 'w', className: 'plan' };
    container.innerHTML = renderToString(createElement(Timeline, props));
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const warnings = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      act(() => {
        root = hydrateRoot(container, createElement(Timeline, props));
      });
      expect(errors).not.toHaveBeenCalled();
      expect(warnings).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
      warnings.mockRestore();
    }
    expect(container.firstElementChild?.getAttribute('api-base')).toBe('/s');
  });
});

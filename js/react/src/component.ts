'use client';
/**
 * A React component for one of our elements (M5 spec §17), with no JSX and none of React 19's own custom-element
 * handling, so React 18 behaves the same. It renders the bare tag, which is all the server writes, so hydration
 * matches. In the browser a layout effect then sets the attributes (diffed against the last render), the properties
 * and one listener per event; an effect imports the element, after the attributes are set.
 */
import {
  createElement,
  type ForwardRefExoticComponent,
  forwardRef,
  type Ref,
  type RefAttributes,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  version,
} from 'react';

/** Props that go on the element as React has them. */
const PASSED = new Set(['id', 'className', 'style', 'children']);

/**
 * The prop that writes a custom element's `class`: React 19 maps `className` to it, while React 18 writes custom
 * elements' props as attributes under their own names, so `className` would land as an attribute `classname`
 * (review I3).
 */
const CLASS = Number.parseInt(version, 10) >= 19 ? 'className' : 'class';

/** A layout effect in the browser; on the server nothing runs, and React wants no layout effect there. */
const useBrowserLayoutEffect = typeof document === 'undefined' ? useEffect : useLayoutEffect;

/** `apiBase` → `api-base`. */
function kebab(name: string): string {
  return name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}

/** `onBookingSaved` → `os-booking-saved`; nothing for a prop that isn't `on<Name>`. */
function eventOf(prop: string): string | undefined {
  const name = /^on([A-Z][A-Za-z]*)$/.exec(prop)?.[1];
  return name ? `os${kebab(name)}` : undefined;
}

interface Synced {
  node: HTMLElement | null;
  attributes: Map<string, string>;
  /** The properties set on the element, with the value each was last set to. */
  properties: Map<string, unknown>;
  callbacks: Map<string, (event: Event) => void>;
  /** The last `getHeaders` the props gave, which the element's stable one calls. */
  getHeaders: ((...args: unknown[]) => unknown) | undefined;
  listeners: Map<string, EventListener>;
}

/**
 * The component for `tag`. `load` imports the module that defines the element (in the browser only, once mounted);
 * `properties` are the props set as the element's properties rather than attributes.
 */
export function component<P extends object>(
  tag: string,
  load: () => Promise<unknown>,
  properties: readonly string[],
): ForwardRefExoticComponent<P & RefAttributes<HTMLElement>> {
  const owned = new Set(properties);
  // A factory by design: each component is made once, at module level, for its tag.
  // biome-ignore lint/correctness/noComponentHookFactories: called at module level only, once per element
  const Component = forwardRef<HTMLElement, P>(function OpenSchedulerElement(props, forwarded) {
    const synced = useRef<Synced>({
      node: null,
      attributes: new Map(),
      properties: new Map(),
      callbacks: new Map(),
      getHeaders: undefined,
      listeners: new Map(),
    });
    // The element's `getHeaders`: one function for the component's life, calling the latest the props gave, so a new
    // inline function on each render doesn't make the element read again (review I2).
    const getHeaders = useRef((...args: unknown[]) => synced.current.getHeaders?.(...args)).current;
    const all = props as Record<string, unknown>;

    const ref = useCallback(
      (node: HTMLElement | null) => {
        if (node) synced.current.node = node;
        setRef(forwarded, node);
      },
      [forwarded],
    );

    useBrowserLayoutEffect(() => {
      const state = synced.current;
      const node = state.node;
      if (!node) return;
      const element = node as unknown as Record<string, unknown>;
      const attributes = new Map<string, string>();
      const given = new Set<string>();
      const callbacks = new Map<string, (event: Event) => void>();
      for (const [key, value] of Object.entries(all)) {
        if (PASSED.has(key)) continue;
        const event = eventOf(key);
        if (event) {
          if (typeof value === 'function') callbacks.set(event, value as (event: Event) => void);
        } else if (owned.has(key)) {
          given.add(key);
          if (key === 'getHeaders')
            state.getHeaders = typeof value === 'function' ? (value as () => unknown) : undefined;
          setProperty(
            element,
            state.properties,
            key,
            key === 'getHeaders' && typeof value === 'function' ? getHeaders : value,
          );
        } else if (value !== undefined && value !== null) {
          attributes.set(kebab(key), String(value));
        }
      }
      for (const name of state.attributes.keys()) if (!attributes.has(name)) node.removeAttribute(name);
      for (const [name, value] of attributes) if (node.getAttribute(name) !== value) node.setAttribute(name, value);
      for (const key of [...state.properties.keys()]) {
        if (given.has(key)) continue;
        if (key === 'getHeaders') state.getHeaders = undefined;
        setProperty(element, state.properties, key, undefined);
      }
      state.attributes = attributes;
      state.callbacks = callbacks;
      for (const [name, listener] of state.listeners) {
        if (callbacks.has(name)) continue;
        node.removeEventListener(name, listener);
        state.listeners.delete(name);
      }
      for (const name of callbacks.keys()) {
        if (state.listeners.has(name)) continue;
        // One listener per event: it calls whichever callback the last render gave.
        const listener = (event: Event) => synced.current.callbacks.get(name)?.(event);
        node.addEventListener(name, listener);
        state.listeners.set(name, listener);
      }
    });

    // Unmounted (and between StrictMode's double effects): no listener stays; the next sync adds them again.
    useBrowserLayoutEffect(
      () => () => {
        const state = synced.current;
        for (const [name, listener] of state.listeners) state.node?.removeEventListener(name, listener);
        state.listeners.clear();
      },
      [],
    );

    useEffect(() => {
      load().catch((error: unknown) => console.error(`@open-scheduler/react: <${tag}> failed to load`, error));
    }, []);

    return createElement(tag, { ref, id: all.id, [CLASS]: all.className, style: all.style });
  });
  Component.displayName = tag;
  return Component as unknown as ForwardRefExoticComponent<P & RefAttributes<HTMLElement>>;
}

/**
 * Sets a property when its prop changed since it was last set, compared with that prop, not with the element's getter
 * (which may answer a copy or a default): a re-render with the same props sets nothing, so it neither reloads a view
 * nor undoes what the user picked or typed (review I2). An undefined or null prop leaves the element's own value
 * alone, unless the property was set before: then it's reset once.
 */
function setProperty(element: Record<string, unknown>, set: Map<string, unknown>, key: string, value: unknown): void {
  if (value === undefined || value === null) {
    if (!set.has(key)) return;
    set.delete(key);
    element[key] = value;
    return;
  }
  if (set.has(key) && Object.is(set.get(key), value)) return;
  set.set(key, value);
  element[key] = value;
}

function setRef(ref: Ref<HTMLElement> | undefined, node: HTMLElement | null): void {
  if (typeof ref === 'function') ref(node);
  else if (ref) (ref as { current: HTMLElement | null }).current = node;
}

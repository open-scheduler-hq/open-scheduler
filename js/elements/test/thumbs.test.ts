// @vitest-environment happy-dom
/** The booking form's thumbnails (part E plan decision 19): fetched when a row first shows, never a list at once. */
import { describe, expect, it, vi } from 'vitest';
import { type SeenObserver, Thumbnails } from '../src/form/thumbs';

function fakeObserver() {
  let notify: (entries: { target: Element; isIntersecting: boolean }[]) => void = () => {};
  const watched = new Set<Element>();
  const observer: SeenObserver = {
    observe: (element) => watched.add(element),
    unobserve: (element) => watched.delete(element),
    disconnect: () => watched.clear(),
  };
  return {
    watched,
    make: (callback: typeof notify) => {
      notify = callback;
      return observer;
    },
    show: (...targets: Element[]) => notify(targets.map((target) => ({ target, isIntersecting: true }))),
  };
}

function cache(unsupported = false) {
  return { unsupported, url: vi.fn(async (id: string) => (id === 'missing' ? null : `blob:${id}`)) };
}

function row(): HTMLElement {
  const element = document.createElement('label');
  element.append(document.createElement('input'), document.createElement('span'));
  return element;
}

describe('Thumbnails', () => {
  it('fetches a row picture only when the row first shows', async () => {
    const images = cache();
    const seen = fakeObserver();
    const thumbs = new Thumbnails(images, seen.make);
    const rows = [row(), row(), row()];
    rows.forEach((element, index) => {
      thumbs.add(element, `f${index}`);
    });
    expect(images.url).not.toHaveBeenCalled();
    seen.show(rows[1] as HTMLElement);
    await vi.waitFor(() => expect(rows[1]?.querySelector('img')?.getAttribute('src')).toBe('blob:f1'));
    expect(images.url.mock.calls).toEqual([['f1']]);
    const img = rows[1]?.querySelector('img') as HTMLImageElement;
    expect([img.className, img.alt, img.hidden]).toEqual(['os-picker-thumb', '', false]);
    expect(rows[1]?.firstElementChild?.nextElementSibling).toBe(img); // after the box, before the name
    expect(seen.watched.has(rows[1] as HTMLElement)).toBe(false);
    seen.show(rows[1] as HTMLElement);
    expect(images.url).toHaveBeenCalledTimes(1);
  });

  it('shows nothing for a picture that is missing', async () => {
    const images = cache();
    const seen = fakeObserver();
    const thumbs = new Thumbnails(images, seen.make);
    const element = row();
    thumbs.add(element, 'missing');
    seen.show(element);
    await vi.waitFor(() => expect(images.url).toHaveBeenCalled());
    await Promise.resolve();
    expect((element.querySelector('img') as HTMLImageElement | null)?.hidden ?? true).toBe(true);
  });

  it('fetches nothing from a server without files, or without an observer', () => {
    const images = cache(true);
    const seen = fakeObserver();
    const thumbs = new Thumbnails(images, seen.make);
    thumbs.add(row(), 'f1');
    expect(seen.watched.size).toBe(0);
    const blind = new Thumbnails(cache(), undefined);
    blind.add(row(), 'f1');
    expect(images.url).not.toHaveBeenCalled();
  });

  it('stops watching on dispose', () => {
    const seen = fakeObserver();
    const thumbs = new Thumbnails(cache(), seen.make);
    thumbs.add(row(), 'f1');
    thumbs.dispose();
    expect(seen.watched.size).toBe(0);
  });
});

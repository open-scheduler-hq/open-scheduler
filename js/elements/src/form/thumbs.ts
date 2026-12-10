/**
 * Thumbnails in the booking form's resource list (M8 spec §6.1; part E plan decision 19): a row's picture is fetched
 * when the row first shows, through the form's `ImageCache`, so a long catalogue never loads at once. Without an
 * `IntersectionObserver`, or from a server without files, nothing is fetched.
 */
import type { ImageCache } from '@open-scheduler/core';

/** What an `IntersectionObserver` does here; tests pass a fake. */
export interface SeenObserver {
  observe(element: Element): void;
  unobserve(element: Element): void;
  disconnect(): void;
}

export type MakeObserver = (
  callback: (entries: readonly { target: Element; isIntersecting: boolean }[]) => void,
) => SeenObserver;

export const browserObserver: MakeObserver | undefined =
  typeof IntersectionObserver === 'undefined' ? undefined : (callback) => new IntersectionObserver(callback);

type Pictures = Pick<ImageCache, 'url' | 'unsupported'>;

export class Thumbnails {
  readonly #images: Pictures;
  readonly #observer: SeenObserver | undefined;
  readonly #wanted = new Map<Element, string>();

  constructor(images: Pictures, makeObserver: MakeObserver | undefined = browserObserver) {
    this.#images = images;
    this.#observer = makeObserver?.((entries) => {
      for (const entry of entries) if (entry.isIntersecting) this.#show(entry.target);
    });
  }

  /** Shows `fileId`'s picture in `row`, after its first child (the check box), once the row shows. */
  add(row: HTMLElement, fileId: string): void {
    if (!this.#observer || this.#images.unsupported) return;
    this.#wanted.set(row, fileId);
    this.#observer.observe(row);
  }

  #show(row: Element): void {
    const fileId = this.#wanted.get(row);
    if (fileId === undefined) return;
    this.#wanted.delete(row);
    this.#observer?.unobserve(row);
    const img = row.ownerDocument.createElement('img');
    img.className = 'os-picker-thumb';
    img.alt = '';
    img.hidden = true;
    row.firstElementChild?.after(img);
    void this.#images.url(fileId).then((url) => {
      if (url === null) return;
      img.src = url;
      img.hidden = false;
    });
  }

  dispose(): void {
    this.#observer?.disconnect();
    this.#wanted.clear();
  }
}

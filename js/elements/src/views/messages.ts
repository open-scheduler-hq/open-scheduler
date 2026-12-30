/**
 * What a view tells the user and the page (M5 spec §2.2): toasts, the "offline" mark, a refused edit or a failure with
 * its translated message and its event, and the server's warnings. Shared by the views.
 */
import type { Failure, Problem, Translator, Warning } from '@open-scheduler/core';
import { emit } from '../events';
import { type ToastKind, Toasts } from '../toast';

export class ViewMessages {
  readonly #element: HTMLElement;
  readonly #toasts: Toasts;
  readonly #offline: HTMLDivElement;
  readonly #translator: (type?: string) => Translator;
  /** The last read that failed was of what the view doesn't have: it's over once the reader is back at what it has. */
  #elsewhere = false;
  /** What the view has couldn't be read again: it may be out of date, until a read works. */
  #stale = false;
  /** The utilization's strip couldn't be read: over once it can be, or it is off. A read of the bookings says nothing. */
  #strip = false;

  /**
   * Puts the offline mark and the toasts into `root`, after what it holds; `element` sends the events. `translator`:
   * the view's, or the one for a booking type's times (`ViewPlugins.wordsFor`).
   */
  constructor(element: HTMLElement, root: ShadowRoot, translator: (type?: string) => Translator) {
    this.#element = element;
    this.#translator = translator;
    this.#offline = element.ownerDocument.createElement('div');
    this.#offline.className = 'os-offline';
    this.#offline.setAttribute('role', 'status');
    this.#offline.hidden = true;
    root.append(this.#offline);
    this.#toasts = new Toasts(root);
  }

  #t(code: string, params?: Record<string, unknown>): string {
    return this.#translator().t(code, params);
  }

  /** A plugin's toast; a kind it doesn't know is `info`. */
  toast(message: unknown, kind: unknown): void {
    const shown: ToastKind = kind === 'warning' || kind === 'error' ? kind : 'info';
    this.#toasts.show(String(message), { kind: shown, closeLabel: this.#t('ui.close') });
  }

  /** A plugin's action failed (it's logged): the user is told something went wrong. */
  actionFailed = (): void => {
    this.toast(this.#t('unknown'), 'error');
  };

  /** The server accepted a booking of `type`, with warnings: one toast for them all, each text once. */
  warned(warnings: readonly Warning[], type?: string): void {
    if (warnings.length === 0) return;
    const { t } = this.#translator(type);
    const text = [...new Set(warnings.map((warning) => t(warning.code, warning.params)))].join('\n');
    this.#toasts.show(text, { kind: 'warning', closeLabel: this.#t('ui.close') });
  }

  /**
   * The server refused an edit of a booking of `type`, or it failed: `os-booking-rejected`, and the message where the
   * page doesn't say it (the view reloads if it says).
   */
  refused(failure: Failure, type?: string): void {
    this.#fail('os-booking-rejected', failure.problem, type);
  }

  /**
   * Something else failed, e.g. a load or the stream: `os-error`, and the message where the page doesn't say it.
   * `elsewhere`: a load of what the view doesn't have, which leaves what it has as good as it was.
   */
  failed(problem: Problem, elsewhere = false): void {
    if (!elsewhere) this.#stale = true;
    this.#elsewhere = elsewhere && !this.#stale;
    this.#fail('os-error', problem);
  }

  /** The view has read what it shows: `os-loaded`, for a page that says a failed load itself. */
  loaded(): void {
    this.#elsewhere = this.#stale = false;
    this.#tellLoaded();
  }

  /** The utilization, which the view reads apart from the bookings, couldn't be read: `os-error` as well. */
  stripFailed(problem: Problem): void {
    this.#strip = true;
    this.#fail('os-error', problem);
  }

  /** The utilization was read, or its strip is off: `os-loaded` if it had failed, and nothing else has. */
  stripOver(): void {
    if (!this.#strip) return;
    this.#strip = false;
    this.#tellLoaded();
  }

  /** The reader is at what the view has, so it reads nothing: a failed load of anything else is over. */
  back(): void {
    if (this.#elsewhere) this.loaded();
  }

  /** The "offline" mark, in the view's language; its title says what it means. */
  offline(on: boolean): void {
    this.#offline.textContent = this.#t('ui.offline');
    this.#offline.title = this.#t('ui.offline_detail');
    this.#offline.hidden = !on;
  }

  /** The language changed: the mark, if it shows, in the new one. */
  retext(): void {
    if (!this.#offline.hidden) this.offline(true);
  }

  clear(): void {
    this.#toasts.clear();
  }

  /** Once nothing that failed is left: the page takes back all it said with it. */
  #tellLoaded(): void {
    if (!this.#strip && !this.#stale && !this.#elsewhere) emit(this.#element, 'os-loaded', {});
  }

  #fail(event: 'os-booking-rejected' | 'os-error', problem: Problem, type?: string): void {
    const message = this.#translator(type).formatProblem(problem);
    const { defaultPrevented } = emit(this.#element, event, { problem, message }, { cancelable: true });
    if (!defaultPrevented) this.#toasts.show(message, { kind: 'error', closeLabel: this.#t('ui.close') });
  }
}

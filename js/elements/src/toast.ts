/**
 * Short messages over the timeline: warnings after a save, the reason a change was refused. Text is set with
 * `textContent`, so nothing in a message (a resource name, a server detail) is ever read as HTML.
 */
export type ToastKind = 'info' | 'warning' | 'error';

export interface ToastOptions {
  kind: ToastKind;
  /** The close button's accessible name, in the current language. */
  closeLabel: string;
  /** Milliseconds before it closes by itself. */
  timeout?: number;
}

const TIMEOUTS: Record<ToastKind, number> = { info: 5000, warning: 8000, error: 10000 };

export class Toasts {
  readonly element: HTMLElement;
  readonly #timers = new Map<HTMLElement, ReturnType<typeof setTimeout>>();

  constructor(root: ShadowRoot | HTMLElement) {
    const document = root.ownerDocument ?? globalThis.document;
    this.element = document.createElement('div');
    this.element.className = 'os-toasts';
    this.element.setAttribute('aria-live', 'polite');
    root.append(this.element);
  }

  show(text: string, options: ToastOptions): HTMLElement {
    const document = this.element.ownerDocument;
    const toast = document.createElement('div');
    toast.className = `os-toast os-toast-${options.kind}`;
    toast.setAttribute('role', options.kind === 'error' ? 'alert' : 'status');
    const message = document.createElement('span');
    message.className = 'os-toast-text';
    message.textContent = text;
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'os-toast-close';
    close.setAttribute('aria-label', options.closeLabel);
    close.textContent = '×';
    close.addEventListener('click', () => this.#remove(toast));
    toast.append(message, close);
    this.element.append(toast);
    this.#timers.set(
      toast,
      setTimeout(() => this.#remove(toast), options.timeout ?? TIMEOUTS[options.kind]),
    );
    return toast;
  }

  clear(): void {
    for (const toast of [...this.#timers.keys()]) this.#remove(toast);
  }

  #remove(toast: HTMLElement): void {
    clearTimeout(this.#timers.get(toast));
    this.#timers.delete(toast);
    toast.remove();
  }
}

/**
 * A view context for testing UI plugins (M4 spec §10.2): the real API client over a fake server, the real translator,
 * and the element's real dialog in a shadow root, so a test drives the dialog as a user would.
 */
import {
  createApiClient,
  createTranslator,
  type Locale,
  type ToastKind,
  type ViewContext,
  type Workspace,
} from '@open-scheduler/core';
import { openDialog } from '../src/dialog';

/** Where the fake server's API is mounted. */
export const API_BASE = 'https://scheduler.example/api';

export interface FakeViewOptions {
  /** Answers each request the client sends. */
  readonly serve: (request: Request) => Response | Promise<Response>;
  readonly locale?: Locale;
  /** The zone the view shows times in; undefined, the browser's. */
  readonly timeZone?: string;
  /** The workspace as the last load gave it; undefined before the first load and after a failed one. */
  readonly workspace?: Workspace;
  /** What the user may do in the workspace. Default: nothing. */
  readonly actions?: ViewContext['actions'];
  /** The range shown; null for a view without one. Default: the week of 2026-12-14. */
  readonly range?: ViewContext['range'];
}

export interface FakeView {
  readonly ctx: ViewContext;
  /** Every request the client sent, in order (copies: their bodies can be read). */
  readonly requests: Request[];
  /** Every toast: its message and kind. */
  readonly toasts: (readonly [string, ToastKind | undefined])[];
  /** Where the dialogs open. */
  readonly root: ShadowRoot;
}

/** A view of workspace `w1` from 2026-12-14 to 2026-12-21 (UTC). */
export function fakeView(options: FakeViewOptions): FakeView {
  const requests: Request[] = [];
  const toasts: (readonly [string, ToastKind | undefined])[] = [];
  const host = document.createElement('div');
  document.body.append(host);
  const root = host.attachShadow({ mode: 'open' });
  const translator = createTranslator(
    options.locale ?? 'en',
    options.timeZone === undefined ? {} : { timeZone: options.timeZone },
  );
  const client = createApiClient({
    baseUrl: API_BASE,
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      requests.push(request.clone());
      return options.serve(request);
    },
  });
  const ctx: ViewContext = {
    workspaceId: 'w1',
    workspace: options.workspace,
    actions: options.actions ?? [],
    range:
      options.range === undefined
        ? { start: new Date('2026-12-14T00:00:00Z'), end: new Date('2026-12-21T00:00:00Z') }
        : options.range,
    client,
    translator,
    t: (code, params) => translator.t(code, params),
    toast: (message, kind) => {
      toasts.push([message, kind]);
    },
    dialog: (dialog) => openDialog(root, dialog),
    reload: async () => undefined,
  };
  return { ctx, requests, toasts, root };
}

/** A JSON answer, as `application/problem+json` from 400 on. */
export function json(body: unknown, status = 200): Response {
  const type = status >= 400 ? 'application/problem+json' : 'application/json';
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': type } });
}

/** `response`, as if fetched from `url` (a fetch double's answers have none). */
export function from(url: string, response: Response): Response {
  Object.defineProperty(response, 'url', { value: url });
  return response;
}

/** The dialog open in `root`; it fails when there is none. */
export function openedDialog(root: ShadowRoot): HTMLDialogElement {
  const dialog = root.querySelector('dialog');
  if (!dialog?.open) throw new Error('no open dialog');
  return dialog;
}

/** The button of the open dialog whose text is `text`, in its body or its row of buttons. */
export function button(root: ShadowRoot, text: string): HTMLButtonElement {
  const found = [...openedDialog(root).querySelectorAll('button')].find((b) => b.textContent === text);
  if (!found) throw new Error(`no button "${text}"`);
  return found;
}

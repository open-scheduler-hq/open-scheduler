/**
 * A fake of both APIs that fakes only what exists: a handler, a request and a query
 * name must be an operation of the app's or the library's OpenAPI document, and a problem's code one the app
 * (`errors.CODES`) or the library (core's catalog) answers with. Anything else throws, so a test can't pass against an
 * API that isn't there.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Problem } from '@open-scheduler/core';

const ROOT = join(import.meta.dirname, '..', '..', '..');

interface Operation {
  method: string;
  template: string;
  pattern: RegExp;
  names: string[];
  query: Set<string>;
}

interface Document {
  paths: Record<string, Record<string, { parameters?: { name: string; in: string }[] }>>;
}

const METHODS = ['get', 'put', 'post', 'delete', 'patch', 'head', 'options'];

function operations(file: string, mount: string): Operation[] {
  const document = JSON.parse(readFileSync(join(ROOT, file), 'utf8')) as Document;
  const found: Operation[] = [];
  for (const [path, item] of Object.entries(document.paths)) {
    const template = `${mount}${path}`;
    const names = [...template.matchAll(/\{([^}]+)\}/g)].map((match) => match[1] ?? '');
    const source = template.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{[^}]+\}/g, '([^/]+)');
    const pattern = new RegExp(`^${source}$`);
    for (const method of METHODS) {
      const operation = item[method];
      if (!operation) continue;
      const query = new Set((operation.parameters ?? []).filter((p) => p.in === 'query').map((p) => p.name));
      found.push({ method: method.toUpperCase(), template, pattern, names, query });
    }
  }
  return found;
}

const OPERATIONS = [
  ...operations('python/open-scheduler-app/openapi.json', '/api/app'),
  ...operations('openapi.json', '/api'),
  ...operations('python/open-scheduler-ai/openapi.json', '/api'),
  ...operations('python/open-scheduler-products/openapi.json', '/api'),
];

/** The app's codes, from `errors.CODES` itself; the library's, from core's catalog. */
const APP_CODES = new Set(
  [
    ...(readFileSync(join(ROOT, 'python/open-scheduler-app/src/open_scheduler_app/errors.py'), 'utf8')
      .split('CODES: Final')[1]
      ?.split('\n}\n')[0]
      ?.matchAll(/^ {4}"([a-z0-9_.]+)":/gm) ?? []),
  ].map((match) => match[1] ?? ''),
);
/** The AI plugin's codes, from its English texts (M9 part A). */
const AI_CODES = new Set(
  [
    ...(readFileSync(join(ROOT, 'python/open-scheduler-ai/src/open_scheduler_ai/messages.py'), 'utf8')
      .split('_EN: Final')[1]
      ?.split('\n}\n')[0]
      ?.matchAll(/^ {4}"([a-z0-9_.]+)":/gm) ?? []),
  ].map((match) => match[1] ?? ''),
);
/** The products plugin's codes, from its English texts (M10 spec §9): the `"en"` block, its permissions' names left out. */
/** A language's block of a Python plugin's texts. */
function blockOf(file: string, language: 'en' | 'de'): string {
  return readFileSync(join(ROOT, file), 'utf8').split(`"${language}": {`)[1]?.split('\n    },\n')[0] ?? '';
}

/** A block's texts by code: those on one line, and those written over several, as `"code": ("part " "part"),`. */
function oneLineTexts(block: string): Record<string, string> {
  const single = [...block.matchAll(/^ {8}"([a-z0-9_.]+)": "((?:[^"\\]|\\.)*)",$/gm)].map((match) => [
    match[1] ?? '',
    match[2] ?? '',
  ]);
  const several = [...block.matchAll(/^ {8}"([a-z0-9_.]+)": \(\n((?: {12}"(?:[^"\\]|\\.)*"\n)+) {8}\),$/gm)].map(
    (match) => [
      match[1] ?? '',
      [...(match[2] ?? '').matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((part) => part[1] ?? '').join(''),
    ],
  );
  return Object.fromEntries([...single, ...several]);
}

const PRODUCTS_TEXTS = 'python/open-scheduler-products/src/open_scheduler_products/texts.py';
const PRODUCTS_ENGLISH = blockOf(PRODUCTS_TEXTS, 'en');
const CSV_ENGLISH = blockOf('python/open-scheduler/src/open_scheduler/data_out/csv_texts.py', 'en');
const codesOf = (block: string) => [...block.matchAll(/^ {8}"([a-z0-9_.]+)":/gm)].map((match) => match[1] ?? '');
const PRODUCTS_CODES = new Set(codesOf(PRODUCTS_ENGLISH).filter((code) => !code.includes('.permission.')));
const CSV_CODES = new Set(codesOf(CSV_ENGLISH));

/** The products plugin's texts, as its `messages` give them (its codes' sentences). */
export function productsMessages(language: 'en' | 'de' = 'en'): Record<string, string> {
  return oneLineTexts(blockOf(PRODUCTS_TEXTS, language));
}

/** The built-in `csv` plugin's English texts, as its `messages` give them. */
export function csvMessages(): Record<string, string> {
  return oneLineTexts(CSV_ENGLISH);
}

const LIBRARY_CODES = new Set(
  Object.keys(JSON.parse(readFileSync(join(ROOT, 'js/core/src/i18n/en.json'), 'utf8')) as object),
);

export function knownCode(code: string): boolean {
  return (
    APP_CODES.has(code) ||
    LIBRARY_CODES.has(code) ||
    AI_CODES.has(code) ||
    PRODUCTS_CODES.has(code) ||
    CSV_CODES.has(code)
  );
}

/** A request as a handler sees it. */
export interface FakeRequest {
  method: string;
  path: string;
  /** The path's parameters by the document's names, e.g. `booking_id`. */
  params: Record<string, string>;
  query: URLSearchParams;
  headers: Headers;
  /** The JSON body, or undefined. */
  body: unknown;
}

export type Handler = (request: FakeRequest) => Response | Promise<Response>;

function operationOf(method: string, path: string): { operation: Operation; values: string[] } | null {
  for (const operation of OPERATIONS) {
    if (operation.method !== method) continue;
    const match = operation.pattern.exec(path);
    if (match) return { operation, values: match.slice(1) };
  }
  return null;
}

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  const type = status >= 400 ? 'application/problem+json' : 'application/json';
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': type, ...headers } });
}

/** A problem of a known code, its items' codes too; an unknown one throws. */
export function problem(status: number, code: string, extra: Partial<Problem> = {}): Problem {
  for (const known of [code, ...(extra.errors ?? []).map((item) => item.code)]) {
    if (!knownCode(known)) throw new Error(`neither the app nor the library answers with the code ${known}`);
  }
  return { status, title: '', code, detail: `${code} (detail)`, params: {}, ...extra };
}

/** A problem's answer. */
export function refused(status: number, code: string, extra: Partial<Problem> = {}): Response {
  return json(problem(status, code, extra), status);
}

/**
 * `OS_TEST_LATE=<n> pnpm test` answers each read 0 to 100 ms late, a time of its own for each operation and `n`: a slow
 * machine, where answers come in another order. A test passes then too, since it waits for what it uses.
 * A list's further pages come at once: fifty of them, each late, only add up.
 */
const LATE = Number(process.env.OS_TEST_LATE ?? 0);
const realTimeout = globalThis.setTimeout; // a test may fake the clock

function late(template: string): Promise<void> {
  let hash = LATE * 7919;
  for (const letter of template) hash = (hash * 31 + letter.charCodeAt(0)) >>> 0;
  return new Promise((resolve) => realTimeout(resolve, (hash % 5) * 25));
}

/**
 * A `fetch` answering by `routes` (`'GET /api/app/v1/session'`, templates as the documents write them:
 * `'POST /api/v1/bookings/{booking_id}/approve'`). `route` adds or replaces one later.
 */
export function fakeApi(routes: Record<string, Handler> = {}) {
  const table = new Map<string, Handler>();
  const route = (key: string, handler: Handler) => {
    const [method = '', template = ''] = key.split(' ');
    if (!OPERATIONS.some((operation) => operation.method === method && operation.template === template)) {
      throw new Error(`no operation ${key} in either OpenAPI document`);
    }
    table.set(key, handler);
  };
  for (const [key, handler] of Object.entries(routes)) route(key, handler);
  const requests: FakeRequest[] = [];

  const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : new Request(input, init);
    const url = new URL(request.url);
    const found = operationOf(request.method, url.pathname);
    if (!found) throw new Error(`no operation ${request.method} ${url.pathname} in either OpenAPI document`);
    const { operation, values } = found;
    for (const name of url.searchParams.keys()) {
      if (!operation.query.has(name))
        throw new Error(`${operation.method} ${operation.template} takes no query ${name}`);
    }
    const text = await request.text();
    const fake: FakeRequest = {
      method: request.method,
      path: url.pathname,
      params: Object.fromEntries(operation.names.map((name, index) => [name, decodeURIComponent(values[index] ?? '')])),
      query: url.searchParams,
      headers: request.headers,
      // A JSON body parsed; another (an uploaded picture) as its text.
      body: text ? (/json/.test(request.headers.get('content-type') ?? 'json') ? JSON.parse(text) : text) : undefined,
    };
    requests.push(fake);
    const handler = table.get(`${operation.method} ${operation.template}`);
    if (!handler) throw new Error(`no handler for ${operation.method} ${operation.template}`);
    if (LATE && operation.method === 'GET' && !url.searchParams.has('cursor')) await late(operation.template);
    return handler(fake);
  };

  return { fetch: fetch as typeof globalThis.fetch, requests, route };
}

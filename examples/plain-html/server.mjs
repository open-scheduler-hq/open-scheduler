/**
 * The plain-HTML example's server (Node 24, no dependencies): it serves the page and the elements' bundle, and signs
 * short-lived tokens for the example's two users, as a host's backend does once its own login has signed someone in.
 * The page calls the engine itself, on the engine's origin, with those tokens.
 *
 * A demo: anyone who reaches `/token` gets a token for either user, so it listens on 127.0.0.1 only. At its first
 * start it makes the workspace of lab.json in the engine, when the tenant has none yet.
 *
 * Environment (the defaults are what `just engine` runs with):
 *   ENGINE_URL     the engine, as the browser reaches it (http://127.0.0.1:8080)
 *   PORT           this server's port (8081)
 *   KEY_FILE       the private key that signs the tokens (deploy/engine/dev/private.pem, made by `just engine`)
 *   ISSUER         the tokens' `iss` (open-scheduler-dev)
 *   AUDIENCE       the tokens' `aud` (open-scheduler)
 *   TOKEN_SECONDS  how long a token lasts (300)
 */
import { createPrivateKey, sign } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

const here = (path) => fileURLToPath(new URL(path, import.meta.url));

const ENGINE_URL = (process.env.ENGINE_URL || 'http://127.0.0.1:8080').replace(/\/+$/, '');
const PORT = Number(process.env.PORT || 8081);
const KEY_FILE = process.env.KEY_FILE || here('../../deploy/engine/dev/private.pem');
const ISSUER = process.env.ISSUER || 'open-scheduler-dev';
const AUDIENCE = process.env.AUDIENCE || 'open-scheduler';
const TOKEN_SECONDS = Number(process.env.TOKEN_SECONDS || 300);
const BUNDLE = here('../../js/elements/dist/standalone/os-elements.js');

/** The example's users. In a host, whoever its own login signed in; the engine maps the group to its owner role. */
const USERS = new Map([
  ['alice', { sub: 'alice', name: 'Alice', groups: ['scheduler-admins'] }],
  ['bob', { sub: 'bob', name: 'Bob', groups: [] }],
]);
/** The example itself, when it sets up the lab. */
const SETUP = { sub: 'plain-html-example', name: 'Plain HTML example', groups: ['scheduler-admins'] };

function stop(message) {
  console.error(`error: ${message}`);
  process.exit(1);
}

if (!Number.isInteger(TOKEN_SECONDS) || TOKEN_SECONDS < 6) {
  stop('TOKEN_SECONDS must be a whole number, at least 6: the page fetches a new token 5 seconds before one ends');
}
if (!existsSync(BUNDLE)) stop(`there is no ${BUNDLE}: build the elements first (just build)`);
let key;
try {
  key = createPrivateKey(readFileSync(KEY_FILE));
} catch (error) {
  stop(`can't read the private key ${KEY_FILE} (${error.message}): run \`just engine\` once, or set KEY_FILE`);
}

/** An RS256 token for `who`, valid for TOKEN_SECONDS, and when it expires (seconds since the epoch). */
function signToken(who) {
  const now = Math.floor(Date.now() / 1000);
  const exp = now + TOKEN_SECONDS;
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const signed = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ iss: ISSUER, aud: AUDIENCE, iat: now, exp, ...who })}`;
  return { token: `${signed}.${sign('sha256', Buffer.from(signed), key).toString('base64url')}`, exp };
}

/** A call to the engine's API as the example itself. */
async function engine(method, path, body) {
  const answer = await fetch(`${ENGINE_URL}/v1/${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${signToken(SETUP).token}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!answer.ok) throw new Error(`${method} /v1/${path} answered ${answer.status}: ${await answer.text()}`);
  return answer.json();
}

/** Waits for the engine, then makes the lab's workspace unless the tenant has one. */
async function setUp() {
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      if ((await fetch(`${ENGINE_URL}/readyz`)).ok) break;
    } catch {
      // not listening yet
    }
    if (Date.now() > deadline) throw new Error(`the engine at ${ENGINE_URL} wasn't ready within 60 seconds`);
    await new Promise((done) => setTimeout(done, 500));
  }
  const { items } = await engine('GET', 'workspaces?limit=1');
  if (items.length > 0) return;
  const template = JSON.parse(await readFile(here('lab.json'), 'utf8'));
  const made = await engine('POST', 'templates/apply', { template });
  console.log(`made the workspace "${made.workspace.name}" from lab.json`);
}

function send(response, status, type, body, headers = {}) {
  response.writeHead(status, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', ...headers });
  response.end(body);
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', 'http://localhost');
  try {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      send(response, 405, 'text/plain', 'GET only', { Allow: 'GET, HEAD' });
    } else if (url.pathname === '/') {
      send(response, 200, 'text/html; charset=utf-8', await readFile(here('index.html')), {
        'Cache-Control': 'no-cache',
      });
    } else if (url.pathname === '/os-elements.js') {
      send(response, 200, 'text/javascript; charset=utf-8', await readFile(BUNDLE), { 'Cache-Control': 'no-cache' });
    } else if (url.pathname === '/config.json') {
      send(response, 200, 'application/json', JSON.stringify({ engine: ENGINE_URL }), { 'Cache-Control': 'no-cache' });
    } else if (url.pathname === '/token') {
      // In a host, the user its session cookie names; never a token in a URL or in localStorage (CLAUDE.md §4.9).
      const user = USERS.get(url.searchParams.get('user') ?? '');
      if (!user) {
        send(response, 404, 'application/json', JSON.stringify({ error: 'no such user' }), {
          'Cache-Control': 'no-store',
        });
      } else {
        const { token, exp } = signToken(user);
        const body = JSON.stringify({ token, expires_in: exp - Math.ceil(Date.now() / 1000) });
        send(response, 200, 'application/json', body, { 'Cache-Control': 'no-store' });
      }
    } else {
      send(response, 404, 'text/plain', 'not found');
    }
  } catch (error) {
    console.error(error);
    if (!response.headersSent) send(response, 500, 'text/plain', 'the example failed: see its log');
  }
});

try {
  await setUp();
} catch (error) {
  stop(
    `${error.message}\n(the engine must accept this server's tokens and map scheduler-admins to owner, as \`just engine\` sets it up)`,
  );
}
server.listen(PORT, '127.0.0.1', () => {
  console.log(`the plain-HTML example: http://localhost:${PORT}/ (the engine: ${ENGINE_URL})`);
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));

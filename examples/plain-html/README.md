# Plain HTML against the engine (UI-only mode)

A page with no framework and no build step shows `<os-timeline>` against the headless engine, on another origin. The
page holds no secret: a small server of its own signs short-lived tokens for its users, as any backend does once its
own login has signed someone in, and the page sends them to the engine.

```
browser ──/token──▶ server.mjs (signs RS256 tokens: here Alice or Bob)
   │
   └──/v1/… with Authorization: Bearer …──▶ the engine (checks them with the public key)
```

## Run it

```sh
just engine        # terminal 1: the engine's image on :8080, with a development key pair in deploy/engine/dev/
just plain-html    # terminal 2: this example on http://localhost:8081
```

Open <http://localhost:8081/>. At its first start the example makes the workspace of [`lab.json`](lab.json) in the
engine (three devices and a booking type without approval), unless the engine already has one. Pick Alice or Bob at
the top: Alice is in the group `scheduler-admins`, which `just engine` maps to the owner role; Bob is a member, who
books for himself. Open the page twice, as each, and watch one window follow the other's changes.

It needs Node 24 or later, the elements' bundle (`just plain-html` builds it), and `just engine` running. Against an engine
of your own, set `ENGINE_URL`, `KEY_FILE` (the private key whose public half the engine has), `ISSUER` and `AUDIENCE`;
the engine must allow the page's origin (`OPEN_SCHEDULER_CORS_ORIGINS`) and map `scheduler-admins` to `owner`
(`OPEN_SCHEDULER_ROLE_MAP`).

## What a page needs

Everything is in [`index.html`](index.html)'s script:

1. **A token**, from the page's own backend. The page keeps it in memory, never in `localStorage` or a URL, and asks
   again when it has less than 5 seconds left.
2. **`getHeaders`** on the element: a function the element calls before each request, returning
   `{ Authorization: 'Bearer …' }`. It may be async.
3. **`api-base`**: the engine's URL, as the browser reaches it, and **`workspace`**: the workspace's id.

The element does the rest: it loads the timeline, edits through the API (the engine answers the browser's CORS
preflight for the allowed origin), and follows changes live. A live stream ends when the token it was opened with
expires; the element opens another with a new token, and tries a reconnect refused with 401 a few times, so a token
that just expired doesn't end it.

## Not secure

`/token` gives a token for either user to anyone who reaches the server, which is why it listens on 127.0.0.1 only.
In a real backend, that route signs a token for the user its own session names, with that user's groups, for a few
minutes; it answers `Cache-Control: no-store` and no CORS headers, so other sites can't read it. The key pair in
`deploy/engine/dev/` is for development only.

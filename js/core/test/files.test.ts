import { describe, expect, it } from 'vitest';
import { createApiClient } from '../src/api/client';
import { ProblemError } from '../src/api/problem';
import { ImageCache, uploadImage } from '../src/files';
import { fakeFetch, jsonResponse } from './fixtures';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function picture(): Response {
  return new Response(PNG, { status: 200, headers: { 'content-type': 'image/png' } });
}

function fakeUrls() {
  const made: Blob[] = [];
  const revoked: string[] = [];
  return {
    made,
    revoked,
    urls: {
      create: (blob: Blob) => {
        made.push(blob);
        return `blob:test/${made.length}`;
      },
      revoke: (url: string) => {
        revoked.push(url);
      },
    },
  };
}

describe('ImageCache', () => {
  it('fetches a picture once per id, with the client headers, as a blob: URL', async () => {
    const server = fakeFetch(() => picture());
    const client = createApiClient({
      baseUrl: 'https://example.test/api',
      fetch: server.fetch,
      getHeaders: () => ({ Authorization: 'Bearer t' }),
    });
    const { urls, made } = fakeUrls();
    const cache = new ImageCache(client, urls);
    const [first, second] = await Promise.all([cache.url('f1'), cache.url('f1')]);
    expect([first, second]).toEqual(['blob:test/1', 'blob:test/1']);
    expect(await cache.url('f1')).toBe('blob:test/1');
    expect(server.requests).toHaveLength(1);
    expect(new URL(server.requests[0]?.url ?? '').pathname).toBe('/api/v1/files/f1');
    expect(server.requests[0]?.headers.get('authorization')).toBe('Bearer t');
    expect(made[0]?.type).toBe('image/png');
    expect(new Uint8Array(await (made[0] as Blob).arrayBuffer())).toEqual(PNG);
  });

  it('answers null for a missing file, and asks again later', async () => {
    const server = fakeFetch(() => jsonResponse({ code: 'files.not_found', status: 404 }, 404));
    const cache = new ImageCache(
      createApiClient({ baseUrl: 'https://example.test', fetch: server.fetch }),
      fakeUrls().urls,
    );
    expect(await cache.url('gone')).toBeNull();
    expect(await cache.url('gone')).toBeNull();
    expect(server.requests).toHaveLength(2);
  });

  it('remembers a server without files and asks no more', async () => {
    const server = fakeFetch(() => jsonResponse({ code: 'files.unsupported', status: 501 }, 501));
    const cache = new ImageCache(
      createApiClient({ baseUrl: 'https://example.test', fetch: server.fetch }),
      fakeUrls().urls,
    );
    expect(await cache.url('a')).toBeNull();
    expect(await cache.url('b')).toBeNull();
    expect(cache.unsupported).toBe(true);
    expect(server.requests).toHaveLength(1);
  });

  it('answers null when the network fails', async () => {
    const failing = (async () => {
      throw new TypeError('offline');
    }) as typeof globalThis.fetch;
    const cache = new ImageCache(createApiClient({ baseUrl: 'https://example.test', fetch: failing }), fakeUrls().urls);
    expect(await cache.url('a')).toBeNull();
  });

  it('revokes each URL once on dispose, and one made after it at once', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const server = fakeFetch(async (request) => {
      if (request.url.endsWith('/late')) await gate;
      return picture();
    });
    const { urls, revoked } = fakeUrls();
    const cache = new ImageCache(createApiClient({ baseUrl: 'https://example.test', fetch: server.fetch }), urls);
    await cache.url('a');
    await cache.url('b');
    const late = cache.url('late');
    cache.dispose();
    cache.dispose();
    expect(revoked).toEqual(['blob:test/1', 'blob:test/2']);
    release();
    expect(await late).toBeNull();
    expect(revoked).toEqual(['blob:test/1', 'blob:test/2', 'blob:test/3']);
  });
});

describe('uploadImage', () => {
  it('posts the raw blob with its type', async () => {
    const made = { id: 'f1', content_type: 'image/png', size: 8, sha256: 'ab', width: 1, height: 1, created_at: 'x' };
    const server = fakeFetch(() => jsonResponse(made, 201));
    const client = createApiClient({ baseUrl: 'https://example.test', fetch: server.fetch });
    expect(await uploadImage(client, new Blob([PNG], { type: 'image/png' }))).toEqual(made);
    const sent = server.requests[0] as Request;
    expect([sent.method, new URL(sent.url).pathname, sent.headers.get('content-type')]).toEqual([
      'POST',
      '/v1/files',
      'image/png',
    ]);
    expect(new Uint8Array(await sent.arrayBuffer())).toEqual(PNG);
  });

  it('sends a blob without a type as octet-stream', async () => {
    const server = fakeFetch(() => jsonResponse({ id: 'f1' }, 201));
    await uploadImage(createApiClient({ baseUrl: 'https://example.test', fetch: server.fetch }), new Blob([PNG]));
    expect(server.requests[0]?.headers.get('content-type')).toBe('application/octet-stream');
  });

  it('sends an odd type the system gave a picture as octet-stream, which the server reads by its bytes (review 352)', async () => {
    const server = fakeFetch(() => jsonResponse({ id: 'f1' }, 201));
    const client = createApiClient({ baseUrl: 'https://example.test', fetch: server.fetch });
    await uploadImage(client, new Blob([PNG], { type: 'image/pjpeg' }));
    await uploadImage(client, new Blob([PNG], { type: 'image/webp' }));
    expect(server.requests.map((sent) => sent.headers.get('content-type'))).toEqual([
      'application/octet-stream',
      'image/webp',
    ]);
  });

  it('turns a refusal into a ProblemError', async () => {
    const refusal = { code: 'files.not_an_image', status: 422, title: 'x', detail: 'no' };
    const server = fakeFetch(() => jsonResponse(refusal, 422));
    const upload = uploadImage(
      createApiClient({ baseUrl: 'https://example.test', fetch: server.fetch }),
      new Blob(['<svg/>']),
    );
    await expect(upload).rejects.toBeInstanceOf(ProblemError);
    await expect(upload).rejects.toMatchObject({ problem: { code: 'files.not_an_image' } });
  });
});

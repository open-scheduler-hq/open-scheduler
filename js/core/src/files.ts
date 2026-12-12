/**
 * Pictures (M8 spec §6.1; part E plan decision 16). `GET /v1/files/{id}` needs the client's credentials, which an
 * `<img src>` can't carry for a bearer token or the app's organization header, so a picture is fetched through the
 * client and shown from a `blob:` URL. `ImageCache` fetches each id once and revokes its URLs when disposed;
 * `uploadImage` posts a picture as the raw body.
 */
import type { ApiClient } from './api/client';
import { networkProblem, ProblemError, problemFromResponse } from './api/problem';
import type { Schemas } from './api/types';

export type FileOut = Schemas['FileOut'];

/** How a cache makes and frees `blob:` URLs: the browser's by default; tests count them. */
export interface ObjectUrls {
  create(blob: Blob): string;
  revoke(url: string): void;
}

const browserUrls: ObjectUrls = {
  create: (blob) => URL.createObjectURL(blob),
  revoke: (url) => URL.revokeObjectURL(url),
};

export class ImageCache {
  readonly #client: ApiClient;
  readonly #urls: ObjectUrls;
  readonly #found = new Map<string, Promise<string | null>>();
  readonly #made: string[] = [];
  #disposed = false;
  #unsupported = false;

  constructor(client: ApiClient, urls: ObjectUrls = browserUrls) {
    this.#client = client;
    this.#urls = urls;
  }

  /** Whether the server said it keeps no files (501): the cache asks no more. */
  get unsupported(): boolean {
    return this.#unsupported;
  }

  /**
   * A `blob:` URL of the file's picture, fetched once per id; null for a file that's missing or refused, a server
   * without files, a network failure, or after `dispose`. A missing one is asked again next time.
   */
  url(fileId: string): Promise<string | null> {
    if (this.#disposed || this.#unsupported) return Promise.resolve(null);
    const known = this.#found.get(fileId);
    if (known) return known;
    const asked = this.#fetch(fileId);
    this.#found.set(fileId, asked);
    void asked.then((url) => {
      if (url === null) this.#found.delete(fileId);
    });
    return asked;
  }

  async #fetch(fileId: string): Promise<string | null> {
    let answer: { data?: Blob; response: Response };
    try {
      answer = await this.#client.GET('/v1/files/{file_id}', {
        params: { path: { file_id: fileId } },
        parseAs: 'blob',
      });
    } catch {
      return null;
    }
    if (answer.response.status === 501) this.#unsupported = true;
    if (!answer.response.ok || !answer.data) return null;
    const url = this.#urls.create(answer.data);
    if (this.#disposed) {
      this.#urls.revoke(url);
      return null;
    }
    this.#made.push(url);
    return url;
  }

  /** Revokes every URL it made; later answers are revoked as they come and give null. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const url of this.#made.splice(0)) this.#urls.revoke(url);
    this.#found.clear();
  }
}

/** The types the server takes as they are; it reads any other as `application/octet-stream`, by the picture's bytes. */
const SENT_AS_IS = new Set(['image/png', 'image/jpeg', 'image/webp']);

/**
 * Keeps `blob` as a picture (`POST /v1/files`), sent as it is, with its type when that's PNG, JPEG or WebP and as
 * `application/octet-stream` otherwise: a system's odd label (`image/pjpeg`, `image/jpg`) would get 415, while the
 * server tells the picture by its bytes anyway. A refusal rejects with `ProblemError`.
 */
export async function uploadImage(client: ApiClient, blob: Blob): Promise<FileOut> {
  const ask = () =>
    client.POST('/v1/files', {
      body: blob as unknown as string,
      bodySerializer: (body: unknown) => body as BodyInit,
      headers: { 'Content-Type': SENT_AS_IS.has(blob.type) ? blob.type : 'application/octet-stream' },
    });
  let answer: Awaited<ReturnType<typeof ask>>;
  try {
    answer = await ask();
  } catch (error) {
    throw new ProblemError(networkProblem(error));
  }
  if (!answer.data) throw new ProblemError(problemFromResponse(answer.response, answer.error));
  return answer.data;
}

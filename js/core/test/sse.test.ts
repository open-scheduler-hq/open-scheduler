import { describe, expect, it } from 'vitest';
import { readEvents, type SseMessage } from '../src/live/sse';

const encoder = new TextEncoder();

/** A body that sends `chunks` (text or bytes) and ends. */
function body(...chunks: (string | Uint8Array)[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(typeof chunk === 'string' ? encoder.encode(chunk) : chunk);
      controller.close();
    },
  });
}

async function read(stream: ReadableStream<Uint8Array>): Promise<SseMessage[]> {
  const messages: SseMessage[] = [];
  for await (const message of readEvents(stream)) messages.push(message);
  return messages;
}

/** `text` cut into pieces of `size` bytes, so pieces can end inside a character or between CR and LF. */
function pieces(text: string, size: number): Uint8Array[] {
  const bytes = encoder.encode(text);
  const result: Uint8Array[] = [];
  for (let at = 0; at < bytes.length; at += size) result.push(bytes.slice(at, at + size));
  return result;
}

describe('readEvents', () => {
  it("reads the stream's messages: ops with their id, a ping, an ending", async () => {
    const stream = body(
      'id: 7\ndata: {"ops":[]}\n\n',
      'event: ping\nid: 8\ndata: {}\n\n',
      'event: restart\ndata: {"reason":"max_age"}\n\n',
    );
    expect(await read(stream)).toEqual([
      { event: 'message', data: '{"ops":[]}', id: '7' },
      { event: 'ping', data: '{}', id: '8' },
      { event: 'restart', data: '{"reason":"max_age"}', id: '8' }, // the last id stays until another comes
    ]);
  });

  it('puts together a message cut anywhere: inside a character, a field, or between CR and LF', async () => {
    const text = 'id: 41\r\ndata: {"label":"Ärztin – Urlaub 🌴"}\r\n\r\nevent: ping\r\nid: 42\r\ndata: {}\r\n\r\n';
    const whole = await read(body(text));
    expect(whole).toEqual([
      { event: 'message', data: '{"label":"Ärztin – Urlaub 🌴"}', id: '41' },
      { event: 'ping', data: '{}', id: '42' },
    ]);
    for (const size of [1, 2, 3, 5, 7])
      expect(await read(body(...pieces(text, size))), `pieces of ${size}`).toEqual(whole);
  });

  it('takes CRLF, LF and CR as line ends, skips comments and unknown fields, and joins data lines', async () => {
    const stream = body(': hello\rretry: 10\nevent: note\r\ndata: one\ndata:two\rdata:  three\nfoo: bar\n\r');
    expect(await read(stream)).toEqual([{ event: 'note', data: 'one\ntwo\n three', id: undefined }]);
  });

  it('reads a field without a colon as empty, and ignores an id with a NUL in it', async () => {
    const stream = body('id: 3\ndata\n\nid: 4\0\ndata: x\n\n');
    expect(await read(stream)).toEqual([
      { event: 'message', data: '', id: '3' },
      { event: 'message', data: 'x', id: '3' },
    ]);
  });

  it('sends no message without data, nor the one the stream ends in the middle of', async () => {
    const stream = body('event: ping\nid: 5\n\n', 'data: {}\n\n', 'id: 6\ndata: {"ops":[]}\n');
    expect(await read(stream)).toEqual([{ event: 'message', data: '{}', id: '5' }]);
  });

  it('lets go of the body when the reader stops early', async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: 1\n\ndata: 2\n\n'));
      },
      cancel() {
        cancelled = true;
      },
    });
    for await (const message of readEvents(stream)) {
      expect(message.data).toBe('1');
      break;
    }
    expect(cancelled).toBe(true);
  });
});

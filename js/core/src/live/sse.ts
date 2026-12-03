/**
 * A reader of `text/event-stream`, the format of Server-Sent Events, as the HTML standard parses it: lines end with
 * CRLF, LF or CR; a line that starts with `:` is a comment; `data` lines join with newlines; a message ends at an empty
 * line, one without data is no message, and one the stream ends in the middle of is dropped. `retry` is ignored: the
 * client picks its own waits.
 */

export interface SseMessage {
  /** Its `event` field; `message` when it has none. */
  event: string;
  /** Its `data` lines, joined with newlines. */
  data: string;
  /** The last `id` the stream sent, in this message or before it; undefined until it sends one. */
  id: string | undefined;
}

/** The messages of `body`, as they come. Stopping early cancels the body, which ends its request. */
export async function* readEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<SseMessage> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const parser = new EventStreamParser();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      yield* parser.push(decoder.decode(value, { stream: true }));
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

class EventStreamParser {
  #line = '';
  #afterCR = false;
  #event = '';
  #data = '';
  #id: string | undefined;

  /** The messages that `text`, the stream's next piece, completes. */
  push(text: string): SseMessage[] {
    const messages: SseMessage[] = [];
    let start = 0;
    for (let at = 0; at < text.length; at++) {
      const char = text[at];
      if (char !== '\r' && char !== '\n') {
        this.#afterCR = false;
        continue;
      }
      if (char === '\n' && this.#afterCR) {
        this.#afterCR = false; // the LF of a CRLF
        start = at + 1;
        continue;
      }
      this.#afterCR = char === '\r';
      const message = this.#take(this.#line + text.slice(start, at));
      if (message) messages.push(message);
      this.#line = '';
      start = at + 1;
    }
    this.#line += text.slice(start);
    return messages;
  }

  #take(line: string): SseMessage | undefined {
    if (line === '') return this.#dispatch();
    if (line.startsWith(':')) return undefined;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    const raw = colon === -1 ? '' : line.slice(colon + 1);
    const value = raw.startsWith(' ') ? raw.slice(1) : raw;
    if (field === 'event') this.#event = value;
    else if (field === 'data') this.#data += `${value}\n`;
    else if (field === 'id' && !value.includes('\0')) this.#id = value;
    return undefined;
  }

  #dispatch(): SseMessage | undefined {
    const { event, data } = { event: this.#event, data: this.#data };
    this.#event = '';
    this.#data = '';
    if (data === '') return undefined;
    return { event: event || 'message', data: data.slice(0, -1), id: this.#id };
  }
}

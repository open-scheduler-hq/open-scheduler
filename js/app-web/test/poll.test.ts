import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startPoll } from '../src/shell/poll';

let visibility: DocumentVisibilityState = 'visible';

function setVisibility(state: DocumentVisibilityState) {
  visibility = state;
  document.dispatchEvent(new Event('visibilitychange'));
}

describe('startPoll', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    visibility = 'visible';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('reads at once, then every minute', async () => {
    const read = vi.fn(async () => undefined);
    const poll = startPoll(read, { every: 60_000 });
    expect(read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(read).toHaveBeenCalledTimes(2);
    poll.stop();
  });

  it("doesn't read while the tab is hidden, and reads when it shows again", async () => {
    const read = vi.fn(async () => undefined);
    const poll = startPoll(read, { every: 60_000 });
    await vi.advanceTimersByTimeAsync(0);
    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(180_000);
    expect(read).toHaveBeenCalledTimes(1);
    setVisibility('visible');
    expect(read).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(0); // that read is done
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledTimes(3);
    poll.stop();
  });

  it('never reads twice at once', async () => {
    let finish: () => void = () => undefined;
    const read = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const poll = startPoll(read, { every: 60_000 });
    await vi.advanceTimersByTimeAsync(120_000);
    window.dispatchEvent(new Event('focus'));
    expect(read).toHaveBeenCalledTimes(1);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    window.dispatchEvent(new Event('focus'));
    expect(read).toHaveBeenCalledTimes(2);
    poll.stop();
  });

  it('stops: when told, and when a read says so (the session ended)', async () => {
    const read = vi.fn(async () => undefined);
    const poll = startPoll(read, { every: 60_000 });
    poll.stop();
    await vi.advanceTimersByTimeAsync(300_000);
    window.dispatchEvent(new Event('focus'));
    expect(read).toHaveBeenCalledTimes(1);

    const ending = vi.fn(async () => false as const);
    startPoll(ending, { every: 60_000 });
    await vi.advanceTimersByTimeAsync(300_000);
    window.dispatchEvent(new Event('focus'));
    expect(ending).toHaveBeenCalledTimes(1);
  });
});

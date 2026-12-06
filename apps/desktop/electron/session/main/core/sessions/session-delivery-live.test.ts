import { describe, expect, it } from 'vitest';
import { clearDeliveryLive, failDeliveryLive, markDeliveryLive, untilDeliveryLive } from './session-delivery-live';

describe('a terminal session delivery channel edge', () => {
  it('opens a waiting channel stage on the edge, and one that starts waiting after it', async () => {
    const waiting = untilDeliveryLive('a', new AbortController().signal);
    markDeliveryLive('a');
    await expect(waiting).resolves.toBeUndefined();
    await expect(untilDeliveryLive('a', new AbortController().signal)).resolves.toBeUndefined();
    clearDeliveryLive('a');
  });

  it('fails a waiting channel stage when the channel will not come up, and leaves a live one alone', async () => {
    const waiting = untilDeliveryLive('b', new AbortController().signal);
    failDeliveryLive('b', new Error('overdue'));
    await expect(waiting).rejects.toThrow('overdue');
    markDeliveryLive('b');
    failDeliveryLive('b', new Error('late'));
    await expect(untilDeliveryLive('b', new AbortController().signal)).resolves.toBeUndefined();
    clearDeliveryLive('b');
  });

  it('a cleared edge (the engine ended) is waited for again', async () => {
    markDeliveryLive('c');
    clearDeliveryLive('c');
    const abort = new AbortController();
    const waiting = untilDeliveryLive('c', abort.signal);
    abort.abort(new Error('stopped'));
    await expect(waiting).rejects.toThrow('stopped');
  });
});

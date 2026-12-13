import { expect, it, vi } from 'vitest';
import type { WireCallStartEvent } from '../observability';
import { connect } from './connect';
import type { WireMessage } from './protocol';
import { memoryTransportPair } from './transports/memory';

it.each(['before the call', 'after the call'])('cancels %s and records one terminal result', async (when) => {
  const pair = memoryTransportPair();
  const messages: WireMessage[] = [];
  pair.right.onMessage(message => messages.push(message));
  const controller = new AbortController();
  const callStart = vi.fn<(event: WireCallStartEvent) => void>();
  const callEnd = vi.fn();
  const cancel = vi.fn();
  const connection = connect(pair.left, { instrumentation: { callStart, callEnd, cancel } });

  if (when === 'before the call') controller.abort();
  const result = connection.call('session.start', { sessionId: 's1' }, { signal: controller.signal });
  if (when === 'after the call') controller.abort();

  await expect(result).rejects.toMatchObject({
    code: 'CANCELLED', message: 'Wire call cancelled',
    context: { operation: 'call', path: 'session.start', sessionId: 's1' },
  });
  const { callId } = callStart.mock.calls[0]![0];
  expect(cancel).toHaveBeenCalledExactlyOnceWith({ callId, side: 'client' });
  expect(callEnd).toHaveBeenCalledExactlyOnceWith({
    callId, path: 'session.start', side: 'client', ok: false, errorCode: 'CANCELLED', errorMessage: 'Wire call cancelled',
    durationMs: when === 'before the call' ? 0 : expect.any(Number),
  });
  expect(messages).toEqual(when === 'before the call' ? [] : [
    { kind: 'call', id: callId, path: 'session.start', input: { sessionId: 's1' } },
    { kind: 'cancel', id: callId },
  ]);
});

it('removes only the released observers and detaches after the last subscriber', async () => {
  const pair = memoryTransportPair();
  const messages: WireMessage[] = [];
  pair.right.onMessage(message => {
    messages.push(message);
    if (message.kind === 'attach') pair.right.post({ kind: 'result', id: message.id, ok: true, value: null });
  });
  const connection = connect(pair.left);
  const first = vi.fn();
  const second = vi.fn();
  const releaseFirst = await connection.attach('topic', vi.fn(), { onReattach: first });
  const releaseSecond = await connection.attach('topic', vi.fn(), { onReattach: second });

  releaseFirst();
  pair.right.post({ kind: 'topic-gap', topic: 'topic' });
  await Promise.resolve();
  expect(first).not.toHaveBeenCalled();
  expect(second).toHaveBeenCalledTimes(1);
  expect(messages.map(message => message.kind)).toEqual(['attach']);

  releaseSecond();
  await Promise.resolve();
  expect(messages.slice(1)).toEqual([{ kind: 'detach', topic: 'topic' }]);
});

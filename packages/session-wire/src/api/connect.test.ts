import { expect, it, vi } from 'vitest';
import { connect } from './connect';
import type { WireMessage } from './protocol';
import { memoryTransportPair } from './transports/memory';

it.each(['before the call', 'after the call'])('cancels %s and tells the peer only about a sent call', async (when) => {
  const pair = memoryTransportPair();
  const messages: WireMessage[] = [];
  pair.right.onMessage(message => messages.push(message));
  const controller = new AbortController();
  const connection = connect(pair.left);

  if (when === 'before the call') controller.abort();
  const result = connection.call('session.start', { sessionId: 's1' }, { signal: controller.signal });
  if (when === 'after the call') controller.abort();

  await expect(result).rejects.toMatchObject({
    code: 'CANCELLED', message: 'Wire call cancelled',
    context: { operation: 'call', path: 'session.start', sessionId: 's1' },
  });
  const callId = (messages[0] as { id?: string } | undefined)?.id;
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

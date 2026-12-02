import { expect, it, vi } from 'vitest';
import type { ProjectionHostPacket } from '@shared/extensions/projection-protocol';
import { ExtensionProjections, type ProjectionSource } from './extension-projections';

it('waits for a disconnected viewer to release its driver before the next viewer can use it', async () => {
  const principal = { extensionId: 'projection-test', sessionId: 'session' };
  const projections = new ExtensionProjections(() => {});
  const firstInput = Promise.withResolvers<void>();
  const finishInput = Promise.withResolvers<void>();
  const releasing = Promise.withResolvers<void>();
  const finishRelease = Promise.withResolvers<void>();
  const input = vi.fn<ProjectionSource['input']>().mockImplementationOnce(() => {
    firstInput.resolve();
    return finishInput.promise;
  }).mockResolvedValue(undefined);
  const disconnect = vi.fn<ProjectionSource['disconnect']>().mockImplementationOnce(() => {
    releasing.resolve();
    return finishRelease.promise;
  }).mockResolvedValue(undefined);
  const source = projections.open(principal, { input, disconnect, refresh: vi.fn(), close: vi.fn() });

  function connectViewer() {
    const packets: ProjectionHostPacket[] = [];
    const viewer = projections.connect(principal, source.id, {
      transport: 'local', send: packet => packets.push(packet), onClose: () => () => {},
    });
    const state = packets[0];
    if (state?.type !== 'state') throw new Error('Expected the viewer handshake');
    const { generation } = state;
    return {
      generation,
      disconnect: viewer.disconnect,
      ack: () => viewer.receive({ type: 'ack', generation, frame: 1 }),
      text: (text: string) => viewer.receive({ type: 'input', generation, frame: 1, sequence: 1, input: { kind: 'text', text } }),
    };
  }

  try {
    const first = connectViewer();
    const second = connectViewer();
    source.publish({ sequence: 1, width: 320, height: 240, mime: 'image/jpeg', data: 'aGVsbG8=' });
    await first.ack();
    await second.ack();

    const firstResult = first.text('first').catch((error: unknown) => error);
    await firstInput.promise;
    const disconnected = first.disconnect();
    const queued = second.text('second');
    const secondResult = queued.catch((error: unknown) => error);
    expect(await firstResult).toMatchObject({ message: 'Viewer closed', uncertain: true });
    expect(disconnect).not.toHaveBeenCalled();

    finishInput.resolve();
    await releasing.promise;
    expect(disconnect).toHaveBeenCalledExactlyOnceWith(first.generation);
    expect(input).toHaveBeenCalledTimes(1);

    finishRelease.resolve();
    await disconnected;
    await expect(secondResult).resolves.toBeUndefined();
    expect(input).toHaveBeenLastCalledWith({ kind: 'text', text: 'second' }, expect.objectContaining({ viewer: second.generation }));
  } finally {
    finishInput.resolve();
    finishRelease.resolve();
    await source.close();
  }
});

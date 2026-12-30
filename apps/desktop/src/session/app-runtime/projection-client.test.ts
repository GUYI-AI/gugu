import { describe, expect, it, vi } from 'vitest';
import type { ProjectionHost } from './projection-source';
import type { ProjectionHostPacket } from '@shared/extensions/projection-protocol';
import { projectionClient } from './projection-client';

function host() {
  let hear: (watch: string, packet: ProjectionHostPacket) => void = () => {};
  let watchId = '';
  const projection = {
    create: vi.fn(), publish: vi.fn(), close: vi.fn(), closed: vi.fn(), inputResult: vi.fn(),
    watch: vi.fn(async (args: { watchId: string }) => { watchId = args.watchId; }),
    unwatch: vi.fn(async () => {}), send: vi.fn(async () => {}),
  } as unknown as NonNullable<ProjectionHost['projection']>;
  return { projection, onProjection: (fn: typeof hear) => { hear = fn; return vi.fn(); }, emit: (packet: ProjectionHostPacket) => hear(watchId, packet) };
}
const frame = { sequence: 1, width: 1, height: 1, mime: 'image/png' as const, data: 'YQ==' };
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

describe('painted frame and reconnect input routing', () => {
  it('decorates only the matching painted target and clears on host invalidation or disconnect', async () => {
    const h = host(), painted = Promise.withResolvers<void>(), presentation = vi.fn();
    const target = { id: 'window-7', revision: 1 };
    const picture = { ...frame, target };
    const value = { frame: { sequence: 1, width: 1, height: 1, target }, targetLabel: 'Editor' };
    const client = await projectionClient(h, 'watch-alias', { paint: () => painted.promise, presentation });
    h.emit({ type: 'state', generation: 'a', state: 'connecting', sourceId: 'source' });
    h.emit({ type: 'frame', generation: 'a', frame: picture });
    h.emit({ type: 'presentation', sourceId: 'source', generation: 'a', revision: 1, presentation: value });
    expect(presentation).toHaveBeenLastCalledWith(null);
    painted.resolve(); await flush(); expect(presentation).toHaveBeenLastCalledWith(value);
    h.emit({ type: 'presentation', sourceId: 'source', generation: 'a', revision: 2, presentation: null });
    h.emit({ type: 'presentation', sourceId: 'source', generation: 'a', revision: 1, presentation: value });
    expect(presentation).toHaveBeenLastCalledWith(null);
    h.emit({ type: 'state', generation: 'a', state: 'closed' });
    h.emit({ type: 'presentation', sourceId: 'source', generation: 'a', revision: 3, presentation: value });
    expect(presentation).toHaveBeenLastCalledWith(null);
    await client.close();
  });
  it('ACKs only after paint and accepts one committed text event after that ACK', async () => {
    const h = host();
    let painted!: () => void;
    const paint = new Promise<void>(resolve => { painted = resolve; });
    const client = await projectionClient(h, 'source', { paint: () => paint });
    h.emit({ type: 'state', generation: 'a', state: 'connecting' });
    h.emit({ type: 'frame', generation: 'a', frame });
    await expect(client.input({ kind: 'text', text: 'before' })).rejects.toThrow(/not ready/);
    expect(h.projection.send).not.toHaveBeenCalled();
    painted();
    await flush();
    await client.input({ kind: 'text', text: '中文粘贴' });
    expect(h.projection.send).toHaveBeenCalledTimes(2);
    expect(h.projection.send).toHaveBeenLastCalledWith({ watchId: expect.any(String), packet: { type: 'input', generation: 'a', frame: 1, sequence: 1, input: { kind: 'text', text: '中文粘贴' } } });
    await client.close();
  });

  it('a disconnected or previous-generation image finishing paint cannot re-enable input', async () => {
    const h = host();
    let painted!: () => void;
    const painting = new Promise<void>(resolve => { painted = resolve; });
    const client = await projectionClient(h, 'source', { paint: () => painting });
    h.emit({ type: 'state', generation: 'old', state: 'connecting' });
    h.emit({ type: 'frame', generation: 'old', frame });
    h.emit({ type: 'state', generation: 'old', state: 'closed' });
    painted();
    await flush();
    expect(h.projection.send).not.toHaveBeenCalled();
    await expect(client.input({ kind: 'text', text: 'late' })).rejects.toThrow(/not ready/);
    h.emit({ type: 'state', generation: 'new', state: 'connecting' });
    h.emit({ type: 'frame', generation: 'old', frame: { ...frame, sequence: 2 } });
    await flush();
    expect(h.projection.send).not.toHaveBeenCalled();
    h.emit({ type: 'frame', generation: 'new', frame: { ...frame, sequence: 3 } });
    await flush();
    await client.input({ kind: 'text', text: 'new' });
    expect(h.projection.send).toHaveBeenLastCalledWith(expect.objectContaining({ packet: expect.objectContaining({ generation: 'new', frame: 3, sequence: 1 }) }));
    await client.close();
  });
  it('sends every input at once, in order, while earlier input and the ACK are still unanswered, and drops none', async () => {
    const h = host();
    const sent: string[] = [];
    // Every call is a round trip that has not come back: a slow page, or a busy app.
    vi.mocked(h.projection.send).mockImplementation(({ packet }) => {
      if (packet.type === 'ack' || packet.type === 'input') sent.push(packet.type === 'ack' ? `ack ${packet.frame}` : `input ${packet.sequence}`);
      return new Promise<void>(() => {});
    });
    const client = await projectionClient(h, 'source', { paint: async () => {} });
    h.emit({ type: 'state', generation: 'a', state: 'connecting' });
    h.emit({ type: 'frame', generation: 'a', frame });
    await flush();
    const click = { kind: 'pointer' as const, button: 'left' as const, x: 0.5, y: 0.5 };
    void client.input({ ...click, action: 'down' });
    void client.input({ ...click, action: 'up' });
    for (let index = 0; index < 100; index++) void client.input({ kind: 'text', text: String(index) });
    expect(sent).toEqual(['ack 1', ...Array.from({ length: 102 }, (_, index) => `input ${index + 1}`)]);
    const inputs = vi.mocked(h.projection.send).mock.calls.map(([args]) => args.packet).filter(packet => packet.type === 'input');
    expect(inputs.slice(0, 2).map(packet => packet.input)).toEqual([{ ...click, action: 'down' }, { ...click, action: 'up' }]);
    expect(inputs.slice(2).map(packet => packet.input)).toEqual(Array.from({ length: 100 }, (_, index) => ({ kind: 'text', text: String(index) })));
    await client.close();
  });

  it('fails an ACK the other computer refuses, also when the transport answers the refusal', async () => {
    const h = host(), error = vi.fn();
    vi.mocked(h.projection.send).mockResolvedValue({ status: 'rejected', reason: 'refused there' });
    const client = await projectionClient(h, 'source', { paint: async () => {}, error });
    h.emit({ type: 'state', generation: 'a', state: 'connecting' });
    h.emit({ type: 'frame', generation: 'a', frame });
    await flush();
    expect(error).toHaveBeenCalledWith(new Error('refused there'));
    await client.close();
  });

  it('fails a release the other computer refuses, also when the transport answers the refusal', async () => {
    const h = host();
    vi.mocked(h.projection.send).mockImplementation(async ({ packet }) => packet.type === 'release'
      ? { status: 'rejected', reason: 'refused there' } : { status: 'applied' });
    const client = await projectionClient(h, 'source', { paint: async () => {} });
    h.emit({ type: 'state', generation: 'a', state: 'connecting' });
    h.emit({ type: 'frame', generation: 'a', frame });
    await flush();
    await client.input({ kind: 'key', action: 'down', key: 'Shift' });
    await expect(client.release()).rejects.toThrow('refused there');
    await client.close();
  });

  it('is live once a picture is shown, though the next picture always arrives before that ACK is answered', async () => {
    const h = host(), state = vi.fn(), answers: Array<() => void> = [];
    vi.mocked(h.projection.send).mockImplementation(({ packet }) => packet.type === 'ack'
      ? new Promise<void>(resolve => { answers.push(resolve); }) : Promise.resolve());
    const client = await projectionClient(h, 'source', { paint: async () => {}, state });
    h.emit({ type: 'state', generation: 'a', state: 'connecting' });
    for (let sequence = 1; sequence <= 3; sequence++) {
      h.emit({ type: 'frame', generation: 'a', frame: { ...frame, sequence } }); await flush();
      answers[sequence - 2]?.(); await flush();
    }
    expect(answers).toHaveLength(3);
    expect(state).toHaveBeenLastCalledWith('live', undefined);
    await client.close();
  });

  it('reports an input whose answer never came back as unconfirmed, not applied', async () => {
    const h = host();
    vi.mocked(h.projection.send).mockImplementation(async ({ packet }) => { if (packet.type === 'input') throw new Error('Viewer closed'); });
    const client = await projectionClient(h, 'source', { paint: async () => {} });
    h.emit({ type: 'state', generation: 'a', state: 'connecting' });
    h.emit({ type: 'frame', generation: 'a', frame });
    await flush();
    await expect(client.input({ kind: 'text', text: 'x' })).resolves.toEqual(expect.objectContaining({ status: 'unknown' }));
    await client.close();
  });

});

it('reports only the painted generation and lets a new picture pass a stalled old ACK', async () => {
  const h = host(), oldPaint = Promise.withResolvers<void>(), oldAck = Promise.withResolvers<void>();
  const painted = vi.fn();
  vi.mocked(h.projection.send).mockImplementation(async ({ packet }) => {
    if (packet.type === 'ack' && packet.generation === 'a') await oldAck.promise;
  });
  const client = await projectionClient(h, 'source', { painted, paint: async next => {
    if (next.sequence === 2) await oldPaint.promise;
  } });
  h.emit({ type: 'state', generation: 'a', state: 'connecting' });
  h.emit({ type: 'frame', generation: 'a', frame }); await flush();
  h.emit({ type: 'frame', generation: 'a', frame: { ...frame, sequence: 2 } }); await flush();
  h.emit({ type: 'state', generation: 'b', state: 'connecting' });
  h.emit({ type: 'frame', generation: 'b', frame: { ...frame, sequence: 3 } });
  oldPaint.resolve(); await flush();
  expect(painted.mock.calls.filter(([value]) => value !== null).map(([value]) => value.sequence)).toEqual([1, 3]);
  await client.input({ kind: 'text', text: 'current' });
  expect(h.projection.send).toHaveBeenLastCalledWith(expect.objectContaining({ packet: expect.objectContaining({ type: 'input', generation: 'b', frame: 3 }) }));
  oldAck.resolve(); await flush();
  expect(painted).toHaveBeenLastCalledWith({ sequence: 3, width: 1, height: 1 });
  await client.close();
  expect(painted).toHaveBeenLastCalledWith(null);
});

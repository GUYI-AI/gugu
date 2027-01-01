import { describe, expect, it, vi } from 'vitest';
import type { ProjectionHostPacket } from '@shared/extensions/projection-protocol';
import { ProjectionPresentationState, type ProjectionPresentation } from '@shared/extensions/projection-presentation';
import { AppProjections, type ProjectionSource } from './projection-resources';

const owner = { extensionId: 'browser-use', sessionId: 'task-animated' };
const target = { id: 'page', revision: 1 };

/** A page that paints faster than its viewer shows: one picture is on its way, the newest one waits. */
async function watched() {
  const resources = new AppProjections(() => {});
  const source = { input: vi.fn(async () => {}), disconnect: vi.fn(async () => {}), refresh: vi.fn(), close: vi.fn() } satisfies ProjectionSource;
  const resource = resources.open(owner, source);
  const packets: ProjectionHostPacket[] = [];
  const connection = resources.connect(owner, resource.id, { transport: 'local', presentation: true, send: packet => packets.push(packet), onClose: () => () => {} });
  // The viewer's side, as projection-client runs it.
  let drawn: ProjectionPresentation | null = null, read = 0;
  const state = new ProjectionPresentationState(resource.id, value => { drawn = value; });
  const arrived = () => packets.slice(read, read = packets.length);
  let generation = '';
  /** What arrived since: decorations are applied, a picture is shown and acknowledged. */
  const show = async () => {
    for (const packet of arrived()) {
      if (packet.type === 'state' && packet.state === 'connecting') { generation = packet.generation; state.connect(generation); }
      if (packet.type === 'presentation') state.receive(packet);
      if (packet.type === 'frame') {
        state.painted({ sequence: packet.frame.sequence, width: packet.frame.width, height: packet.frame.height, target: packet.frame.target });
        await connection.receive({ type: 'ack', generation, frame: packet.frame.sequence });
      }
    }
  };
  let sequence = 0;
  const paint = () => {
    const number = ++sequence;
    resource.publish({ sequence: number, width: 640, height: 480, mime: 'image/jpeg', data: 'aGVsbG8=', target });
    resource.present({ frame: { sequence: number, width: 640, height: 480, target }, cursor: { x: number, y: 1 } });
  };
  return { resource, paint, show, packets, drawn: () => drawn };
}

describe('the decoration of pictures that wait their turn', () => {
  it('stays on the picture shown while the page paints faster than it is watched', async () => {
    const s = await watched();
    const seen: unknown[] = [];
    s.paint();
    for (let round = 0; round < 4; round++) {
      // Two more are painted before the viewer has shown the one on its way: the older of them is never sent.
      s.paint();
      s.paint();
      await s.show();
      seen.push(s.drawn()?.cursor?.x);
    }
    expect(seen).toEqual([1, 3, 5, 7]);
    const sent = s.packets.flatMap(packet => packet.type === 'presentation' ? [packet.presentation!.frame.sequence] : []);
    expect(sent).toEqual([1, 3, 5, 7, 9]);
  });

  it('is cleared at once, and the one that was waiting is not brought back', async () => {
    const s = await watched();
    s.paint();
    s.paint();
    s.resource.present(null);
    await s.show();
    await s.show();
    expect(s.drawn()).toBeNull();
    expect(s.packets.flatMap(packet => packet.type === 'presentation' ? [packet.presentation && packet.presentation.frame.sequence] : []))
      .toEqual([1, null]);
  });
});

describe('a viewer on another computer', () => {
  it('is sent video: only what is about to travel is encoded, and its decoration follows it', async () => {
    const resources = new AppProjections(() => {});
    const resource = resources.open(owner, { input: async () => {}, disconnect: async () => {}, refresh() {}, close() {} });
    const packets: ProjectionHostPacket[] = [];
    const encodes: Array<{ data: string; done(): void }> = [];
    const video = {
      encode: vi.fn((frame: { data: string }) => new Promise<{ key: boolean; data: string }>(resolve => {
        encodes.push({ data: frame.data, done: () => resolve({ key: encodes.length === 1, data: 'dmlkZW8=' }) });
      })),
      close: vi.fn(),
    };
    const connection = resources.connect(owner, resource.id, { transport: 'device', video, presentation: true,
      send: packet => packets.push(packet), onClose: () => () => {} });
    const paint = (sequence: number) => {
      resource.publish({ sequence, width: 640, height: 480, mime: 'image/jpeg', data: btoa(`picture ${sequence}`), target });
      resource.present({ frame: { sequence, width: 640, height: 480, target }, cursor: { x: sequence, y: 1 } });
    };
    const sent = () => packets.flatMap(packet => packet.type === 'frame' ? [`frame ${packet.frame.sequence} ${packet.frame.mime}`]
      : packet.type === 'presentation' ? [`presentation ${packet.presentation?.frame.sequence}`] : []);
    paint(1); paint(2); paint(3);
    expect(sent()).toEqual([]);
    expect(video.encode).toHaveBeenCalledTimes(1);
    encodes[0]!.done();
    await vi.waitFor(() => expect(sent()).toEqual(['frame 1 video/h264', 'presentation 1']));
    const generation = packets.find(packet => packet.type === 'state')!.generation;
    await connection.receive({ type: 'ack', generation, frame: 1 });
    // The picture painted in between is never encoded, so the stream has no hole.
    expect(video.encode.mock.calls.map(([frame]) => atob(frame.data))).toEqual(['picture 1', 'picture 3']);
    encodes[1]!.done();
    await vi.waitFor(() => expect(sent().slice(2)).toEqual(['frame 3 video/h264', 'presentation 3']));
    await connection.receive({ type: 'ack', generation, frame: 3 });
    // The page stands still: the picture shown is encoded once more, and only once.
    await vi.waitFor(() => expect(encodes).toHaveLength(3), { timeout: 2000 });
    encodes[2]!.done();
    await vi.waitFor(() => expect(sent().slice(4)).toEqual(['frame 3 video/h264']));
    await connection.receive({ type: 'ack', generation, frame: 3 });
    await new Promise(resolve => setTimeout(resolve, 400));
    expect(encodes.map(entry => atob(entry.data))).toEqual(['picture 1', 'picture 3', 'picture 3']);
    connection.close();
    expect(video.close).toHaveBeenCalledOnce();
  });

  it('has several on their way: an ACK covers the pictures before it, and each says which it follows', async () => {
    const resources = new AppProjections(() => {});
    const resource = resources.open(owner, { input: async () => {}, disconnect: async () => {}, refresh() {}, close() {} });
    const packets: ProjectionHostPacket[] = [];
    const video = { encode: vi.fn(async () => ({ key: false, data: 'dmlkZW8=' })), close: vi.fn() };
    const connection = resources.connect(owner, resource.id, { transport: 'device', video, send: packet => packets.push(packet), onClose: () => () => {} });
    const paint = (sequence: number) => resource.publish({ sequence, width: 640, height: 480, mime: 'image/jpeg', data: 'aGVsbG8=' });
    const frames = () => packets.flatMap(packet => packet.type === 'frame' && packet.frame.mime === 'video/h264'
      ? [[packet.frame.sequence, packet.frame.follows]] : []);
    paint(1);
    await vi.waitFor(() => expect(frames()).toHaveLength(1));
    paint(2);
    await vi.waitFor(() => expect(frames()).toHaveLength(2));
    // Two are on their way: the window is full and the next one waits, unencoded.
    paint(3); paint(4);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(video.encode).toHaveBeenCalledTimes(2);
    const generation = packets.find(packet => packet.type === 'state')!.generation;
    await connection.receive({ type: 'ack', generation, frame: 2 });
    await vi.waitFor(() => expect(frames()).toEqual([[1, 0], [2, 1], [4, 2]]));
    // Input acts on a picture the person was shown: never on one still on its way.
    const click = (frame: number, sequence: number) => connection.receive({ type: 'input', generation, frame, sequence,
      input: { kind: 'text', text: 'a' } });
    await click(2, 1);
    await expect(click(4, 2)).rejects.toThrow('Stale projection input');
    // The first one's ACK arrives late: the later one already covered it.
    await connection.receive({ type: 'ack', generation, frame: 1 });
    await expect(connection.receive({ type: 'ack', generation, frame: 9 })).rejects.toThrow('Stale projection frame');
    connection.close();
  });
});

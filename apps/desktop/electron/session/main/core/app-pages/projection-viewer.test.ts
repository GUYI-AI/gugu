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
  const connection = resources.connect(owner, resource.id, { transport: 'device', presentation: true, send: packet => packets.push(packet), onClose: () => () => {} });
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

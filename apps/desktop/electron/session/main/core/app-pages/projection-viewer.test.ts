import { describe, expect, it, vi } from 'vitest';
import type { ProjectionHostPacket } from '@shared/extensions/projection-protocol';
import { ProjectionPresentationState, type ProjectionPresentation } from '@shared/extensions/projection-presentation';
import { AppProjections, type ProjectionSource } from './projection-resources';
import { fakePictureSender } from './picture-sender.fake';

const owner = { extensionId: 'browser-use', sessionId: 'task-animated' };
const target = { id: 'page', revision: 1 };
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

/** A page watched over video, which runs behind what is said beside it. */
async function watched() {
  const video = fakePictureSender();
  const resources = new AppProjections(() => {}, video.sender);
  const source = { input: vi.fn(async () => {}), disconnect: vi.fn(async () => {}), refresh: vi.fn(), close: vi.fn() } satisfies ProjectionSource;
  const resource = resources.open(owner, source);
  const packets: ProjectionHostPacket[] = [];
  const connection = resources.connect(owner, resource.id, { transport: 'device', presentation: true, send: packet => packets.push(packet), onClose: () => () => {} });
  await tick();
  const generation = (packets[0] as { generation: string }).generation;
  let drawn: ProjectionPresentation | null = null, read = 0;
  const state = new ProjectionPresentationState(resource.id, value => { drawn = value; });
  state.connect(generation);
  /** What was said beside the video since. */
  const hear = () => { for (const packet of packets.slice(read, read = packets.length)) if (packet.type === 'presentation') state.receive(packet); };
  /** The video now shows this frame. */
  const shows = (sequence: number) => state.painted({ sequence, width: 640, height: 480, target });
  let sequence = 0;
  const paint = async () => {
    const number = ++sequence;
    resource.publish({ sequence: number, width: 640, height: 480, mime: 'image/jpeg', data: 'aGVsbG8=', target });
    resource.present({ frame: { sequence: number, width: 640, height: 480, target }, cursor: { x: number, y: 1 } });
    await tick();
  };
  return { resource, connection, generation, video, paint, hear, shows, drawn: () => drawn };
}

describe('the decoration of a watched picture', () => {
  it('waits for its own picture while the video runs behind, and stays until a later one shows', async () => {
    const s = await watched();
    for (let n = 0; n < 5; n++) await s.paint();
    s.hear();
    const seen = [1, 2, 4].map(sequence => { s.shows(sequence); return s.drawn()?.cursor?.x; });
    expect(seen).toEqual([1, 2, 4]);
    // The next picture has no decoration yet: none of an older one is drawn on it.
    s.shows(6);
    expect(s.drawn()).toBeNull();
  });

  it('is cleared at once, and one that was waiting is not brought back', async () => {
    const s = await watched();
    await s.paint();
    await s.paint();
    s.resource.present(null);
    s.hear();
    s.shows(1);
    s.shows(2);
    expect(s.drawn()).toBeNull();
  });
});

describe('the pictures of a watched source', () => {
  it('input may name a picture once it has been drawn into the video, not before', async () => {
    const s = await watched();
    s.video.held.hold = true;
    await s.paint();
    const press = (sequence: number) => s.connection.receive({ type: 'input', generation: s.generation, frame: 1, sequence,
      input: { kind: 'pointer', action: 'down', x: 0.5, y: 0.5, button: 'left' } });
    await expect(press(1)).rejects.toThrow('Stale projection input');
    s.video.held.waiting.splice(0)[0]!();
    await tick();
    await press(2);
  });

  it('ends the video with its last viewer, so that the next one never sees an old picture', async () => {
    const s = await watched();
    const end = vi.spyOn(s.video.sender, 'end');
    s.connection.close();
    await tick();
    expect(end).toHaveBeenCalledOnce();
    await s.paint();
    expect(s.video.drawn).toEqual([]);
  });
});

describe('a viewer\'s connection', () => {
  it('is offered before any candidate of it, which a viewer could not use yet', async () => {
    const video = fakePictureSender();
    const join = video.sender.join;
    video.sender.join = async (source, viewer, iceServers, on) => {
      await tick();
      on({ candidate: { candidate: 'early' } });
      return join(source, viewer, iceServers, on);
    };
    const resources = new AppProjections(() => {}, video.sender);
    const resource = resources.open(owner, { input: async () => {}, disconnect: async () => {}, refresh: () => {}, close: () => {} });
    const packets: ProjectionHostPacket[] = [];
    resources.connect(owner, resource.id, { transport: 'device', send: packet => packets.push(packet), onClose: () => () => {} });
    await tick();
    await tick();
    expect(packets.slice(1)).toEqual([expect.objectContaining({ offer: 'offer' }), expect.objectContaining({ candidate: { candidate: 'early' } })]);
  });

  it('to another computer gives each end its connection servers; one on this computer needs none', async () => {
    const video = fakePictureSender();
    const joined: RTCIceServer[][] = [];
    const join = video.sender.join;
    video.sender.join = (source, viewer, iceServers, on) => { joined.push(iceServers); return join(source, viewer, iceServers, on); };
    const servers = [{ urls: ['turn:turn.example:3478'], username: '1:user', credential: 'x' }];
    const own = [{ urls: ['stun:turn.example:3478'] }];
    const ask = vi.fn(async () => ({ source: own, viewer: servers }));
    const resources = new AppProjections(() => {}, video.sender, ask);
    const resource = resources.open(owner, { input: async () => {}, disconnect: async () => {}, refresh: () => {}, close: () => {} });
    const offers = async (transport: 'local' | 'device') => {
      const packets: ProjectionHostPacket[] = [];
      resources.connect(owner, resource.id, { transport, send: packet => packets.push(packet), onClose: () => () => {} });
      await tick();
      await tick();
      return packets.filter(packet => packet.type === 'peer' && 'offer' in packet);
    };
    expect(await offers('device')).toEqual([expect.objectContaining({ iceServers: servers })]);
    expect(await offers('local')).toEqual([expect.objectContaining({ iceServers: [] })]);
    expect(joined).toEqual([own, []]);
    expect(ask).toHaveBeenCalledOnce();
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectionHost } from './projection-source';
import type { ProjectionHostPacket } from '@shared/extensions/projection-protocol';
import { projectionClient } from './projection-client';

/** The viewer's side of one peer connection, as far as the client uses it. */
class Peer {
  static all: Peer[] = [];
  localDescription: { type: string; sdp: string } | null = null;
  remote: unknown;
  connectionState = 'new';
  closed = false;
  candidates: unknown[] = [];
  ondatachannel?: (event: { channel: unknown }) => void;
  onicecandidate?: (event: { candidate: { toJSON(): unknown } | null }) => void;
  onconnectionstatechange?: () => void;
  constructor() { Peer.all.push(this); }
  async setRemoteDescription(value: unknown) { this.remote = value; }
  async createAnswer() { return { type: 'answer', sdp: 'my answer' }; }
  async setLocalDescription(value: { type: string; sdp: string }) { this.localDescription = value; }
  async addIceCandidate(value: unknown) { this.candidates.push(value); }
  close() { this.closed = true; }
}
beforeEach(() => { Peer.all = []; vi.stubGlobal('RTCPeerConnection', Peer); });
afterEach(() => { vi.unstubAllGlobals(); });

const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

function host() {
  let hear: (watch: string, packet: ProjectionHostPacket) => void = () => {};
  let watchId = '';
  const projection = {
    create: vi.fn(), publish: vi.fn(), close: vi.fn(), closed: vi.fn(), inputResult: vi.fn(),
    watch: vi.fn(async (args: { watchId: string }) => { watchId = args.watchId; }),
    unwatch: vi.fn(async () => {}), send: vi.fn(async () => {}),
  } as unknown as NonNullable<ProjectionHost['projection']>;
  let next: ((now: number, metadata: { rtpTimestamp: number }) => void) | undefined;
  const video = {
    requestVideoFrameCallback: (callback: typeof next) => { next = callback; return 1; },
    cancelVideoFrameCallback: () => {}, play: async () => {}, pause: () => {}, dispatchEvent: () => true, srcObject: null,
  } as unknown as HTMLVideoElement;
  /** What the viewer told the source over the data channel. */
  const told: string[] = [];
  let channel: { readyState: string; send(value: string): void; onmessage?: (message: { data: string }) => void };
  const emit = (packet: ProjectionHostPacket) => hear(watchId, packet);
  return {
    projection, video, told, emit,
    onProjection: (fn: typeof hear) => { hear = fn; return vi.fn(); },
    /** The source opens a connection of this generation, and its data channel. */
    async connect(generation: string, sourceId?: string) {
      emit({ type: 'state', generation, state: 'connecting', ...(sourceId ? { sourceId } : {}) });
      emit({ type: 'peer', generation, offer: 'offer', iceServers: [] });
      await flush();
      channel = { readyState: 'open', send: value => told.push(value) };
      Peer.all.at(-1)!.ondatachannel!({ channel });
    },
    /** The channel says which frame one picture of the video is. */
    name: (sequence: number, extra: object = {}) => channel.onmessage!({ data: JSON.stringify({ rtp: sequence * 10, sequence, width: 1, height: 1, ...extra }) }),
    /** The video puts that picture on screen. */
    shows(sequence: number) { const callback = next; next = undefined; callback?.(0, { rtpTimestamp: sequence * 10 }); },
    picture(sequence: number, extra: object = {}) { this.name(sequence, extra); this.shows(sequence); },
  };
}

describe('the watched picture and input routing', () => {
  it('answers the offer over the watch and exchanges candidates', async () => {
    const h = host();
    const client = await projectionClient(h, 'source', { video: h.video });
    await h.connect('a');
    expect(h.projection.send).toHaveBeenCalledWith({ watchId: expect.any(String), packet: { type: 'peer', generation: 'a', answer: 'my answer' } });
    h.emit({ type: 'peer', generation: 'a', candidate: { candidate: 'theirs' } });
    await flush();
    expect(Peer.all[0]!.candidates).toEqual([{ candidate: 'theirs' }]);
    Peer.all[0]!.onicecandidate!({ candidate: { toJSON: () => ({ candidate: 'mine' }) } });
    expect(h.projection.send).toHaveBeenLastCalledWith({ watchId: expect.any(String), packet: { type: 'peer', generation: 'a', candidate: { candidate: 'mine' } } });
    await client.close();
    expect(Peer.all[0]!.closed).toBe(true);
  });

  it('decorates only the matching shown target and clears on host invalidation or disconnect', async () => {
    const h = host(), presentation = vi.fn();
    const target = { id: 'window-7', revision: 1 };
    const value = { frame: { sequence: 1, width: 1, height: 1, target }, targetLabel: 'Editor' };
    const client = await projectionClient(h, 'watch-alias', { video: h.video, presentation });
    await h.connect('a', 'source');
    h.emit({ type: 'presentation', sourceId: 'source', generation: 'a', revision: 1, presentation: value });
    expect(presentation).toHaveBeenLastCalledWith(null);
    h.picture(1, { target });
    expect(presentation).toHaveBeenLastCalledWith(value);
    h.emit({ type: 'presentation', sourceId: 'source', generation: 'a', revision: 2, presentation: null });
    h.emit({ type: 'presentation', sourceId: 'source', generation: 'a', revision: 1, presentation: value });
    expect(presentation).toHaveBeenLastCalledWith(null);
    h.emit({ type: 'state', generation: 'a', state: 'closed' });
    h.emit({ type: 'presentation', sourceId: 'source', generation: 'a', revision: 3, presentation: value });
    expect(presentation).toHaveBeenLastCalledWith(null);
    await client.close();
  });

  it('is live and takes input once the picture on screen has its name, whichever arrives first, and says what it showed once', async () => {
    const h = host(), state = vi.fn(), painted = vi.fn();
    const client = await projectionClient(h, 'source', { video: h.video, state, painted });
    await h.connect('a');
    await expect(client.input({ kind: 'text', text: 'before' })).rejects.toThrow(/not ready/);
    h.shows(1);
    expect(state).toHaveBeenLastCalledWith('connecting', undefined);
    h.name(1);
    expect(state).toHaveBeenLastCalledWith('live', undefined);
    h.shows(1);
    expect(h.told).toEqual(['1']);
    await client.input({ kind: 'text', text: '中文粘贴' });
    expect(h.projection.send).toHaveBeenLastCalledWith({ watchId: expect.any(String), packet: { type: 'input', generation: 'a', frame: 1, sequence: 1, input: { kind: 'text', text: '中文粘贴' } } });
    h.picture(2);
    expect(h.told).toEqual(['1', '2']);
    expect(painted).toHaveBeenLastCalledWith({ sequence: 2, width: 1, height: 1 });
    await client.close();
    expect(painted).toHaveBeenLastCalledWith(null);
  });

  it('a replaced or closed connection cannot re-enable input', async () => {
    const h = host();
    const client = await projectionClient(h, 'source', { video: h.video });
    await h.connect('old');
    h.emit({ type: 'state', generation: 'old', state: 'closed' });
    h.picture(1);
    await expect(client.input({ kind: 'text', text: 'late' })).rejects.toThrow(/not ready/);
    await h.connect('new');
    h.emit({ type: 'peer', generation: 'old', offer: 'stale', iceServers: [] });
    await flush();
    expect(Peer.all).toHaveLength(2);
    h.picture(3);
    await client.input({ kind: 'text', text: 'new' });
    expect(h.projection.send).toHaveBeenLastCalledWith(expect.objectContaining({ packet: expect.objectContaining({ generation: 'new', frame: 3, sequence: 1 }) }));
    await client.close();
  });

  it('sends every input at once, in order, while earlier input is still unanswered, and drops none', async () => {
    const h = host();
    const sent: number[] = [];
    // Every call is a round trip that has not come back: a slow page, or a busy app.
    vi.mocked(h.projection.send).mockImplementation(({ packet }) => {
      if (packet.type === 'input') sent.push(packet.sequence);
      return new Promise<void>(() => {});
    });
    const client = await projectionClient(h, 'source', { video: h.video });
    await h.connect('a');
    h.picture(1);
    const click = { kind: 'pointer' as const, button: 'left' as const, x: 0.5, y: 0.5 };
    void client.input({ ...click, action: 'down' });
    void client.input({ ...click, action: 'up' });
    for (let index = 0; index < 100; index++) void client.input({ kind: 'text', text: String(index) });
    expect(sent).toEqual(Array.from({ length: 102 }, (_, index) => index + 1));
    await client.close();
  });

  it('fails a release the other computer refuses, also when the transport answers the refusal', async () => {
    const h = host();
    vi.mocked(h.projection.send).mockImplementation(async ({ packet }) => packet.type === 'release'
      ? { status: 'rejected', reason: 'refused there' } : { status: 'applied' });
    const client = await projectionClient(h, 'source', { video: h.video });
    await h.connect('a');
    h.picture(1);
    await client.input({ kind: 'key', action: 'down', key: 'Shift' });
    await expect(client.release()).rejects.toThrow('refused there');
    await client.close();
  });

  it('reports an input whose answer never came back as unconfirmed, not applied', async () => {
    const h = host();
    vi.mocked(h.projection.send).mockImplementation(async ({ packet }) => { if (packet.type === 'input') throw new Error('Viewer closed'); });
    const client = await projectionClient(h, 'source', { video: h.video });
    await h.connect('a');
    h.picture(1);
    await expect(client.input({ kind: 'text', text: 'x' })).resolves.toEqual(expect.objectContaining({ status: 'unknown' }));
    await client.close();
  });

  it('reports a video connection that failed', async () => {
    const h = host(), error = vi.fn();
    const client = await projectionClient(h, 'source', { video: h.video, error });
    await h.connect('a');
    Peer.all[0]!.connectionState = 'failed';
    Peer.all[0]!.onconnectionstatechange!();
    expect(error).toHaveBeenCalledWith(new Error('The picture connection failed'));
    await client.close();
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectionHostPacket } from '@shared/extensions/projection-protocol';
import type { SessionAppPageState } from '@shared/browser-session-app-page';
import { AppProjections, type ProjectionSource } from '../app-pages/projection-resources';
import { revokeAppProgramAccess } from '../sessions/app-session-calls';
import { createProjectionRemoteHost, PROJECTION_REMOTE_VIEWERS, REALTIME_FRAME_CHARS, type ProjectionRemoteSources } from '../app-pages/projection-remote-host';
import { HostLocaleStore, installHostLocaleStore } from '../../../../foundation/host-locale-store';
import { projectionRemoteEvent, setProjectionRemoteCaller, watchRemoteProjection } from '../app-pages/projection-remote-viewer';

installHostLocaleStore(new HostLocaleStore(() => ['en-US']));

const owner = { extensionId: 'browser-use', sessionId: 'task-on-d22' };
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

/**
 * Two computers in one process: the person's side (projection-remote-viewer) asks the session's machine
 * (projection-remote-host) through a fake device connection that, like the real one, answers calls and pushes events to
 * the asker only.
 */
function twoComputers(overrides: Partial<ProjectionSource> = {}, admit?: (input: Parameters<ProjectionRemoteSources['connect']>[0]) => void,
  page?: ProjectionRemoteSources['page']) {
  const resources = new AppProjections(() => {});
  const source: ProjectionSource = { input: vi.fn(async () => {}), disconnect: vi.fn(async () => {}), refresh: vi.fn(), close: vi.fn(), ...overrides };
  const resource = resources.open(owner, source);
  const host = createProjectionRemoteHost({
    connect: async (input, send) => {
      admit?.(input);
      const viewer = resources.connect({ extensionId: input.app, sessionId: input.session }, input.source, { transport: 'local', presentation: input.presentation === 1, send, onClose: () => () => {} });
      return { receive: viewer.receive, close: viewer.close };
    },
    page: page ?? (async () => { throw Object.assign(new Error('This task has no browser page'), { code: 'not-found' }); }),
  });
  const detached = new Set<() => void>();
  const pushed: unknown[] = [];
  setProjectionRemoteCaller({
    call: async (deviceId, type, payload) => {
      expect(deviceId).toBe('device-d22');
      const handler = host.handlers[type]!;
      // The wire is JSON both ways.
      return JSON.parse(JSON.stringify(await handler(JSON.parse(JSON.stringify(payload)), {
        request: {} as never, env: {},
        // The requester hands pushes over in their broadcast envelope, as both Gugu cloud and SSH deliver them.
        publishEvent: (event: unknown) => { pushed.push(event); projectionRemoteEvent('device-d22', JSON.parse(JSON.stringify({ type: 'broadcast', event: 'broadcast', payload: event }))); },
        asker: { onDetached: (listener: () => void) => { detached.add(listener); return () => detached.delete(listener); } } as never,
      })));
    },
  });
  const publish = (sequence: number) => resource.publish({ sequence, width: 1280, height: 720, mime: 'image/jpeg', data: 'aGVsbG8=' });
  return { resources, resource, source, host, publish, pushed, detach: () => { for (const listener of [...detached]) listener(); } };
}

async function watch(packets: ProjectionHostPacket[], id: string, version = '0.4.0') {
  return watchRemoteProjection('device-d22', { app: owner.extensionId, version, session: owner.sessionId, source: id }, packet => packets.push(packet));
}

afterEach(() => {
  setProjectionRemoteCaller(null);
  revokeAppProgramAccess(owner.extensionId);
});

describe('an App projection watched from another computer (#1607 node 5)', () => {
  it('a computer from before pictures were video is asked to update, and no second way of watching is tried', async () => {
    const call = vi.fn(async () => ({ error: { code: 'invalid_payload', message: 'Unknown option' } } as never));
    setProjectionRemoteCaller({ call });
    await expect(watchRemoteProjection('device-d22', { session: 'task', page: true, presentation: 1 }, () => {}))
      .rejects.toMatchObject({ code: 'update-needed', message: 'Update Gugu on that computer to watch it.' });
    expect(call).toHaveBeenCalledOnce();
  });
  it('a viewer from before pictures were video is told to update, and nothing is opened for it', async () => {
    const admitted = vi.fn();
    const c = twoComputers({}, admitted);
    const pushed: Array<{ packet: ProjectionHostPacket }> = [];
    expect(await c.host.handlers['appProjection.watch']!({ watch: 'a'.repeat(32), session: 'task', page: true, presentation: 1 },
      { request: {} as never, env: {}, publishEvent: (event: unknown) => { pushed.push(event as never); } })).toEqual({ result: { watching: true } });
    expect(pushed.map(event => event.packet)).toMatchObject([{ state: 'connecting' }, { state: 'closed', reason: expect.stringContaining('Update Gugu') }]);
    expect(admitted).not.toHaveBeenCalled();
    expect(c.host.size()).toBe(0);
  });
  it("a task page's toolbar there: its state comes back with the watch and as it changes; its controls reach the page", async () => {
    const control = vi.fn(async () => {});
    let report: ((state: SessionAppPageState) => void) | null = null;
    const page: SessionAppPageState = { url: 'https://example.com/', title: 'Example', isLoading: false, canGoBack: false, canGoForward: false };
    twoComputers({}, undefined, async (_session, _send, state) => {
      report = state;
      state(page);
      return { receive: async () => {}, control, close: () => {} };
    });
    const states: SessionAppPageState[] = [];
    const viewer = await watchRemoteProjection('device-d22', { session: 'task-on-d22', page: true }, () => {}, state => states.push(state));
    expect(states).toEqual([page]);
    report!({ ...page, url: 'https://example.org/', canGoBack: true });
    expect(states.at(-1)).toMatchObject({ url: 'https://example.org/', canGoBack: true });
    await viewer.control({ action: 'resize', width: 800, height: 600, scale: 2 });
    expect(control).toHaveBeenCalledWith({ action: 'resize', width: 800, height: 600, scale: 2 });
    // Not a control: refused there, before the page.
    await expect(viewer.control({ action: 'jump' } as never)).rejects.toMatchObject({ code: 'invalid_payload' });
    viewer.close();
  });

  it('returns the selected page evidence and capture through the same authenticated watch', async () => {
    const inspection = { target: { url: 'https://example.org/', selector: '#intro', targetPath: 'p#intro',
      rect: { x: 40, y: 20, width: 120, height: 40 }, viewport: { width: 800, height: 600, scrollX: 0, scrollY: 0 }, text: 'Selected evidence' },
      screenshot: 'data:image/png;base64,cGFnZQ==' };
    const control = vi.fn(async () => inspection);
    twoComputers({}, undefined, async () => ({ receive: async () => {}, control, close: () => {} }));
    const viewer = await watchRemoteProjection('device-d22', { session: 'task-on-d22', page: true }, () => {});
    const selection = { action: 'annotate' as const, query: { x: 0.25, y: 0.25, width: 0, height: 0 }, capture: true };
    expect(await viewer.control(selection)).toEqual(inspection);
    expect(control).toHaveBeenCalledWith(selection);
    await expect(viewer.control({ ...selection, query: { x: -1, y: 0, width: 0, height: 0 } })).rejects.toMatchObject({ code: 'invalid_payload' });
    expect(control).toHaveBeenCalledTimes(1);
    viewer.close();
  });

  it('pictures come back one at a time; acknowledged input reaches the source on that machine', async () => {
    const c = twoComputers();
    const packets: ProjectionHostPacket[] = [];
    const viewer = await watch(packets, c.resource.id);
    c.publish(1);
    c.publish(2);
    await tick();
    const generation = packets[0]!.type === 'state' ? packets[0]!.generation : '';
    // One picture in flight: the second waits for the first to be shown.
    expect(packets.filter(p => p.type === 'frame').map(p => p.type === 'frame' && p.frame.sequence)).toEqual([1]);
    expect(c.source.refresh).toHaveBeenCalledTimes(1);
    await viewer.receive({ type: 'ack', generation, frame: 1 });
    await tick();
    expect(packets.filter(p => p.type === 'frame').map(p => p.type === 'frame' && p.frame.sequence)).toEqual([1, 2]);
    // Each shown picture asks for the next: a watched picture keeps coming even when the window does not change.
    expect(c.source.refresh).toHaveBeenCalledTimes(2);
    await viewer.receive({ type: 'ack', generation, frame: 2 });
    await viewer.receive({ type: 'input', generation, frame: 2, sequence: 1, input: { kind: 'pointer', action: 'down', x: 0.5, y: 0.25, button: 'left' } });
    expect(c.source.input).toHaveBeenCalledWith({ kind: 'pointer', action: 'down', x: 0.5, y: 0.25, button: 'left' }, expect.objectContaining({ frame: expect.objectContaining({ sequence: 2 }) }));
    viewer.close();
    await tick();
    expect(c.host.size()).toBe(0);
    // Closing released what this viewer held.
    expect(c.source.disconnect).toHaveBeenCalledWith(generation);
  });

  it('a refusal on that machine comes back as the same outcome the page reads locally', async () => {
    const c = twoComputers({ input: async () => ({ status: 'rejected', reason: 'The page went away' }) });
    const packets: ProjectionHostPacket[] = [];
    const viewer = await watch(packets, c.resource.id);
    c.publish(1);
    await tick();
    const generation = packets[0]!.type === 'state' ? packets[0]!.generation : '';
    await viewer.receive({ type: 'ack', generation, frame: 1 });
    const failed = await viewer.receive({ type: 'input', generation, frame: 1, sequence: 1, input: { kind: 'text', text: 'hi' } }).catch(error => error);
    expect(failed).toMatchObject({ message: 'The page went away', uncertain: false, outcome: { status: 'rejected', reason: 'The page went away' } });
  });

  it('only the asked machine speaks for a watch, and pushes of other kinds are not taken', async () => {
    const c = twoComputers();
    const packets: ProjectionHostPacket[] = [];
    await watch(packets, c.resource.id);
    await tick();
    const before = packets.length;
    const watchId = (c.pushed[0] as { watch: string }).watch;
    expect(projectionRemoteEvent('device-other', { type: 'appProjection.packet', watch: watchId, packet: { type: 'state', generation: 'x', state: 'closed' } })).toBe(true);
    expect(packets.length).toBe(before);
    expect(projectionRemoteEvent('device-d22', { type: 'deviceAction.result' })).toBe(false);
  });

  it('refusals: another version of the App, a source of another App or task, too many viewers', async () => {
    const c = twoComputers({}, input => {
      if (input.version !== '0.4.0') throw Object.assign(new Error('That computer has version 0.4.0 of this App'), { code: 'version-mismatch' });
    });
    await expect(watch([], c.resource.id, '0.3.0')).rejects.toMatchObject({ code: 'version-mismatch' });
    await expect(watchRemoteProjection('device-d22', { app: 'other-app', version: '0.4.0', session: owner.sessionId, source: c.resource.id }, () => {}))
      .rejects.toThrow('Projection is not in this App session');
    const viewers = [];
    for (let index = 0; index < PROJECTION_REMOTE_VIEWERS; index++) viewers.push(await watch([], c.resource.id));
    await expect(watch([], c.resource.id)).rejects.toMatchObject({ code: 'busy' });
    for (const viewer of viewers) viewer.close();
  });

  it('a picture too large for the broadcast ends the watch there, saying why, instead of never arriving', async () => {
    const c = twoComputers();
    const packets: ProjectionHostPacket[] = [];
    await watch(packets, c.resource.id);
    // Just over the limit, in whole base64 quads.
    const data = 'A'.repeat((Math.floor(REALTIME_FRAME_CHARS / 4) + 1) * 4);
    c.resource.publish({ sequence: 1, width: 1280, height: 720, mime: 'image/png', data });
    await tick();
    expect(packets.filter(p => p.type === 'frame')).toEqual([]);
    expect(packets.at(-1)).toMatchObject({ type: 'state', state: 'closed',
      reason: `This picture (${Math.round(data.length / 1024)} KB) is too large to show on another device` });
    expect(c.pushed.some(event => JSON.stringify(event).length > REALTIME_FRAME_CHARS)).toBe(false);
    expect(c.host.size()).toBe(0);
    expect(c.source.disconnect).toHaveBeenCalled();
  });

  it("a task page's watch stays through an ended picture, and hears of the next one", async () => {
    let say!: (packet: ProjectionHostPacket) => void;
    const closed = vi.fn();
    const c = twoComputers({}, undefined, async (_session, send) => { say = send; return { receive: async () => {}, close: closed }; });
    const packets: ProjectionHostPacket[] = [];
    const viewer = await watchRemoteProjection('device-d22', { session: owner.sessionId, page: true }, packet => packets.push(packet));
    say({ type: 'state', generation: 'one', state: 'closed' });
    say({ type: 'state', generation: 'two', state: 'connecting' });
    expect(packets.map(packet => packet.type === 'state' && packet.state)).toEqual(['closed', 'connecting']);
    expect(c.host.size()).toBe(1);
    viewer.close();
    await tick();
    expect(c.host.size()).toBe(0);
    expect(closed).toHaveBeenCalledOnce();
  });

  it("asks a computer that started again for its task page watches, and leaves the news to others", async () => {
    const calls: { type: string; payload: { watch: string } }[] = [];
    setProjectionRemoteCaller({ call: async (_device, type, payload) => { calls.push({ type, payload: payload as { watch: string } }); return { result: {} } as never; } });
    const viewer = await watchRemoteProjection('device-d22', { session: 'task', page: true }, () => {});
    const app = await watchRemoteProjection('device-d22', { app: 'browser-use', version: '0.4.0', session: 'task', source: 'source' }, () => {});
    const ready = { type: 'broadcast', event: 'broadcast', payload: { type: 'taskhost.ready' } };
    expect(projectionRemoteEvent('device-other', ready)).toBe(false);
    expect(calls).toHaveLength(2);
    expect(projectionRemoteEvent('device-d22', ready)).toBe(false);
    expect(calls.slice(2)).toEqual([calls[0]]);
    viewer.close(); app.close();
  });

  it('the asking connection going away ends its viewers there', async () => {
    const c = twoComputers();
    await watch([], c.resource.id);
    expect(c.host.size()).toBe(1);
    c.detach();
    await tick();
    expect(c.host.size()).toBe(0);
    expect(c.source.disconnect).toHaveBeenCalled();
  });

  it('a malformed request is refused before anything is opened', async () => {
    const c = twoComputers();
    const handler = c.host.handlers['appProjection.watch']!;
    expect(await handler({ watch: 'short', app: 'a', version: '1', session: 's', source: 'x' }, { request: {} as never, env: {}, publishEvent: () => undefined }))
      .toMatchObject({ error: { code: 'invalid_payload' } });
    expect(await handler({ watch: 'a'.repeat(32), app: 'a', version: '1', session: 's', source: 'x', extra: 1 }, { request: {} as never, env: {}, publishEvent: () => undefined }))
      .toMatchObject({ error: { code: 'invalid_payload' } });
    expect(c.host.size()).toBe(0);
  });
});

import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { setImmediate as turn } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';
import type { ProjectionHostPacket } from '@shared/extensions/projection-protocol';
import { createServerSessionBrowser, PageTarget, PipeConnection } from './server-session-browser';
import { connectSessionAppPageScreen } from './session-app-page-screen';

vi.mock('@gugu/core/local/state/agentFileBoundary', () => ({ requireAgentFileTreeAccess: async () => {} }));

type Command = { id: number; method: string; params: Record<string, unknown>; sessionId?: string };

function fakeChrome(hold: (command: Command) => boolean) {
  const write = new PassThrough();
  const read = new PassThrough();
  const connection = new PipeConnection(write, read);
  const commands: Command[] = [];
  const deliver = (...messages: object[]) => { read.write(messages.map(message => JSON.stringify(message) + '\0').join('')); };
  const reply = (command: Command, result: unknown = {}) => deliver({ id: command.id, result });
  const child = Object.assign(new EventEmitter(), {
    pid: 42, exitCode: null as number | null, signalCode: null, kill: vi.fn(() => true),
  });
  let nextTarget = 0;
  const watched = new Set<unknown>();
  write.on('data', (data: Buffer) => {
    const command = JSON.parse(data.toString().slice(0, -1)) as Command;
    commands.push(command);
    if (hold(command)) return;
    let result: object = {};
    if (command.method === 'Target.createTarget') result = { targetId: `T${++nextTarget}` };
    if (command.method === 'Target.attachToTarget') {
      const target = command.params.targetId;
      result = { sessionId: `${watched.has(target) ? 'agent' : 'watch'}-${target}` };
      watched.add(target);
    }
    if (command.method === 'Page.getFrameTree') result = { frameTree: { frame: { id: 'main', url: 'about:blank' } } };
    if (command.method === 'Page.getNavigationHistory') result = { currentIndex: 0, entries: [{ id: 1, url: 'about:blank' }] };
    queueMicrotask(() => reply(command, result));
  });
  return {
    child, commands, deliver, reply, connection,
    spawn: () => ({ process: child as unknown as ChildProcess, connection }),
    exit() {
      child.exitCode = 0;
      connection.fail(new Error('fake Chrome exited'));
      child.emit('exit', 0, null);
    },
  };
}

describe('Server page projection over the real pipe adapter', () => {
  const metadata = { deviceWidth: 360, deviceHeight: 795, pageScaleFactor: 1 };
  async function projected(hold: (command: Command) => boolean = () => false) {
    const chrome = fakeChrome(hold);
    const page = new PageTarget(chrome.connection, 'projected');
    await page.watch();
    const frames: Extract<ProjectionHostPacket, { type: 'frame' }>[] = [];
    const viewer = await connectSessionAppPageScreen('server-projection', async () => page, packet => {
      if (packet.type === 'frame') frames.push(packet);
    });
    let session = 0;
    const paint = (data: string) => chrome.deliver({ method: 'Page.screencastFrame', sessionId: 'watch-projected',
      params: { data, sessionId: ++session, metadata } });
    const sent = (method: string) => chrome.commands.filter(command => command.method === method && command.sessionId === 'watch-projected');
    return { chrome, page, frames, viewer, paint, sent };
  }

  it('publishes each frame Chrome paints and acknowledges it, and an acknowledged picture asks for nothing more', async () => {
    const f = await projected();
    try {
      await turn();
      expect(f.sent('Page.startScreencast')).toHaveLength(1);
      f.paint('b2xk');
      await turn();
      expect(f.frames.map(packet => packet.frame)).toEqual([expect.objectContaining({ data: 'b2xk', width: 360, height: 795 })]);
      expect(f.sent('Page.screencastFrameAck').map(command => command.params)).toEqual([{ sessionId: 1 }]);
      const first = f.frames[0]!;
      await f.viewer.receive({ type: 'ack', generation: first.generation, frame: first.frame.sequence });
      await turn();
      expect(f.sent('Page.startScreencast')).toHaveLength(1);
      expect(f.sent('Page.stopScreencast')).toHaveLength(0);
      f.paint('bmV3');
      await turn();
      expect(f.frames.map(packet => packet.frame.data)).toEqual(['b2xk', 'bmV3']);
    } finally {
      f.chrome.exit();
      await f.viewer.close();
    }
  });

  it('shows a picture of any size Chrome paints, at the quality it was asked for', async () => {
    const f = await projected();
    try {
      await turn();
      const large = 'A'.repeat(4 * 400 * 1024);
      f.paint(large);
      await turn();
      expect(f.frames.map(packet => packet.frame.data)).toEqual([large]);
      expect(f.sent('Page.startScreencast').map(command => command.params?.quality)).toEqual([70]);
    } finally {
      f.chrome.exit();
      await f.viewer.close();
    }
  });

  it('keeps only the newest picture while a viewer has not acknowledged the one it was sent', async () => {
    const f = await projected();
    try {
      await turn();
      f.paint('b2xk');
      await turn();
      for (const data of ['MQ==', 'Mg==', 'Mw==']) f.paint(data);
      await turn();
      // Chrome is acknowledged frame by frame and keeps painting; the late viewer is sent nothing more yet.
      expect(f.sent('Page.screencastFrameAck')).toHaveLength(4);
      expect(f.frames.map(packet => packet.frame.data)).toEqual(['b2xk']);
      const first = f.frames[0]!;
      await f.viewer.receive({ type: 'ack', generation: first.generation, frame: first.frame.sequence });
      await turn();
      expect(f.frames.map(packet => packet.frame.data)).toEqual(['b2xk', 'Mw==']);
    } finally {
      f.chrome.exit();
      await f.viewer.close();
    }
  });

  it('paints the page again after a navigation, and the previous screencast\'s frames stay unpublished', async () => {
    let holdStop = false;
    let heldStop: Command | undefined;
    const f = await projected(command => {
      if (!holdStop || command.method !== 'Page.stopScreencast') return false;
      heldStop = command;
      return true;
    });
    try {
      await turn();
      f.paint('b2xk');
      await turn();
      const first = f.frames[0]!;
      await f.viewer.receive({ type: 'ack', generation: first.generation, frame: first.frame.sequence });
      holdStop = true;
      f.chrome.deliver({ method: 'Page.frameNavigated', sessionId: 'watch-projected', params: {
        frame: { id: 'main', loaderId: 'second', url: 'https://fixture.test/next' },
      } });
      await turn();
      expect(heldStop).toBeDefined();
      f.paint('b2xk');
      await turn();
      expect(f.frames.map(packet => packet.frame.data)).toEqual(['b2xk']);
      f.chrome.reply(heldStop!);
      await turn();
      expect(f.sent('Page.startScreencast')).toHaveLength(2);
      f.paint('bmV3');
      await turn();
      expect(f.frames.map(packet => packet.frame.data)).toEqual(['b2xk', 'bmV3']);
    } finally {
      f.chrome.exit();
      await f.viewer.close();
    }
  });

  it('asks again when a navigation is still handing the tab to the new page', async () => {
    let held: Command | undefined;
    let navigated = false;
    const f = await projected(command => {
      if (!navigated || held || command.method !== 'Page.startScreencast') return false;
      held = command;
      return true;
    });
    try {
      await turn();
      navigated = true;
      f.chrome.deliver({ method: 'Page.frameNavigated', sessionId: 'watch-projected', params: {
        frame: { id: 'main', loaderId: 'second', url: 'https://fixture.test/next' },
      } });
      await turn();
      f.chrome.deliver({ id: held!.id, sessionId: 'watch-projected', error: { message: 'Not attached to an active page' } });
      await vi.waitFor(() => expect(f.sent('Page.startScreencast')).toHaveLength(3));
      await turn();
      f.paint('bmV3');
      await turn();
      expect(f.frames.map(packet => packet.frame.data)).toEqual(['bmV3']);
    } finally {
      f.chrome.exit();
      await f.viewer.close();
    }
  });

  it('slows down on a page that keeps refusing the screencast, says so once, and starts over at a navigation', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    let stuck = false;
    const f = await projected(command => {
      if (!stuck || command.method !== 'Page.startScreencast') return false;
      queueMicrotask(() => f.chrome.deliver({ id: command.id, sessionId: 'watch-projected', error: { message: 'Not attached to an active page' } }));
      return true;
    });
    const failed = vi.fn();
    f.page.on('screen-error', failed);
    const navigate = (loaderId: string) => f.chrome.deliver({ method: 'Page.frameNavigated', sessionId: 'watch-projected', params: {
      frame: { id: 'main', loaderId, url: `https://fixture.test/${loaderId}` },
    } });
    const starts = () => f.sent('Page.startScreencast').length;
    try {
      await turn();
      stuck = true;
      navigate('second');
      await vi.advanceTimersByTimeAsync(2_000);
      expect(failed).toHaveBeenCalledOnce();
      const quick = starts();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(starts() - quick).toBeLessThanOrEqual(6);
      expect(failed).toHaveBeenCalledOnce();

      // A new page is asked at once, not at the slow pace.
      const before = starts();
      navigate('third');
      await turn();
      expect(starts()).toBe(before + 1);

      // Once the page takes the request, the picture comes back.
      stuck = false;
      await vi.advanceTimersByTimeAsync(2_000);
      f.paint('bmV3');
      await turn();
      expect(f.frames.map(packet => packet.frame.data)).toEqual(['bmV3']);

      // Closed while a retry is waiting: nothing more is asked.
      stuck = true;
      navigate('fourth');
      await turn();
      await f.viewer.close();
      const closed = starts();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(starts()).toBe(closed);
    } finally {
      f.chrome.exit();
      await f.viewer.close();
      vi.useRealTimers();
    }
  });
});

describe('Server browser over the real pipe adapter', () => {
  it('fails only the commands of what Chrome dropped: a destroyed target, its frames, or a detached session', async () => {
    const chrome = fakeChrome(command => command.method === 'Runtime.evaluate');
    const { connection, deliver } = chrome;
    await connection.send('Target.attachToTarget', { targetId: 'A' });
    await connection.send('Target.attachToTarget', { targetId: 'B' });
    deliver({ method: 'Target.attachedToTarget', params: { sessionId: 'frame-C', targetInfo: { targetId: 'C' } } });
    await turn();
    const gone = connection.send('Runtime.evaluate', {}, 'watch-A');
    const kept = connection.send('Runtime.evaluate', {}, 'watch-B');
    const frame = connection.send('Runtime.evaluate', {}, 'frame-C');
    deliver({ method: 'Target.targetDestroyed', params: { targetId: 'A' } });
    await expect(gone).rejects.toThrow('No target with given id found');
    deliver({ method: 'Target.targetDestroyed', params: { targetId: 'C' } });
    await expect(frame).rejects.toThrow('No target with given id found');
    chrome.reply(chrome.commands.filter(command => command.method === 'Runtime.evaluate')[1]!, { answered: true });
    await expect(kept).resolves.toEqual({ answered: true });
    const detached = connection.send('Runtime.evaluate', {}, 'watch-B');
    deliver({ method: 'Target.detachedFromTarget', params: { sessionId: 'watch-B' } });
    await expect(detached).rejects.toThrow('Session with given id not found');
  });

  it('reuses one page per task and waits for Chrome to exit on dispose', async () => {
    const chrome = fakeChrome(() => false);
    const browser = createServerSessionBrowser({ binary: () => null, profile: '/unused', spawn: chrome.spawn,
      log: { info: vi.fn(), warn: vi.fn() } });
    const page = await browser.pageFor('server', undefined, AbortSignal.timeout(10_000));
    expect(await browser.pageFor('server', undefined, AbortSignal.timeout(10_000))).toBe(page);
    expect(await browser.existingPage('server')).toBe(page);
    expect(chrome.commands.filter(command => command.method === 'Target.createTarget')).toHaveLength(1);
    let stopped = false;
    const done = browser.dispose().then(() => { stopped = true; });
    await turn();
    expect(chrome.commands.at(-1)?.method).toBe('Browser.close');
    expect(stopped).toBe(false);
    chrome.exit();
    await done;
  });

  it('copies from where the keyboard is, also in frames the page\'s own script cannot enter', async () => {
    // Three frames down: the first is of the same site (the same process), the other two each of another one.
    const chrome = fakeChrome(command => {
      const { method, params, sessionId } = command;
      const answer = (result: object) => { queueMicrotask(() => chrome.reply(command, result)); return true; };
      if (method === 'Runtime.evaluate' && params.returnByValue === false) {
        // The frame element the keyboard is in, seen from where the script runs.
        const inner = sessionId === 'watch-second' ? undefined : sessionId === 'watch-first' ? 'second'
          : params.contextId === 7 ? 'first' : 'same-site';
        return answer({ result: inner ? { objectId: inner } : {} });
      }
      if (method === 'Runtime.evaluate' && params.expression === 'take it') return answer({ result: { value: `taken in ${sessionId}` } });
      if (method === 'DOM.describeNode') return answer({ node: { frameId: params.objectId } });
      if (method !== 'Page.createIsolatedWorld') return false;
      if (params.frameId === 'same-site') return answer({ executionContextId: 7 });
      queueMicrotask(() => chrome.deliver({ id: command.id, error: { message: 'No frame for given id found' } }));
      return true;
    });
    const page = new PageTarget(chrome.connection, 'projected');
    await page.watch();
    await expect(page.inFocus('take it')).resolves.toBe('taken in watch-second');
    await turn();
    expect(chrome.commands.filter(command => command.method === 'Target.detachFromTarget').map(command => command.params.sessionId))
      .toEqual(['watch-first', 'watch-second']);
    page.destroy();
  });

  it('a watch begun with no page shows the one the task opens', async () => {
    const chrome = fakeChrome(() => false);
    const browser = createServerSessionBrowser({ binary: () => null, profile: '/unused', spawn: chrome.spawn, log: { info() {}, warn() {} } });
    const packets: ProjectionHostPacket[] = [];
    const viewer = await connectSessionAppPageScreen('server-waiting', () => browser.existingPage('server-waiting'), packet => packets.push(packet));
    expect(packets.map(packet => packet.type === 'state' && packet.state)).toEqual(['connecting', 'closed']);
    await browser.pageFor('server-waiting', undefined, new AbortController().signal);
    await vi.waitFor(() => expect(chrome.commands.map(command => command.method)).toContain('Page.startScreencast'));
    viewer.close();
  });
  it("takes the agent's captures by the session that holds a viewer's size, while one is held", async () => {
    const chrome = fakeChrome(() => false);
    const page = new PageTarget(chrome.connection, 'sized');
    await page.watch();
    page.debugger.attach();
    const taken = async () => {
      await page.debugger.sendCommand('Page.captureScreenshot', {});
      return chrome.commands.filter(command => command.method === 'Page.captureScreenshot').at(-1)!.sessionId;
    };
    const own = await taken();
    await page.control({ action: 'resize', width: 390, height: 700, scale: 2 });
    const sized = chrome.commands.find(command => command.method === 'Emulation.setDeviceMetricsOverride')!.sessionId;
    expect(await taken()).toBe(sized);
    expect(sized).not.toBe(own);
    await page.stopScreen();
    expect(await taken()).toBe(own);
  });
  it('sets the viewer\'s size again for each new document, and not after the last viewer has left', async () => {
    const chrome = fakeChrome(() => false);
    const page = new PageTarget(chrome.connection, 'sized');
    await page.watch();
    await page.control({ action: 'resize', width: 390, height: 700, scale: 2 });
    const sizes = () => chrome.commands.filter(command => command.method === 'Emulation.setDeviceMetricsOverride');
    const watch = sizes()[0]!.sessionId!;
    const said = async (method: string, params: Record<string, unknown> = {}) => {
      chrome.deliver({ method, sessionId: watch, params });
      await turn();
      return sizes().length;
    };
    expect(await said('Page.domContentEventFired')).toBe(2);
    expect(sizes()[1]).toMatchObject({ sessionId: watch, params: { width: 390, height: 700, deviceScaleFactor: 2 } });
    // A frame inside the page stopping is not the page.
    expect(await said('Page.frameStoppedLoading', { frameId: 'inner' })).toBe(2);
    expect(await said('Page.frameStoppedLoading', { frameId: 'main' })).toBe(3);
    await page.stopScreen();
    expect(await said('Page.domContentEventFired')).toBe(3);
  });
});

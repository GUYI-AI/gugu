import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { setImmediate as turn } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';
import type { ProjectionHostPacket } from '@shared/extensions/projection-protocol';
import { createServerSessionBrowser, PageTarget, PipeConnection } from './server-session-browser';
import { StandaloneBrowserPool } from './standalone-browser-pool';
import { connectSessionAppPageScreen } from './session-app-page-screen';

vi.mock('@gugu/core/local/state/agentFileBoundary', () => ({ requireAgentFileTreeAccess: async () => {} }));

type Command = { id: number; method: string; params: Record<string, unknown>; sessionId?: string };

function fakeChrome(hold: (command: Command) => boolean, respond?: (command: Command) => object | undefined) {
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
  write.on('data', (data: Buffer) => {
    const command = JSON.parse(data.toString().slice(0, -1)) as Command;
    commands.push(command);
    if (hold(command)) return;
    let result: object = {};
    if (command.method === 'Target.createTarget') result = { targetId: `T${++nextTarget}` };
    if (command.method === 'Target.attachToTarget') result = { sessionId: `watch-${command.params.targetId}` };
    if (command.method === 'Page.getFrameTree') result = { frameTree: { frame: { id: 'main', url: 'about:blank' } } };
    if (command.method === 'Page.getNavigationHistory') result = { currentIndex: 0, entries: [{ id: 1, url: 'about:blank' }] };
    queueMicrotask(() => reply(command, respond?.(command) ?? result));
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

const standaloneFixture = { executable: { path: '/fixture-chrome', version: 'Chromium 158.0.8127.36' } };

function fixture(hold: (command: Command) => boolean, standalone: typeof standaloneFixture | null = standaloneFixture) {
  const chromes: ReturnType<typeof fakeChrome>[] = [];
  const browser = createServerSessionBrowser({
    binary: () => null,
    profile: '/unused',
    standalone: standalone ?? undefined,
    spawn: () => {
      const chrome = fakeChrome(hold);
      chromes.push(chrome);
      return chrome.spawn();
    },
    log: { info: vi.fn(), warn: vi.fn() },
  });
  const open = (browserId: string, url?: string) => browser.pageFor(browserId, url, AbortSignal.timeout(10_000));
  return { chromes, browser, open };
}

function observe(operation: Promise<unknown>) {
  let value: unknown;
  let settled = false;
  const done = operation.then(result => { value = result; }, error => { value = error; }).then(() => { settled = true; });
  return { done, value: () => value, settled: () => settled };
}

describe('Browser launch mode', () => {
  it('keeps the server page behavior when only the test spawn hook is injected', async () => {
    const f = fixture(() => false, null);
    await f.open('server');
    const page = await f.browser.existingPage('server');
    expect(page?.serializedScreenClose).toBe(false);
    const stopped = f.browser.dispose();
    await turn();
    f.chromes[0]!.exit();
    await stopped;
  });
});

describe('Standalone page projection over the real pipe adapter', () => {
  it.each([
    { recovery: 'navigation', stalledMethod: 'Page.captureScreenshot', late: true },
    { recovery: 'a missing screenshot reply', stalledMethod: 'Page.captureScreenshot', late: false },
    { recovery: 'a late screenshot reply', stalledMethod: 'Page.captureScreenshot', late: true },
    { recovery: 'a missing layout reply', stalledMethod: 'Page.getLayoutMetrics', late: false },
  ])('publishes a fresh frame after $recovery', async ({ recovery, stalledMethod, late }) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    let loaderId = 'first', image = 'b2xk';
    let blocked: Command | undefined;
    let blockedAt = 0;
    let blockNextCommand = false;
    const chrome = fakeChrome(command => {
      if (command.sessionId === 'watch-other') return command.method === 'Page.captureScreenshot';
      if (!blockNextCommand || command.method !== stalledMethod) return false;
      blockNextCommand = false;
      blocked = command;
      blockedAt = Date.now();
      return true;
    }, command => {
      switch (command.method) {
        case 'Page.getFrameTree': return { frameTree: { frame: { id: 'main', loaderId, url: 'https://fixture.test/' } } };
        case 'Page.getLayoutMetrics': return { cssVisualViewport: { clientWidth: 360, clientHeight: 795, pageX: 0, pageY: 0, scale: 1 } };
        case 'Page.captureScreenshot': return { data: image };
        default: return undefined;
      }
    });
    let viewer: Awaited<ReturnType<typeof connectSessionAppPageScreen>> | undefined;
    try {
      const page = new PageTarget(chrome.connection, 'projected', true);
      const otherPage = new PageTarget(chrome.connection, 'other', true);
      const timeout = vi.fn();
      page.on('capture-timeout', timeout);
      await Promise.all([page.watch(), otherPage.watch()]);
      const frames: Extract<ProjectionHostPacket, { type: 'frame' }>[] = [];
      viewer = await connectSessionAppPageScreen('standalone-projection-recovery', async () => page, packet => {
        if (packet.type === 'frame') frames.push(packet);
      });
      await turn();
      expect(frames.map(packet => packet.frame.data)).toEqual(['b2xk']);
      const first = frames[0]!;
      await viewer.receive({ type: 'ack', generation: first.generation, frame: first.frame.sequence });

      blockNextCommand = true;
      await vi.advanceTimersByTimeAsync(250);
      expect(blocked).toBeDefined();
      image = 'bmV3';
      if (recovery === 'navigation') {
        const other = observe(otherPage.hostCommand('Page.captureScreenshot', {}));
        await turn();
        chrome.deliver({ method: 'Page.frameNavigated', sessionId: 'watch-projected', params: {
          frame: { id: 'subframe', parentId: 'main', loaderId: 'iframe', url: 'https://fixture.test/embed' },
        } });
        await turn();
        expect(frames.map(packet => packet.frame.data)).toEqual(['b2xk']);
        loaderId = 'second';
        chrome.deliver({ method: 'Page.frameNavigated', sessionId: 'watch-projected', params: {
          frame: { id: 'main', loaderId, url: 'https://fixture.test/next' },
        } });
        await turn();
        expect(other.settled()).toBe(false);
        const otherRequest = chrome.commands.find(command => command.method === 'Page.captureScreenshot' && command.sessionId === 'watch-other')!;
        chrome.reply(otherRequest, { data: 'c2libGluZw==' });
        await other.done;
        expect(other.value()).toEqual({ data: 'c2libGluZw==' });
        expect(timeout).not.toHaveBeenCalled();
      } else {
        // The projection can request a refresh while ACKing. Measure from the actual pipe command.
        await vi.advanceTimersByTimeAsync(4_999 - (Date.now() - blockedAt));
        expect(frames.map(packet => packet.frame.data)).toEqual(['b2xk']);
        expect(timeout).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(2);
        expect(timeout).toHaveBeenCalledExactlyOnceWith({ tabTargetId: 'projected', documentId: 'first',
          method: stalledMethod, requestId: blocked!.id, timeoutMs: 5_000 });
      }
      expect(frames.map(packet => packet.frame.data)).toEqual(['b2xk', 'bmV3']);
      const fresh = frames[1]!;
      await viewer.receive({ type: 'ack', generation: fresh.generation, frame: fresh.frame.sequence });
      if (late) {
        chrome.reply(blocked!, { data: 'bGF0ZQ==' });
        await turn();
        // ACK may request the latest frame again; the expired payload must never reappear.
        expect(frames.slice(2).every(packet => packet.frame.data === 'bmV3')).toBe(true);
      }
    } finally {
      chrome.exit();
      await viewer?.close();
      vi.useRealTimers();
    }
  });
});

describe('Standalone Chrome lifecycle over the real pipe adapter', () => {
  it.skipIf(process.platform === 'win32')('covers an unacknowledged Browser.close with the watchdog and waits for process exit before reusing the profile', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
    try {
      let armedAtClose = false;
      const f = fixture(call => {
        if (call.method !== 'Browser.close') return false;
        armedAtClose = vi.getTimerCount() > 0;
        return true;
      });
      await f.open('last');
      const chrome = f.chromes[0];
      const closing = observe(f.browser.dispose());
      const nextPage = observe(f.open('next'));
      await turn();

      expect(armedAtClose).toBe(true);
      await vi.advanceTimersByTimeAsync(4_999);
      expect(kill).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(kill).toHaveBeenCalledExactlyOnceWith(-42, 'SIGKILL');
      chrome.connection.fail(new Error('pipe closed before child exit'));
      await turn();
      expect(closing.settled()).toBe(false);
      expect(nextPage.settled()).toBe(false);
      expect(f.chromes).toHaveLength(1);

      chrome.exit();
      await Promise.all([closing.done, nextPage.done]);
      expect(closing.value()).toBeUndefined();
      expect(nextPage.value()).not.toBeInstanceOf(Error);
      expect(f.chromes).toHaveLength(2);
      f.chromes[1].exit();
    } finally {
      kill.mockRestore();
      vi.useRealTimers();
    }
  });

  it('cancels the watchdog for a normal exit before the deadline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const f = fixture(() => false);
      await f.open('last');
      const closing = observe(f.browser.dispose());
      await turn();
      const chrome = f.chromes[0];
      expect(chrome.commands).toContainEqual(expect.objectContaining({ method: 'Browser.close' }));
      expect(closing.settled()).toBe(false);
      chrome.exit();
      await closing.done;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(closing.value()).toBeUndefined();
      expect(chrome.child.kill).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('owns the spawned process before discovery settles, even when discovery fails during disposal', async () => {
    const f = fixture(call => call.method === 'Target.setDiscoverTargets');
    const opening = observe(f.open('probing'));
    await turn();
    const chrome = f.chromes[0]!;
    const closing = observe(f.browser.dispose());
    await turn();
    chrome.connection.fail(new Error('startup pipe closed'));
    await opening.done;
    await turn();
    const settledBeforeExit = closing.settled();
    chrome.exit();
    await closing.done;
    expect(opening.value()).toBeInstanceOf(Error);
    expect(settledBeforeExit).toBe(false);
    expect(closing.value()).toBeUndefined();
  });

  it.skipIf(process.platform === 'win32')('still observes a late child exit after an unsuccessful forced stop', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const failure = Object.assign(new Error('cannot force shutdown'), { code: 'EPERM' });
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => { throw failure; });
    try {
      const f = fixture(() => false);
      await f.open('last');
      const first = f.chromes[0]!;
      const closing = observe(f.browser.dispose());
      await vi.advanceTimersByTimeAsync(5_000);
      await closing.done;
      expect(closing.value()).toBe(failure);
      await expect(f.open('blocked')).rejects.toThrow('cannot force shutdown');
      expect(f.chromes).toHaveLength(1);
      first.exit();
      await turn();
      await expect(f.open('next')).resolves.toBeDefined();
      expect(f.chromes).toHaveLength(2);
      f.chromes[1]!.exit();
    } finally {
      kill.mockRestore();
      vi.useRealTimers();
    }
  });

  it('does not respawn after a disconnected browser exits if the pool rejected a waiting open', async () => {
    const f = fixture(() => false);
    const partition = 'persist:gugu-browser-profile-fixture';
    const pool = new StandaloneBrowserPool({
      profilesRoot: process.cwd(),
      installation: async () => ({ executable: '/fixture-chrome', version: 'fixture' }),
      create: () => f.browser,
    });
    const open = (browserId: string) => pool.pageFor({ browserId, partition, signal: AbortSignal.timeout(10_000) });
    await open('first');
    const chrome = f.chromes[0]!;
    chrome.connection.fail(new Error('pipe disconnected'));
    const waiting = observe(open('waiting'));
    await turn();
    expect(waiting.settled()).toBe(false);
    const disposing = observe(pool.dispose());
    await turn();
    chrome.exit();
    await Promise.all([disposing.done, waiting.done]);
    expect(waiting.value()).toMatchObject({ message: 'The standalone browser pool is closed' });
    expect(disposing.value()).toBeUndefined();
    expect(f.chromes).toHaveLength(1);
  });

  it.each(['denied', 'timed out'] as const)('cancels a stuck Page.enable, retains a close that is %s, and releases on actual exit', async reason => {
    let holdWatch = true;
    const f = fixture(call => (holdWatch && call.method === 'Page.enable') || call.method === 'Target.closeTarget');
    const partition = 'persist:gugu-browser-profile-fixture';
    const foreign = 'persist:gugu-browser-profile-foreign';
    const pool = new StandaloneBrowserPool({
      profilesRoot: process.cwd(),
      installation: async () => ({ executable: '/fixture-chrome', version: 'fixture' }),
      create: () => f.browser,
    });
    const controller = new AbortController();
    const pending = observe(pool.pageFor({ browserId: 'opening', partition, signal: controller.signal }));
    await turn();
    const chrome = f.chromes[0]!;
    expect(chrome.commands.some(call => call.method === 'Page.enable')).toBe(true);
    const closeDeadline = new AbortController();
    const timeout = reason === 'timed out' && vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(closeDeadline.signal);
    controller.abort(new Error('open cancelled'));
    await turn();
    const command = chrome.commands.find(call => call.method === 'Target.closeTarget');
    if (timeout) {
      timeout.mockRestore();
      if (command) chrome.reply(command, { success: true });
      await turn();
      closeDeadline.abort(new Error('Timed out waiting for target destruction'));
    } else if (command) {
      chrome.deliver({ id: command.id, error: { message: 'Refused to close the opening target' } });
    }
    await turn();
    const settledWithLiveProcess = pending.settled();
    if (!settledWithLiveProcess) chrome.exit();
    await pending.done;
    expect(settledWithLiveProcess).toBe(true);
    expect(pending.value()).toMatchObject({
      message: reason === 'timed out' ? 'Timed out waiting for target destruction' : 'Refused to close the opening target',
    });
    const signal = new AbortController().signal;
    await expect(pool.pageFor({ browserId: 'opening', partition: foreign, signal })).rejects.toThrow('another profile');
    const retry = observe(pool.closeTab('opening'));
    await turn();
    const second = chrome.commands.filter(call => call.method === 'Target.closeTarget')[1]!;
    expect(second.params.targetId).toBe(command?.params.targetId);
    chrome.exit();
    await retry.done;
    expect(retry.value()).toBeUndefined();
    holdWatch = false;
    await pool.pageFor({ browserId: 'opening', partition: foreign, signal });
    const disposed = pool.dispose();
    await turn();
    f.chromes[1]!.exit();
    await disposed;
  });

  it('preserves the live target when Chrome rejects its close, then retries it', async () => {
    const f = fixture(command => command.method === 'Target.closeTarget');
    const target = await f.open('owned');
    const chrome = f.chromes[0]!;
    const firstClose = observe(f.browser.closeSession('owned'));
    await turn();
    const firstCommand = chrome.commands.filter(command => command.method === 'Target.closeTarget')[0]!;
    chrome.deliver({ id: firstCommand.id, error: { message: 'Refused to close the target' } });
    await firstClose.done;
    expect(firstClose.value()).toMatchObject({ message: 'Refused to close the target' });
    expect(await f.browser.existingPage('owned')).toBe(target);
    const retry = observe(f.browser.closeSession('owned'));
    await turn();
    const secondCommand = chrome.commands.filter(command => command.method === 'Target.closeTarget')[1]!;
    expect(secondCommand.params.targetId).toBe(firstCommand.params.targetId);
    chrome.reply(secondCommand, { success: true });
    await turn();
    expect(retry.settled()).toBe(false);
    chrome.deliver({ method: 'Target.targetDestroyed', params: { targetId: secondCommand.params.targetId } });
    await retry.done;
    expect(retry.value()).toBeUndefined();
    expect(await f.browser.existingPage('owned')).toBeNull();
    chrome.exit();
  });

  it('accepts a close when Chrome reports the target destroyed before the command error', async () => {
    const f = fixture(command => command.method === 'Target.closeTarget');
    await f.open('owned');
    const chrome = f.chromes[0]!;
    const closing = observe(f.browser.closeSession('owned'));
    await turn();
    const command = chrome.commands.find(item => item.method === 'Target.closeTarget')!;
    chrome.deliver(
      { method: 'Target.targetDestroyed', params: { targetId: command.params.targetId } },
      { id: command.id, error: { message: 'No target with given id' } },
    );
    await closing.done;
    expect(closing.value()).toBeUndefined();
    expect(await f.browser.existingPage('owned')).toBeNull();
    chrome.exit();
  });

  it('keeps a queued same-ID open across the old pipe closing, so the new process creates one target', async () => {
    const f = fixture(() => false);
    await f.open('old');
    const old = f.chromes[0]!;
    const stopping = f.browser.dispose();
    await turn();
    const nextUrl = 'https://fixture.test/reopen-once';
    const first = f.open('next', nextUrl);
    await turn();
    old.connection.fail(new Error('old pipe disconnected before exit'));
    const second = f.open('next', nextUrl);
    old.exit();
    await stopping;
    const [one, two] = await Promise.all([first, second]);
    const latest = f.chromes[1]!;
    const targetCreates = latest.commands.filter(call => call.method === 'Target.createTarget' && call.params.url === nextUrl);
    expect(targetCreates).toHaveLength(1);
    expect(one).toBe(two);
    expect(await f.browser.existingPage('next')).toBe(one);
    latest.exit();
  });

  it('reattaches an independently detached watch session to the original live target on reopen', async () => {
    let attachments = 0;
    const chrome = fakeChrome(() => false, call => call.method === 'Target.attachToTarget'
      ? { sessionId: 'watch-attachment-' + ++attachments } : undefined);
    const browser = createServerSessionBrowser({
      binary: () => null, profile: '/unused', standalone: standaloneFixture,
      spawn: chrome.spawn, log: { info: vi.fn(), warn: vi.fn() },
    });
    const signal = new AbortController().signal;
    const original = await browser.pageFor('page', 'https://fixture.test/watch', signal);
    chrome.deliver({ method: 'Target.detachedFromTarget', params: { sessionId: 'watch-attachment-1' } });
    const reopened = await browser.pageFor('page', 'https://fixture.test/watch', signal);
    expect(reopened).toBe(original);
    expect(chrome.commands.filter(call => call.method === 'Target.createTarget')).toHaveLength(1);
    await expect(reopened.hostCommand?.('Page.getFrameTree', {})).resolves.toBeDefined();
    expect(chrome.commands.at(-1)?.sessionId).toBe('watch-attachment-2');
    chrome.exit();
  });

  it('settles a detached session without closing the live target or disturbing its other session', async () => {
    const f = fixture(call => call.method === 'Runtime.evaluate');
    const page = await f.open('page');
    const chrome = f.chromes[0];
    chrome.deliver({ method: 'Target.attachedToTarget', params: { sessionId: 'secondary', targetInfo: { targetId: 'T1' } } });
    const waiting = observe(chrome.connection.send('Runtime.evaluate', {}, 'secondary'));
    const primary = observe(chrome.connection.send('Runtime.evaluate', {}, 'watch-T1'));
    chrome.deliver({ method: 'Target.detachedFromTarget', params: { sessionId: 'secondary' } });
    await waiting.done;
    expect(waiting.value()).toBeInstanceOf(Error);
    await expect(chrome.connection.send('Runtime.evaluate', {}, 'secondary')).rejects.toThrow('Session with given id not found');
    expect(chrome.commands.filter(call => call.sessionId === 'secondary')).toHaveLength(1);
    expect(page.isDestroyed()).toBe(false);
    expect(primary.settled()).toBe(false);
    // The last one: the page's own title read on attach is an earlier evaluate on that session.
    chrome.reply(chrome.commands.findLast(call => call.sessionId === 'watch-T1' && call.method === 'Runtime.evaluate')!, { alive: true });
    await primary.done;
    expect(primary.value()).toEqual({ alive: true });
    chrome.exit();
  });
});

describe('cancelled standalone opens across a profile reset', () => {
  function resetFixture(mode: 'late-id' | 'refused-close') {
    const partition = 'persist:gugu-browser-profile-cancelled';
    const url = 'https://fixture.test/cancelled';
    const rigs: ReturnType<typeof fixture>[] = [];
    let held: Command | undefined;
    let refused = false;
    const pool = new StandaloneBrowserPool({
      profilesRoot: process.cwd(),
      installation: async () => ({ executable: '/fixture-chrome', version: 'fixture' }),
      create: () => {
        const rig = fixture(command => {
          const chrome = rig.chromes[0]!;
          if (command.method === 'Browser.close') {
            queueMicrotask(() => chrome.exit());
            return true;
          }
          if (!held && (mode === 'late-id'
            ? command.method === 'Target.createTarget' && command.params.url === url
            : command.method === 'Page.enable' && command.sessionId === 'watch-T2')) {
            held = command;
            return true;
          }
          if (command.method !== 'Target.closeTarget') return false;
          if (mode === 'refused-close' && !refused) {
            refused = true;
            queueMicrotask(() => chrome.deliver({ id: command.id, error: { message: 'close refused' } }));
          } else {
            queueMicrotask(() => {
              chrome.reply(command, { success: true });
              chrome.deliver({ method: 'Target.targetDestroyed', params: { targetId: command.params.targetId } });
            });
          }
          return true;
        });
        rigs.push(rig);
        return rig.browser;
      },
    });
    const open = (browserId: string, signal = new AbortController().signal) => pool.pageFor({
      browserId, partition, signal, url: browserId === 'x' ? url : 'https://fixture.test/' + browserId,
    });
    return {
      pool, open, rigs, held: () => held,
      requests: () => rigs.flatMap(rig => rig.chromes.flatMap(chrome => chrome.commands))
        .filter(command => command.method === 'Target.createTarget' && command.params.url === url),
      reset: (clean: () => Promise<void>) => pool.resetProfile(partition, clean),
    };
  }

  it.each(['queued', 'reserved'] as const)('keeps %s ownership while reaping a cancelled open', async mode => {
    const f = resetFixture('refused-close');
    const local = 'persist:gugu-browser-profile-cancelled';
    const foreign = 'persist:gugu-browser-profile-reset-foreign';
    try {
      await f.open('anchor');
      const controller = new AbortController();
      const opening = observe(f.open('x', controller.signal));
      await turn();
      expect(f.held()?.method).toBe('Page.enable');
      controller.abort(new Error('cancelled'));
      await opening.done;
      expect(opening.value()).toMatchObject({ message: 'close refused' });

      let other: unknown;
      const resetting = f.reset(async () => {
        const attempt = observe(f.pool.pageFor({
          browserId: 'x', partition: foreign, url: 'https://foreign.test/x',
          signal: new AbortController().signal,
        }));
        await attempt.done;
        other = attempt.value();
      });
      // Both calls register synchronously before the reset reaches its first await.
      if (mode === 'reserved') f.pool.reserveTab('x', local);
      const retry = mode === 'queued' ? f.open('x') : undefined;
      await Promise.all([resetting, retry]);
      if (retry) expect((await retry).isDestroyed()).toBe(false);
      expect(other).toMatchObject({ message: 'The browser tab belongs to another profile' });
      expect(f.pool.livePartitions).not.toContain(foreign);
      await f.pool.closeTab('x');
      f.pool.reserveTab('x', foreign);
      await f.pool.closeTab('x');
    } finally { await f.pool.dispose(); }
  });

  it('never restores a refused-close target whose first open was cancelled before delivery', async () => {
    const f = resetFixture('refused-close');
    try {
      await f.open('anchor');
      const controller = new AbortController();
      const opening = observe(f.open('x', controller.signal));
      await turn();
      expect(f.held()?.method).toBe('Page.enable');
      controller.abort(new Error('cancelled'));
      await opening.done;
      expect(opening.value()).toMatchObject({ message: 'close refused' });
      await f.reset(async () => {});
      expect(f.requests()).toHaveLength(1);
      expect(await f.pool.existingPage('anchor')).not.toBeNull();
      expect(await f.pool.existingPage('x')).toBeNull();
    } finally { await f.pool.dispose(); }
  });

  it('rejects reset in bounded time while the target ID is unknown, then cleans up a late reply without restoring it', async () => {
    const f = resetFixture('late-id');
    const firstDeadline = new AbortController();
    const resetDeadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout')
      .mockReturnValueOnce(firstDeadline.signal).mockReturnValueOnce(resetDeadline.signal);
    try {
      const anchor = await f.open('anchor');
      const controller = new AbortController();
      const opening = observe(f.open('x', controller.signal));
      await turn();
      expect(f.held()?.method).toBe('Target.createTarget');
      controller.abort(new Error('cancelled'));
      await turn();
      firstDeadline.abort(new Error('target creation did not return'));
      await opening.done;
      expect(opening.value()).toMatchObject({ message: 'target creation did not return' });
      const foreign = 'persist:gugu-browser-profile-reset-foreign';
      expect(() => f.pool.reserveTab('x', foreign)).toThrow('another profile');

      const cleaning = vi.fn(async () => {});
      const resetting = observe(f.reset(cleaning));
      await turn();
      resetDeadline.abort(new Error('target creation is still pending'));
      await turn();
      const resetFinishedBeforeReply = resetting.settled();
      const pendingOther = observe(f.open('other'));
      await turn();
      const otherFinishedBeforeReply = pendingOther.settled();
      const anchorBeforeReply = await f.pool.existingPage('anchor');

      const chrome = f.rigs[0]!.chromes[0]!;
      chrome.reply(f.held()!, { targetId: 'late-cancelled-target' });
      await Promise.all([resetting.done, pendingOther.done]);
      await turn();
      expect(resetFinishedBeforeReply).toBe(true);
      expect(resetting.value()).toMatchObject({ message: 'target creation is still pending' });
      expect(otherFinishedBeforeReply).toBe(true);
      expect(anchorBeforeReply).toBe(anchor);
      expect(cleaning).not.toHaveBeenCalled();
      expect(chrome.commands).toContainEqual(expect.objectContaining({ method: 'Target.closeTarget',
        params: { targetId: 'late-cancelled-target' } }));
      await f.reset(async () => {});
      expect(f.requests()).toHaveLength(1);
      expect(await f.pool.existingPage('x')).toBeNull();
      expect(await f.pool.existingPage('anchor')).not.toBeNull();
      expect(await f.pool.existingPage('other')).not.toBeNull();
      f.pool.reserveTab('x', foreign);
      await f.pool.closeTab('x');
    } finally {
      timeout.mockRestore();
      await f.pool.dispose();
    }
  });
});

import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { setImmediate as turn } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';
import type { ProjectionHostPacket } from '@shared/extensions/projection-protocol';
import { createServerSessionBrowser, PageTarget, PipeConnection } from './server-session-browser';
import { wireStandalonePageDialogs } from './standalone-page-dialogs';
import { wireStandalonePageFeatures, type FeatureHost } from './standalone-page-features';
import { StandaloneBrowserPool } from './standalone-browser-pool';
import { setSessionHostLocale } from '../host-locale';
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

function fixture(hold: (command: Command) => boolean, standalone: typeof standaloneFixture | null = standaloneFixture,
  respond?: (command: Command) => object | undefined) {
  const chromes: ReturnType<typeof fakeChrome>[] = [];
  const browser = createServerSessionBrowser({
    binary: () => null,
    profile: '/unused',
    standalone: standalone ?? undefined,
    spawn: () => {
      const chrome = fakeChrome(hold, respond);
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
  const metadata = { deviceWidth: 360, deviceHeight: 795, pageScaleFactor: 1 };
  async function projected(hold: (command: Command) => boolean = () => false) {
    const chrome = fakeChrome(hold);
    const page = new PageTarget(chrome.connection, 'projected', true);
    const timeout = vi.fn();
    page.on('capture-timeout', timeout);
    await page.watch();
    const frames: Extract<ProjectionHostPacket, { type: 'frame' }>[] = [];
    const viewer = await connectSessionAppPageScreen('standalone-projection', async () => page, packet => {
      if (packet.type === 'frame') frames.push(packet);
    });
    let session = 0;
    const paint = (data: string) => chrome.deliver({ method: 'Page.screencastFrame', sessionId: 'watch-projected',
      params: { data, sessionId: ++session, metadata } });
    const sent = (method: string) => chrome.commands.filter(command => command.method === method && command.sessionId === 'watch-projected');
    return { chrome, page, timeout, frames, viewer, paint, sent };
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

  it.each([
    [true, 'Working in the page'],
    [false, '正在操作网页'],
  ])('captions an agent call for a standalone=%s page in the app\'s language or the default', (standalone, caption) => {
    setSessionHostLocale('en-US');
    const chrome = fakeChrome(() => false);
    const page = new PageTarget(chrome.connection, 'captioned', standalone);
    const call = new AbortController();
    page.feedback.followCall(call.signal);
    expect(page.feedback.snapshot().action?.label).toBe(caption);
    call.abort();
    chrome.exit();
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

  it('asks again when Chrome does not answer the screencast start', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    let held: Command | undefined;
    const f = await projected(command => {
      if (held || command.method !== 'Page.startScreencast') return false;
      held = command;
      return true;
    });
    try {
      await turn();
      expect(held).toBeDefined();
      await vi.advanceTimersByTimeAsync(4_999);
      expect(f.timeout).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2);
      expect(f.timeout).toHaveBeenCalledExactlyOnceWith({ tabTargetId: 'projected', documentId: 'uncommitted',
        method: 'Page.startScreencast', requestId: held!.id, timeoutMs: 5_000 });
      await turn();
      expect(f.sent('Page.startScreencast')).toHaveLength(2);
      f.paint('bmV3');
      await turn();
      expect(f.frames.map(packet => packet.frame.data)).toEqual(['bmV3']);
    } finally {
      f.chrome.exit();
      await f.viewer.close();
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

  it('opens a new tab before its first address answers, showing that address loading', async () => {
    // A server that has not started its response: Chrome has not answered Page.navigate.
    const chrome = fakeChrome(call => call.method === 'Page.navigate');
    const browser = createServerSessionBrowser({
      binary: () => null, profile: '/unused', standalone: { ...standaloneFixture, preparePage: async () => {} },
      spawn: chrome.spawn, log: { info: vi.fn(), warn: vi.fn() },
    });
    const page = await browser.pageFor('slow', 'https://slow.fixture.test/', AbortSignal.timeout(1_000)) as PageTarget;
    expect(chrome.commands.filter(call => call.method === 'Page.navigate').map(call => call.params)).toEqual([{ url: 'https://slow.fixture.test/' }]);
    expect(page.state()).toEqual(expect.objectContaining({ url: 'https://slow.fixture.test/', isLoading: true }));
    chrome.exit();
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

async function openedPage() {
  const f = fixture(() => false);
  const page = await f.open('opener') as PageTarget;
  const host = pageFeatureHost();
  await wireStandalonePageFeatures(page, host);
  return { page, chrome: f.chromes[0]!, host };
}

const TAB = ['menubar', 'toolbar', 'status', 'scrollbars'];
const POPUP = ['width=480', 'height=640'];

function windowRequest(targetId: string, url: string, windowFeatures: string[], userGesture?: boolean) {
  return { method: 'Page.windowOpen', sessionId: `watch-${targetId}`, params: { url, windowFeatures, userGesture } };
}

function pausedWindow(openerId: string, popup: string, url: string, canAccessOpener = true) {
  return { method: 'Target.attachedToTarget', params: {
    waitingForDebugger: true, sessionId: `held-${popup}`,
    targetInfo: { targetId: popup, type: 'page', openerId, canAccessOpener, url },
  } };
}

function pageFeatureHost() {
  return {
    openInNewTab: vi.fn(), openLoginWindow: vi.fn(), closeTab: vi.fn(), report: vi.fn(), loadFailed: vi.fn(),
    faviconsUpdated: vi.fn(), chooseFiles: vi.fn(async () => null),
  } satisfies FeatureHost;
}

describe('standalone Chrome pipe joined to the desktop policy', () => {
  it('resumes the original GitHub sign-in target with its opener and receives its simulated OAuth return', async () => {
    const f = fixture(() => false);
    const opener = await f.open('opener') as PageTarget;
    const chrome = f.chromes[0]!;
    const host = pageFeatureHost();
    await wireStandalonePageFeatures(opener, host);
    const oauth = 'https://github.com/login/oauth/authorize';
    chrome.deliver(windowRequest(opener.targetId, oauth, POPUP), pausedWindow(opener.targetId, 'login', 'about:blank'));
    await vi.waitFor(() => expect(host.openLoginWindow).toHaveBeenCalledExactlyOnceWith(oauth, 'login'));
    const page = await f.browser.pageFor('claimed', oauth, AbortSignal.timeout(1_000), 'login') as PageTarget;
    expect(page.targetId).toBe('login');
    expect(page.adoptedWindow).toBe(true);
    const onMessage = vi.fn();
    opener.debugger.attach();
    await opener.debugger.sendCommand('Runtime.enable');
    opener.debugger.on('message', onMessage);
    chrome.deliver({ method: 'Runtime.bindingCalled', sessionId: `agent-${opener.targetId}`, params: { name: 'oauthReturn', payload: 'accepted' } });
    expect(onMessage).toHaveBeenCalledWith({}, 'Runtime.bindingCalled', { name: 'oauthReturn', payload: 'accepted' }, '');
    expect(chrome.commands.filter(command => command.method === 'Runtime.runIfWaitingForDebugger').map(command => command.sessionId)).toEqual(['held-login']);
    expect(chrome.commands.filter(command => command.method === 'Target.createTarget')).toHaveLength(1);
    expect(chrome.commands.some(command => command.method === 'Page.navigate')).toBe(false);
  });

  it('claims an ordinary opener popup and three ordinary targets without a second navigation or login-only restrictions', async () => {
    const f = fixture(() => false);
    let page = await f.open('opener') as PageTarget;
    const chrome = f.chromes[0]!;
    for (const index of [0, 1, 2, 3]) {
      const host = pageFeatureHost();
      await wireStandalonePageFeatures(page, host);
      const url = `https://fixture.test/path/${index}`;
      const id = `child-${index}`;
      chrome.deliver(pausedWindow(page.targetId, id, url, index === 0), windowRequest(page.targetId, url, index === 0 ? POPUP : TAB));
      await vi.waitFor(() => expect(host.openInNewTab).toHaveBeenCalledExactlyOnceWith(url, id));
      page = await f.browser.pageFor(id, url, AbortSignal.timeout(1_000), id) as PageTarget;
      expect(page.adoptedWindow).toBe(false);
    }
    expect(chrome.commands.filter(command => command.method === 'Runtime.runIfWaitingForDebugger')).toHaveLength(4);
    expect(chrome.commands.filter(command => command.method === 'Target.createTarget')).toHaveLength(1);
    expect(chrome.commands.some(command => command.method === 'Page.navigate')).toBe(false);
  });

  it.each([false, true])('settles a self-closed popup quietly but reports another close failure (%s)', async failed => {
    const f = fixture(command => command.method === 'Target.closeTarget');
    const page = await f.open('opener') as PageTarget;
    const chrome = f.chromes[0]!;
    const host = pageFeatureHost();
    await wireStandalonePageFeatures(page, host);
    const url = 'about:blank';
    chrome.deliver(windowRequest(page.targetId, url, TAB), pausedWindow(page.targetId, 'gone', url));
    await vi.waitFor(() => expect(chrome.commands.some(command => command.method === 'Target.closeTarget')).toBe(true));
    const close = chrome.commands.find(command => command.method === 'Target.closeTarget')!;
    if (failed) chrome.deliver({ id: close.id, error: { message: 'Cannot close this target' } });
    else chrome.deliver({ method: 'Target.targetDestroyed', params: { targetId: 'gone' } });
    await turn();
    expect(host.openInNewTab).not.toHaveBeenCalled();
    expect(host.report).toHaveBeenCalledTimes(failed ? 1 : 0);
  });

  it.each([false, true])('matches a popup pair 1.1 seconds apart in either direction (%s) and denies an unmatched target', async targetFirst => {
    vi.useFakeTimers();
    try {
      const { page, chrome, host } = await openedPage();
      const url = 'https://fixture.test/late';
      const request = windowRequest(page.targetId, url, TAB);
      const paused = pausedWindow(page.targetId, 'late', 'about:blank');
      chrome.deliver(targetFirst ? paused : request);
      await vi.advanceTimersByTimeAsync(1_100);
      chrome.deliver(targetFirst ? request : paused);
      await turn();
      expect(host.openInNewTab).toHaveBeenCalledExactlyOnceWith(url, 'late');
      chrome.deliver(pausedWindow(page.targetId, 'unmatched', 'about:blank'));
      await vi.advanceTimersByTimeAsync(2_100);
      expect(chrome.commands.some(command => command.method === 'Target.closeTarget' && command.params.targetId === 'unmatched')).toBe(true);
      expect(chrome.commands.some(command => command.method === 'Runtime.runIfWaitingForDebugger' && command.sessionId === 'held-unmatched')).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it.each([false, true])('matches a login and ordinary tab by evidence, independent of target arrival order (%s)', async normalFirst => {
    const { page, chrome, host } = await openedPage();
    const normal = 'https://fixture.test/regular';
    const login = 'https://github.com/login/oauth/authorize';
    chrome.deliver(windowRequest(page.targetId, normal, TAB), windowRequest(page.targetId, login, POPUP));
    const normalTarget = pausedWindow(page.targetId, 'normal', normal);
    const loginTarget = pausedWindow(page.targetId, 'login', 'about:blank');
    chrome.deliver(normalFirst ? normalTarget : loginTarget, normalFirst ? loginTarget : normalTarget);
    await turn();
    expect(host.openInNewTab).toHaveBeenCalledExactlyOnceWith(normal, 'normal');
    expect(host.openLoginWindow).toHaveBeenCalledExactlyOnceWith(login, 'login');
  });

  it.each([false, true])('resolves two reversed blank targets after ignoring an expired request (login requested first: %s)', async loginFirst => {
    vi.useFakeTimers();
    try {
      const { page, chrome, host } = await openedPage();
      const regular = 'https://fixture.test/regular';
      const login = 'https://github.com/login/oauth/authorize';
      chrome.deliver(windowRequest(page.targetId, regular, TAB)); // No target ever arrived for this request.
      await vi.advanceTimersByTimeAsync(2_100);

      const regularRequest = windowRequest(page.targetId, regular, TAB);
      const loginRequest = windowRequest(page.targetId, login, POPUP);
      const regularTarget = pausedWindow(page.targetId, 'regular', 'about:blank');
      const loginTarget = pausedWindow(page.targetId, 'login', 'about:blank');
      chrome.deliver(
        ...(loginFirst ? [loginRequest, regularRequest, regularTarget, loginTarget]
          : [regularRequest, loginRequest, loginTarget, regularTarget]),
      );
      await turn();
      expect(host.openInNewTab).not.toHaveBeenCalled();
      expect(host.openLoginWindow).not.toHaveBeenCalled();

      const firstAddress = loginFirst ? { targetId: 'regular', url: regular } : { targetId: 'login', url: login };
      const secondAddress = loginFirst ? { targetId: 'login', url: login } : { targetId: 'regular', url: regular };
      chrome.deliver({ method: 'Target.targetInfoChanged', params: { targetInfo: firstAddress } });
      await turn();
      // The expired request still has no identity, so the other blank target isn't
      // evidence for the remaining request. It must report its own address.
      expect(host.openInNewTab).toHaveBeenCalledTimes(loginFirst ? 1 : 0);
      expect(host.openLoginWindow).toHaveBeenCalledTimes(loginFirst ? 0 : 1);
      chrome.deliver({ method: 'Target.targetInfoChanged', params: { targetInfo: secondAddress } });
      await turn();
      expect(host.openLoginWindow).toHaveBeenCalledExactlyOnceWith(login, 'login');
      expect(host.openInNewTab).toHaveBeenCalledExactlyOnceWith(regular, 'regular');
      expect(chrome.commands.filter(command => command.method === 'Runtime.runIfWaitingForDebugger')).toHaveLength(2);
    } finally { vi.useRealTimers(); }
  });

  it('does not give an expired ordinary request’s late target to a newer login', async () => {
    vi.useFakeTimers();
    try {
      const { page, chrome, host } = await openedPage();
      const ordinary = 'https://fixture.test/expired';
      const login = 'https://github.com/login/oauth/authorize';
      chrome.deliver(windowRequest(page.targetId, ordinary, TAB));
      await vi.advanceTimersByTimeAsync(2_100);
      chrome.deliver(windowRequest(page.targetId, login, POPUP), pausedWindow(page.targetId, 'stale-tab', 'about:blank'));
      await turn();
      const beforeAddress = host.openLoginWindow.mock.calls.slice();
      chrome.deliver({ method: 'Target.targetInfoChanged', params: { targetInfo: { targetId: 'stale-tab', url: ordinary } } },
        pausedWindow(page.targetId, 'real-login', login));
      await turn();
      expect(beforeAddress).toEqual([]);
      expect(host.openLoginWindow).toHaveBeenCalledExactlyOnceWith(login, 'real-login');
      expect(host.openInNewTab).not.toHaveBeenCalled();
      expect(chrome.commands.filter(command => command.method === 'Runtime.runIfWaitingForDebugger').map(command => command.sessionId)).toEqual(['held-real-login']);
      await vi.advanceTimersByTimeAsync(2_100);
      expect(chrome.commands.some(command => command.method === 'Target.closeTarget' && command.params.targetId === 'stale-tab')).toBe(true);
    } finally { vi.useRealTimers(); }
  });

  it('does not give a late ordinary target to a new login at the identical address', async () => {
    vi.useFakeTimers();
    try {
      const { page, chrome, host } = await openedPage();
      const url = 'https://github.com/login/oauth/authorize';
      chrome.deliver(windowRequest(page.targetId, url, TAB));
      await vi.advanceTimersByTimeAsync(2_100);
      chrome.deliver(windowRequest(page.targetId, url, POPUP), pausedWindow(page.targetId, 'old-tab', 'about:blank'));
      chrome.deliver({ method: 'Target.targetInfoChanged', params: { targetInfo: { targetId: 'old-tab', url } } },
        pausedWindow(page.targetId, 'real-login', url));
      await turn();
      // Neither target carries window-kind evidence. Even the real login cannot be guessed.
      expect(host.openLoginWindow).not.toHaveBeenCalled();
      expect(host.openInNewTab).not.toHaveBeenCalled();
      expect(chrome.commands.some(command => command.method === 'Runtime.runIfWaitingForDebugger')).toBe(false);
      await vi.advanceTimersByTimeAsync(2_100);
      expect(chrome.commands.filter(command => command.method === 'Target.closeTarget').map(command => command.params.targetId)).toEqual(['old-tab', 'real-login']);
    } finally { vi.useRealTimers(); }
  });

  it('clears only the resolved expired request and accepts a later single initially blank login', async () => {
    vi.useFakeTimers();
    try {
      const { page, chrome, host } = await openedPage();
      const old = 'https://fixture.test/expired';
      const login = 'https://github.com/login/oauth/authorize';
      chrome.deliver(windowRequest(page.targetId, old, TAB));
      await vi.advanceTimersByTimeAsync(2_100);
      chrome.deliver(pausedWindow(page.targetId, 'confirmed-old', old));
      chrome.deliver({ method: 'Target.targetDestroyed', params: { targetId: 'unrelated' } });
      // Seeing or destroying an unrelated target is not proof that this expired request resolved.
      expect(host.openInNewTab).not.toHaveBeenCalled();
      chrome.deliver({ method: 'Target.targetDestroyed', params: { targetId: 'confirmed-old' } });
      chrome.deliver(windowRequest(page.targetId, login, POPUP), pausedWindow(page.targetId, 'fresh-login', 'about:blank'));
      await turn();
      expect(host.openLoginWindow).toHaveBeenCalledExactlyOnceWith(login, 'fresh-login');
      expect(chrome.commands.filter(command => command.method === 'Runtime.runIfWaitingForDebugger').map(command => command.sessionId)).toEqual(['held-fresh-login']);
    } finally { vi.useRealTimers(); }
  });

  it('keeps other expired requests unresolved when just one old target is destroyed', async () => {
    vi.useFakeTimers();
    try {
      const { page, chrome, host } = await openedPage();
      const first = 'https://fixture.test/expired-one';
      const second = 'https://fixture.test/expired-two';
      const login = 'https://github.com/login/oauth/authorize';
      chrome.deliver(windowRequest(page.targetId, first, TAB), windowRequest(page.targetId, second, TAB));
      await vi.advanceTimersByTimeAsync(2_100);
      chrome.deliver(pausedWindow(page.targetId, 'old-one', first),
        { method: 'Target.targetDestroyed', params: { targetId: 'old-one' } },
        windowRequest(page.targetId, login, POPUP), pausedWindow(page.targetId, 'fresh-login', 'about:blank'));
      await turn();
      expect(host.openLoginWindow).not.toHaveBeenCalled();
      chrome.deliver(pausedWindow(page.targetId, 'old-two', second),
        { method: 'Target.targetDestroyed', params: { targetId: 'old-two' } });
      await turn();
      expect(host.openLoginWindow).toHaveBeenCalledExactlyOnceWith(login, 'fresh-login');
      expect(host.openInNewTab).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it.each([
    ['blockedTabClick', TAB, 'https://github.com/login/oauth/authorize?state=synthetic', false],
    ['blockedPopupClick', POPUP, 'https://github.com/login/oauth/authorize?state=synthetic', false],
    ['githubLoginPath', TAB, 'https://github.com/login', false],
    ['blockedTabUpdated', TAB, 'https://github.com/login/oauth/authorize?state=synthetic', true],
  ] satisfies [string, string[], string, boolean][])('retries a blocked first opening: %s', async (_name, features, url, updateAddress) => {
    vi.useFakeTimers();
    try {
      const f = fixture(() => false, standaloneFixture, command => {
        if (command.method === 'Target.getTargets') return { targetInfos: [{ targetId: 'T1', type: 'page' }] };
        if (command.method === 'Runtime.evaluate') return { result: { type: 'undefined' } };
        return undefined;
      });
      const page = await f.open('opener') as PageTarget;
      const chrome = f.chromes[0]!;
      const host = pageFeatureHost();
      await wireStandalonePageFeatures(page, host);
      chrome.deliver(windowRequest(page.targetId, url, features, false));
      await vi.advanceTimersByTimeAsync(2_100);
      // Chromium blocked the first call: there was no earlier target ID.
      chrome.deliver(windowRequest(page.targetId, url, POPUP, true),
        pausedWindow(page.targetId, 'retry', updateAddress ? 'about:blank' : url));
      if (updateAddress) chrome.deliver({ method: 'Target.targetInfoChanged', params: { targetInfo: { targetId: 'retry', url } } });
      await turn();
      expect(host.openLoginWindow).toHaveBeenCalledExactlyOnceWith(url, 'retry');
      expect(host.openInNewTab).not.toHaveBeenCalled();
      expect(chrome.commands.filter(command => command.method === 'Runtime.runIfWaitingForDebugger').map(command => command.sessionId)).toEqual(['held-retry']);
      expect(chrome.commands.filter(command => command.method === 'Target.createTarget')).toHaveLength(1);
      expect(chrome.commands.some(command => command.method === 'Page.navigate')).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it.each(['owned-address', 'owned-blank', 'other-opener', 'closed-sibling'])('retries a blocked OAuth opening with a sibling tab: %s', async mode => {
    vi.useFakeTimers();
    try {
      const targets = [{ targetId: 'T1', type: 'page', openerId: '' }];
      const f = fixture(() => false, standaloneFixture, command => {
        if (command.method === 'Target.getTargets') return { targetInfos: targets };
        if (command.method === 'Runtime.evaluate') return { result: { type: 'undefined' } };
        return undefined;
      });
      const page = await f.open('opener') as PageTarget;
      const chrome = f.chromes[0]!;
      const host = pageFeatureHost();
      await wireStandalonePageFeatures(page, host);
      const help = 'https://fixture.test/help';
      if (mode !== 'other-opener') {
        chrome.deliver(windowRequest(page.targetId, help, TAB, true), pausedWindow(page.targetId, 'help', help));
        await turn();
        expect(host.openInNewTab).toHaveBeenCalledExactlyOnceWith(help, 'help');
        await f.browser.pageFor('help-tab', help, AbortSignal.timeout(1_000), 'help');
      }
      if (mode === 'closed-sibling') chrome.deliver({ method: 'Target.targetDestroyed', params: { targetId: 'help' } });
      else targets.push({ targetId: 'help', type: 'page', openerId: mode === 'other-opener' ? 'Q' : page.targetId });

      const url = 'https://github.com/login/oauth/authorize?state=synthetic';
      chrome.deliver(windowRequest(page.targetId, url, TAB, false));
      await vi.advanceTimersByTimeAsync(2_100);
      const first = chrome.commands.length;
      chrome.deliver(windowRequest(page.targetId, url, POPUP, true),
        pausedWindow(page.targetId, 'retry', mode === 'owned-address' ? url : 'about:blank'));
      await turn();
      expect(host.openLoginWindow).toHaveBeenCalledExactlyOnceWith(url, 'retry');
      expect(chrome.commands.slice(first).filter(command => command.method === 'Runtime.runIfWaitingForDebugger').map(command => command.sessionId)).toEqual(['held-retry']);
      expect(chrome.commands.filter(command => command.method === 'Target.createTarget')).toHaveLength(1);
      expect(chrome.commands.some(command => command.method === 'Page.navigate' || command.method === 'Target.closeTarget')).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it('does not ignore an unclaimed same-opener target in the blocked-opening snapshot', async () => {
    vi.useFakeTimers();
    try {
      const f = fixture(() => false, standaloneFixture, command => {
        if (command.method === 'Target.getTargets') return { targetInfos: [{ targetId: 'T1', type: 'page' },
          { targetId: 'unclaimed', type: 'page', openerId: 'T1' }] };
        if (command.method === 'Runtime.evaluate') return { result: { type: 'undefined' } };
        return undefined;
      });
      const page = await f.open('opener') as PageTarget;
      const chrome = f.chromes[0]!;
      const host = pageFeatureHost();
      await wireStandalonePageFeatures(page, host);
      const url = 'https://github.com/login/oauth/authorize?state=synthetic';
      chrome.deliver(windowRequest(page.targetId, url, TAB, false));
      await vi.advanceTimersByTimeAsync(2_100);
      chrome.deliver(windowRequest(page.targetId, url, POPUP, true), pausedWindow(page.targetId, 'retry', url));
      await turn();
      expect(host.openLoginWindow).not.toHaveBeenCalled();
      expect(chrome.commands.some(command => command.method === 'Runtime.runIfWaitingForDebugger')).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it('does not retroactively count a host handoff that completes during the evidence probe', async () => {
    vi.useFakeTimers();
    try {
      const f = fixture(command => command.method === 'Target.getTargets', standaloneFixture, command => {
        if (command.method === 'Runtime.evaluate') return { result: { type: 'undefined' } };
        return undefined;
      });
      const page = await f.open('opener') as PageTarget;
      const chrome = f.chromes[0]!;
      const host = pageFeatureHost();
      let confirm!: () => void;
      host.openInNewTab.mockReturnValueOnce(new Promise<void>(resolve => { confirm = resolve; }));
      await wireStandalonePageFeatures(page, host);
      const help = 'https://fixture.test/help';
      chrome.deliver(windowRequest(page.targetId, help, TAB), pausedWindow(page.targetId, 'help', help));
      await turn();
      expect(host.openInNewTab).toHaveBeenCalledExactlyOnceWith(help, 'help');

      const url = 'https://github.com/login/oauth/authorize?state=synthetic';
      chrome.deliver(windowRequest(page.targetId, url, TAB, false));
      await turn();
      const snapshot = chrome.commands.find(command => command.method === 'Target.getTargets')!;
      confirm(); // The help ID was not owned when the blocked request was recorded.
      await turn();
      chrome.reply(snapshot, { targetInfos: [{ targetId: page.targetId }, { targetId: 'help', openerId: page.targetId }] });
      await vi.advanceTimersByTimeAsync(2_100);
      const first = chrome.commands.length;
      chrome.deliver(windowRequest(page.targetId, url, POPUP, true), pausedWindow(page.targetId, 'retry', url));
      await turn();
      expect(host.openLoginWindow).not.toHaveBeenCalled();
      expect(chrome.commands.slice(first).some(command => command.method === 'Runtime.runIfWaitingForDebugger')).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it('does not infer a blocked opening from no gesture when Chrome created a target during the evidence round-trip', async () => {
    vi.useFakeTimers();
    try {
      const f = fixture(command => command.method === 'Target.getTargets', standaloneFixture, command => {
        if (command.method === 'Runtime.evaluate') return { result: { type: 'undefined' } };
        return undefined;
      });
      const page = await f.open('opener') as PageTarget;
      const chrome = f.chromes[0]!;
      const host = pageFeatureHost();
      await wireStandalonePageFeatures(page, host);
      const url = 'https://github.com/login/oauth/authorize?state=synthetic';
      chrome.deliver(windowRequest(page.targetId, url, TAB, false));
      await turn();
      const openerRoundTrip = chrome.commands.find(command => command.method === 'Runtime.evaluate' && command.params.expression === 'void 0')!;
      const snapshot = chrome.commands.find(command => command.method === 'Target.getTargets')!;
      expect(openerRoundTrip.sessionId).toBe(`watch-${page.targetId}`);
      expect(snapshot.id).toBeGreaterThan(openerRoundTrip.id);
      chrome.deliver({ method: 'Target.targetCreated', params: { targetInfo: { type: 'page', targetId: 'old-tab', openerId: page.targetId } } });
      chrome.reply(snapshot, { targetInfos: [{ targetId: page.targetId, type: 'page' }] });
      await vi.advanceTimersByTimeAsync(2_100);
      chrome.deliver(windowRequest(page.targetId, url, POPUP, true), pausedWindow(page.targetId, 'retry', url));
      await turn();
      expect(host.openLoginWindow).not.toHaveBeenCalled();
      expect(chrome.commands.some(command => command.method === 'Runtime.runIfWaitingForDebugger')).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it('retries after all targets in a previous same-address conflict are actually destroyed', async () => {
    vi.useFakeTimers();
    try {
      const { page, chrome, host } = await openedPage();
      const url = 'https://github.com/login/oauth/authorize?state=synthetic';
      chrome.deliver(windowRequest(page.targetId, url, TAB));
      await vi.advanceTimersByTimeAsync(2_100);
      chrome.deliver(windowRequest(page.targetId, url, POPUP, true),
        pausedWindow(page.targetId, 'old-tab', 'about:blank'),
        { method: 'Target.targetInfoChanged', params: { targetInfo: { targetId: 'old-tab', url } } },
        pausedWindow(page.targetId, 'old-login', url));
      await vi.advanceTimersByTimeAsync(2_100);
      chrome.deliver({ method: 'Target.targetDestroyed', params: { targetId: 'old-tab' } },
        { method: 'Target.targetDestroyed', params: { targetId: 'old-login' } });
      await turn();
      // Compare the new attempt independently of how the previous conflict presented.
      host.openLoginWindow.mockClear();
      const first = chrome.commands.length;
      chrome.deliver(windowRequest(page.targetId, url, POPUP, true), pausedWindow(page.targetId, 'retry', url));
      await turn();
      expect(host.openLoginWindow).toHaveBeenCalledExactlyOnceWith(url, 'retry');
      expect(chrome.commands.slice(first).filter(command => command.method === 'Runtime.runIfWaitingForDebugger').map(command => command.sessionId)).toEqual(['held-retry']);
      expect(chrome.commands.filter(command => command.method === 'Target.createTarget')).toHaveLength(1);
      expect(chrome.commands.some(command => command.method === 'Page.navigate')).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it('claims two identical ordinary requests one-to-one in target arrival order', async () => {
    const { page, chrome, host } = await openedPage();
    const url = 'https://fixture.test/ordinary';
    chrome.deliver(windowRequest(page.targetId, url, TAB), windowRequest(page.targetId, url, TAB),
      pausedWindow(page.targetId, 'first', url), pausedWindow(page.targetId, 'second', url));
    await turn();
    expect(host.openInNewTab.mock.calls).toEqual([[url, 'first'], [url, 'second']]);
    expect(host.openLoginWindow).not.toHaveBeenCalled();
    expect(chrome.commands.filter(command => command.method === 'Runtime.runIfWaitingForDebugger').map(command => command.sessionId)).toEqual(['held-first', 'held-second']);
    expect(chrome.commands.some(command => command.method === 'Target.closeTarget')).toBe(false);
  });

  it('does not guess when two requests have the same address and different window kinds', async () => {
    const { page, chrome, host } = await openedPage();
    const url = 'https://github.com/login/oauth/authorize';
    chrome.deliver(
      windowRequest(page.targetId, url, TAB), windowRequest(page.targetId, url, POPUP),
      pausedWindow(page.targetId, 'first', url), pausedWindow(page.targetId, 'second', url),
    );
    await turn();
    expect(host.openInNewTab).not.toHaveBeenCalled();
    expect(host.openLoginWindow).not.toHaveBeenCalled();
    expect(chrome.commands.some(command => command.method === 'Runtime.runIfWaitingForDebugger')).toBe(false);
  });

  it('closes and never resumes the ambiguous blank target when another target event is missing', async () => {
    vi.useFakeTimers();
    try {
      const { page, chrome, host } = await openedPage();
      chrome.deliver(
        windowRequest(page.targetId, 'https://fixture.test/regular', TAB),
        windowRequest(page.targetId, 'https://github.com/login/oauth/authorize', POPUP),
        pausedWindow(page.targetId, 'blank', 'about:blank'),
      );
      await vi.advanceTimersByTimeAsync(2_100);
      expect(host.openInNewTab).not.toHaveBeenCalled();
      expect(host.openLoginWindow).not.toHaveBeenCalled();
      expect(chrome.commands.some(command => command.method === 'Runtime.runIfWaitingForDebugger')).toBe(false);
      expect(chrome.commands.some(command => command.method === 'Target.closeTarget' && command.params.targetId === 'blank')).toBe(true);
    } finally { vi.useRealTimers(); }
  });

  it('restores live opener A when B retries auto-attach and forgets an opener that died before recovery', async () => {
    let attaches = 0;
    const f = fixture(command => command.method === 'Target.setAutoAttach' && ++attaches === 1);
    const pageA = await f.open('page-a') as PageTarget;
    const dead = await f.open('dead') as PageTarget;
    const pageB = await f.open('page-b') as PageTarget;
    const chrome = f.chromes[0]!;
    const hostA = pageFeatureHost();
    const hostDead = pageFeatureHost();
    const hostB = pageFeatureHost();
    const a = wireStandalonePageFeatures(pageA, hostA);
    const outside = wireStandalonePageFeatures(dead, hostDead);
    await vi.waitFor(() => expect(chrome.commands.filter(command => command.method === 'Target.setAutoAttach')).toHaveLength(1));
    const attempt = chrome.commands.find(command => command.method === 'Target.setAutoAttach')!;
    chrome.deliver({ id: attempt.id, error: { message: 'Temporary attach failure' } });
    await Promise.all([a, outside]);
    chrome.deliver({ method: 'Target.targetDestroyed', params: { targetId: dead.targetId } });
    await wireStandalonePageFeatures(pageB, hostB);
    const url = 'https://fixture.test/after-retry';
    chrome.deliver(windowRequest(pageA.targetId, url, TAB), pausedWindow(pageA.targetId, 'live-tab', url));
    chrome.deliver(pausedWindow(dead.targetId, 'dead-tab', url));
    await turn();
    expect(hostA.openInNewTab).toHaveBeenCalledExactlyOnceWith(url, 'live-tab');
    expect(hostDead.openInNewTab).not.toHaveBeenCalled();
    expect(chrome.commands.filter(command => command.method === 'Target.setAutoAttach')).toHaveLength(2);
    expect(chrome.commands.filter(command => command.method === 'Runtime.runIfWaitingForDebugger').map(command => command.sessionId)).toEqual(['held-live-tab']);
  });

  it('does not swap two concurrent blank targets between independent openers', async () => {
    const f = fixture(() => false);
    const a = await f.open('first') as PageTarget;
    const b = await f.open('second') as PageTarget;
    const chrome = f.chromes[0]!;
    const hostA = pageFeatureHost();
    const hostB = pageFeatureHost();
    await wireStandalonePageFeatures(a, hostA);
    await wireStandalonePageFeatures(b, hostB);
    chrome.deliver(
      windowRequest(a.targetId, 'https://first.test/', TAB),
      pausedWindow(b.targetId, 'for-second', 'about:blank'),
      pausedWindow(a.targetId, 'for-first', 'about:blank'),
      windowRequest(b.targetId, 'https://second.test/', TAB),
    );
    await vi.waitFor(() => expect(hostA.openInNewTab).toHaveBeenCalledExactlyOnceWith('https://first.test/', 'for-first'));
    await vi.waitFor(() => expect(hostB.openInNewTab).toHaveBeenCalledExactlyOnceWith('https://second.test/', 'for-second'));
  });

  it.each(['Runtime.runIfWaitingForDebugger', 'Target.detachFromTarget'])('does not offer a target that died during %s', async method => {
    const f = fixture(command => command.method === method);
    const page = await f.open('opener') as PageTarget;
    const chrome = f.chromes[0]!;
    const host = pageFeatureHost();
    await wireStandalonePageFeatures(page, host);
    const url = 'https://fixture.test/dead';
    chrome.deliver(windowRequest(page.targetId, url, TAB), pausedWindow(page.targetId, 'dead', 'about:blank'));
    await vi.waitFor(() => expect(chrome.commands.some(command => command.method === method)).toBe(true));
    chrome.deliver({ method: 'Target.targetDestroyed', params: { targetId: 'dead' } });
    await turn();
    expect(host.openInNewTab).not.toHaveBeenCalled();
  });

  it('keeps a deferred alert after Chrome acknowledges the host answer and does not answer again when shown', async () => {
    const f = fixture(() => false);
    const page = await f.open('page') as PageTarget;
    const chrome = f.chromes[0]!;
    const ask = vi.fn(async () => true);
    wireStandalonePageDialogs(page, ask);
    const deliver = (method: string, params: object) => chrome.deliver({ method, params, sessionId: `watch-${page.targetId}` });
    deliver('Page.javascriptDialogOpening', { type: 'alert', message: 'finished' });
    await turn();
    expect(ask).not.toHaveBeenCalled();
    deliver('Page.javascriptDialogClosed', { result: true });
    await page.startScreen(() => {});
    page.stopScreen();
    expect(ask).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'alert', message: 'finished' }));
    expect(chrome.commands.filter(command => command.method === 'Page.handleJavaScriptDialog').map(command => command.params)).toEqual([{ accept: true }]);
  });
});

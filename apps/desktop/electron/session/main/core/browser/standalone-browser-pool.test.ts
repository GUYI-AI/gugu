import { describe, expect, it, vi } from 'vitest';
import path from 'node:path';
import { StandaloneBrowserPool, type PrepareProfile, type StandaloneBrowserDriver, type StandaloneHostCommand, type StandaloneProfilePage } from './standalone-browser-pool';

type Page = { id: string; hostCommand?: StandaloneHostCommand };
type Screen = StandaloneProfilePage;
type Driver = StandaloneBrowserDriver<Page, Screen>;
type Installation = { executable: string; version: string };

const installed = (version: string) => ({ version, executable: `/engines/${version}/chrome` });
const profile = 'persist:gugu-browser-profile-shared';
const profilesRoot = path.resolve('isolated', 'profiles');
const signal = new AbortController().signal;
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, failed) => { resolve = done; reject = failed; });
  return { promise, resolve, reject };
}
function fixture() {
  const drivers: Driver[] = [];
  const current = { value: installed('158.0.1.1') };
  const create = vi.fn((_input: { profile: string; executable: string }): Driver => {
    const pages = new Map<string, Page>();
    const driver: Driver = {
      pageFor: vi.fn(async id => {
        const page = pages.get(id) ?? { id };
        pages.set(id, page);
        return page;
      }),
      existingPage: vi.fn(async () => null),
      closeSession: vi.fn(async id => { pages.delete(id); }),
      dispose: vi.fn(async () => {}),
    };
    drivers.push(driver);
    return driver;
  });
  const installation = vi.fn(async () => current.value);
  const pool = new StandaloneBrowserPool({ profilesRoot, installation, create });
  const open = (browserId: string, partition = profile) => pool.pageFor({ browserId, partition, signal, url: 'https://example.test' });
  return { pool, open, create, drivers, current, installation };
}

describe('standalone browser profile lifetime', () => {
  it('derives a stable Windows-safe 16-hex directory for the same profile ID', () => {
    const first = fixture();
    const second = fixture();
    const directory = first.pool.directoryFor(profile);
    expect(path.basename(directory)).toMatch(/^[0-9a-f]{16}$/);
    expect(directory).toBe(second.pool.directoryFor(profile));
    expect(directory).not.toBe(first.pool.directoryFor('persist:gugu-browser-profile-other'));
  });
  it('keeps the installation in use for a registered hidden tab without launching Chrome', async () => {
    const f = fixture();
    f.pool.reserveTab('hidden', profile);
    expect(f.pool.inUse).toBe(true);
    expect(f.create).not.toHaveBeenCalled();
    await f.pool.closeTab('hidden');
    expect(f.pool.inUse).toBe(false);
    await f.pool.dispose();
  });
  it('shares a process only for the same profile while keeping each tab distinct', async () => {
    const f = fixture();
    const [one, two] = await Promise.all([f.open('one'), f.open('two')]);
    expect(one).not.toBe(two);
    expect(f.create).toHaveBeenCalledTimes(1);
    const originalProfile = f.create.mock.calls[0]![0].profile;
    expect(path.dirname(originalProfile)).toBe(profilesRoot);
    await f.open('isolated', 'persist:gugu-browser-profile-other');
    expect(f.create).toHaveBeenCalledTimes(2);
    expect(f.create.mock.calls[1]![0].profile).not.toBe(originalProfile);
    await f.pool.closeTab('one');
    expect(f.drivers[0]!.dispose).not.toHaveBeenCalled();
    expect(f.drivers[0]!.closeSession).toHaveBeenCalledWith('one');
    await f.pool.dispose();
  });

  it('reuses the current process until idle and keeps the same persistent directory', async () => {
    const f = fixture();
    await f.open('old');
    f.current.value = installed('159.0.1.1');
    await f.open('next');
    expect(f.create).toHaveBeenCalledTimes(1);
    await f.pool.closeTab('old');
    await f.pool.closeTab('next');
    expect(f.pool.inUse).toBe(false);
    await f.open('updated');
    expect(f.create.mock.calls[1]![0]).toEqual({
      profile: f.create.mock.calls[0]![0].profile, executable: '/engines/159.0.1.1/chrome', version: '159.0.1.1',
    });
    await f.pool.dispose();
  });

  it('waits for the former process to exit before reopening the same persistent directory', async () => {
    const f = fixture();
    await f.open('first');
    const exited = deferred<void>();
    vi.mocked(f.drivers[0]!.dispose).mockImplementation(() => exited.promise);
    const closing = f.pool.closeTab('first');
    await vi.waitFor(() => expect(f.drivers[0]!.dispose).toHaveBeenCalledOnce());
    const reopened = f.open('second');
    await Promise.resolve();
    expect(f.create).toHaveBeenCalledTimes(1);
    expect(f.pool.inUse).toBe(true);
    exited.resolve();
    await closing;
    await reopened;
    expect(f.create).toHaveBeenCalledTimes(2);
    await f.pool.dispose();
  });

  it('closing a tab while installation is being read still closes its eventual page', async () => {
    const f = fixture();
    const ready = deferred<Installation>();
    f.installation.mockImplementation(() => ready.promise);
    const opened = f.open('opening');
    await vi.waitFor(() => expect(f.installation).toHaveBeenCalledOnce());
    const closed = f.pool.closeTab('opening');
    ready.resolve(installed('158.0.1.1'));
    await opened;
    await closed;
    expect(f.drivers[0]!.closeSession).toHaveBeenCalledWith('opening');
    expect(f.drivers[0]!.dispose).toHaveBeenCalledOnce();
    expect(f.pool.inUse).toBe(false);
    await f.pool.dispose();
  });

  it('rejects concurrent attempts to move an opening tab into another profile', async () => {
    const f = fixture();
    const ready = deferred<Installation>();
    f.installation.mockImplementation(() => ready.promise);
    const opened = f.open('owned');
    await expect(f.open('owned', 'persist:gugu-browser-profile-foreign')).rejects.toThrow('another profile');
    ready.resolve(installed('158.0.1.1'));
    await opened;
    expect(f.create).toHaveBeenCalledTimes(1);
    await f.pool.dispose();
  });

  it('does not launch anything for an aborted request or invalid partition', async () => {
    const f = fixture();
    await expect(f.pool.pageFor({ browserId: 'cancelled', partition: profile, signal: AbortSignal.abort() })).rejects.toThrow();
    await expect(f.open('foreign', 'persist:owner-chrome')).rejects.toThrow('Invalid standalone');
    expect(f.create).not.toHaveBeenCalled();
    expect(f.pool.inUse).toBe(false);
    await f.pool.dispose();
  });

  it('keeps a profile in use when closing its process fails, blocking binary removal', async () => {
    const f = fixture();
    await f.open('last');
    vi.mocked(f.drivers[0]!.dispose).mockRejectedValueOnce(new Error('process has not exited')).mockRejectedValueOnce(new Error('process has not exited'));
    await expect(f.pool.closeTab('last')).rejects.toThrow('process has not exited');
    expect(f.pool.inUse).toBe(true);
    await expect(f.open('replacement')).rejects.toThrow('process has not exited');
    expect(f.create).toHaveBeenCalledOnce();
    await f.pool.dispose();
    expect(f.pool.inUse).toBe(false);
  });

  it('does not release another profile’s tab from a queued stale close', async () => {
    const f = fixture();
    const foreign = 'persist:gugu-browser-profile-foreign';
    const ready = deferred<Installation>();
    f.installation.mockImplementationOnce(() => ready.promise);
    const opening = f.open('same');
    const opened = expect(opening).rejects.toThrow('launch failed');
    const staleClose = f.pool.closeTab('same');
    const reserveForeign = (async () => {
      for (let attempt = 0; attempt < 30; attempt++) {
        await Promise.resolve();
        try { f.pool.reserveTab('same', foreign); return; }
        catch {}
      }
      throw new Error('Foreign reservation did not advance');
    })();
    ready.reject(new Error('launch failed'));
    await Promise.all([reserveForeign, staleClose, opened]);
    await expect(f.open('same')).rejects.toThrow('another profile');
    await f.pool.dispose();
  });

  it('binds close, reopen, close in the same queue to their respective tab registrations', async () => {
    const f = fixture();
    await f.open('same');
    const closing = f.pool.closeTab('same');
    const reopened = f.open('same');
    const newClosing = f.pool.closeTab('same');
    await Promise.all([closing, reopened, newClosing]);
    expect(f.drivers).toHaveLength(2);
    expect(f.drivers[0]!.closeSession).toHaveBeenCalledExactlyOnceWith('same');
    expect(f.drivers[1]!.closeSession).toHaveBeenCalledExactlyOnceWith('same');
    expect(f.pool.inUse).toBe(false);
  });

  it('keeps two queued reopens on one new registration and closes it once', async () => {
    const f = fixture();
    await f.open('same');
    const closing = f.pool.closeTab('same');
    const first = f.open('same');
    const second = f.open('same');
    const newClosing = f.pool.closeTab('same');
    await Promise.all([closing, first, second, newClosing]);
    expect(f.drivers).toHaveLength(2);
    expect(f.drivers[1]!.pageFor).toHaveBeenCalledTimes(2);
    expect(f.drivers[1]!.closeSession).toHaveBeenCalledExactlyOnceWith('same');
    expect(f.pool.inUse).toBe(false);
  });

  it('replaces the URL listener when a reused tab ID gets a new live target', async () => {
    const f = fixture();
    await f.open('anchor');
    const driver = f.drivers[0]!;
    const old = { state: () => ({ url: 'https://example.test/old' }), on: vi.fn(), off: vi.fn() };
    const replacement = { state: () => ({ url: 'https://example.test/new' }), on: vi.fn(), off: vi.fn() };
    vi.mocked(driver.existingPage).mockResolvedValueOnce(old);
    await f.open('same');
    vi.mocked(driver.existingPage).mockResolvedValueOnce(replacement);
    await f.open('same');
    expect(old.off).toHaveBeenCalledWith('state', old.on.mock.calls[0]![1]);
    expect(replacement.on).toHaveBeenCalledOnce();
  });

  it('prefers the live target’s current URL to cached state during reset', async () => {
    const f = fixture();
    await f.open('same');
    const driver = f.drivers[0]!;
    vi.mocked(driver.existingPage).mockResolvedValueOnce({ state: () => ({ url: 'https://example.test/live' }) });
    await f.pool.resetProfile(profile, async () => {});
    expect(f.drivers[1]!.pageFor).toHaveBeenCalledWith('same', 'https://example.test/live', expect.any(AbortSignal), undefined);
    await f.pool.dispose();
  });

  it.each(['cancelled', 'failed'] as const)('keeps an unclosed live owner when the queued reopen is %s', async mode => {
    const f = fixture();
    await f.open('same');
    const old = f.drivers[0]!;
    const screen = { state: () => ({ url: 'https://example.test/old' }) };
    vi.mocked(old.existingPage).mockResolvedValue(screen);
    const firstClose = deferred<void>();
    const closeError = new Error('old page did not close');
    vi.mocked(old.closeSession).mockImplementationOnce(() => firstClose.promise);
    if (mode === 'failed') vi.mocked(old.closeSession).mockRejectedValueOnce(closeError);
    const closing = expect(f.pool.closeTab('same')).rejects.toThrow(closeError);
    const controller = new AbortController();
    const queued = expect(f.pool.pageFor({ browserId: 'same', partition: profile, signal: controller.signal })).rejects.toThrow(
      mode === 'cancelled' ? 'queued reopen cancelled' : closeError,
    );
    if (mode === 'cancelled') controller.abort(new Error('queued reopen cancelled'));
    firstClose.reject(closeError);
    await Promise.all([closing, queued]);
    expect(await f.pool.existingPage('same')).toBe(screen);
    await expect(f.open('same', 'persist:gugu-browser-profile-foreign')).rejects.toThrow('another profile');
    f.pool.reserveTab('same', profile);
    vi.mocked(old.closeSession).mockResolvedValue(undefined);
    await f.pool.closeTab('same');
    expect(old.closeSession).toHaveBeenLastCalledWith('same');
    expect(f.pool.inUse).toBe(false);
  });

  it('retries the live close after the same ID is re-reserved without opening', async () => {
    const f = fixture();
    await f.open('same');
    const old = f.drivers[0]!;
    vi.mocked(old.closeSession).mockRejectedValueOnce(new Error('old page did not close'));
    await expect(f.pool.closeTab('same')).rejects.toThrow('old page did not close');
    f.pool.reserveTab('same', profile);
    await f.pool.closeTab('same');
    expect(old.closeSession).toHaveBeenCalledTimes(2);
    expect(f.pool.inUse).toBe(false);
  });

  it('holds a reset tab ID in its original profile while no real page exists', async () => {
    const f = fixture();
    await f.open('same');
    const first = f.drivers[0]!;
    vi.mocked(first.closeSession).mockRejectedValueOnce(new Error('close failed'));
    const failed = expect(f.pool.closeTab('same')).rejects.toThrow('close failed');
    const controller = new AbortController();
    const cancelled = expect(f.pool.pageFor({ browserId: 'same', partition: profile, signal: controller.signal })).rejects.toThrow('cancelled');
    controller.abort(new Error('cancelled'));
    await Promise.all([failed, cancelled]);

    const clean = deferred<void>();
    const clearing = vi.fn(() => clean.promise);
    const reset = f.pool.resetProfile(profile, clearing);
    await vi.waitFor(() => expect(clearing).toHaveBeenCalledOnce());
    let theft: unknown;
    try { f.pool.reserveTab('same', 'persist:gugu-browser-profile-foreign'); }
    catch (error) { theft = error; }
    clean.resolve();
    await reset;
    expect(theft).toMatchObject({ message: 'The browser tab belongs to another profile' });
    expect(f.drivers[1]!.pageFor).toHaveBeenCalledExactlyOnceWith('same', 'https://example.test', expect.any(AbortSignal), undefined);
    await f.pool.dispose();
  });

  it('does not restore a tab explicitly closed while its reset is cleaning', async () => {
    const f = fixture();
    await f.open('same');
    const clean = deferred<void>();
    const clearing = vi.fn(() => clean.promise);
    const reset = f.pool.resetProfile(profile, clearing);
    await vi.waitFor(() => expect(clearing).toHaveBeenCalledOnce());
    const closing = f.pool.closeTab('same');
    clean.resolve();
    await Promise.all([reset, closing]);
    expect(f.create).toHaveBeenCalledOnce();
    expect(f.pool.inUse).toBe(false);
  });

  it('does not restore a tab closed immediately after its reset was queued', async () => {
    const f = fixture();
    await f.open('same');
    await Promise.all([f.pool.resetProfile(profile, async () => {}), f.pool.closeTab('same')]);
    expect(f.create).toHaveBeenCalledOnce();
    expect(f.pool.inUse).toBe(false);
  });

  it('retries an explicit close that failed without falsely releasing the profile', async () => {
    const f = fixture();
    await f.open('old');
    const driver = f.drivers[0]!;
    vi.mocked(driver.dispose).mockRejectedValueOnce(new Error('process still alive'));
    await expect(f.pool.closeTab('old')).rejects.toThrow('process still alive');
    expect(f.create).toHaveBeenCalledOnce();
    expect(f.pool.inUse).toBe(true);
    await f.pool.closeTab('old');
    expect(driver.dispose).toHaveBeenCalledTimes(2);
    expect(f.pool.inUse).toBe(false);
    await f.open('replacement');
    expect(f.create).toHaveBeenCalledTimes(2);
    await f.pool.dispose();
  });

  it('cancels a stalled open and disposes every profile despite another driver failing', async () => {
    const f = fixture();
    const foreign = 'persist:gugu-browser-profile-foreign';
    await f.open('one');
    await f.open('two', foreign);
    const [first, second] = f.drivers as [Driver, Driver];
    const stalled = deferred<Page>();
    vi.mocked(first.pageFor).mockImplementationOnce(() => stalled.promise);
    const opening = f.open('new');
    const cancelled = expect(opening).rejects.toThrow('pool is closed');
    await vi.waitFor(() => expect(first.pageFor).toHaveBeenCalledTimes(2));
    vi.mocked(first.dispose).mockRejectedValueOnce(new Error('first process is alive'));
    await expect(f.pool.dispose()).rejects.toThrow('first process is alive');
    expect(vi.mocked(first.pageFor).mock.calls[1]![2].aborted).toBe(true);
    expect(second.dispose).toHaveBeenCalledOnce();
    expect(f.pool.livePartitions).toEqual([profile]);
    stalled.resolve({ id: 'new' });
    await cancelled;
    await f.pool.dispose();
    expect(f.pool.inUse).toBe(false);
  });

  it('bounds a stuck driver’s shutdown without releasing its directory before late verified exit', async () => {
    const f = fixture();
    const foreign = 'persist:gugu-browser-profile-foreign';
    await f.open('one');
    await f.open('two', foreign);
    const [first, second] = f.drivers as [Driver, Driver];
    const exited = deferred<void>();
    vi.mocked(first.dispose).mockImplementationOnce(() => exited.promise);
    vi.useFakeTimers();
    try {
      const failedShutdown = expect(f.pool.dispose()).rejects.toThrow('has not exited');
      await vi.advanceTimersByTimeAsync(15_000);
      await failedShutdown;
      expect(second.dispose).toHaveBeenCalledOnce();
      expect(f.pool.livePartitions).toEqual([profile]);
      expect(f.pool.inUse).toBe(true);
      exited.resolve();
      await f.pool.dispose();
      expect(first.dispose).toHaveBeenCalledOnce();
      expect(f.pool.inUse).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it('aggregates shutdown errors and retains both unconfirmed owners', async () => {
    const f = fixture();
    const foreign = 'persist:gugu-browser-profile-foreign';
    await f.open('one');
    await f.open('two', foreign);
    for (const driver of f.drivers) vi.mocked(driver.dispose).mockRejectedValueOnce(new Error('process is alive'));
    await expect(f.pool.dispose()).rejects.toMatchObject({ errors: [expect.any(Error), expect.any(Error)] });
    expect(f.pool.livePartitions).toEqual([profile, foreign]);
    await f.pool.dispose();
    expect(f.pool.inUse).toBe(false);
  });

  it('reaps a failed temporary cleaning page before reopening the original tabs', async () => {
    const f = fixture();
    await f.open('one');
    const launch = f.create.getMockImplementation()!;
    const lifecycle: string[] = [];
    f.create.mockImplementationOnce(args => {
      const driver = launch(args);
      vi.mocked(driver.pageFor).mockResolvedValue({ id: 'temporary', hostCommand: async () => {} });
      vi.mocked(driver.closeSession).mockRejectedValue(new Error('cleanup tab close failed'));
      vi.mocked(driver.dispose).mockImplementation(async () => { lifecycle.push('temporary exited'); });
      return driver;
    }).mockImplementationOnce(args => {
      lifecycle.push('restoring tab');
      return launch(args);
    });
    await expect(f.pool.resetProfile(profile, withHost => withHost(async () => {}))).rejects.toThrow('cleanup tab close failed');
    expect(lifecycle).toEqual(['temporary exited', 'restoring tab']);
    expect(f.drivers[2]!.pageFor).toHaveBeenCalledWith('one', 'https://example.test', expect.any(AbortSignal), undefined);
    await f.pool.dispose();
  });

  it('restores already closed tabs when a later tab fails to close during reset', async () => {
    const f = fixture();
    await f.open('one');
    await f.open('two');
    const driver = f.drivers[0]!;
    vi.mocked(driver.closeSession).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('second tab close failed'));
    const clean = vi.fn(async () => {});
    await expect(f.pool.resetProfile(profile, clean)).rejects.toThrow('second tab close failed');
    expect(clean).not.toHaveBeenCalled();
    expect(driver.pageFor).toHaveBeenCalledTimes(3);
    expect(driver.pageFor).toHaveBeenLastCalledWith('one', 'https://example.test', expect.any(AbortSignal), undefined);
    expect(f.create).toHaveBeenCalledOnce();
    await f.pool.dispose();
  });

  it('restores the last reported URL of a crashed tab, rather than opening a blank page', async () => {
    const f = fixture();
    await f.open('setup');
    const driver = f.drivers[0]!;
    let url = 'https://example.test/original';
    let notify: (() => void) | undefined;
    vi.mocked(driver.existingPage).mockResolvedValueOnce({
      state: () => ({ url }),
      on: (_event, listener) => { notify = listener; },
    });
    await f.open('crashed');
    url = 'https://example.test/final';
    notify?.();
    await f.pool.resetProfile(profile, async () => {});
    expect(f.drivers[1]!.pageFor).toHaveBeenCalledWith('crashed', url, expect.any(AbortSignal), undefined);
    await f.pool.dispose();
  });

  it('does not reset or guess a URL for a tab whose location was never available', async () => {
    const f = fixture();
    await f.pool.pageFor({ browserId: 'unknown-url', partition: profile, signal });
    const clean = vi.fn(async () => {});
    await expect(f.pool.resetProfile(profile, clean)).rejects.toThrow('previous browser page URL is unavailable');
    expect(clean).not.toHaveBeenCalled();
    expect(f.drivers[0]!.closeSession).not.toHaveBeenCalled();
    await f.pool.dispose();
  });

  it('rechecks a failed shutdown on reset and only cleans after a verified old exit', async () => {
    const f = fixture();
    await f.open('old');
    const driver = f.drivers[0]!;
    vi.mocked(driver.dispose).mockRejectedValueOnce(new Error('old process still alive')).mockRejectedValueOnce(new Error('old process still alive'));
    await expect(f.pool.closeTab('old')).rejects.toThrow('old process still alive');
    const clean = vi.fn(async () => {});
    await expect(f.pool.resetProfile(profile, clean)).rejects.toThrow('old process still alive');
    expect(clean).not.toHaveBeenCalled();
    expect(f.create).toHaveBeenCalledOnce();
    await f.pool.resetProfile(profile, clean);
    expect(clean).toHaveBeenCalledOnce();
    expect(driver.dispose).toHaveBeenCalledTimes(3);
    await f.pool.closeTab('old');
    await f.pool.dispose();
  });

});

describe('standalone profile host operations', () => {
  function hostFixture(prepareProfile?: PrepareProfile) {
    const commands: Array<{ method: string; tab: string }> = [];
    const drivers: Driver[] = [];
    const create = vi.fn((): Driver => {
      const pages = new Map<string, Page>();
      const driver: Driver = {
        pageFor: vi.fn(async id => {
          const page = pages.get(id) ?? { id, hostCommand: vi.fn(async (method: string, _params?: Record<string, unknown>, commandSignal?: AbortSignal) => {
            commands.push({ method, tab: id });
            // A command Chrome does not answer in time: its signal ends it.
            if (commandSignal?.aborted) throw new Error('The command timed out');
            if (!pages.has(id)) throw new Error('Target closed');
            return {};
          }) };
          pages.set(id, page);
          return page;
        }),
        existingPage: vi.fn(async () => null),
        closeSession: vi.fn(async id => { pages.delete(id); }),
        dispose: vi.fn(async () => { pages.clear(); }),
      };
      drivers.push(driver);
      return driver;
    });
    const pool = new StandaloneBrowserPool({ profilesRoot, installation: async () => installed('158.0.1.1'), create, prepareProfile });
    return { pool, create, commands, drivers };
  }

  it('starts an idle profile for one operation and stops it afterwards', async () => {
    const f = hostFixture();
    await f.pool.withProfileHost(profile, async command => { await command('Network.setCookies', {}, signal); });
    expect(f.commands).toEqual([{ method: 'Network.setCookies', tab: expect.stringMatching(/^profile-data:/) }]);
    expect(f.pool.livePartitions).toEqual([]);
  });

  describe('held outside the queue (the cookie key check may wait minutes for the person)', () => {
    const open = (f: ReturnType<typeof hostFixture>, browserId: string) =>
      f.pool.pageFor({ browserId, partition: profile, signal, url: 'https://example.test' });

    it('lets tabs of the same profile open and close while the operation waits, in one Chrome process', async () => {
      const f = hostFixture();
      const waiting = deferred<void>();
      const held = f.pool.holdProfileHost(profile, async command => {
        await command('Browser.getHistogram', {}, signal);
        await waiting.promise;
        await command('Network.setCookies', {}, signal);
      });
      await vi.waitFor(() => expect(f.commands).toHaveLength(1));
      await open(f, 'tab');
      await f.pool.closeTab('tab');
      waiting.resolve();
      await held;
      expect(f.create).toHaveBeenCalledOnce();
      expect(f.commands.map(command => command.method)).toEqual(['Browser.getHistogram', 'Network.setCookies']);
      expect(f.pool.livePartitions).toEqual([]);
    });

    it('keeps Chrome running when the person closes the profile\'s last tab meanwhile, and stops it after', async () => {
      const f = hostFixture();
      await open(f, 'tab');
      const waiting = deferred<void>();
      const held = f.pool.holdProfileHost(profile, async command => {
        await waiting.promise;
        await command('Network.setCookies', {}, signal);
      });
      await f.pool.closeTab('tab');
      expect(f.drivers[0]!.dispose).not.toHaveBeenCalled();
      expect(f.pool.livePartitions).toEqual([profile]);
      waiting.resolve();
      await held;
      expect(f.commands.map(command => command.method)).toEqual(['Network.setCookies']);
      expect(f.drivers[0]!.dispose).toHaveBeenCalledOnce();
      expect(f.pool.livePartitions).toEqual([]);
    });

    it('fails the operation when the profile is cleared meanwhile, and still finishes its own closing', async () => {
      const f = hostFixture();
      const waiting = deferred<void>();
      const held = f.pool.holdProfileHost(profile, async command => {
        await waiting.promise;
        await command('Network.setCookies', {}, signal);
      });
      await vi.waitFor(() => expect(f.pool.livePartitions).toEqual([profile]));
      await f.pool.resetProfile(profile, async () => {});
      waiting.resolve();
      await expect(held).rejects.toThrow('Target closed');
      expect(f.pool.inUse).toBe(false);
    });

    it('fails the operation when the pool closes meanwhile (the app quits), leaving no page behind', async () => {
      const f = hostFixture();
      const waiting = deferred<void>();
      const held = f.pool.holdProfileHost(profile, async command => {
        await waiting.promise;
        await command('Network.setCookies', {}, signal);
      });
      await vi.waitFor(() => expect(f.pool.livePartitions).toEqual([profile]));
      await f.pool.dispose();
      waiting.resolve();
      await expect(held).rejects.toThrow('Target closed');
      expect(f.drivers[0]!.dispose).toHaveBeenCalled();
      expect(f.pool.livePartitions).toEqual([]);
    });
  });

  it('runs an operation in the process its open tabs share, which keeps running', async () => {
    const f = hostFixture();
    await f.pool.pageFor({ browserId: 'tab', partition: profile, signal, url: 'https://example.test' });
    await f.pool.withProfileHost(profile, async command => { await command('Network.setCookies', {}, signal); });
    expect(f.create).toHaveBeenCalledTimes(1);
    expect(f.pool.livePartitions).toEqual([profile]);
    await f.pool.dispose();
  });

  it('prepares a profile in the Chrome process the first tab starts, not again for tabs that join it', async () => {
    const prepared: string[] = [];
    const f = hostFixture(async ({ partition, browserId, directory, withHost }) => {
      prepared.push(`${partition} ${browserId}`);
      expect(directory).toBe(path.join(profilesRoot, path.basename(directory)));
      await withHost(async command => { await command('Network.setCookies', {}, signal); });
    });
    await f.pool.pageFor({ browserId: 'first', partition: profile, signal, url: 'https://example.test' });
    await f.pool.pageFor({ browserId: 'second', partition: profile, signal, url: 'https://example.test' });
    expect(prepared).toEqual([`${profile} first`]);
    expect(f.commands.map(command => command.method)).toEqual(['Network.setCookies']);
    expect(f.commands[0]!.tab).toMatch(/^profile-data:/);
    // One Chrome start: the preparation ran in the process the first tab opened in.
    expect(f.create).toHaveBeenCalledTimes(1);
    expect(f.pool.livePartitions).toEqual([profile]);
    await f.pool.dispose();
  });

  it('keeps the process a tab is opening in when a preparation command times out: only the preparation fails', async () => {
    const failures: string[] = [];
    const f = hostFixture(async ({ withHost }) => {
      await withHost(async command => { await command('Network.setCookies', {}, AbortSignal.abort()); })
        .catch((error: unknown) => { failures.push(String(error)); });
    });
    const page = await f.pool.pageFor({ browserId: 'first', partition: profile, signal, url: 'https://example.test' });
    expect(page.id).toBe('first');
    expect(failures).toHaveLength(1);
    expect(f.create).toHaveBeenCalledTimes(1);
    expect(f.drivers[0]!.dispose).not.toHaveBeenCalled();
    expect(f.pool.livePartitions).toEqual([profile]);
    // The temporary page is no tab of the profile: closing the one real tab ends the process.
    await f.pool.closeTab('first');
    expect(f.drivers[0]!.dispose).toHaveBeenCalledTimes(1);
    expect(f.pool.livePartitions).toEqual([]);
  });

  it('stops a process only the interrupted operation used, and waits for it to exit', async () => {
    const f = hostFixture();
    await expect(f.pool.withProfileHost(profile, async command => { await command('Network.setCookies', {}, AbortSignal.abort()); })).rejects.toThrow();
    expect(f.drivers[0]!.dispose).toHaveBeenCalledTimes(1);
    expect(f.pool.livePartitions).toEqual([]);
  });
});

import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resourceSnapshotChannel } from '@shared/events/resourceEvents';

const metrics = vi.fn();
const focusedWindow = vi.fn();
const settings = vi.fn();
const emit = vi.fn();
const collect = vi.fn();
const append = vi.fn();
const ownershipRoots = vi.fn();
const processRows = vi.fn();
const activePtys = vi.fn();
const readTotals = vi.fn();
const pidUsage = vi.fn();
const appEvents = new EventEmitter();
vi.mock('electron', () => ({
  app: {
    getAppMetrics: () => metrics(),
    on: (event: string, listener: () => void) => appEvents.on(event, listener),
    off: (event: string, listener: () => void) => appEvents.off(event, listener),
  },
  BrowserWindow: { getFocusedWindow: () => focusedWindow() },
}));
vi.mock('pidusage', () => ({ default: Object.assign(pidUsage, { clear: vi.fn() }) }));
vi.mock('@main/core/pty/pty-session-registry', () => ({ ptySessionRegistry: { listActiveSessions: () => activePtys() } }));
vi.mock('@main/core/settings/settings-service', () => ({
  appSettingsService: { get: () => settings() },
}));
vi.mock('@main/lib/events', () => ({ events: { emit } }));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn() } }));
vi.mock('./renderer-metrics', () => ({ collectRendererMetrics: collect }));
vi.mock('./context', () => ({ collectResourceContext: async () => ({ windows: [] }) }));
vi.mock('./history', () => ({ resourceHistory: { append, recent: () => ({ windowMs: 60_000, samples: 1, longFrames: 0, slowInteractions: 0 }) } }));
vi.mock('../acp/runtime-process/resource-roots', () => ({ collectAcpResourceRoots: () => ownershipRoots() }));
vi.mock('../acp/runtime-process/resource-session-labels', () => ({ resourceSessionLabels: async () => new Map() }));
vi.mock('./owned-processes', () => ({ listResourceProcesses: () => processRows(), collectLedgerResourceRoots: async () => [] }));
vi.mock('./footprint', () => ({ footprintReader: () => null }));
vi.mock('./page-metrics', () => ({
  readPageTotals: (...args: unknown[]) => readTotals(...args),
  pageMetricsSince: () => undefined, commitPageTotals: vi.fn(), stopPageCounters: vi.fn(),
}));

function tab(cumulativeCPUUsage: number, pid = 7) {
  return { pid, type: 'Tab', cpu: { percentCPUUsage: 0, cumulativeCPUUsage }, memory: { workingSetSize: 1 } };
}

beforeEach(() => {
  vi.resetAllMocks();
  appEvents.removeAllListeners();
  metrics.mockReturnValue([]);
  focusedWindow.mockReturnValue({});
  settings.mockResolvedValue({ enabled: true, internals: false });
  collect.mockResolvedValue([]);
  ownershipRoots.mockResolvedValue([]);
  processRows.mockResolvedValue([]);
  activePtys.mockReturnValue([]);
  readTotals.mockResolvedValue({ at: 0, frameKey: '', longFrames: 0, blockingMs: 0, slowInteractions: 0 });
  vi.useFakeTimers();
  vi.setSystemTime(0);
});
afterEach(async () => {
  (await import('./resource-sampler')).stopResourceSampler();
  vi.useRealTimers();
  vi.resetModules();
});

describe('resource sampler CPU', () => {
  it('keeps Windows Electron and PTY-root scope without querying process trees or ACP provenance', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      const { sampleOnce } = await import('./resource-sampler');
      const { default: sampleUsage } = await import('pidusage');
      metrics.mockReturnValue([tab(10, 1)]);
      const idle = await sampleOnce();
      expect(idle.processTreeScope).toBe('electron-and-pty-roots');
      expect(idle.processGroups).toBeUndefined();
      expect(sampleUsage).not.toHaveBeenCalled();
      activePtys.mockReturnValue([{ ptySessionId: 'project:scope:terminal', pid: 9, metadata: { terminalName: 'Shell' } }]);
      vi.mocked(sampleUsage).mockResolvedValue({ 9: { memory: 4 * 1024 * 1024, cpu: 5, ppid: 1 } } as never);
      const active = await sampleOnce();
      expect(sampleUsage).toHaveBeenCalledWith([9]);
      expect(active.appProcesses.map(p => p.pid)).toEqual([1]);
      expect(active.entries.map(e => [e.pid, e.memory, e.title])).toEqual([[9, 4 * 1024 * 1024, 'Shell']]);
      expect(processRows).not.toHaveBeenCalled();
      expect(ownershipRoots).not.toHaveBeenCalled();
    } finally { Object.defineProperty(process, 'platform', platform); }
  });
  it('counts a worker PID only once even when Electron also reports it', async () => {
    const { sampleOnce } = await import('./resource-sampler');
    const { default: sampleUsage } = await import('pidusage');
    metrics.mockReturnValue([tab(10, 1), tab(5, 3)]);
    processRows.mockResolvedValue([{ pid: 1, ppid: 0, name: 'Electron' }, { pid: 3, ppid: 1, name: 'worker' }, { pid: 4, ppid: 3, name: 'codex' }]);
    ownershipRoots.mockResolvedValue([{ id: 'acp-runtime', pid: 3, kind: 'runtime', label: 'ACP runtime' }]);
    vi.mocked(sampleUsage).mockResolvedValue({ 1: { memory: 1024, cpu: 10 }, 3: { memory: 2048, cpu: 5 }, 4: { memory: 4096, cpu: 20 } } as never);
    const snapshot = await sampleOnce();
    expect(snapshot.appProcesses.map(p => p.pid)).toEqual([1]);
    expect(snapshot.app.memoryBytes).toBe(1024);
    expect(snapshot.processGroups?.[0].processes.map(p => p.pid)).toEqual([3, 4]);
    expect(snapshot.processGroups?.[0].memory).toBe(6144);
  });

  it('groups a PTY and its children while retaining remote entries and omitting dead local roots', async () => {
    const { sampleOnce } = await import('./resource-sampler');
    metrics.mockReturnValue([tab(4, 1), tab(2, 8)]);
    activePtys.mockReturnValue([
      { ptySessionId: 'project:scope:local', pid: 8 },
      { ptySessionId: 'project:scope:dead', pid: 11 },
      { ptySessionId: 'project:scope:remote', pid: undefined },
    ]);
    processRows.mockResolvedValue([
      { pid: 1, ppid: 0, name: 'Electron' },
      { pid: 8, ppid: 1, name: 'Shell' },
      { pid: 9, ppid: 8, name: 'Child' },
    ]);
    pidUsage.mockResolvedValue({
      1: { memory: 1024, ppid: 0 },
      8: { memory: 2048, cpu: 5, ppid: 1 },
      9: { memory: 4096, cpu: 20, ppid: 8 },
    });

    const snapshot = await sampleOnce();
    expect(snapshot.appProcesses.map(({ pid }) => pid)).toEqual([1]);
    expect(snapshot.app.memoryBytes).toBe(1024);
    // The duplicate Electron row owns the sampled CPU reading for PID 8, which has no baseline yet.
    expect(snapshot.entries.map(({ ptySessionId, ppid, memory, cpu }) => ({ ptySessionId, ppid, memory, cpu }))).toEqual([
      { ptySessionId: 'project:scope:local', ppid: 1, memory: 6144, cpu: 20 },
      { ptySessionId: 'project:scope:remote', ppid: undefined, memory: 0, cpu: 0 },
    ]);
  });

  it('filters unsampled and sub-threshold Windows roots while preserving remote PTYs', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      const { sampleOnce } = await import('./resource-sampler');
      activePtys.mockReturnValue([
        { ptySessionId: 'project:scope:small', pid: 8 },
        { ptySessionId: 'project:scope:missing', pid: 9 },
        { ptySessionId: 'project:scope:remote', pid: undefined },
      ]);
      pidUsage.mockResolvedValue({ 8: { memory: 1024, cpu: 5 } });
      const snapshot = await sampleOnce();
      expect(pidUsage).toHaveBeenCalledWith([8, 9]);
      expect(snapshot.entries.map(({ ptySessionId }) => ptySessionId)).toEqual(['project:scope:remote']);
      expect(snapshot.processTreeScope).toBe('electron-and-pty-roots');
      expect(processRows).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
  });
  it('leaves missing process metrics unknown, then resumes real readings', async () => {
    const { sampleOnce } = await import('./resource-sampler');
    const missing = await sampleOnce();
    expect(missing.app.memoryBytes).toBeUndefined();
    expect(missing.app.cpuPercent).toBeUndefined();
    metrics.mockReturnValue([tab(10)]);
    const recovered = await sampleOnce();
    expect(recovered.app.memoryBytes).toBe(1024);
  });

  it('reports CPU as the cumulativeCPUUsage delta, with no reading before a baseline', async () => {
    const { sampleOnce } = await import('./resource-sampler');
    metrics.mockReturnValue([tab(10)]);
    const first = await sampleOnce();
    expect(first.appProcesses[0].cpu).toBeUndefined();
    expect(first.app.cpuPercent).toBeUndefined();

    vi.setSystemTime(2000);
    metrics.mockReturnValue([tab(11)]);
    const second = await sampleOnce();
    expect(second.appProcesses[0].cpu).toBeCloseTo(50);
    expect(second.app.cpuPercent).toBeCloseTo(50);
  });

  it('does not difference over a too-short interval or across a new pid', async () => {
    const { sampleOnce } = await import('./resource-sampler');
    metrics.mockReturnValue([tab(10)]);
    await sampleOnce();
    vi.setSystemTime(200);
    metrics.mockReturnValue([tab(10.1)]);
    expect((await sampleOnce()).appProcesses[0].cpu).toBeUndefined();
    // the 0 ms baseline was kept, so 1.5 s after it the rate covers the whole 1.5 s
    vi.setSystemTime(1500);
    metrics.mockReturnValue([tab(10.75), tab(3, 8)]);
    const rows = (await sampleOnce()).appProcesses;
    expect(rows[0].cpu).toBeCloseTo(50);
    expect(rows[1].cpu).toBeUndefined();
  });

  it('forgets the baseline when the sampler stops', async () => {
    const { sampleOnce, stopResourceSampler, startResourceSampler } = await import('./resource-sampler');
    metrics.mockReturnValue([tab(10)]);
    await sampleOnce();
    startResourceSampler();
    stopResourceSampler();
    vi.setSystemTime(60_000);
    metrics.mockReturnValue([tab(40)]);
    expect((await sampleOnce()).appProcesses[0].cpu).toBeUndefined();
  });

});

describe('resource sampler cadence', () => {
  it('does no work and installs no focus listener before a panel opens', async () => {
    await import('./resource-sampler');
    appEvents.emit('browser-window-focus');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(metrics).not.toHaveBeenCalled();
    expect(collect).not.toHaveBeenCalled();
    expect(appEvents.listenerCount('browser-window-focus')).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('uses complete trees every 1.5 seconds with a viewer and 10 seconds without, regardless of focus', async () => {
    const { setResourceMonitorOpen } = await import('./resource-sampler');
    setResourceMonitorOpen('client', 'panel', true, 1, false);
    await vi.advanceTimersByTimeAsync(0);
    expect(metrics).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1500);
    expect(metrics).toHaveBeenCalledTimes(2);

    focusedWindow.mockReturnValue(null);
    // An open viewer stays responsive even without a focused native window.
    await vi.advanceTimersByTimeAsync(1500);
    expect(metrics).toHaveBeenCalledTimes(3);
    setResourceMonitorOpen('client', 'panel', false, 2, false);
    focusedWindow.mockReturnValue({});
    appEvents.emit('browser-window-focus');
    await vi.advanceTimersByTimeAsync(9999);
    expect(metrics).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(metrics).toHaveBeenCalledTimes(4);

    // Focusing unrelated app windows must not turn background recording into a busy loop.
    appEvents.emit('browser-window-focus');
    await vi.advanceTimersByTimeAsync(0);
    expect(metrics).toHaveBeenCalledTimes(4);
    setResourceMonitorOpen('client', 'panel', true, 3, false);
    await vi.advanceTimersByTimeAsync(0);
    expect(metrics).toHaveBeenCalledTimes(5);
    await vi.advanceTimersByTimeAsync(1500);
    expect(metrics).toHaveBeenCalledTimes(6);
    expect(processRows).toHaveBeenCalledTimes(6);
    expect(ownershipRoots).toHaveBeenCalledTimes(6);
    expect(appEvents.listenerCount('browser-window-focus')).toBe(0);
  });

  it('waits for a slow sample to finish before starting the next interval', async () => {
    const { startResourceSampler, setResourceMonitorOpen } = await import('./resource-sampler');
    setResourceMonitorOpen('client', 'panel', true, 1, true);
    let finish!: (value: []) => void;
    collect.mockReturnValueOnce(new Promise<[]>((resolve) => { finish = resolve; }));
    startResourceSampler();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(collect).toHaveBeenCalledTimes(1);
    expect(emit).not.toHaveBeenCalled();
    finish([]);
    await vi.advanceTimersByTimeAsync(0);
    expect(emit).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1499);
    expect(collect).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(collect).toHaveBeenCalledTimes(2);
  });

  it('drops a late result after close and leaves no timer or focus listener', async () => {
    const { startResourceSampler, stopResourceSampler, setResourceMonitorOpen } = await import('./resource-sampler');
    setResourceMonitorOpen('client', 'panel', true, 1, true);
    let finish!: (value: []) => void;
    collect.mockReturnValueOnce(new Promise<[]>((resolve) => { finish = resolve; }));
    startResourceSampler();
    await vi.advanceTimersByTimeAsync(0);
    stopResourceSampler();
    finish([]);
    appEvents.emit('browser-window-focus');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(collect).toHaveBeenCalledTimes(1);
    expect(emit).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    expect(appEvents.listenerCount('browser-window-focus')).toBe(0);
  });

  it('waits out an old collection on rapid reopen, discards it, and takes a fresh one', async () => {
    const { startResourceSampler, stopResourceSampler, setResourceMonitorOpen } = await import('./resource-sampler');
    setResourceMonitorOpen('client', 'panel', true, 1, true);
    let finish!: (value: []) => void;
    collect.mockReturnValueOnce(new Promise<[]>((resolve) => { finish = resolve; }));
    startResourceSampler();
    await vi.advanceTimersByTimeAsync(0);
    stopResourceSampler();
    startResourceSampler();
    await vi.advanceTimersByTimeAsync(0);
    expect(collect).toHaveBeenCalledTimes(1);
    finish([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(collect).toHaveBeenCalledTimes(2);
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it('reports an unsuccessful sample and keeps the next interval alive', async () => {
    const { startResourceSampler, setResourceMonitorOpen } = await import('./resource-sampler');
    setResourceMonitorOpen('client', 'panel', true, 1, true);
    collect.mockRejectedValueOnce(new Error('renderer unavailable'));
    startResourceSampler();
    await vi.advanceTimersByTimeAsync(0);
    expect(emit).toHaveBeenNthCalledWith(1, resourceSnapshotChannel, { samplingError: { timestamp: 0, reason: 'sample-failed' } });
    await vi.advanceTimersByTimeAsync(1500);
    expect(emit).toHaveBeenNthCalledWith(2, resourceSnapshotChannel, expect.objectContaining({ timestamp: 1500 }));
  });

  it('reports process-list failure without partial history and recovers on the next complete sample', async () => {
    const { setResourceMonitorOpen } = await import('./resource-sampler');
    const { log } = await import('@main/lib/logger');
    const cause = new Error('ps permission denied');
    processRows.mockRejectedValueOnce(cause);
    setResourceMonitorOpen('client', 'page', true, 1, false);
    await vi.advanceTimersByTimeAsync(0);
    expect(emit).toHaveBeenLastCalledWith(resourceSnapshotChannel, { samplingError: { timestamp: 0, reason: 'process-list-read-failed' } });
    expect(append).not.toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalledWith('resource-sampler: sample failed', expect.objectContaining({ cause }));
    await vi.advanceTimersByTimeAsync(1500);
    expect(append).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenLastCalledWith(resourceSnapshotChannel, expect.objectContaining({ timestamp: 1500, memoryMetric: 'rss' }));
  });

  it('finishes loading when settings disable the sampler or cannot be read', async () => {
    const { setResourceMonitorOpen } = await import('./resource-sampler');
    settings.mockResolvedValueOnce({ enabled: false });
    setResourceMonitorOpen('client', 'panel', true, 1, false);
    await vi.advanceTimersByTimeAsync(0);
    expect(emit).toHaveBeenLastCalledWith(resourceSnapshotChannel, null);
    emit.mockClear();
    settings.mockRejectedValueOnce(new Error('settings unavailable'));
    setResourceMonitorOpen('client', 'panel', true, 2, false);
    await vi.advanceTimersByTimeAsync(0);
    expect(emit).toHaveBeenCalledWith(resourceSnapshotChannel, null);
    expect(metrics).not.toHaveBeenCalled();
  });
});

describe('page-scoped advanced diagnostics', () => {
  it('does no sampling while disabled, even if a page subscribes', async () => {
    const { setResourceMonitorOpen } = await import('./resource-sampler');
    settings.mockResolvedValue({ enabled: false });
    setResourceMonitorOpen('client', 'page', true, 1, false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(metrics).not.toHaveBeenCalled();
    expect(collect).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('samples internals only while expanded, but continues recording after leaving', async () => {
    const { setResourceMonitorOpen } = await import('./resource-sampler');
    // Older versions stored this flag. It must not enable collection on the new page.
    settings.mockResolvedValue({ enabled: true, internals: true });
    // Renderers are read on every sample (main-window page metrics); their rows are recorded only while expanded.
    const recorded = () => append.mock.calls.map(([snapshot]) => 'internals' in (snapshot as object));
    setResourceMonitorOpen('client', 'page', true, 1, false);
    await vi.advanceTimersByTimeAsync(3000);
    expect(metrics).toHaveBeenCalled(); // Positive control: the ordinary sampler really ran.
    expect(recorded()).not.toContain(true);
    setResourceMonitorOpen('client', 'page', true, 2, true);
    await vi.advanceTimersByTimeAsync(1500);
    expect(recorded().at(-1)).toBe(true);
    setResourceMonitorOpen('client', 'page', true, 3, false);
    await vi.advanceTimersByTimeAsync(3000);
    expect(recorded().at(-1)).toBe(false);
    setResourceMonitorOpen('client', 'page', false, 4, false);
    const calls = metrics.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(metrics.mock.calls.length).toBeGreaterThan(calls);
    expect(append.mock.calls.length).toBeGreaterThan(calls);
    expect(vi.getTimerCount()).toBe(1);
  });
  it('ends a window reading after its demand expires without accessing account settings', async () => {
    vi.stubEnv('GUGU_ACCOUNT_PROCESS_MODE', '1');
    vi.stubEnv('GUGU_SERVER_MODE', '0');
    try {
      const { sampleOnDemand, resourceSamplingSince } = await import('./resource-sampler');
      const reading = sampleOnDemand();
      await vi.advanceTimersByTimeAsync(10);
      const snapshot = await reading;
      expect(snapshot.timestamp).toBe(0);
      expect(snapshot.recordingError).toBeUndefined();
      expect(snapshot.recent?.samples).toBe(1);
      expect(resourceSamplingSince()).toBe(0);
      await vi.advanceTimersByTimeAsync(15 * 60_000 - 10);
      expect(resourceSamplingSince()).toBe(0);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(resourceSamplingSince()).toBeNull();
      expect(settings).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it('records without any page or popup, and stops only when the setting is disabled', async () => {
    const { reconcileResourceSampler } = await import('./resource-sampler');
    settings.mockResolvedValue({ enabled: false });
    await reconcileResourceSampler();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(append).not.toHaveBeenCalled();
    expect(metrics).not.toHaveBeenCalled();
    settings.mockResolvedValue({ enabled: true });
    await reconcileResourceSampler();
    await vi.advanceTimersByTimeAsync(3000);
    expect(append).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(7000);
    expect(append).toHaveBeenCalledTimes(2);
    expect(processRows).toHaveBeenCalledTimes(2);
    expect(ownershipRoots).toHaveBeenCalledTimes(2);
    expect(emit).not.toHaveBeenCalled(); // No renderer subscriptions / hidden DOM work.
    settings.mockResolvedValue({ enabled: false });
    await reconcileResourceSampler();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(append).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('does not let a delayed old open restart advanced collection after its view closes', async () => {
    const { setResourceMonitorOpen } = await import('./resource-sampler');
    setResourceMonitorOpen('client', 'page', false, 2, false);
    setResourceMonitorOpen('client', 'page', true, 1, true);
    await vi.advanceTimersByTimeAsync(3000);
    expect(metrics).toHaveBeenCalled();
    expect(append.mock.calls.some(([snapshot]) => 'internals' in (snapshot as object))).toBe(false);
  });
});

describe('resource sampler page counters', () => {
  it('reads the counters while sampling, and not for a sample still running when monitoring stops', async () => {
    settings.mockResolvedValue({ enabled: true, pageCounters: true });
    const { startResourceSampler, stopResourceSampler } = await import('./resource-sampler');
    startResourceSampler();
    await vi.advanceTimersByTimeAsync(11_000);
    expect(readTotals).toHaveBeenLastCalledWith([], true); // Positive control: a running sampler reads them.
    let renderers!: (value: unknown[]) => void;
    collect.mockImplementationOnce(() => new Promise((resolve) => { renderers = resolve; }));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(renderers).toBeDefined();
    stopResourceSampler();
    renderers([]);
    await vi.advanceTimersByTimeAsync(0);
    expect(readTotals).toHaveBeenLastCalledWith([], false);
  });
});

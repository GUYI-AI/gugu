import { randomUUID } from 'node:crypto';
import os from 'node:os';
import { app } from 'electron';
import { accountProcessModeOn } from '../../../../../shared/account-process-mode';
import pidusage from 'pidusage';
import { ptySessionRegistry } from '@main/core/pty/pty-session-registry';
import { appSettingsService } from '@main/core/settings/settings-service';
import { events } from '@main/lib/events';
import { log } from '@main/lib/logger';
import { collectRendererMetrics } from './renderer-metrics';
import { collectAcpResourceRoots } from '../acp/runtime-process/resource-roots';
import { resourceSessionLabels } from '../acp/runtime-process/resource-session-labels';
import { accountProcessTrees, type ResourceProcess, type ResourceProcessRoot } from './process-accounting';
import { listResourceProcesses, collectLedgerResourceRoots } from './owned-processes';
import { collectResourceContext } from './context';
import { footprintReader } from './footprint';
import type { WindowReadings } from './window-readings';
import { absent, windowAsker } from '../../../../foundation/server/window-calls';
import { commitPageTotals, pageMetricsSince, readPageTotals, stopPageCounters, type PageTotals } from './page-metrics';
import { resourceHistory } from './history';
import { parsePtySessionId } from '@shared/core/pty/ptySessionId';
import { resourceSnapshotChannel, type ResourceSamplingFailure } from '@shared/events/resourceEvents';
import type {
  ResourceAppProcess,
  ResourceAppUsage,
  ResourcePtyEntry,
  ResourceSnapshot,
} from '@shared/resource-monitor';

const SAMPLE_INTERVAL_MS = 1500;
const BACKGROUND_SAMPLE_INTERVAL_MS = 10_000;
const CPU_COUNT = os.cpus().length;
const TOTAL_MEMORY_BYTES = os.totalmem();

type ProcessUsage = { cpu?: number; memory: number; ppid?: number };
type ProcessUsageMap = Record<string, ProcessUsage>;
class ProcessListReadError extends Error {
  constructor(cause: unknown) { super('Resource process list could not be read', { cause }); }
}

const runId = randomUUID();
/** Cumulative page totals behind each snapshot; only a recorded sample moves the page baseline. */
const pageTotalsOf = new WeakMap<ResourceSnapshot, PageTotals>();
let latest: ResourceSnapshot | null = null;
let inFlight: Promise<ResourceSnapshot> | null = null;
export function sampleOnce(): Promise<ResourceSnapshot> {
  inFlight ??= collectSample().finally(() => { inFlight = null; });
  return inFlight;
}
/** A terminal's name: a plain terminal's own; a session terminal's through the one listing source (@@@session-outside-home),
 * its id's scope being its session. */
async function ptyLabels(active: ReturnType<typeof ptySessionRegistry.listActiveSessions>): Promise<(ptySessionId: string) => string | undefined> {
  const scope = (id: string) => parsePtySessionId(id)?.scopeId;
  const labels = await resourceSessionLabels([...new Set(active.flatMap(a => scope(a.ptySessionId) ?? []))]);
  const own = new Map(active.flatMap(a => a.metadata?.terminalName ? [[a.ptySessionId, a.metadata.terminalName] as const] : []));
  return (id) => { const session = scope(id); return own.get(id) ?? (session === undefined ? undefined : labels.get(session)); };
}

async function collectSample(): Promise<ResourceSnapshot> {
  const active = ptySessionRegistry.listActiveSessions();
  const labelOf = await ptyLabels(active);
  const fromWindow = await readWindow();
  const { usage: appUsage, processes: electronProcesses } = sampleAppUsage(fromWindow);
  // Keep Windows sampling to its existing roots until it has a native process-tree reader.
  if (process.platform === 'win32') {
    const pids = active.flatMap(a => typeof a.pid === 'number' && a.pid > 0 ? [a.pid] : []);
    const entries = ptyEntries(active, labelOf, await samplePidUsage(pids));
    return completeSnapshot(fromWindow, appUsage, electronProcesses, entries, undefined, 'electron-and-pty-roots');
  }
  const roots: ResourceProcessRoot[] = [
    { id: 'electron-main', pid: process.pid, kind: 'electron', label: 'Main' },
    ...electronProcesses.map(p => ({ id: `electron:${p.pid}`, pid: p.pid, kind: 'electron' as const, label: p.name ?? p.type })),
    ...active.flatMap(a => typeof a.pid === 'number' && a.pid > 0 ? [{ id: a.ptySessionId, pid: a.pid, kind: 'pty' as const, label: labelOf(a.ptySessionId) ?? a.ptySessionId }] : []),
  ];
  const [processes, acpRoots] = await Promise.all([
    listResourceProcesses().catch((cause: unknown) => { throw new ProcessListReadError(cause); }),
    collectAcpResourceRoots(),
  ]);
  roots.push(...acpRoots, ...await collectLedgerResourceRoots(processes));
  const candidates = accountProcessTrees(roots, processes, {}).pidsByRoot;
  const usage = await samplePidUsage([...new Set([...candidates.values()].flat())]);
  const memory = await applyFootprints(usage);
  mergeElectronProcessUsage(electronProcesses, usage);
  const { groups: processGroups, pidsByRoot } = accountProcessTrees(roots, processes, usage);
  const appProcesses = summarizeUnassignedElectron(roots, processGroups, pidsByRoot, electronProcesses, appUsage);
  const entries = ptyEntries(active, labelOf, usage, { processes, pidsByRoot });

  return completeSnapshot(fromWindow, appUsage, appProcesses, entries, processGroups, 'owned-process-tree', memory);
}

function usageForPid(usage: ProcessUsageMap, pid: number): ProcessUsage | undefined {
  return usage[String(pid)];
}

function mergeElectronProcessUsage(electronProcesses: ResourceAppProcess[], usage: ProcessUsageMap): void {
  // Electron CPU uses its cumulative baseline; RSS uses the same OS sampler as child processes.
  for (const p of electronProcesses) {
    const sampled = usageForPid(usage, p.pid);
    if (sampled) p.memory = sampled.memory;
    usage[String(p.pid)] = { memory: p.memory, cpu: p.cpu, ppid: sampled?.ppid };
  }
}

function summarizeUnassignedElectron(
  roots: ResourceProcessRoot[],
  processGroups: ReturnType<typeof accountProcessTrees>['groups'],
  pidsByRoot: Map<string, number[]>,
  electronProcesses: ResourceAppProcess[],
  appUsage: ResourceAppUsage,
): ResourceAppProcess[] {
  const assigned = new Set(processGroups.flatMap(group => group.processes.map(p => p.pid)));
  for (const root of roots) if (root.kind === 'pty') for (const pid of pidsByRoot.get(root.id) ?? []) assigned.add(pid);
  const appProcesses = electronProcesses.filter(p => !assigned.has(p.pid));
  if (electronProcesses.length) {
    appUsage.memoryBytes = appProcesses.reduce((sum, p) => sum + p.memory, 0);
    const knownCpu = appProcesses.flatMap(p => p.cpu === undefined ? [] : [p.cpu]);
    appUsage.cpuPercent = knownCpu.length ? knownCpu.reduce((sum, cpu) => sum + cpu, 0) : undefined;
  }
  return appProcesses;
}

function ptyEntries(
  active: ReturnType<typeof ptySessionRegistry.listActiveSessions>, labelOf: (ptySessionId: string) => string | undefined, usage: ProcessUsageMap,
  tree?: { processes: ResourceProcess[]; pidsByRoot: Map<string, number[]> },
): ResourcePtyEntry[] {
  return active.flatMap(a => {
    const parsed = parsePtySessionId(a.ptySessionId);
    if (!parsed) return [];
    const pid = typeof a.pid === 'number' ? a.pid : undefined;
    const rootUsage = pid === undefined ? undefined : usageForPid(usage, pid);
    // Windows samples the root only. Tree-capable hosts keep every PTY whose process still exists.
    if (pid !== undefined && (tree ? !tree.processes.some(p => p.pid === pid) : !rootUsage || rootUsage.memory < 2 * 1024 * 1024)) {
      return [];
    }
    const pids = pid === undefined ? undefined : tree?.pidsByRoot.get(a.ptySessionId);
    const stats = tree ? (pids && aggregateProcessUsage(pids, usage)) : rootUsage;
    return [{
      ...parsed, ptySessionId: a.ptySessionId, pid: a.pid, ppid: rootUsage?.ppid,
      cpu: stats?.cpu ?? 0, memory: stats?.memory ?? 0,
      providerId: a.metadata?.providerId, title: labelOf(a.ptySessionId),
    }];
  });
}

/** Replace RSS with footprint where this platform can read it; RSS stays for the processes it could not. */
async function applyFootprints(usage: ProcessUsageMap): Promise<Pick<ResourceSnapshot, 'memoryMetric' | 'memoryFallbacks'>> {
  const read = footprintReader();
  const entries = Object.entries(usage);
  if (!read || !entries.length) return { memoryMetric: 'rss' };
  let footprints: Map<number, number>;
  try { footprints = await read(entries.map(([pid]) => Number(pid))); }
  catch (error) { log.warn('resource-sampler: footprint read failed', error); return { memoryMetric: 'rss' }; }
  let fallbacks = 0;
  for (const [pid, sample] of entries) {
    const value = footprints.get(Number(pid));
    if (value === undefined) fallbacks++;
    else sample.memory = value;
  }
  return { memoryMetric: 'footprint', ...(fallbacks ? { memoryFallbacks: fallbacks } : {}) };
}

/** Page counters are read while monitoring runs and the person left them on. */
function pageCountersOn(): Promise<boolean> {
  return appSettingsService.get('resourceMonitor').then((settings) => settings.pageCounters && timer !== null, () => false);
}

/** What the window reads for this process (window-readings.ts); null where this process reads its own. */
async function readWindow(): Promise<WindowReadings | null> {
  const ask = windowAsker('resourceReadings');
  return ask ? await ask({ counters: await pageCountersOn() }) : null;
}

async function completeSnapshot(
  fromWindow: WindowReadings | null,
  appUsage: ResourceAppUsage,
  appProcesses: ResourceAppProcess[],
  entries: ResourcePtyEntry[],
  processGroups: ResourceSnapshot['processGroups'],
  processTreeScope: ResourceSnapshot['processTreeScope'],
  memory: Pick<ResourceSnapshot, 'memoryMetric' | 'memoryFallbacks'> = { memoryMetric: 'rss' },
): Promise<ResourceSnapshot> {
  const renderers = fromWindow ? fromWindow.renderers : await collectRendererMetrics();
  // Asked after the await: a sample still running when monitoring stops must not attach to the window again.
  const totals = fromWindow ? fromWindow.totals : await readPageTotals(renderers, !accountProcessModeOn() && await pageCountersOn());
  const page = pageMetricsSince(totals);
  const snapshot: ResourceSnapshot = {
    timestamp: Date.now(),
    runId,
    context: await collectResourceContext(fromWindow?.windows),
    cpuCount: CPU_COUNT,
    totalMemoryBytes: TOTAL_MEMORY_BYTES,
    app: appUsage,
    appProcesses,
    entries,
    processGroups,
    ...memory,
    ...(page ? { page } : {}),
    processTreeScope,
    ...(hasResourceMonitorInternals() ? { internals: { renderers } } : {}),
  };
  pageTotalsOf.set(snapshot, totals);
  return snapshot;
}

async function samplePidUsage(localPids: number[]): Promise<ProcessUsageMap> {
  if (localPids.length === 0) return {};
  try {
    return await pidusage(localPids);
  } catch {
    // A dead PID rejects the whole batch — fall back to per-pid sampling in parallel.
    const usage: ProcessUsageMap = {};
    const results = await Promise.allSettled(localPids.map((pid) => pidusage(pid)));
    results.forEach((r, i) => {
      if (r.status === 'fulfilled') {
        usage[String(localPids[i])] = {
          cpu: r.value.cpu,
          memory: r.value.memory,
          ppid: r.value.ppid,
        };
      }
    });
    return usage;
  }
}

function aggregateProcessUsage(pids: number[], usage: ProcessUsageMap): ProcessUsage | undefined {
  let cpu = 0;
  let memory = 0;
  let found = false;
  for (const pid of pids) {
    const item = usageForPid(usage, pid);
    if (!item) continue;
    found = true;
    cpu += item.cpu ?? 0;
    memory += item.memory;
  }
  return found ? { cpu, memory } : undefined;
}

/** @@@cpu-from-cumulative Sum per-process deltas as percentages of one core. No reading before a baseline.
 * On 10-21 (Electron 44, macOS), a renderer at ~2% by ps matched cumulativeCPUUsage to 0.01 s,
 * while percentCPUUsage reported 0.08–0.29%. workingSetSize is in KiB. */
const MIN_CPU_INTERVAL_MS = 1000;
let cpuBaseline: { at: number; seconds: Map<number, number> } | null = null;

/** The window's processes and this one, which is not among them: it is Gugu's too, and counts its own CPU time. */
function appMetrics(fromWindow: WindowReadings | null) {
  const own = app.getAppMetrics();
  if (!fromWindow) return own;
  const { user, system } = process.cpuUsage();
  return [...fromWindow.metrics, ...own.map((m) => ({ ...m, type: 'Utility' as const, name: 'Account', cpu: { ...m.cpu, cumulativeCPUUsage: (user + system) / 1e6 } }))];
}

function sampleAppUsage(fromWindow: WindowReadings | null): { usage: ResourceAppUsage; processes: ResourceAppProcess[] } {
  try {
    const metrics = appMetrics(fromWindow);
    if (!metrics.length) throw new Error('Application process metrics were empty');
    const now = Date.now();
    const base = cpuBaseline && now - cpuBaseline.at >= MIN_CPU_INTERVAL_MS ? cpuBaseline : null;
    const seconds = new Map<number, number>();
    let memoryBytes = 0;
    let cpuPercent: number | undefined;
    const processes: ResourceAppProcess[] = [];
    for (const m of metrics) {
      const memBytes = m.memory.workingSetSize * 1024;
      memoryBytes += memBytes;
      const total = m.cpu.cumulativeCPUUsage;
      if (total !== undefined) seconds.set(m.pid, total);
      const before = base?.seconds.get(m.pid);
      const cpu =
        base && total !== undefined && before !== undefined && total >= before
          ? ((total - before) / ((now - base.at) / 1000)) * 100
          : undefined;
      if (cpu !== undefined) cpuPercent = (cpuPercent ?? 0) + cpu;
      processes.push({ pid: m.pid, type: m.type, name: m.name ?? m.serviceName, cpu, memory: memBytes });
    }
    if (!cpuBaseline || base) cpuBaseline = { at: now, seconds };
    return { usage: { memoryBytes, cpuPercent }, processes };
  } catch (err) {
    log.warn('resource-sampler: app metrics failed', err);
    return { usage: {}, processes: [] };
  }
}

let timer: NodeJS.Timeout | null = null;
let sampling = false;
const openSubscriptions = new Map<string, boolean>();
const latestSequenceByClient = new Map<string, number>();

/** Advanced diagnostics belong to the open page, never to a persisted setting. */
function hasResourceMonitorInternals(): boolean {
  return [...openSubscriptions.values()].some(Boolean);
}

export function startResourceSampler(): void {
  if (timer) return;
  samplingSince = Date.now();
  sampleSoon();
}

/** How long one external reading keeps the sampler running when the setting is off. */
const ON_DEMAND_SAMPLING_MS = 15 * 60_000;
let demandUntil = 0;
let demandTimer: NodeJS.Timeout | null = null;
let samplingSince: number | null = null;
const recordedWaiters = new Set<{ resolve: (snapshot: ResourceSnapshot) => void; reject: (error: Error) => void }>();
/** When the sampler last started (it records from then on), or null while it is stopped. */
export function resourceSamplingSince(): number | null { return timer ? samplingSince : null; }

/** An authorized external reading keeps sampling on for 15 minutes and returns a recorded sample. */
export function sampleOnDemand(): Promise<ResourceSnapshot> {
  demandUntil = Date.now() + ON_DEMAND_SAMPLING_MS;
  if (demandTimer) clearTimeout(demandTimer);
  demandTimer = setTimeout(() => { demandTimer = null; void reconcileResourceSampler(); }, ON_DEMAND_SAMPLING_MS + 1_000);
  demandTimer.unref();
  startResourceSampler();
  if (latest) return Promise.resolve(latest);
  return new Promise((resolve, reject) => { recordedWaiters.add({ resolve, reject }); });
}
function settleRecordedWaiters(outcome: { snapshot: ResourceSnapshot } | { error: Error }): void {
  for (const waiter of recordedWaiters) {
    if ('snapshot' in outcome) waiter.resolve(outcome.snapshot);
    else waiter.reject(outcome.error);
  }
  recordedWaiters.clear();
}

function sampleSoon(delay = 0): void {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void tick(), delay);
}

async function tick(): Promise<void> {
  if (sampling) return; // A reopened panel waits for the previous collection to finish.
  sampling = true;
  const current = timer;
  let snap: ResourceSnapshot | null = null;
  let samplingError: ResourceSamplingFailure | null = null;
  try {
    snap = await sampleOnce();
  } catch (err) {
    log.warn('resource-sampler: sample failed', err);
    samplingError = { timestamp: Date.now(), reason: err instanceof ProcessListReadError ? 'process-list-read-failed' : 'sample-failed' };
  }
  sampling = false;
  if (!snap) settleRecordedWaiters({ error: new Error('The resource monitor could not take a sample on this computer (see its log)') });
  if (!timer) return;
  if (timer !== current) return sampleSoon(openSubscriptions.size ? 0 : BACKGROUND_SAMPLE_INTERVAL_MS);
  if (snap) {
    try { resourceHistory.append(snap); snap.recent = resourceHistory.recent(snap.timestamp); }
    catch (error) { snap.recordingError = 'write-failed'; log.warn('resource history write failed', error); }
    const totals = pageTotalsOf.get(snap);
    if (totals) commitPageTotals(totals);
    latest = snap;
    settleRecordedWaiters({ snapshot: snap });
  }
  if (openSubscriptions.size) events.emit(resourceSnapshotChannel, samplingError ? { samplingError } : snap);
  // Keep the same complete process-tree metric in history, at a lower cost without a viewer.
  const delay = openSubscriptions.size ? SAMPLE_INTERVAL_MS : BACKGROUND_SAMPLE_INTERVAL_MS;
  timer = setTimeout(() => void tick(), delay);
}

export function stopResourceSampler(): void {
  if (!timer) return;
  clearTimeout(timer);
  timer = null;
  cpuBaseline = null;
  latest = null;
  samplingSince = null;
  settleRecordedWaiters({ error: new Error('The resource monitor stopped before its first sample') });
  stopPageCounters();
  void windowAsker('resourceReadings')?.({ stop: true }).catch((error: unknown) => {
    // A window that is gone took its readings with it.
    if (!absent(error)) log.warn('resource monitor: the window did not stop its page counters', error);
  });
  try { pidusage.clear(); } catch { /* Stop remains complete if the library cache cannot be cleared. */ }
}

export function setResourceMonitorOpen(
  clientId: string,
  subscriptionId: string,
  open: boolean,
  sequence: number,
  internals: boolean
): void {
  const latestSequence = latestSequenceByClient.get(clientId) ?? 0;
  if (sequence <= latestSequence) return;
  latestSequenceByClient.set(clientId, sequence);
  const hadViewers = openSubscriptions.size > 0;
  if (open) {
    openSubscriptions.set(subscriptionId, internals);
  } else {
    openSubscriptions.delete(subscriptionId);
  }
  if (timer && hadViewers !== (openSubscriptions.size > 0)) sampleSoon(openSubscriptions.size ? 0 : BACKGROUND_SAMPLE_INTERVAL_MS);
  void reconcileResourceSampler();
}

export async function reconcileResourceSampler(): Promise<void> {
  try {
    // Only an account host has persistent sampler settings. The window's on-demand timer must expire independently.
    const enabled = !accountProcessModeOn() && (await appSettingsService.get('resourceMonitor')).enabled;
    if (enabled || Date.now() < demandUntil) startResourceSampler();
    else stopResourceSampler();
  } catch (err) {
    log.warn('resource-sampler: failed to read settings', err);
  } finally {
    if (!timer && openSubscriptions.size > 0) events.emit(resourceSnapshotChannel, null);
  }
}

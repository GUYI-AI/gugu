import { randomUUID } from 'node:crypto';
import os from 'node:os';
import { app } from 'electron';
import pidusage from 'pidusage';
import { ptySessionRegistry } from '@main/core/pty/pty-session-registry';
import { appSettingsService } from '@main/core/settings/settings-service';
import { events } from '@main/lib/events';
import { log } from '@main/lib/logger';
import { collectRendererMetrics } from './renderer-metrics';
import { collectAcpResourceRoots } from '../acp/runtime-process/resource-roots';
import { accountProcessTrees, type ResourceProcess, type ResourceProcessRoot } from './process-accounting';
import { listResourceProcesses, collectLedgerResourceRoots } from './owned-processes';
import { collectResourceContext } from './context';
import { footprintReader } from './footprint';
import { commitPageTotals, pageMetricsSince, readPageTotals, stopPageCounters, type PageTotals } from './page-metrics';
import { resourceHistory } from './history';
import { turnHandoverCounts } from '../session-timeline/turn-handovers';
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
async function collectSample(): Promise<ResourceSnapshot> {
  const active = ptySessionRegistry.listActiveSessions();
  const { usage: appUsage, processes: electronProcesses } = sampleAppUsage();
  if (process.platform === 'win32') {
    const entries = await sampleWindowsPtyRoots(active);
    return completeSnapshot(appUsage, electronProcesses, entries, undefined, 'electron-and-pty-roots');
  }
  const roots: ResourceProcessRoot[] = [
    { id: 'electron-main', pid: process.pid, kind: 'electron', label: 'Main' },
    ...electronProcesses.map(p => ({ id: `electron:${p.pid}`, pid: p.pid, kind: 'electron' as const, label: p.name ?? p.type })),
    ...active.flatMap(a => typeof a.pid === 'number' && a.pid > 0 ? [{ id: a.ptySessionId, pid: a.pid, kind: 'pty' as const, label: a.metadata?.title ?? a.ptySessionId }] : []),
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
  const entries = localAndRemotePtyEntries(active, processes, pidsByRoot, usage);

  return completeSnapshot(appUsage, appProcesses, entries, processGroups, 'owned-process-tree', memory);
}

type ActivePtys = ReturnType<typeof ptySessionRegistry.listActiveSessions>;

async function sampleWindowsPtyRoots(active: ActivePtys): Promise<ResourcePtyEntry[]> {
  // Preserve the existing Windows scope until a native tree reader is available.
  const localPids = active.flatMap(a => typeof a.pid === 'number' && a.pid > 0 ? [a.pid] : []);
  const usage = await samplePidUsage(localPids);
  return active.flatMap(a => {
    const parsed = parsePtySessionId(a.ptySessionId);
    const u = typeof a.pid === 'number' ? usage[String(a.pid)] : undefined;
    if (!parsed || (typeof a.pid === 'number' && (!u || u.memory < 2 * 1024 * 1024))) return [];
    return [{ ptySessionId: a.ptySessionId, ...parsed, pid: a.pid, ppid: u?.ppid, cpu: u?.cpu ?? 0, memory: u?.memory ?? 0, providerId: a.metadata?.providerId, title: a.metadata?.title }];
  });
}

function mergeElectronProcessUsage(electronProcesses: ResourceAppProcess[], usage: ProcessUsageMap): void {
  // Electron CPU uses its cumulative baseline; RSS uses the same OS sampler as child processes.
  for (const p of electronProcesses) {
    const sampled = usage[String(p.pid)];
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

function localAndRemotePtyEntries(
  active: ActivePtys,
  processes: ResourceProcess[],
  pidsByRoot: Map<string, number[]>,
  usage: ProcessUsageMap,
): ResourcePtyEntry[] {
  const entries: ResourcePtyEntry[] = [];
  for (const a of active) {
    const parsed = parsePtySessionId(a.ptySessionId);
    if (!parsed) continue;
    const tree = typeof a.pid === 'number' ? pidsByRoot.get(a.ptySessionId) : undefined;
    const u = tree ? aggregateProcessUsage(tree, usage) : undefined;
    if (typeof a.pid === 'number' && !processes.some(p => p.pid === a.pid)) continue;
    entries.push({
      ptySessionId: a.ptySessionId,
      projectId: parsed.projectId,
      scopeId: parsed.scopeId,
      leafId: parsed.leafId,
      pid: a.pid,
      ppid: typeof a.pid === 'number' ? usage[String(a.pid)]?.ppid : undefined,
      cpu: u?.cpu ?? 0,
      memory: u?.memory ?? 0,
      providerId: a.metadata?.providerId,
      title: a.metadata?.title,
    });
  }
  return entries;
}

/** Replace RSS with footprint where this platform can read it; RSS stays for the processes it could not. */
async function applyFootprints(usage: ProcessUsageMap): Promise<Pick<ResourceSnapshot, 'memoryMetric' | 'memoryFallbacks'>> {
  const read = footprintReader();
  const pids = Object.keys(usage).map(Number);
  if (!read || !pids.length) return { memoryMetric: 'rss' };
  let footprints: Map<number, number>;
  try { footprints = await read(pids); }
  catch (error) { log.warn('resource-sampler: footprint read failed', error); return { memoryMetric: 'rss' }; }
  let fallbacks = 0;
  for (const pid of pids) {
    const value = footprints.get(pid);
    if (value === undefined) fallbacks++;
    else usage[String(pid)].memory = value;
  }
  return { memoryMetric: 'footprint', ...(fallbacks ? { memoryFallbacks: fallbacks } : {}) };
}

async function completeSnapshot(
  appUsage: ResourceAppUsage,
  appProcesses: ResourceAppProcess[],
  entries: ResourcePtyEntry[],
  processGroups: ResourceSnapshot['processGroups'],
  processTreeScope: ResourceSnapshot['processTreeScope'],
  memory: Pick<ResourceSnapshot, 'memoryMetric' | 'memoryFallbacks'> = { memoryMetric: 'rss' },
): Promise<ResourceSnapshot> {
  const [renderers, countersOn] = await Promise.all([
    collectRendererMetrics(),
    appSettingsService.get('resourceMonitor').then((settings) => settings.pageCounters, () => false),
  ]);
  // Checked after the awaits: a sample still running when monitoring stops must not attach to the window again.
  const totals = await readPageTotals(renderers, countersOn && timer !== null);
  const page = pageMetricsSince(totals);
  const snapshot: ResourceSnapshot = {
    timestamp: Date.now(),
    runId,
    context: await collectResourceContext(),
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
    turnHandovers: turnHandoverCounts(),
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
    const item = usage[String(pid)];
    if (!item) continue;
    found = true;
    cpu += item.cpu ?? 0;
    memory += item.memory;
  }
  return found ? { cpu, memory } : undefined;
}

/**
 * Sum memory + CPU across all Electron processes (main, renderer, GPU, utility)
 * and capture each row individually. `workingSetSize` is reported in KiB.
 *
 * @@@cpu-from-cumulative - CPU is the `cpu.cumulativeCPUUsage` delta since a baseline at least
 * MIN_CPU_INTERVAL_MS old, as % of one core; a process with no baseline has no reading yet.
 * `percentCPUUsage` is not used: on mac1 (Electron 44, 10-21) a renderer at ~2% of a core by ps
 * cputime (which `cumulativeCPUUsage` matched to the centisecond) reported 0.08-0.29%.
 */
const MIN_CPU_INTERVAL_MS = 1000;
let cpuBaseline: { at: number; seconds: Map<number, number> } | null = null;

function sampleAppUsage(): { usage: ResourceAppUsage; processes: ResourceAppProcess[] } {
  try {
    const metrics = app.getAppMetrics();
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
export function hasResourceMonitorInternals(): boolean {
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

/**
 * A reading asked for from outside the monitor page (device actions `perf.*`): the agent was granted it, which is the person's
 * consent to sample — so it samples, for `ON_DEMAND_SAMPLING_MS` after the last such reading, with the setting on or off (the
 * setting is only whether it samples all the time). Resolves with the last recorded sample, the first one when it just started.
 */
export function sampleOnDemand(): Promise<ResourceSnapshot> {
  demandUntil = Date.now() + ON_DEMAND_SAMPLING_MS;
  if (demandTimer) clearTimeout(demandTimer);
  demandTimer = setTimeout(() => { demandTimer = null; void reconcileResourceSampler(); }, ON_DEMAND_SAMPLING_MS + 1_000);
  demandTimer.unref?.();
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
  if (timer) {
    clearTimeout(timer);
    timer = null;
    cpuBaseline = null;
    latest = null;
    samplingSince = null;
    settleRecordedWaiters({ error: new Error('The resource monitor stopped before its first sample') });
    stopPageCounters();
    try {
      pidusage.clear();
    } catch {
      // ignore
    }
  }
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
    const { enabled } = await appSettingsService.get('resourceMonitor');
    if (enabled || Date.now() < demandUntil) startResourceSampler();
    else stopResourceSampler();
  } catch (err) {
    log.warn('resource-sampler: failed to read settings', err);
  } finally {
    if (!timer && openSubscriptions.size > 0) events.emit(resourceSnapshotChannel, null);
  }
}

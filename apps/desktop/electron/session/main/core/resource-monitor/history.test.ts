import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResourceSnapshot } from '@shared/resource-monitor';
const getPath = vi.hoisted(() => vi.fn());
vi.mock('electron', () => ({ app: { getPath } }));
const session = vi.hoisted(() => ({ prepare: vi.fn(() => { throw new Error('session database'); }) }));
vi.mock('@main/db/client', () => ({ sqlite: session }));
vi.mock('./capture', () => ({ captureStretch: vi.fn() }));
vi.mock('./resource-sampler', () => ({ sampleOnDemand: vi.fn(), resourceSamplingSince: () => null }));
import { resourceHistory, ResourceHistoryStore } from './history';
import { resourceReadings } from './reading';

const stores: ResourceHistoryStore[] = [];
const directories: string[] = [];
function setup(points = 3, bytes = 100_000, ageMs = 1000) {
  const directory = mkdtempSync(join(tmpdir(), 'resource-history-')); directories.push(directory);
  const store = new ResourceHistoryStore(() => directory, { points, bytes, ageMs });
  stores.push(store);
  return { directory, store };
}
const sample = (timestamp: number, memory = 20): ResourceSnapshot => ({ timestamp, cpuCount: 1, totalMemoryBytes: 100, runId: 'a', app: { cpuPercent: 2, memoryBytes: memory }, appProcesses: [], entries: [] });
beforeEach(() => {
  vi.stubEnv('GUGU_ACCOUNT_PROCESS_MODE', '1');
  vi.stubEnv('GUGU_SERVER_MODE', '0');
});
afterEach(() => {
  vi.unstubAllEnvs();
  resourceHistory.close();
  getPath.mockReset();
  stores.splice(0).forEach((store) => store.close());
  directories.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});
async function exported(store: ResourceHistoryStore) {
  let text = '';
  for await (const chunk of store.export()) text += chunk;
  return JSON.parse(text);
}

describe('bounded local resource history', () => {
  it('leaves the existing account database in charge of the monitor panel', () => {
    vi.stubEnv('GUGU_SERVER_MODE', '1');
    expect(() => resourceHistory.read()).toThrow('session database');
    expect(getPath).not.toHaveBeenCalled();
  });
  it('reads the window timeline after reopening, isolated from other profiles and account storage', async () => {
    const first = setup().directory;
    expect(getPath).not.toHaveBeenCalled();
    getPath.mockReturnValue(first);
    const id = resourceHistory.append(sample(321));
    expect(getPath).toHaveBeenCalledWith('userData');
    expect(readdirSync(first)).toEqual(['resource-history']);
    resourceHistory.close();

    getPath.mockReturnValue(setup().directory);
    expect(resourceHistory.read().count).toBe(0);
    resourceHistory.close();

    getPath.mockReturnValue(first);
    expect(resourceHistory.read(320, 322).points.map((p) => p.id)).toEqual([id]);
    expect(resourceHistory.point(id)).toEqual(sample(321));
    const history = await resourceReadings.history(320, 322);
    expect(history.count).toBe(1);
    expect(history.points).toEqual([{ timestamp: 321, cpu: 2, memory: 20 }]);
    expect((await exported(resourceHistory)).samples).toEqual([sample(321)]);
    resourceHistory.clear();
    resourceHistory.close();
    expect(resourceHistory.read().count).toBe(0);
  });
  it('records agent tree totals and keeps their PID details in history', async () => {
    const { store } = setup();
    const snapshot: ResourceSnapshot = { ...sample(1), memoryMetric: 'rss', processGroups: [{
      id: 'session:a', kind: 'session', sessionId: 'a', label: 'Build', cpu: 7, memory: 90,
      processes: [{ pid: 42, ppid: 10, name: 'tsgo', cpu: 7, memory: 90 }],
    }] };
    const id = store.append(snapshot);
    expect(store.read().points).toEqual([expect.objectContaining({ memory: 110, cpu: 9 })]);
    expect(store.point(id)).toEqual(snapshot);
    expect((await exported(store)).samples).toEqual([snapshot]);
  });
  it('keeps the newest complete points and survives recreating the store', async () => {
    const { directory, store } = setup();
    const ids = [0, 1, 2, 3, 4].map((at) => store.append(sample(at)));
    expect(store.point(ids[0])).toBeNull();
    expect(store.read().points.map((p) => p.timestamp)).toEqual([2, 3, 4]);
    store.close();
    const reopened = new ResourceHistoryStore(() => directory);
    stores.push(reopened);
    expect(reopened.point(ids[4])).toEqual(sample(4));
    expect((await exported(reopened)).samples).toEqual([sample(2), sample(3), sample(4)]);
  });
  it('enforces the age and byte bounds without truncating a process table', () => {
    const size = Buffer.byteLength(JSON.stringify(sample(0)));
    const { store } = setup(100, size * 2, 100);
    store.append(sample(0)); store.append(sample(1)); store.append(sample(2));
    expect(store.read().count).toBe(2);
    expect(store.read().bytes).toBeLessThanOrEqual(size * 2);
    store.append(sample(200));
    expect(store.read().points.map((p) => p.timestamp)).toEqual([200]);
    expect(() => store.append({ ...sample(201), recordingError: 'x'.repeat(size * 3) })).toThrow('exceeds');
    expect(store.read().count).toBe(1);
  });
  it('keeps selectable CPU and memory spikes in a long range, and exports every raw point', async () => {
    const { store } = setup(1000, 1_000_000, 100_000);
    for (let i = 0; i < 901; i++) store.append({ ...sample(i, i === 502 ? 999 : 1), app: { cpuPercent: i === 503 ? 500 : 1, memoryBytes: i === 502 ? 999 : 1 } });
    const history = store.read();
    expect(history.points.length).toBeLessThanOrEqual(600);
    expect(history.points.some((p) => p.cpu === 500)).toBe(true);
    expect(history.points.some((p) => p.memory === 999)).toBe(true);
    expect((await exported(store)).samples).toHaveLength(901);
    store.clear(); expect(store.read().count).toBe(0);
  });
  it('streams one consistent export while recording and eviction continue on the writer', async () => {
    const { store } = setup();
    const snapshots = [sample(1), sample(2), sample(3)];
    snapshots.forEach((value) => store.append(value));
    const stream = store.export();
    // Holding the first chunk must not hold the sampler's connection busy.
    let text = (await stream.next()).value!;
    store.append(sample(4));
    expect(store.read().points.map((p) => p.timestamp)).toEqual([2, 3, 4]);
    for await (const chunk of stream) {
      expect(chunk.length).toBeLessThanOrEqual(JSON.stringify(sample(1)).length + 1);
      text += chunk;
    }
    expect(JSON.parse(text).samples).toEqual(snapshots);
    expect(JSON.parse(text).count).toBe(3);
  });
  it('stores a missing reading as unknown instead of a zero-memory dip', async () => {
    const { store } = setup();
    store.append({ ...sample(1), app: {} });
    expect(store.read().points[0].memory).toBeUndefined();
    expect((await exported(store)).samples[0].app).not.toHaveProperty('memoryBytes');
  });
  it('keeps page metrics per point and sums the last minute for the tiles and the external reading', () => {
    const { store } = setup(100, 1_000_000, 1_000_000);
    const paged = (at: number, longFrames: number, slowInteractions: number, styleLayoutMs?: number): ResourceSnapshot => ({
      ...sample(at), page: { intervalMs: 3000, longFrames, blockingMs: 0, slowInteractions, ...(styleLayoutMs === undefined ? {} : { styleLayoutMs }) },
    });
    store.append(sample(1_000)); // before page metrics: no page columns
    store.append(paged(10_000, 9, 9, 900)); // older than the window
    store.append(paged(70_000, 2, 1, 120.5));
    store.append(paged(73_000, 0, 0, 3.2));
    store.append(paged(76_000, 1, 0));
    expect(store.recent(76_000)).toEqual({ windowMs: 60_000, samples: 3, longFrames: 3, slowInteractions: 1, styleLayoutMs: 123.7 });
    const points = store.read().points;
    expect(points.find((p) => p.timestamp === 70_000)).toMatchObject({ longFrames: 2, slowInteractions: 1, styleLayoutMs: 120.5, pageIntervalMs: 3000 });
    expect(points.find((p) => p.timestamp === 1_000)).not.toHaveProperty('longFrames');
    expect(store.recent(1_000_000)).toEqual({ windowMs: 60_000, samples: 0, longFrames: 0, slowInteractions: 0 });
  });
});

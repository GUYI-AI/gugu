// In an account's process the resource monitor measures Gugu through its window: the window's processes, pages and
// windows, with the account's own process beside them.
import { expect, it, vi } from 'vitest';

const asked = vi.hoisted(() => [] as unknown[]);
const metric = (pid: number, type: string, kib: number) => ({ pid, type, cpu: { percentCPUUsage: 0, idleWakeupsPerSecond: 0 }, memory: { workingSetSize: kib, peakWorkingSetSize: kib } });
vi.mock('electron', () => ({ app: { getAppMetrics: () => [metric(process.pid, 'Browser', 100)] }, BrowserWindow: { getAllWindows: () => [] }, ipcMain: {}, webContents: { getAllWebContents: () => [] } }));
vi.mock('../../../../foundation/server/window-calls', () => ({
  absent: () => false,
  windowAsker: () => async (ask: unknown) => {
    asked.push(ask);
    return { metrics: [metric(999_999, 'Tab', 300)], renderers: [], totals: { at: 1, frameKey: '', longFrames: 0, blockingMs: 0, slowInteractions: 0 }, windows: [{ id: 1, title: 'Gugu', focused: true, visible: true, minimized: false }] };
  },
}));
vi.mock('./owned-processes', () => ({ listResourceProcesses: async () => [], collectLedgerResourceRoots: async () => [] }));
vi.mock('../acp/runtime-process/resource-roots', () => ({ collectAcpResourceRoots: async () => [] }));
vi.mock('../acp/runtime-process/resource-session-labels', () => ({ resourceSessionLabels: async () => new Map() }));
vi.mock('@main/core/pty/pty-session-registry', () => ({ ptySessionRegistry: { listActiveSessions: () => [] } }));
vi.mock('@main/core/settings/settings-service', () => ({ appSettingsService: { get: async () => ({ pageCounters: true }) } }));
vi.mock('@main/core/agent-status/agent-status-writer', () => ({ agentStatusWriter: { snapshot: async () => [] } }));
vi.mock('./footprint', () => ({ footprintReader: () => null }));

const { sampleOnce } = await import('./resource-sampler');

it('counts the window’s processes with its own and lists the window’s windows', async () => {
  const snapshot = await sampleOnce();
  // Nothing is monitoring here, so the page counters stay off.
  expect(asked).toEqual([{ counters: false }]);
  expect(snapshot.appProcesses.map((p) => [p.name ?? p.type, p.memory])).toEqual([['Tab', 300 * 1024], ['Account', 100 * 1024]]);
  expect(snapshot.app.memoryBytes).toBe(400 * 1024);
  expect(snapshot.context?.windows).toHaveLength(1);
});

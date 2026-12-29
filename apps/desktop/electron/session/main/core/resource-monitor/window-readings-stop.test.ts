// Monitoring can end while this window is still asking its pages: the reading that was on its way must not attach the
// debugger again, for nothing would ever let go of it.
import { expect, it, vi } from 'vitest';

const page = vi.hoisted(() => {
  const held = { pages: Promise.withResolvers<never[]>(), attached: 0 };
  const contents = {
    id: 1, isDestroyed: () => false, getType: () => 'window', getURL: () => 'gugu-app://app/index.html', getOSProcessId: () => 7, once: () => {},
    debugger: { once: () => {}, isAttached: () => true, sendCommand: async () => ({ metrics: [] }) },
  };
  return { held, contents };
});
vi.mock('electron', () => ({ app: { getAppMetrics: () => [] }, BrowserWindow: { getAllWindows: () => [] }, webContents: { getAllWebContents: () => [page.contents] } }));
vi.mock('./renderer-metrics', () => ({ collectRendererMetrics: () => page.held.pages.promise }));
vi.mock('./debugger-lease', () => ({ acquireMonitorDebugger: () => { page.held.attached += 1; return () => { page.held.attached -= 1; }; } }));
vi.mock('@main/core/agent-status/agent-status-writer', () => ({ agentStatusWriter: { snapshot: async () => [] } }));

const { answerResourceReadings } = await import('./window-readings');

it('leaves the debugger alone when monitoring ended while its pages were answering, and takes it again when asked anew', async () => {
  const reading = answerResourceReadings({ counters: true });
  await answerResourceReadings({ stop: true });
  page.held.pages.resolve([]);
  await reading;
  expect(page.held.attached).toBe(0);

  await answerResourceReadings({ counters: true });
  expect(page.held.attached).toBe(1);
  await answerResourceReadings({ stop: true });
  expect(page.held.attached).toBe(0);
});

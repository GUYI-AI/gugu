import { writeFile } from 'node:fs/promises';
import { ok } from '@gugu/session-shared';
import { appService } from '@main/core/app/service';
import { appSettingsService } from '@main/core/settings/settings-service';
import { createRPCController } from '@shared/lib/ipc/rpc';
import type { ResourceSnapshot } from '@shared/resource-monitor';
import { captureDeepSample } from './deep-sample';
import { resourceHistory } from './history';
import { captureReading } from './reading';
import { sampleOnce, setResourceMonitorOpen } from './resource-sampler';

export const resourceMonitorController = createRPCController({
  history: (since?: number, until?: number) => ok(resourceHistory.read(since, until)),
  point: (id: number) => ok(resourceHistory.point(id)),
  clearHistory: () => { resourceHistory.clear(); return ok(); },
  /** To the place the person picked in the window (`app.askSavePath`). */
  exportHistory: async (path: string) => { await writeFile(path, resourceHistory.export(), 'utf8'); return ok(); },
  /** One-shot sample of current PTY resource usage. */
  getSnapshot: async () => {
    const { enabled } = await appSettingsService.get('resourceMonitor');
    if (!enabled) return ok(null);
    return ok(await sampleOnce());
  },

  setOpen: (clientId: string, subscriptionId: string, open: boolean, sequence: number, internals: boolean) => {
    setResourceMonitorOpen(clientId, subscriptionId, open, sequence, internals);
    return ok();
  },

  /** A few seconds of the main window's timeline, summarised into its long tasks (capture.ts). */
  capture: async (seconds: number) => ok(await captureReading(seconds)),

  /**
   * Record one memory dump of every process, then let the user save it as local JSON, with the monitor's reading beside it
   * (`getSnapshot`). Null when they cancel. Only the window can record.
   */
  deepSample: async (dialogTitle: string, snapshot: ResourceSnapshot | null) => {
    if (!snapshot?.internals) throw new Error('deep sample needs the monitor page and its advanced diagnostics open');
    const content = await captureDeepSample(snapshot);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const path = await appService.saveTextFile({ title: dialogTitle, defaultPath: `gugu-deep-sample-${stamp}.json`, content });
    return ok(path ?? null);
  },
});

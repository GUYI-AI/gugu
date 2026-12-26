import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import type { ResourceSnapshot } from '@shared/resource-monitor';

const { saveTextFile, captureDeepSample } = vi.hoisted(() => ({
  saveTextFile: vi.fn(async () => '/picked/sample.json'),
  captureDeepSample: vi.fn(async (snapshot: unknown) => JSON.stringify(snapshot)),
}));
vi.mock('@main/core/app/service', () => ({ appService: { saveTextFile } }));
vi.mock('@main/core/settings/settings-service', () => ({ appSettingsService: {} }));
vi.mock('./deep-sample', () => ({ captureDeepSample }));
vi.mock('./history', () => ({ resourceHistory: { async *export() { yield '[1'; yield ',2]'; } } }));
vi.mock('./reading', () => ({ captureReading: vi.fn() }));
vi.mock('./resource-sampler', () => ({ sampleOnce: vi.fn(), setResourceMonitorOpen: vi.fn() }));
const { resourceMonitorController } = await import('./controller');

const snapshot: ResourceSnapshot = { timestamp: 1, cpuCount: 1, totalMemoryBytes: 1, app: {}, appProcesses: [], entries: [] };

it('writes the whole history to the place it is given', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gugu-history-export-'));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await resourceMonitorController.exportHistory(join(directory, 'history.json'));
  expect(await readFile(join(directory, 'history.json'), 'utf8')).toBe('[1,2]');
});

it('takes a deep sample beside the reading it is given, and only with the advanced diagnostics open', async () => {
  for (const closed of [null, snapshot]) await expect(resourceMonitorController.deepSample('Title', closed)).rejects.toThrow('advanced diagnostics');
  expect(captureDeepSample).not.toHaveBeenCalled();
  const open = { ...snapshot, internals: { renderers: [] } };
  expect(await resourceMonitorController.deepSample('Title', open)).toEqual({ success: true, data: '/picked/sample.json' });
  expect(saveTextFile).toHaveBeenCalledExactlyOnceWith({ title: 'Title', defaultPath: expect.stringMatching(/^gugu-deep-sample-.*\.json$/), content: JSON.stringify(open) });
});

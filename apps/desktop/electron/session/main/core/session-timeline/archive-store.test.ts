import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { log } from '@main/lib/logger';
import { setAccountDirectoryLock } from '@main/db/session-data-dir';
import { retireFlatArchive, timelineArchiveFile } from './archive-store';

// Session data opens under its directory's lock (session-data-dir.ts); this file is the only process that opens it.
setAccountDirectoryLock(() => true, () => {});

let userData: string;
vi.mock('electron', () => ({ app: { getPath: () => userData } }));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn(), info: vi.fn() } }));

// 12-17 upgrade test: a 0.3.16 checkpoint (`<id>.json` beside the archive folders) went with no log line saying so.
it('says which checkpoint a build before the folder per session left it removes, and says nothing when there is none', async ({ onTestFinished }) => {
  userData = await mkdtemp(join(tmpdir(), 'archive-store-'));
  onTestFinished(() => rm(userData, { recursive: true, force: true }));
  const folder = dirname(timelineArchiveFile('old-session')!);
  await mkdir(dirname(folder), { recursive: true });
  await writeFile(`${folder}.json`, '{"version":10}');
  await mkdir(`${folder}.turns`);
  await writeFile(join(`${folder}.turns`, '0.json'), '[]');

  await retireFlatArchive('old-session');
  expect(existsSync(`${folder}.json`)).toBe(false);
  expect(existsSync(`${folder}.turns`)).toBe(false);
  expect(vi.mocked(log.info)).toHaveBeenCalledTimes(1);
  expect(vi.mocked(log.info)).toHaveBeenCalledWith(expect.stringContaining('the session folds from the start'),
    { sessionId: 'old-session', paths: [`${folder}.json`, `${folder}.turns`] });

  await retireFlatArchive('new-session');
  expect(vi.mocked(log.info)).toHaveBeenCalledTimes(1);
  expect(vi.mocked(log.warn)).not.toHaveBeenCalled();
});

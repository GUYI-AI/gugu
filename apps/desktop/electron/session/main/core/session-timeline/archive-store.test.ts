import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { beforeEach, expect, it, vi } from 'vitest';
import { log } from '@main/lib/logger';
import { setAccountDirectoryLock } from '@main/db/session-data-dir';
import { FOLD_CHECKPOINT_VERSION } from '@gugu/session-core/session-record';
import { checkpointOutdated, dropTimelineArchive, retireFlatArchive, timelineArchiveFile } from './archive-store';

// Session data opens under its directory's lock (session-data-dir.ts); this file is the only process that opens it.
setAccountDirectoryLock(() => true, () => {});

let userData: string;
vi.mock('electron', () => ({ app: { getPath: () => userData } }));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn(), info: vi.fn() } }));
beforeEach(() => { vi.mocked(log.info).mockClear(); vi.mocked(log.warn).mockClear(); });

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

// P2-6 on #5820: a dangling link at the flat path was removed with neither line (a stat follows the link, finds nothing).
it('a link left at a flat path is said as it goes, the link itself and never what it points at', async ({ onTestFinished }) => {
  userData = await mkdtemp(join(tmpdir(), 'archive-store-'));
  onTestFinished(() => rm(userData, { recursive: true, force: true }));
  const folder = dirname(timelineArchiveFile('linked-session')!);
  await mkdir(dirname(folder), { recursive: true });
  await symlink(join(userData, 'nowhere'), `${folder}.json`);
  await retireFlatArchive('linked-session');
  expect(vi.mocked(log.info)).toHaveBeenCalledWith(expect.any(String), { sessionId: 'linked-session', paths: [`${folder}.json`] });
  expect(vi.mocked(log.warn)).not.toHaveBeenCalled();
});

// Its folder removed in vain stayed on disk with no trace.
it('a checkpoint folder that cannot be removed is reported, never passed over', async ({ onTestFinished }) => {
  userData = await mkdtemp(join(tmpdir(), 'archive-store-'));
  onTestFinished(() => rm(userData, { recursive: true, force: true }));
  const folder = dirname(timelineArchiveFile('stuck-session')!);
  // The archive directory is a file: every path under it fails (ENOTDIR), not as absent.
  await rm(dirname(folder), { recursive: true, force: true });
  await mkdir(dirname(dirname(folder)), { recursive: true });
  await writeFile(dirname(folder), '');
  await dropTimelineArchive('stuck-session');
  expect(vi.mocked(log.warn)).toHaveBeenCalledWith(expect.stringContaining('checkpoint folder could not be removed'), expect.objectContaining({ sessionId: 'stuck-session', folder }));
  expect(vi.mocked(log.warn)).toHaveBeenCalledWith(expect.stringContaining('could not be removed'), expect.objectContaining({ sessionId: 'stuck-session', error: expect.stringContaining('ENOTDIR') }));
});

it('a checkpoint an older build wrote is due a fold in the background, read from its first bytes only', async ({ onTestFinished }) => {
  userData = await mkdtemp(join(tmpdir(), 'archive-store-'));
  onTestFinished(() => rm(userData, { recursive: true, force: true }));
  // The archive directory is where the first test of this file put it (it is resolved once): left a file by the test before.
  await rm(dirname(dirname(timelineArchiveFile('older')!)), { recursive: true, force: true });
  const write = async (id: string, text: string) => {
    await mkdir(dirname(timelineArchiveFile(id)!), { recursive: true });
    await writeFile(timelineArchiveFile(id)!, text);
  };
  await write('older', `{"version":${FOLD_CHECKPOINT_VERSION - 1},"stored":{"count":3}}`);
  await write('current', `{"version":${FOLD_CHECKPOINT_VERSION},"stored":{"count":3}}`);
  await write('rewritten', 'null');
  expect(await checkpointOutdated('older')).toBe(true);
  expect(await checkpointOutdated('current')).toBe(false);
  expect(await checkpointOutdated('rewritten')).toBe(false);
  expect(await checkpointOutdated('never-folded')).toBe(false);
});

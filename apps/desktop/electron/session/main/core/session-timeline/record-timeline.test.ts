import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { setAccountDirectoryLock } from '@main/db/session-data-dir';
import { timelineArchiveFile } from './archive-store';
import { dropFoldedArchive } from './record-timeline';

// Session data opens under its directory's lock (session-data-dir.ts); this file is the only process that opens it.
setAccountDirectoryLock(() => true, () => {});

let userData: string;
// The fold process: its drop is the session's job, and the next one (an open of the new run) writes its checkpoint then.
const drop = vi.hoisted(() => vi.fn(async (_checkpoint: string) => {}));
vi.mock('electron', () => ({ app: { getPath: () => userData } }));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn(), info: vi.fn() } }));
vi.mock('./fold-client', () => ({ createFoldClient: () => ({ drop }) }));
vi.mock('../sessions/pty-turn-ends', () => ({}));
vi.mock('../sessions/session-process', () => ({}));
vi.mock('../sessions/native-prompt-receipts', () => ({}));
vi.mock('./session-rows', () => ({}));
vi.mock('../sessions/session-journal', () => ({}));

it('leaves the archive to the fold process: what the next fold of the session wrote after the drop stays', async ({ onTestFinished }) => {
  userData = await mkdtemp(join(tmpdir(), 'record-timeline-'));
  onTestFinished(() => rm(userData, { recursive: true, force: true }));
  const checkpoint = timelineArchiveFile('restarted')!;
  drop.mockImplementationOnce(async (asked) => {
    expect(asked).toBe(checkpoint);
    await mkdir(dirname(checkpoint), { recursive: true });
    await writeFile(checkpoint, '{"version":1}');
  });

  await dropFoldedArchive('restarted');
  expect(drop).toHaveBeenCalledTimes(1);
  expect(existsSync(checkpoint)).toBe(true);
});

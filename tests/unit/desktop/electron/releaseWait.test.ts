import { mkdtempSync, mkdirSync, existsSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const renameCalls: string[] = [];
let busyFor = 0;
let busyCode = 'EBUSY';
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...fs,
    rename: vi.fn(async (from: string, to: string) => {
      renameCalls.push(`${path.basename(from)}->${path.basename(to)}`);
      if (busyFor > 0) {
        busyFor -= 1;
        throw Object.assign(new Error(`${busyCode}: resource busy or locked`), { code: busyCode });
      }
      return fs.rename(from, to);
    }),
  };
});

const { waitForDirectoryReleased } = await import('../../../../apps/desktop/electron/session/main/core/dependencies/release-wait');

// @@@wdfilter-rundown: the abandoned attempt's directory is reused only once it can be moved, i.e. nobody holds it.
describe('waitForDirectoryReleased', () => {
  afterEach(() => { renameCalls.length = 0; busyFor = 0; busyCode = 'EBUSY'; });

  const fixture = () => {
    const root = mkdtempSync(path.join(tmpdir(), 'release-wait-'));
    const dir = path.join(root, '0.2.2-rc.5');
    mkdirSync(dir);
    writeFileSync(path.join(dir, 'kept.txt'), 'payload');
    return dir;
  };

  it('returns at once for a directory that is not there', async () => {
    await waitForDirectoryReleased(path.join(tmpdir(), 'release-wait-missing', 'x'));
  });

  it('moves a free directory away and back, contents intact', async () => {
    const dir = fixture();
    await waitForDirectoryReleased(dir);
    expect(readFileSync(path.join(dir, 'kept.txt'), 'utf8')).toBe('payload');
    expect(existsSync(`${dir}.release-probe`)).toBe(false);
    expect(renameCalls).toEqual(['0.2.2-rc.5->0.2.2-rc.5.release-probe', '0.2.2-rc.5.release-probe->0.2.2-rc.5']);
  });

  it('keeps waiting while the directory is in use, then goes on', async () => {
    const dir = fixture();
    busyFor = 2;
    await waitForDirectoryReleased(dir, 5_000);
    expect(renameCalls).toHaveLength(4);
    expect(existsSync(path.join(dir, 'kept.txt'))).toBe(true);
  });

  it('fails naming the directory when it stays in use past the budget', async () => {
    const dir = fixture();
    busyFor = 1_000;
    busyCode = 'EPERM';
    await expect(waitForDirectoryReleased(dir, 600)).rejects.toThrow(`${dir} is still in use 600 ms after its install was stopped: EPERM`);
    expect(existsSync(path.join(dir, 'kept.txt'))).toBe(true);
  });
});

import { afterEach, expect, it, vi } from 'vitest';
import { resolve } from 'node:path';
import { revealFile } from './file-handlers';

const host = vi.hoisted(() => ({ select: vi.fn(), command: vi.fn() }));
vi.mock('electron', () => ({ shell: { showItemInFolder: host.select } }));
vi.mock('../host-copy', () => ({ sessionHostCopy: () => ({ finderFailed: 'Finder unavailable' }) }));
vi.mock('./utils', () => ({ execFileCommand: host.command }));
afterEach(() => vi.clearAllMocks());

const path = resolve('a movie (2).mp4');
it('selects on macOS without calling Electron’s synchronous Finder dialog', async () => {
  await revealFile(path, 'darwin');
  expect(host.command).toHaveBeenCalledWith('/usr/bin/open', ['-R', path], { timeout: 5_000 });
  expect(host.select).not.toHaveBeenCalled();
});
it('reports an unavailable Finder even if open accepted the request', async () => {
  host.command.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('No Finder'));
  await expect(revealFile(path, 'darwin')).rejects.toThrow('Finder unavailable');
  expect(host.command).toHaveBeenCalledTimes(2);
  expect(host.select).not.toHaveBeenCalled();
});
it('reports a failed Finder request instead of retrying it on the main thread', async () => {
  host.command.mockRejectedValueOnce(new Error('timeout'));
  await expect(revealFile(path, 'darwin')).rejects.toThrow('Finder unavailable');
  expect(host.select).not.toHaveBeenCalled();
});
it.each(['linux', 'win32'] as const)('keeps Electron selection on %s', async platform => {
  await revealFile(path, platform);
  expect(host.select).toHaveBeenCalledWith(path);
  expect(host.command).not.toHaveBeenCalled();
});

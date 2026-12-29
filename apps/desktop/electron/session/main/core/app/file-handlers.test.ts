import { afterEach, expect, it, vi } from 'vitest';
import { resolve } from 'node:path';
import { fileHandlers, openFileWith, revealFile } from './file-handlers';

const host = vi.hoisted(() => ({ select: vi.fn(), command: vi.fn(), output: vi.fn() }));
vi.mock('electron', () => ({ shell: { showItemInFolder: host.select } }));
vi.mock('../host-copy', () => ({ sessionHostCopy: () => ({ finderFailed: 'Finder unavailable' }) }));
vi.mock('./utils', () => ({ execFileCommand: host.command, execFileOutput: host.output }));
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

it('keeps the default, collapses macOS bundle copies before the limit and preserves distinct editions', async () => {
  const programs = [
    { id: '/User/Preview.app', identifier: 'test.preview', preferred: true, label: 'Preview' },
    { id: '/Applications/Preview.app', identifier: 'test.preview', label: 'Preview' },
    ...Array.from({ length: 9 }, (_, i) => ({ id: '/Other/' + i, identifier: 'test.edge', label: 'Edge' })),
    { id: '/Applications/Edge.app', identifier: 'test.EDGE', label: 'Edge' },
    { id: '/Applications/Chrome.app', identifier: 'test.chrome', label: 'Chrome' },
    { id: '/Applications/Testing.app', identifier: 'test.testing', label: 'Chrome for Testing' },
    { id: '/Apps/Other.app', identifier: null, label: 'Other' },
  ];
  host.output.mockResolvedValueOnce(JSON.stringify(programs));
  const image = resolve('one.png');
  const list = await fileHandlers(image, 'darwin');
  expect(list.map(p => p.id)).toEqual(['/User/Preview.app', '/Applications/Edge.app',
    '/Applications/Chrome.app', '/Applications/Testing.app', '/Apps/Other.app']);
  expect(await fileHandlers(resolve('two.PNG'), 'darwin')).toEqual(list);
  expect(host.output).toHaveBeenCalledTimes(1);
  host.output.mockResolvedValueOnce('[]');
  await expect(openFileWith({ path: image, handler: list[1].id }, 'darwin')).rejects.toThrow('not one the system offers');
  expect(host.command).not.toHaveBeenCalled();
});

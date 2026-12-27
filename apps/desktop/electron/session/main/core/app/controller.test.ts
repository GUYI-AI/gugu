import { describe, expect, it, vi } from 'vitest';
import { registerRPCRouter } from '@shared/lib/ipc/rpc';

const { clipboardWriteText, openIn } = vi.hoisted(() => ({ clipboardWriteText: vi.fn(), openIn: vi.fn() }));
vi.mock('./service', async () => {
  class PathNotOnThisComputer extends Error {}
  return { appService: { clipboardWriteText, openIn }, PathNotOnThisComputer };
});
vi.mock('@main/core/app/session-home-dir', () => ({ legacySessionHomeDir: vi.fn(), migrateLegacySessionHome: vi.fn(), sessionHomeDir: vi.fn() }));
vi.mock('@main/lib/logger', () => ({ log: {} }));
vi.mock('../projects/utils', () => ({ resolveWorkspace: vi.fn() }));

import { appController } from './controller';
import { PathNotOnThisComputer } from './service';

describe('clipboard RPC failure contract', () => {
  it('rejects the renderer request when the native clipboard rejects', async () => {
    const cause = new Error('Clipboard write permission denied');
    clipboardWriteText.mockRejectedValueOnce(cause);
    const handlers = new Map<string, (event: { sender: { id: number } }, ...args: unknown[]) => unknown>();
    registerRPCRouter({ app: appController }, { handle: (channel, handler) => { handlers.set(channel, handler); } });

    await expect(handlers.get('app.clipboardWriteText')!({ sender: { id: 1 } }, 'file contents')).rejects.toBe(cause);
    expect(clipboardWriteText).toHaveBeenCalledWith('file contents');
  });
});

describe('openIn failure contract', () => {
  it('says a path missing on this computer apart from any other failure', async () => {
    openIn.mockRejectedValueOnce(new PathNotOnThisComputer('/Users/Shared/gone'));
    expect(await appController.openIn({ app: 'finder', path: '/Users/Shared/gone' })).toMatchObject({ success: false, missing: true });
    openIn.mockRejectedValueOnce(new Error('Finder refused'));
    expect(await appController.openIn({ app: 'finder', path: '/Applications' })).toEqual({ success: false, error: 'Finder refused', missing: false });
  });
});

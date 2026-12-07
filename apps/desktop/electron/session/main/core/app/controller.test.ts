import { fromIpc } from '@gugu/core/shared/ipcError';
import { describe, expect, it, vi } from 'vitest';
import { registerRPCRouter } from '@shared/lib/ipc/rpc';

const clipboardWriteText = vi.hoisted(() => vi.fn());
vi.mock('./service', () => ({ appService: { clipboardWriteText } }));
vi.mock('@main/core/app/session-home-dir', () => ({ legacySessionHomeDir: vi.fn(), migrateLegacySessionHome: vi.fn(), sessionHomeDir: vi.fn() }));
vi.mock('@main/lib/logger', () => ({ log: {} }));
vi.mock('../projects/utils', () => ({ resolveWorkspace: vi.fn() }));

import { appController } from './controller';

describe('clipboard RPC failure contract', () => {
  it('rejects the renderer request when the native clipboard rejects', async () => {
    const cause = new Error('Clipboard write permission denied');
    clipboardWriteText.mockRejectedValueOnce(cause);
    const handlers = new Map<string, (event: { sender: { id: number } }, ...args: unknown[]) => unknown>();
    registerRPCRouter({ app: appController }, { handle: (channel, handler) => { handlers.set(channel, handler); } });

    // As the renderer reads it: through the error envelope handleIpc answers with (@@@ipc-error).
    await expect(fromIpc(Promise.resolve(handlers.get('app.clipboardWriteText')!({ sender: { id: 1 } }, 'file contents')))).rejects.toThrow(cause.message);
    expect(clipboardWriteText).toHaveBeenCalledWith('file contents');
  });
});

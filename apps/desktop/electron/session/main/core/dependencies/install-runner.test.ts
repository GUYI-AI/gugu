import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createLocalInstallCommandRunner } from './install-runner';

const mocks = vi.hoisted(() => ({ run: vi.fn(), cleanup: vi.fn(), order: [] as string[] }));
vi.mock('./mise-installer', () => ({ runMiseOperation: mocks.run }));
vi.mock('./managed-agent-versions', () => ({ cleanupOldManagedAgentVersions: mocks.cleanup }));
vi.mock('@main/utils/userEnv', () => ({ ensureUserBinDirsInPath: () => undefined }));

const target = { kind: 'mise' as const, package: '@vendor/agent', binary: 'agent', backend: { kind: 'platform-archive' as const, executables: {} } };

beforeEach(() => {
  mocks.order = [];
  mocks.run.mockReset().mockImplementation(async () => { mocks.order.push('operation'); return { success: true, data: undefined }; });
  mocks.cleanup.mockReset().mockImplementation(async () => { mocks.order.push('cleanup'); });
});

describe('every managed installation cleans up its old versions', () => {
  it.each(['install', 'update'] as const)('a successful %s removes the old versions after the operation finished', async (operation) => {
    const result = await createLocalInstallCommandRunner()('', { mise: { target, operation } });
    expect(result.success).toBe(true);
    expect(mocks.cleanup).toHaveBeenCalledExactlyOnceWith(target, 'install');
    expect(mocks.order).toEqual(['operation', 'cleanup']);
  });

  it('a failed update leaves every version in place', async () => {
    mocks.run.mockResolvedValue({ success: false, error: { type: 'command-failed', message: 'failed' } });
    await createLocalInstallCommandRunner()('', { mise: { target, operation: 'update', version: '1.2.3' } });
    expect(mocks.cleanup).not.toHaveBeenCalled();
  });

  it('an uninstall has nothing left to clean', async () => {
    await createLocalInstallCommandRunner()('', { mise: { target, operation: 'uninstall' } });
    expect(mocks.cleanup).not.toHaveBeenCalled();
  });
});

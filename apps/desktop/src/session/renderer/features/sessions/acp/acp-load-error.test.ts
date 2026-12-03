import { describe, expect, it } from 'vitest';
import { AcpStartError } from '@renderer/lib/acp/acp-live-session';
import { toLoadError } from './acp-load-error';

function spawnFailed(data: Record<string, string>) {
  return new AcpStartError({
    type: 'spawn_failed',
    cause: { name: 'Error', message: 'opencode acp: version', code: 'runtime-version-unsupported', data },
  } as never);
}

describe('toLoadError — runtime version', () => {
  it('a version newer than supported carries the limit and what to install', () => {
    const error = toLoadError(spawnFailed({
      installedVersion: '2.4.3', supportedFloor: '1.18.0', unsupportedFrom: '2.0.0', unsupportedHint: 'Install OpenCode 1.x.',
    }));
    expect(error).toMatchObject({
      kind: 'runtime_upgrade', installedVersion: '2.4.3', unsupportedFrom: '2.0.0', unsupportedHint: 'Install OpenCode 1.x.',
    });
  });

  it('a version below the floor carries no unsupported limit', () => {
    const error = toLoadError(spawnFailed({ installedVersion: '1.17.0', supportedFloor: '1.18.0' }));
    expect(error).toEqual({ kind: 'runtime_upgrade', message: expect.any(String), installedVersion: '1.17.0', supportedFloor: '1.18.0' });
  });
});

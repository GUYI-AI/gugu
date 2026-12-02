import { describe, expect, it } from 'vitest';
import { AcpStartError } from '@renderer/lib/acp/acp-live-session';
import { toLoadError } from './acp-load-error';

function spawnFailed(data: Record<string, string>) {
  return new AcpStartError({
    type: 'spawn_failed',
    cause: { name: 'Error', message: 'opencode acp: version', code: 'runtime-version-unsupported', data },
  });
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

describe('toLoadError — startup failure classification', () => {
  it('keeps the remote machine on a structured transport failure', () => {
    const disconnected = { name: 'WireError', code: 'DISCONNECTED', message: 'wire disconnected' };
    expect(toLoadError(disconnected, 'other')).toEqual({
      kind: 'connection_lost', message: disconnected.message, deviceId: 'other',
    });
    expect(toLoadError(disconnected)).toEqual({ kind: 'generic', message: disconnected.message });
  });

  it('keeps the reauthentication reason when a nested provider diagnostic says its token was revoked', () => {
    const error = new AcpStartError({
      type: 'auth_required',
      cause: { name: 'Error', message: 'Sign in again', data: { message: 'Refresh token was revoked' } },
    });
    expect(toLoadError(error)).toEqual({ kind: 'auth_required', message: 'Sign in again', signInReason: 'revoked' });
  });

  it.each([
    { message: 'OpenCode is updating: please wait', kind: 'harness_updating' },
    { message: 'OpenCode not installed: path missing', kind: 'harness_not_installed' },
  ])('classifies a rewrapped spawn diagnostic as $kind', ({ message, kind }) => {
    const cause = { name: 'Error', message };
    expect(toLoadError(new AcpStartError({ type: 'spawn_failed', cause }))).toEqual({ kind, message });
    expect(toLoadError(new AcpStartError({ type: 'initialize_failed', cause }))).toEqual({ kind: 'generic', message });
  });

  it('gives the provider startup reason priority over the generic model rejection', () => {
    const message = 'gugu-codex-provider:provider-mismatch';
    const typed = new AcpStartError({ type: 'set_config_failed', cause: { name: 'Error', message } });
    expect(toLoadError(typed)).toEqual({ kind: 'generic', message, startupReason: 'provider-mismatch' });
    expect(toLoadError(new AcpStartError({ type: 'set_config_failed', message: 'model choice rejected' })))
      .toEqual({ kind: 'model_unavailable', message: 'model choice rejected' });
  });
});

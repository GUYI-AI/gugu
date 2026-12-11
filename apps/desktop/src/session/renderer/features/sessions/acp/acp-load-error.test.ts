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
      installedVersion: '2.4.3', supportedFloor: '1.18.0', unsupportedFrom: '2.0.0', unsupportedHintKey: 'sessionError.opencodeTerminalUnsupported',
    }));
    expect(error).toMatchObject({
      kind: 'runtime_upgrade', installedVersion: '2.4.3', unsupportedFrom: '2.0.0', unsupportedHintKey: 'sessionError.opencodeTerminalUnsupported',
    });
  });

  it('a version below the floor carries no unsupported limit', () => {
    const error = toLoadError(spawnFailed({ installedVersion: '1.17.0', supportedFloor: '1.18.0' }));
    expect(error).toEqual({ kind: 'runtime_upgrade', message: expect.any(String), installedVersion: '1.17.0', supportedFloor: '1.18.0' });
  });
});

describe('toLoadError — what the harness says a failure means', () => {
  it('carries the explanation key and parameters off the failure data', () => {
    const error = toLoadError(new AcpStartError({
      type: 'initialize_failed',
      cause: { name: 'Error', message: 'broken pipe', data: { exitCode: 1, explanation: { key: 'chat.opencodeDatabaseFrom2x' } } },
    } as never));
    expect(error).toMatchObject({ kind: 'generic', message: 'broken pipe', explanation: { key: 'chat.opencodeDatabaseFrom2x' } });
  });

  it('a model that cannot be applied keeps its explanation (Claude: the user allowlist excludes it)', () => {
    const error = toLoadError(new AcpStartError({
      type: 'set_config_failed',
      cause: { name: 'Error', message: 'Invalid value', data: { explanation: { key: 'chat.modelExcludedByUserAllowlist', params: { setting: '~/.claude/settings.json availableModels' } } } },
    } as never));
    expect(error).toMatchObject({ kind: 'model_unavailable', explanation: { key: 'chat.modelExcludedByUserAllowlist', params: { setting: '~/.claude/settings.json availableModels' } } });
  });
});

describe('toLoadError — structured harness resolution', () => {
  const error = (message: string, code?: string) => new AcpStartError({
    type: 'spawn_failed', cause: { name: 'Error', message, ...(code ? { code } : {}) },
  } as never);

  it.each([
    ['harness-not-installed', 'harness_not_installed'],
    ['harness-updating', 'harness_updating'],
  ])('keeps %s when the diagnostic is translated or reworded', (code, kind) => {
    const message = '启动器暂时不可用';
    expect(toLoadError(error(message, code))).toEqual({ kind, message });
  });

  it.each(['terminal not installed: an unrelated shell command failed', 'tool is updating: that was incidental'])(
    'does not infer a repair from an unstructured diagnostic (%s)', message => {
      expect(toLoadError(error(message))).toEqual({ kind: 'generic', message });
    },
  );
});

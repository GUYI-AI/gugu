import { describe, expect, it } from 'vitest';
import { deriveHostDependencyStatus, resolveRunningInstallation, type HostDependency, type Installation } from './types';

// gugu-dev#1908: one rule for the copy that runs, the runtime's (resolveAgentExecutable).
const copy = (id: string, kind: string, isActive: boolean): Installation => ({
  id, realpath: `/x/${id}`, pathEntry: `/x/${id}`, isActive, manageable: true,
  provenance: { kind, confidence: 'confirmed' }, status: 'available', version: '1.0.0',
} as unknown as Installation);

describe('resolveRunningInstallation', () => {
  const npm = copy('npm', 'npm', true);
  const mise = copy('mise', 'mise', false);

  it('is the selected copy when it is on this host', () => {
    expect(resolveRunningInstallation([npm, mise], { kind: 'method', method: 'mise' })).toBe(mise);
    expect(resolveRunningInstallation([npm, mise], { kind: 'pinned', realpath: '/x/mise' })).toBe(mise);
  });

  it('is the auto copy when the selection names none here, as at launch', () => {
    expect(resolveRunningInstallation([npm], { kind: 'method', method: 'mise' })).toBe(npm);
    expect(resolveRunningInstallation([npm], { kind: 'pinned', realpath: '/x/gone' })).toBe(npm);
    expect(resolveRunningInstallation([npm], { kind: 'auto' })).toBe(npm);
  });

  it('has no fallback for a cli selection: launch fails there too', () => {
    expect(resolveRunningInstallation([npm], { kind: 'cli', command: 'codex-nightly' })).toBeUndefined();
    expect(deriveHostDependencyStatus({ installations: [npm], used: { kind: 'cli', command: 'codex-nightly' } } as unknown as HostDependency)).toBe('missing');
  });

  it('gives the status of the copy that runs (#4271: an unfulfilled method selection is not "missing")', () => {
    expect(deriveHostDependencyStatus({ installations: [npm], used: { kind: 'method', method: 'homebrew' } } as unknown as HostDependency)).toBe('available');
  });
});

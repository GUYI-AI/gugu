import { describe, expect, it } from 'vitest';
import { installCommandErrorSchema } from './schemas';

// Four install failures carry the same `artifacts` list (what the attempt left on disk).
// These pin that list's shape on every one of them.
const failures = [
  { type: 'cancelled', message: 'stopped', output: '' },
  { type: 'stalled', message: 'no progress', output: '', idleMs: 30_000 },
  { type: 'permission-denied', message: 'denied', output: '' },
  { type: 'command-failed', message: 'exit 1', cause: 'Failed to install: Permission denied (os error 13)', output: 'ERROR Failed to install' },
] as const;

describe('installCommandErrorSchema artifacts', () => {
  it.each(failures)('$type keeps a valid artifacts list as given', (failure) => {
    const artifacts = [{ path: '/tmp/agent/bin', bytes: 12 }, { path: '/tmp/agent/partial', bytes: null }];
    const parsed = installCommandErrorSchema.parse({ ...failure, artifacts });
    expect(parsed).toEqual({ ...failure, artifacts });
  });

  it.each(failures)('$type may leave artifacts out', (failure) => {
    const parsed = installCommandErrorSchema.parse(failure);
    expect(parsed).toEqual(failure);
    expect('artifacts' in parsed).toBe(false);
  });

  it.each(failures)('$type drops unknown keys inside an artifact', (failure) => {
    const parsed = installCommandErrorSchema.parse({
      ...failure,
      artifacts: [{ path: '/tmp/agent/bin', bytes: 0, extra: 'x' }],
    });
    expect(parsed).toEqual({ ...failure, artifacts: [{ path: '/tmp/agent/bin', bytes: 0 }] });
  });

  it.each(failures)('$type rejects a negative, fractional or missing size, or a missing path', (failure) => {
    for (const artifact of [
      { path: '/tmp/a', bytes: -1 },
      { path: '/tmp/a', bytes: 1.5 },
      { path: '/tmp/a' },
      { bytes: 1 },
    ]) {
      expect(installCommandErrorSchema.safeParse({ ...failure, artifacts: [artifact] }).success).toBe(false);
    }
    expect(installCommandErrorSchema.safeParse({ ...failure, artifacts: 'none' }).success).toBe(false);
  });

  it('carries no artifacts on the two failures that ran nothing', () => {
    for (const type of ['pty-open-failed', 'unsupported-host'] as const) {
      expect(installCommandErrorSchema.parse({ type, message: 'm', artifacts: [{ path: '/tmp/a', bytes: 1 }] }))
        .toEqual({ type, message: 'm' });
    }
  });
});

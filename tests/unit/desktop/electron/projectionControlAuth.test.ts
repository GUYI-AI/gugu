import { describe, expect, it, vi } from 'vitest';
import {
  projectionControlKey, projectionControlSigner, verifyProjectionControl,
} from '../../../../apps/desktop/electron/foundation/projection-control-auth';

describe('projection control envelopes', () => {
  it('returns the original signed text and binds the signature to both the binding and source', () => {
    const key = projectionControlKey();
    const assertCurrent = vi.fn();
    const data = '{"type":"ack","frame":7}';
    const wire = projectionControlSigner(key, 'binding', 'source', assertCurrent)(data);

    expect(assertCurrent).toHaveBeenCalledOnce();
    expect(verifyProjectionControl(key, 'binding', 'source', wire)).toBe(data);
    expect(() => verifyProjectionControl(key, 'different-binding', 'source', wire)).toThrow('Invalid projection control envelope');
    expect(() => verifyProjectionControl(key, 'binding', 'different-source', wire)).toThrow('Projection control authentication failed');
  });

  it('rejects additional envelope fields before authenticating the payload', () => {
    const key = projectionControlKey();
    const wire = projectionControlSigner(key, 'binding', 'source', () => {})('control');
    const extended = wire.replace(/}$/, ',"extra":true}');

    expect(() => verifyProjectionControl(key, 'binding', 'source', extended)).toThrow('Invalid projection control envelope');
  });
});

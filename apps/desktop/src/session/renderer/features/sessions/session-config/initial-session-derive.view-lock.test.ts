import { describe, expect, it } from 'vitest';
import { sessionViewLockOf } from './initial-session-derive';

// A harness whose installed version the terminal leg does not take yet (OpenCode 2.x) is locked to General mode,
// and the lock carries that version so the control can say which one.
describe('session view lock for a version the terminal leg does not support', () => {
  const base = { sessionViewOffered: true, remoteGeneralOnly: false, generalOnlyAgent: false, generalForcedHere: false, generalWired: true };
  it('locks to General with the version', () => {
    expect(sessionViewLockOf({ ...base, terminalRefusedVersion: '2.4.3' }))
      .toEqual({ view: 'general', reason: 'terminal-unsupported-version', version: '2.4.3' });
  });
  it('no lock when the terminal leg takes the version', () => {
    expect(sessionViewLockOf({ ...base, terminalRefusedVersion: null })).toBeNull();
  });
  it('a harness with no General mode wired is not locked to it', () => {
    expect(sessionViewLockOf({ ...base, generalWired: false, terminalRefusedVersion: '2.4.3' }))
      .toEqual({ view: 'code', reason: 'code-only' });
  });
});

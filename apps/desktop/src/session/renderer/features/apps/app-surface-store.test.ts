import { describe, expect, it } from 'vitest';
import { appSurfaceStore } from './app-surface-store';

/** A page takes back an error it reported (`reportError` level `resolved`): only that error goes, never a later one. */
describe('resolveError', () => {
  const STALL = 'gugu: a.md: the file service did not answer for 10 s (waiting for: sync); offline, connecting again';

  it('the error still on the tab is the one taken back: it goes', () => {
    appSurfaceStore.say('S1', 'T1', { error: STALL });
    appSurfaceStore.resolveError('S1', 'T1', STALL);
    expect(appSurfaceStore.said('S1', 'T1').error).toBeNull();
  });

  it('another error came while it reconnected: that later one stays', () => {
    appSurfaceStore.say('S1', 'T2', { error: STALL });
    appSurfaceStore.say('S1', 'T2', { error: 'gugu: a.md is over its size limit; the last change was undone.' });
    appSurfaceStore.resolveError('S1', 'T2', STALL);
    expect(appSurfaceStore.said('S1', 'T2').error).toBe('gugu: a.md is over its size limit; the last change was undone.');
  });
});

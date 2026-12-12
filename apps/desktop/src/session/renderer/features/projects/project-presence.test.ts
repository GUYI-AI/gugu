import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  projects: new Map<string, unknown>(),
  pending: new Set<string>(),
  awaiting: false,
}));

vi.mock('@renderer/lib/stores/app-state', () => ({
  appState: { projects: { projects: mocks.projects, pendingCreationIds: mocks.pending } },
}));
// Modules app-state's construction loads read the singleton through app-state-ref: route it to the stand-in above.
vi.mock('@renderer/lib/stores/app-state-ref', async () => ({ appState: (await import('@renderer/lib/stores/app-state')).appState, bindAppState: () => {} }));
vi.mock('@renderer/features/remote-hosts/remote-hosts-store', () => ({
  remoteHostsStore: {
    awaitsMachineLists: () => mocks.awaiting,
  },
}));
vi.mock('@renderer/features/sessions/stores/session-selectors', () => ({ getSessionManagerStore: () => undefined }));

const { projectPresence } = await import('./project-presence');
const { sessionViewCanActivate } = await import('@renderer/features/sessions/session-view-guard');

// Restoring the last view at boot: a project of another machine is not in the table yet — its list comes later.
// Only a project known to be deleted sends the person away.
describe('project presence: "not in the table yet" is not "deleted"', () => {
  beforeEach(() => {
    mocks.projects.clear();
    mocks.pending.clear();
    mocks.awaiting = false;
  });

  it('tells present, unknown and deleted apart', () => {
    mocks.projects.set('local', {});
    mocks.pending.add('being-created');
    expect(projectPresence('local')).toBe('present');
    expect(projectPresence('being-created')).toBe('present');
    expect(projectPresence('gone')).toBe('deleted');
    // other machines' lists not all in yet (the restore at boot, before the machine roster is attached)
    mocks.awaiting = true;
    expect(projectPresence('on-a-server')).toBe('unknown');
    expect(projectPresence('local')).toBe('present');
  });

  it('the session guard lets an unknown project through and sends a deleted one home', () => {
    mocks.awaiting = true;
    expect(sessionViewCanActivate({ projectId: 'on-a-server', sessionId: 's' })).toEqual({ ok: true });
    mocks.awaiting = false;
    expect(sessionViewCanActivate({ projectId: 'gone', sessionId: 's' })).toEqual({ ok: false, redirect: 'home' });
  });
});

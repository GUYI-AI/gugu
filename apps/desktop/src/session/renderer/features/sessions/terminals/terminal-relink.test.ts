import { expect, it, vi } from 'vitest';
import { TerminalManagerStore } from './terminal-manager';

const mocks = vi.hoisted(() => ({ link: (_open: boolean) => {}, hydrate: vi.fn(async () => {}) }));
vi.mock('@renderer/lib/electron-api', () => ({
  onLocalHostLinkChange: (changed: (open: boolean) => void) => {
    mocks.link = changed;
    return () => undefined;
  },
}));
vi.mock('@renderer/lib/ipc', () => ({
  rpc: {
    terminals: {
      getTerminalsForSession: async () => [{ id: 't1', projectId: 'p1', sessionId: 's1', shellId: 'system', name: 'Terminal 1' }],
      hydrateTerminal: mocks.hydrate,
    },
  },
  events: { on: () => () => undefined },
}));
vi.mock('@renderer/lib/pty/pty', () => ({
  loadXterm: async () => {},
  FrontendPty: class {
    connect = async () => {};
    dispose() {}
  },
}));
vi.mock('@renderer/lib/machine-routing', () => ({ machineRegistry: { machineOf: () => null } }));
vi.mock('@renderer/features/settings/app-settings-client', () => ({ getAppSettingValueSnapshot: () => undefined }));
vi.mock('@renderer/features/sessions/stores/open-file-in-file-editor', () => ({ makeFileLinkHandlers: () => ({}) }));

// An account's process started again has none of the shells the page was showing (machine-clients.ts onMachineReconnected).
it('prepares a connected terminal again once the link to this computer’s host is back', async () => {
  const store = new TerminalManagerStore('p1', 's1');
  await vi.waitFor(() => expect(store.sessions.get('t1')).toBeDefined());
  const session = store.sessions.get('t1')!;
  await session.connect();
  const before = session.pty;

  mocks.link(false);
  expect(mocks.hydrate).toHaveBeenCalledTimes(1);
  mocks.link(true);
  await vi.waitFor(() => expect(session.status).toBe('ready'));
  expect(mocks.hydrate).toHaveBeenCalledTimes(2);
  expect(session.pty).not.toBe(before);
  store.dispose();
});
